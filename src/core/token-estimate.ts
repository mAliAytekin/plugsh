import type { ChatMessage } from './types.ts'
import type { ToolSpec } from './llm.ts'

export function messageChars(msg: ChatMessage): number {
  let total = 0
  if (typeof msg.content === 'string') {
    total += msg.content.length
  } else if (Array.isArray(msg.content)) {
    for (const part of msg.content) {
      if (part.type === 'text') total += part.text.length
      else if (part.type === 'image' && part.description) total += part.description.length
    }
  }
  if (msg.reasoning_content) {
    total += msg.reasoning_content.length
  }
  if (msg.tool_calls) {
    for (const tc of msg.tool_calls) {
      total += tc.function.name.length + tc.function.arguments.length
    }
  }
  return total
}

function messageImages(msg: ChatMessage): number {
  if (!Array.isArray(msg.content)) return 0
  return msg.content.filter((p) => p.type === 'image' && Boolean(p.data)).length
}

export function estimateMessageTokens(messages: readonly ChatMessage[], system = '', tools?: readonly ToolSpec[]): number {
  let chars = system.length + (tools?.length ? JSON.stringify(tools).length : 0)
  let images = 0
  for (const m of messages) {
    chars += messageChars(m)
    images += messageImages(m)
  }
  return Math.ceil(chars / 4) + images * 1000
}
