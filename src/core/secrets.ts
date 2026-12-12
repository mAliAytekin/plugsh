import { Context, Service } from 'cordis'
import type { Disposable } from 'cordis'
import type { ChatMessage } from './types.ts'

interface SecretEntry {
  label: string
  value: string
}

/**
 * In-memory registry of known secret values for masking across tool outputs,
 * session logs, tmp files, persistent stores, and memory notes (D-52).
 * Performs no disk or network I/O.
 */
export class SecretRegistry extends Service {
  private readonly entries = new Set<SecretEntry>()

  constructor(ctx: Context) {
    super(ctx, 'secrets')
  }

  register(label: string, value: string): Disposable {
    // Values shorter than 4 chars are ignored so normal text is not corrupted
    if (!value || value.length < 4) {
      return () => {}
    }
    const entry: SecretEntry = { label, value }
    return this.ctx.effect(() => {
      this.entries.add(entry)
      return () => {
        this.entries.delete(entry)
      }
    }, `secrets.register(${label})`)
  }

  maskMessage(msg: ChatMessage): ChatMessage {
    if (this.entries.size === 0) return msg
    let content = msg.content
    if (typeof content === 'string') {
      content = this.mask(content)
    } else if (Array.isArray(content)) {
      content = content.map((part) => {
        if (part.type === 'text') return { ...part, text: this.mask(part.text) }
        return {
          ...part,
          path: this.mask(part.path),
          ...(part.description !== undefined && { description: this.mask(part.description) }),
        }
      })
    }
    const masked = {
      ...msg,
      content,
      ...(msg.reasoning_content !== undefined
        ? { reasoning_content: this.mask(msg.reasoning_content) }
        : {}),
    }
    if (msg.tool_calls) {
      masked.tool_calls = msg.tool_calls.map((call) => ({
        ...call,
        function: { ...call.function, arguments: this.maskArguments(call.function.arguments) },
      }))
    }
    return masked
  }

  maskArguments(raw: string): string {
    if (this.entries.size === 0) return raw
    try {
      let changed = false
      const value: unknown = JSON.parse(raw, (_key, item: unknown) => {
        if (typeof item !== 'string') return item
        const masked = this.mask(item)
        if (masked !== item) changed = true
        return masked
      })
      return changed ? JSON.stringify(value) : this.mask(raw)
    } catch {
      return this.mask(raw)
    }
  }

  mask(text: string): string {
    if (!text || this.entries.size === 0) return text
    // Sort longest values first so longer tokens are masked before substrings
    const sorted = Array.from(this.entries).sort((a, b) => b.value.length - a.value.length)
    let masked = text
    for (const entry of sorted) {
      if (masked.includes(entry.value)) {
        masked = masked.split(entry.value).join(`[gizli: ${entry.label}]`)
      }
    }
    return masked
  }
}

declare module 'cordis' {
  interface Context {
    secrets: SecretRegistry
  }
}
