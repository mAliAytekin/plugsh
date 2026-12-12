import { ProviderError } from '../../core/llm.ts'
import type { Context } from 'cordis'
import type { ChatMessage } from '../../core/types.ts'
import { isTurnStart } from '../../core/messages.ts'

export interface CompactSummaryConfig {
  keepRecentTurns: number
}

export const DEFAULT_COMPACT_SUMMARY_CONFIG: CompactSummaryConfig = {
  keepRecentTurns: 3,
}

/** Task-focused summary template (D-81). */
export const COMPACT_SYSTEM_PROMPT = [
  'You summarize the earlier part of a coding session so an assistant can continue the task without it.',
  'Keep what is needed to finish the task; drop chit-chat and output that no longer matters.',
  'Preserve exact file paths, line numbers, symbol names, commands, error messages and user wording of requirements.',
  'Write in English, with these headings in this order (write "none" under a heading with nothing to say):',
  '## Goal and requirements',
  '## Approaches that failed (and why)',
  '## Files changed (and purpose)',
  '## Checks run and results',
  '## Key facts (paths, symbols, line references, errors)',
  '## Open questions',
  '## Next action',
].join('\n')

function formatHistoryForSummary(messages: readonly ChatMessage[]): string {
  const lines: string[] = []
  for (const msg of messages) {
    const contentText =
      typeof msg.content === 'string'
        ? msg.content
        : Array.isArray(msg.content)
          ? msg.content
              .map((p) => (p.type === 'text' ? p.text : `[image: ${p.path}]`))
              .join('\n')
          : ''
    if (msg.role === 'assistant' && msg.tool_calls && msg.tool_calls.length > 0) {
      const calls = msg.tool_calls
        .map((tc) => `${tc.function.name}(${tc.function.arguments})`)
        .join(', ')
      lines.push(`[assistant] ${contentText}\n  tool_calls: ${calls}`)
    } else if (msg.role === 'tool') {
      const clipped =
        contentText.length > 2000 ? `${contentText.slice(0, 2000)}…` : contentText
      lines.push(`[tool:${msg.name ?? msg.tool_call_id ?? ''}] ${clipped}`)
    } else {
      lines.push(`[${msg.role}] ${contentText}`)
    }
  }
  return lines.join('\n\n')
}

export const compactSummaryPlugin = {
  name: 'compact-summary',
  inject: ['config', 'context', 'llm'] as const,
  apply(ctx: Context) {
    const cfg = ctx.config.load('compact-summary', DEFAULT_COMPACT_SUMMARY_CONFIG)

    ctx.context.use('overflow', {
      id: 'compact-summary',
      order: 50,
      async run({ history, focus, force, signal }) {
        // Cut points land right before a turn-starting user message, so no assistant
        // tool_call is separated from its result and no turn is split (D-76).
        const userIndices: number[] = []
        for (let i = 0; i < history.length; i++) {
          if (isTurnStart(history[i]!)) {
            userIndices.push(i)
          }
        }

        let keepTurns = Math.max(1, cfg.keepRecentTurns)
        if (userIndices.length <= keepTurns) {
          if (force && userIndices.length >= 2) {
            keepTurns = 1
          } else {
            return { compacted: false }
          }
        }

        const cutIndex = userIndices[userIndices.length - keepTurns]!
        if (cutIndex <= 0) {
          return { compacted: false }
        }

        const older = history.slice(0, cutIndex)
        const transcript = formatHistoryForSummary(older)
        const focusLine = focus?.trim()
          ? `\n\nAdditional focus requested by the user: ${focus.trim()}`
          : ''

        let source = transcript
        let summary = ''
        // On overflow, summarize smaller pieces, then summarize their combined output.
        while (!signal?.aborted) {
          const parts: string[] = []
          let size = source.length
          for (let offset = 0; offset < source.length;) {
            signal?.throwIfAborted()
            const chunk = source.slice(offset, offset + size)
            try {
              const res = await ctx.llm.chat({
                messages: [
                  { role: 'system', content: COMPACT_SYSTEM_PROMPT },
                  { role: 'user', content: `Summarize the following conversation history:${focusLine}\n\n${chunk}` },
                ],
                agent: 'compact-summary', needs: [], prefer: ['fast', 'cheap'], signal,
              })
              const text = typeof res.message.content === 'string' ? res.message.content.trim() : ''
              if (!text) return { compacted: false }
              parts.push(text)
              offset += chunk.length
            } catch (err) {
              if (!(err instanceof ProviderError) || err.kind !== 'context_length' || chunk.length <= 1) throw err
              size = Math.floor(chunk.length / 2)
            }
          }
          if (parts.length === 1) {
            summary = parts[0]!
            break
          }
          const reduced = parts.join('\n\n')
          if (!reduced || reduced.length >= source.length) return { compacted: false }
          source = reduced
        }
        if (!summary || signal?.aborted) return { compacted: false }

        return {
          compacted: true,
          cutIndex,
          summary,
        }
      },
    })
  },
}

export default compactSummaryPlugin
