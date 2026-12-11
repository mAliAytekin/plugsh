import type { Context } from 'cordis'
import type { ChatMessage } from '../../core/types.ts'

export interface PruneConfig {
  keepRecentTurns: number
  minChars: number
}

export const DEFAULT_PRUNE_CONFIG: PruneConfig = {
  keepRecentTurns: 3,
  minChars: 1500,
}

function textOfMessage(msg: ChatMessage): string {
  if (typeof msg.content === 'string') return msg.content
  if (Array.isArray(msg.content)) {
    return msg.content
      .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
      .map((p) => p.text)
      .join('\n')
  }
  return ''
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

/**
 * View-only prepare step that shrinks large tool outputs from turns older than
 * `keepRecentTurns` into concise one-line summaries (D-10).
 * Disabling this plugin immediately restores full outputs in subsequent views.
 */
export const prunePlugin = {
  name: 'prune',
  inject: ['config', 'context'] as const,
  apply(ctx: Context) {
    const cfg = ctx.config.load('prune', DEFAULT_PRUNE_CONFIG)

    ctx.context.use('prepare', {
      id: 'prune',
      order: 30,
      run(messages) {
        const userTurnIndices: number[] = []
        for (let i = 0; i < messages.length; i++) {
          if (messages[i]!.role === 'user') {
            userTurnIndices.push(i)
          }
        }

        if (userTurnIndices.length <= cfg.keepRecentTurns) {
          return messages
        }

        const protectFromIdx =
          userTurnIndices[userTurnIndices.length - cfg.keepRecentTurns]!

        return messages.map((msg, idx) => {
          if (idx >= protectFromIdx || msg.role !== 'tool') {
            return msg
          }
          const text = textOfMessage(msg)
          if (text.length <= cfg.minChars) {
            return msg
          }
          const lineCount = text.split('\n').length
          const toolName = msg.name || 'tool'
          const hint = findSubjectHint(messages, msg.tool_call_id)
          const summary = `[eski çıktı: ${toolName}${hint}, ${lineCount} satır]`

          if (Array.isArray(msg.content)) {
            const nonText = msg.content.filter((p) => p.type !== 'text')
            return {
              ...msg,
              content: [{ type: 'text' as const, text: summary }, ...nonText],
            }
          }
          return {
            ...msg,
            content: summary,
          }
        })
      },
    })
  },
}

export default prunePlugin
