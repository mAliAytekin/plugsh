import type { ChatMessage } from './types.ts'

/** A user message written by the harness (D-76). */
export function isHarnessMessage(msg: ChatMessage): boolean {
  return msg.role === 'user' && msg.origin === 'harness'
}

/** A user message that starts a turn; harness messages do not (D-76). */
export function isTurnStart(msg: ChatMessage): boolean {
  return msg.role === 'user' && msg.origin !== 'harness'
}

export function messageText(msg: ChatMessage): string {
  if (typeof msg.content === 'string') return msg.content
  if (Array.isArray(msg.content)) {
    return msg.content
      .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
      .map((p) => p.text)
      .join('\n')
  }
  return ''
}
