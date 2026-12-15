import type { Context } from 'cordis'
import { t } from '../../core/i18n.ts'
import type { FinishNudge, TurnState } from '../../core/types.ts'
import { resolveTestCommand } from '../context/env-info.ts'
import { DEFAULT_SOURCE_EXTENSIONS, checksSinceLastChange, isSourcePath } from './checks.ts'

export interface CompletionGateConfig {
  /** Nudges per turn; each reason is used at most once. */
  maxNudges: number
  /** File extensions whose changes need a check. */
  extensions: string[]
  review: {
    enabled: boolean
    /** Changed source files needed before the review runs. */
    minChangedFiles: number
    agent: string
  }
}

export const DEFAULT_COMPLETION_GATE_CONFIG: CompletionGateConfig = {
  maxNudges: 2,
  extensions: [...DEFAULT_SOURCE_EXTENSIONS],
  review: { enabled: false, minChangedFiles: 2, agent: 'reviewer' },
}

const NO_ISSUES_RE = /^\s*\**\s*no issues\b/i

function fileList(files: readonly string[], max = 6): string {
  const shown = files.slice(0, max).join(', ')
  return files.length > max ? `${shown} and ${files.length - max} more` : shown
}

function commandLabel(command: string): string {
  return command.length > 120 ? `${command.slice(0, 120)}…` : command
}

export const completionGatePlugin = {
  name: 'completion-gate',
  inject: ['config', 'agent', 'agents', 'tools'] as const,
  apply(ctx: Context) {
    const cfg = ctx.config.load('completion-gate', DEFAULT_COMPLETION_GATE_CONFIG)
    const testCommand = resolveTestCommand(ctx)
    const given = new WeakMap<TurnState, Set<string>>()

    const nudge = (turn: TurnState, reason: string, detail: string, out: FinishNudge): FinishNudge => {
      const reasons = given.get(turn) ?? new Set<string>()
      reasons.add(reason)
      given.set(turn, reasons)
      turn.note(reason, detail)
      return out
    }

    ctx.agent.registerTurnHook({
      id: 'completion-gate',
      order: 50,

      async beforeFinish(_text, turn): Promise<FinishNudge | void> {
        if (!turn.isMainSession || turn.signal.aborted) return
        const reasons = given.get(turn) ?? new Set<string>()
        if (reasons.size >= cfg.maxNudges) return
        const canExec = turn.toolNames.some((name) => ctx.tools.get(name)?.tags.includes('exec'))
        if (!canExec) return

        const { changeIndex, checks } = checksSinceLastChange(turn, testCommand, cfg.extensions)
        if (changeIndex === -1) return
        const sources = Array.from(turn.changedFiles.keys()).filter((file) => isSourcePath(file, cfg.extensions))

        if (checks.length === 0) {
          if (reasons.has('verification-missing')) return
          const how = testCommand
            ? `run the project tests (\`${testCommand}\`) or a command that exercises the change`
            : 'run a command that exercises the change (the tests if there are any, or a short script or one-liner)'
          return nudge(turn, 'verification-missing', fileList(sources), {
            message:
              `[harness] You changed ${fileList(sources)} but have not run anything that checks the change since the last edit. ` +
              `Before finishing, ${how}, and fix any failure. If it cannot be verified, say so explicitly in your final answer.`,
            display: t(ctx, 'agent.gate.verification_missing'),
          })
        }

        const last = checks[checks.length - 1]!
        if (last.isError) {
          if (reasons.has('test-failure')) return
          return nudge(turn, 'test-failure', commandLabel(last.subject), {
            message:
              `[harness] The last check failed (step ${last.step}): \`${commandLabel(last.subject)}\`\n${last.excerpt}\n` +
              'Fix the failure before finishing, or explain precisely why it cannot pass.',
            display: t(ctx, 'agent.gate.check_failed'),
          })
        }

        const review = cfg.review
        if (
          !review.enabled ||
          reasons.has('review') ||
          sources.length < review.minChangedFiles ||
          !ctx.agents.get(review.agent)
        ) {
          return
        }
        const reasonsNow = given.get(turn) ?? new Set<string>()
        reasonsNow.add('review')
        given.set(turn, reasonsNow)
        const prompt = [
          'Review the changes made for this task.',
          `Task: ${turn.input}`,
          `Changed files: ${fileList(sources, 20)}`,
          testCommand ? `Test command: ${testCommand}` : '',
          'Report only real problems (bugs, missed requirements, failing checks) as `path:line: problem; suggested fix`.',
          'If there are none, answer exactly: NO ISSUES.',
        ].filter(Boolean).join('\n')
        const res = await ctx.agent.runSubAgent(review.agent, prompt, {
          signal: turn.signal,
          allowedTools: turn.toolNames,
        })
        const report = res.text.trim()
        if (res.stopped !== 'done' || !report || NO_ISSUES_RE.test(report)) {
          turn.note('review', 'no issues')
          return
        }
        turn.note('review', 'issues')
        return {
          message:
            `[harness] An independent review of your changes reported:\n${report}\n` +
            'Fix the real problems (ignore anything that is not an actual issue), check again, then give your final answer.',
          display: t(ctx, 'agent.gate.review_issues'),
        }
      },
    })
  },
}

export default completionGatePlugin
