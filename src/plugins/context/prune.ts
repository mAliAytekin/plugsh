import type { Context } from 'cordis'
import type { ChatMessage } from '../../core/types.ts'
import { isTurnStart, messageText } from '../../core/messages.ts'

export interface PruneConfig {
  keepRecentTurns: number
  minChars: number
}

export const DEFAULT_PRUNE_CONFIG: PruneConfig = {
  keepRecentTurns: 3,
  minChars: 1500,
}

function findSubjectHint(messages: ChatMessage[], toolCallId?: string): string {
  if (!toolCallId) return ''
  for (const m of messages) {
    if (m.role !== 'assistant' || !m.tool_calls) continue
    for (const tc of m.tool_calls) {
      if (tc.id !== toolCallId) continue
      try {
        const parsed = JSON.parse(tc.function.arguments || '{}') as Record<string, unknown>
        const hint = parsed.path ?? parsed.command ?? parsed.pattern
        if (typeof hint === 'string' && hint.trim().length > 0) {
          const clipped = hint.length > 60 ? `${hint.slice(0, 60)}…` : hint
          return ` ${clipped}`
        }
      } catch {
        // Ignore unparseable args
      }
    }
  }
  return ''
}

function firstLine(text: string): string {
  const line = text.split('\n').find((l) => l.trim().length > 0) ?? ''
  return line.length > 120 ? `${line.slice(0, 120)}…` : line
}

/** One-line stand-in for an old tool output (D-81). */
export function pruneSummary(opts: {
  tool: string
  hint: string
  lines: number
  first: string
  savedPath?: string
}): string {
  const parts = [`[old output pruned: ${opts.tool}${opts.hint}, ${opts.lines} lines`]
  if (opts.first) parts.push(`first line: ${JSON.stringify(opts.first)}`)
  if (opts.savedPath) parts.push(`full output: ${opts.savedPath}`)
  return `${parts.join('; ')}]`
}

/**
 * View-only prepare step that shrinks large tool outputs from turns older than
 * `keepRecentTurns` into one-line summaries (D-10, D-81). The full output is
 * written once to the session tmp folder so the model can open it again.
 * Disabling this plugin immediately restores full outputs in subsequent views.
 */
export const prunePlugin = {
  name: 'prune',
  inject: ['config', 'context', 'tmp'] as const,
  apply(ctx: Context) {
    const cfg = ctx.config.load('prune', DEFAULT_PRUNE_CONFIG)
    // call id → saved path (or pending write)
    const saved = new Map<string, Promise<string | undefined>>()

    const saveOutput = (callId: string, text: string): Promise<string | undefined> => {
      let pending = saved.get(callId)
      if (!pending) {
        const name = `${callId.replace(/[^a-zA-Z0-9._-]+/g, '_')}.txt`
        pending = ctx.tmp.write(name, text, 'pruned').catch(() => undefined)
        saved.set(callId, pending)
      }
      return pending
    }

    ctx.context.use('prepare', {
      id: 'prune',
      order: 30,
      async run(messages) {
        const userTurnIndices: number[] = []
        for (let i = 0; i < messages.length; i++) {
          if (isTurnStart(messages[i]!)) {
            userTurnIndices.push(i)
          }
        }

        if (userTurnIndices.length <= cfg.keepRecentTurns) {
          return messages
        }

        const protectFromIdx =
          userTurnIndices[userTurnIndices.length - cfg.keepRecentTurns]!

        const out: ChatMessage[] = []
        for (let idx = 0; idx < messages.length; idx++) {
          const msg = messages[idx]!
          if (idx >= protectFromIdx || msg.role !== 'tool') {
            out.push(msg)
            continue
          }
          const text = messageText(msg)
          if (text.length <= cfg.minChars) {
            out.push(msg)
            continue
          }
          const savedPath = msg.tool_call_id ? await saveOutput(msg.tool_call_id, text) : undefined
          const summary = pruneSummary({
            tool: msg.name || 'tool',
            hint: findSubjectHint(messages, msg.tool_call_id),
            lines: text.split('\n').length,
            first: firstLine(text),
            savedPath,
          })

          if (Array.isArray(msg.content)) {
            const nonText = msg.content.filter((p) => p.type !== 'text')
            out.push({ ...msg, content: [{ type: 'text' as const, text: summary }, ...nonText] })
          } else {
            out.push({ ...msg, content: summary })
          }
        }
        return out
      },
    })
  },
}

export default prunePlugin
