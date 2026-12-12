import type { Context } from 'cordis'
import type { ChatMessage } from '../../core/types.ts'
import { isTurnStart } from '../../core/messages.ts'

/**
 * Computes `kind: 'dynamic'` prompt sections ONCE per turn and injects them
 * as a `<state>...</state>` block at the end of the turn's initiating `user` message
 * in the request view only (D-12, D-32).
 *
 * Keeping dynamic state out of the system prompt and constant across tool steps
 * preserves prompt caching.
 */
export const stateInjectorPlugin = {
  name: 'state-injector',
  inject: ['context'] as const,
  apply(ctx: Context) {
    let cachedTurnState: string | undefined | null = null // null = not yet computed for this turn

    ctx.on('agent:turn-start', () => {
      cachedTurnState = null
    })
    ctx.on('agent:turn-end', () => {
      cachedTurnState = null
    })

    ctx.context.use('prepare', {
      id: 'state-injector',
      order: 40,
      async run(messages) {
        if (cachedTurnState === null) {
          cachedTurnState = await ctx.context.collectDynamicSections()
        }
        const stateText = cachedTurnState
        if (!stateText) {
          return messages
        }

        // Locate the turn's initiating user message; harness messages do not start a turn (D-76)
        let lastUserIdx = -1
        for (let i = messages.length - 1; i >= 0; i--) {
          if (isTurnStart(messages[i]!)) {
            lastUserIdx = i
            break
          }
        }
        if (lastUserIdx === -1) {
          return messages
        }

        const block = `\n\n<state>\n${stateText}\n</state>`
        return messages.map((msg, idx): ChatMessage => {
          if (idx !== lastUserIdx) return msg
          if (typeof msg.content === 'string') {
            return { ...msg, content: `${msg.content}${block}` }
          }
          if (Array.isArray(msg.content)) {
            return {
              ...msg,
              content: [...msg.content, { type: 'text', text: block.trimStart() }],
            }
          }
          return { ...msg, content: block.trimStart() }
        })
      },
    })
  },
}

export default stateInjectorPlugin
