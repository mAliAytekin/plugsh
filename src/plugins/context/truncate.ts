import type { Context } from 'cordis'

export interface TruncateConfig {
  maxChars: number
  headRatio: number
  perTool: Record<string, number>
}

export const DEFAULT_TRUNCATE_CONFIG: TruncateConfig = {
  maxChars: 8000,
  headRatio: 0.6,
  perTool: {},
}

export function truncateText(
  text: string,
  maxChars: number,
  headRatio: number,
  savedPath?: string,
): string {
  if (text.length <= maxChars) return text
  const clampedRatio = Math.min(0.9, Math.max(0.1, headRatio))
  const headLen = Math.floor(maxChars * clampedRatio)
  const tailLen = Math.max(0, maxChars - headLen)
  const omitted = text.length - headLen - tailLen
  const head = text.slice(0, headLen)
  const tail = tailLen > 0 ? text.slice(text.length - tailLen) : ''

  const note = savedPath
    ? `[… ${omitted} karakter kırpıldı; tamamı: ${savedPath}]`
    : `[… ${omitted} karakter kırpıldı …]`

  return `${head}\n${note}\nDaha fazlası için offset/limit ya da grep kullan.\n${tail}`
}

export const truncatePlugin = {
  name: 'truncate',
  inject: ['config', 'context', 'tmp'] as const,
  apply(ctx: Context) {
    const cfg = ctx.config.load('truncate', DEFAULT_TRUNCATE_CONFIG)

    ctx.context.use('tool-result', {
      id: 'truncate',
      order: 90,
      async run(result, meta) {
        const limit = cfg.perTool[meta.tool.name] ?? cfg.maxChars
        if (limit <= 0 || result.content.length <= limit) {
          return result
        }
        const safeCallId = meta.callId.replace(/[^a-zA-Z0-9._-]+/g, '_')
        const savedPath = await ctx.tmp.write(`${safeCallId}.txt`, result.content)
        return {
          ...result,
          content: truncateText(result.content, limit, cfg.headRatio, savedPath),
        }
      },
    })
  },
}

export default truncatePlugin
