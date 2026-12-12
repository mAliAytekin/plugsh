import type { Context } from 'cordis'
import type { ChatMessage, TurnState, TurnToolRecord } from '../../core/types.ts'
import { checksSinceLastChange } from '../agent/checks.ts'
import { resolveTestCommand } from './env-info.ts'

export interface TaskStateConfig {
  /**
   * When to inject `<task-state>` into the request view (D-79, D-85, D-89):
   * - 'stuck' (default): only after a stuck intervention, compaction, or (if minStep > 0) step >= minStep.
   * - 'always': every step from step 2 onward.
   * - 'off': never inject.
   */
  mode: 'stuck' | 'always' | 'off'
  minStep: number
}

export const DEFAULT_TASK_STATE_CONFIG: TaskStateConfig = {
  mode: 'stuck',
  minStep: 0,
}

export function shouldInjectTaskState(turn: TurnState | undefined, cfg: TaskStateConfig): boolean {
  if (!turn || turn.step < 2 || turn.records.length === 0) return false
  if (cfg.mode === 'off') return false
  if (cfg.mode === 'always') return true
  return turn.stuck > 0 || turn.compactions > 0 || (cfg.minStep > 0 && turn.step >= cfg.minStep)
}

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max)}…` : flat
}

/** The most telling line of a result: the last line for command failures, the first otherwise. */
export function keyLine(excerpt: string): string {
  const lines = excerpt.split('\n').map((l) => l.trim()).filter((l) => l && l !== '…' && l !== '[stderr]')
  if (lines.length === 0) return ''
  const exit = /^\[exit code: (\d+)\]$/.exec(lines[0]!)
  if (exit) {
    const last = lines.length > 1 ? lines[lines.length - 1]! : ''
    return `exit ${exit[1]}${last ? `: ${last}` : ''}`
  }
  return lines[0]!
}

function list(items: readonly string[], max: number): string {
  const shown = items.slice(0, max).join(', ')
  return items.length > max ? `${shown} (+${items.length - max} more)` : shown
}

/**
 * Short, factual state of the running turn (D-79). Undefined on the first step
 * or when there is nothing worth showing.
 */
export function renderTaskState(turn: TurnState | undefined, testCommand?: string): string | undefined {
  if (!turn || turn.step < 2 || turn.records.length === 0) return undefined
  const lines: string[] = []

  const changed = Array.from(turn.changedFiles.entries()).sort((a, b) => a[1] - b[1]).map(([file]) => file)
  if (changed.length > 0) lines.push(`changed files: ${list(changed, 8)}`)

  const { changeIndex, checks } = checksSinceLastChange(turn, testCommand)
  if (changeIndex !== -1) {
    const last = checks[checks.length - 1]
    if (!last) {
      lines.push(`checks since the last source change: none yet${testCommand ? ` (test command: ${testCommand})` : ''}`)
    } else {
      const outcome = last.isError ? `failed (${clip(keyLine(last.excerpt), 100)})` : 'passed'
      lines.push(`last check, step ${last.step}: \`${clip(last.subject, 80)}\` ${outcome}`)
    }
  }

  const failures = new Map<string, { record: TurnToolRecord; count: number }>()
  for (const record of turn.records.slice(-8)) {
    if (!record.isError) continue
    const key = `${record.tool}\u0000${record.argsKey}`
    const entry = failures.get(key)
    if (entry) {
      entry.count += 1
      entry.record = record
    } else {
      failures.set(key, { record, count: 1 })
    }
  }
  if (failures.size > 0) {
    const items = Array.from(failures.values()).map(({ record, count }) => {
      const subject = record.subject ? ` ${clip(record.subject, 60)}` : ''
      const times = count > 1 ? ` x${count}` : ''
      return `${record.tool}${subject}${times}: ${clip(keyLine(record.excerpt), 100)}`
    })
    lines.push(`recent failed calls: ${items.join('; ')}`)
  }

  if (lines.length === 0) return undefined
  return ['<task-state>', `step ${turn.step} of ${turn.maxSteps}`, ...lines, '</task-state>'].join('\n')
}

/**
 * Appends the turn's state to the end of the request view only (D-79). The
 * block changes every step, so it sits after everything a provider may cache.
 */
export const taskStatePlugin = {
  name: 'task-state',
  inject: ['context', 'config'] as const,
  apply(ctx: Context) {
    const cfg = ctx.config.load('task-state', DEFAULT_TASK_STATE_CONFIG)
    const testCommand = resolveTestCommand(ctx)

    ctx.context.use('prepare', {
      id: 'task-state',
      order: 95,
      run(messages, meta): ChatMessage[] {
        if (!shouldInjectTaskState(meta.turn, cfg)) return messages
        const block = renderTaskState(meta.turn, testCommand)
        if (!block) return messages
        const last = messages[messages.length - 1]
        // Append to trailing tool or user message so reasoning models do not see a synthetic
        // user turn boundary that strips prior reasoning_content and wipes the KV cache (D-89).
        if (last && (last.role === 'tool' || last.role === 'user')) {
          if (typeof last.content === 'string') {
            return [...messages.slice(0, -1), { ...last, content: `${last.content}\n\n${block}` }]
          }
          if (Array.isArray(last.content)) {
            return [
              ...messages.slice(0, -1),
              { ...last, content: [...last.content, { type: 'text' as const, text: `\n\n${block}` }] },
            ]
          }
        }
        return [...messages, { role: 'user', origin: 'harness', content: block }]
      },
    })
  },
}

export default taskStatePlugin
