import type { Context } from 'cordis'
import { t } from '../../core/i18n.ts'
import type { ToolResult, ToolTag, TurnState, TurnToolRecord } from '../../core/types.ts'

export interface LoopGuardConfig {
  /** Identical calls (same arguments and result, no workspace change) before the next one is not run. */
  skipAfter: number
  /** Consecutive failed calls that earn one note. */
  errorStreak: number
  /** Answer an unchanged re-read with a reference to the earlier result. */
  dedupReads: boolean
  /** Consecutive skipped calls (without any real tool run in between) before forcing a final answer (0 disables; D-88). */
  maxConsecutiveSkips: number
}

export const DEFAULT_LOOP_GUARD_CONFIG: LoopGuardConfig = {
  skipAfter: 2,
  errorStreak: 3,
  dedupReads: true,
  maxConsecutiveSkips: 3,
}

// Subagent runs and memory notes are not loops over the workspace
const EXEMPT_TAGS: readonly ToolTag[] = ['agent', 'memory']

function guarded(tags: readonly ToolTag[]): boolean {
  return !tags.some((tag) => EXEMPT_TAGS.includes(tag))
}

function steps(records: readonly TurnToolRecord[]): string {
  return records.map((r) => r.step).join(', ')
}

function label(record: { tool: string; subject: string }): string {
  const subject = record.subject.length > 80 ? `${record.subject.slice(0, 80)}…` : record.subject
  return subject ? `${record.tool} ${subject}` : record.tool
}

/**
 * Earlier executed calls with the same tool and arguments and no workspace
 * mutation in between (D-77, D-85).
 *
 * Walking backwards stops at any record that changed files (`changed.length > 0`)
 * or any different call that bumped the epoch (e.g. an untracked `exec` when
 * workspace fingerprinting is disabled above the file cap).
 */
export function identicalCalls(
  turn: TurnState,
  tool: string,
  argsKey: string,
  _epoch?: number,
): TurnToolRecord[] {
  const matched: TurnToolRecord[] = []
  for (let i = turn.records.length - 1; i >= 0; i--) {
    const r = turn.records[i]!
    const sameCall = r.tool === tool && r.argsKey === argsKey
    if (r.changed.length > 0) break
    if (r.epochAfter !== r.epochBefore && !sameCall) break
    if (!r.skipped && sameCall) matched.push(r)
  }
  matched.reverse()
  return matched
}

export const loopGuardPlugin = {
  name: 'loop-guard',
  inject: ['config', 'agent', 'ui'] as const,
  apply(ctx: Context) {
    const cfg = ctx.config.load('loop-guard', DEFAULT_LOOP_GUARD_CONFIG)
    // Compaction count when each record was made (for read dedup)
    const compactionsAt = new WeakMap<TurnToolRecord, number>()
    // Index of the first record of the error streak that already got a note
    const streakNoted = new WeakMap<TurnState, number>()
    // Consecutive skipped calls without an executed tool call in between (D-88)
    const consecutiveSkips = new WeakMap<TurnState, number>()

    const tell = (text: string) => ctx.ui.info(ctx.ui.c.dim(`↻ ${text}`))

    ctx.agent.registerTurnHook({
      id: 'loop-guard',
      order: 20,

      beforeTool(call, turn): ToolResult | void {
        if (cfg.skipAfter <= 0 || (call.tool && !guarded(call.tool.tags))) return
        const same = identicalCalls(turn, call.name, call.argsKey, turn.epoch)
        if (same.length < cfg.skipAfter) return
        // Fast path: the last `skipAfter` identical calls produced the exact same resultKey.
        const recentExact = same.slice(-cfg.skipAfter)
        const exactMatch = recentExact.every((r) => r.resultKey === recentExact[0]!.resultKey)
        // Noise-tolerant path (D-88): e.g. test runners whose output differs only by millisecond timing.
        const noisyThreshold = cfg.skipAfter + 1
        const recentNoisy = same.slice(-noisyThreshold)
        const noisyMatch =
          same.length >= noisyThreshold &&
          recentNoisy.every((r) => r.isError === recentNoisy[0]!.isError)
        if (!exactMatch && !noisyMatch) return

        const matched = exactMatch ? recentExact : recentNoisy
        const last = matched[matched.length - 1]!
        const skips = (consecutiveSkips.get(turn) ?? 0) + 1
        consecutiveSkips.set(turn, skips)
        turn.note('skip', label(last), { stuck: true })
        if (cfg.maxConsecutiveSkips > 0 && skips >= cfg.maxConsecutiveSkips) {
          turn.note('loop-break', label(last))
          turn.requestFinalAnswer('repeated skipped tool calls without workspace changes')
          tell(t(ctx, 'agent.guard.loop_break', { call: label(last) }))
        } else {
          tell(t(ctx, 'agent.guard.skipped', { call: label(last), steps: steps(matched) }))
        }
        return {
          content: [
            `[Not run: this exact ${call.name} call already ran at steps ${steps(matched)} and no files changed since. Its result at step ${last.step} was:]`,
            last.excerpt,
            '[Running it again cannot change anything. Use that result, change the arguments or the approach, or finish with what you know.]',
          ].join('\n'),
          display: t(ctx, 'agent.guard.skipped_display', { steps: steps(matched) }),
          isError: true,
        }
      },

      afterTool(record, result, turn): ToolResult | void {
        compactionsAt.set(record, turn.compactions)
        if (record.skipped) return
        consecutiveSkips.set(turn, 0)
        if (!guarded(record.tags)) return
        const notes: string[] = []

        const earlier = record.changed.length > 0
          ? []
          : identicalCalls(turn, record.tool, record.argsKey).filter(
              (r) => r.resultKey === record.resultKey,
            )
        const prev = earlier[earlier.length - 1]

        // Unchanged re-read: point to the earlier result instead of repeating it
        if (
          prev &&
          cfg.dedupReads &&
          !record.isError &&
          !record.truncated &&
          !prev.truncated &&
          record.tags.length > 0 &&
          record.tags.every((tag) => tag === 'read') &&
          compactionsAt.get(prev) === turn.compactions
        ) {
          turn.note('read-dedup', label(record))
          return {
            ...result,
            content: `[Same result as the ${record.tool} call at step ${prev.step}; nothing has changed since. Refer to that result instead of reading it again.]`,
          }
        }

        if (prev) {
          turn.note('repeat', label(record), { stuck: true })
          notes.push(
            record.isError
              ? `[Note: the same call failed the same way at step ${prev.step}, and nothing changed in between. Repeating it will fail again. Find the cause instead (check paths with list_dir or find_files, read the error) or try a different approach.]`
              : `[Note: same call and same result as step ${prev.step}; no files changed in between. Use the earlier result instead of repeating the call.]`,
          )
          tell(t(ctx, 'agent.guard.repeat_noted', { call: label(record) }))
        }

        if (record.isError && cfg.errorStreak > 0) {
          const all = [...turn.records, record]
          let start = all.length
          while (start > 0 && all[start - 1]!.isError) start -= 1
          const streak = all.length - start
          if (streak >= cfg.errorStreak && streakNoted.get(turn) !== start) {
            streakNoted.set(turn, start)
            turn.note('error-streak', `${streak}`, { stuck: true })
            notes.push(
              `[Note: the last ${streak} tool calls failed. Stop and re-check your assumptions: confirm paths with list_dir or find_files, read each error message, and change the approach instead of retrying.]`,
            )
            tell(t(ctx, 'agent.guard.error_streak', { count: streak }))
          }
        }

        if (notes.length === 0) return
        return { ...result, content: `${result.content}\n\n${notes.join('\n')}` }
      },
    })
  },
}

export default loopGuardPlugin
