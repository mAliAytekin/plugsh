import type { Context } from 'cordis'

export interface TruncateConfig {
  maxChars: number
  headRatio: number
  perTool: Record<string, number>
  /** Share of the kept text taken from the start, per tool (D-75). */
  perToolHeadRatio: Record<string, number>
}

export const DEFAULT_TRUNCATE_CONFIG: TruncateConfig = {
  maxChars: 8000,
  headRatio: 0.6,
  perTool: {},
  // Command errors and test summaries come last
  perToolHeadRatio: { shell: 0.3 },
}

/**
 * Matches the truncation note in both the current English and the older
 * Turkish wording, so resumed sessions keep working (D-75).
 * Groups: 1 = omitted count, 2 = saved path.
 */
export const TRUNCATE_NOTE_RE =
  /\[… (\d+) (?:chars truncated; full output|karakter kırpıldı; tamamı): ([^\]]+)\]/

export const TRUNCATE_NOTE_RE_GLOBAL = new RegExp(TRUNCATE_NOTE_RE.source, 'g')

export function truncationNote(omitted: number, savedPath: string): string {
  return `[… ${omitted} chars truncated; full output: ${savedPath}]`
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

  const note = savedPath ? truncationNote(omitted, savedPath) : `[… ${omitted} chars truncated …]`
  const hint = savedPath
    ? 'To see more, use read_file with offset/limit or grep on that file.'
    : 'To see more, narrow the request (offset/limit, a more specific pattern or command).'

  return `${head}\n${note}\n${hint}\n${tail}`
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
        const headRatio = cfg.perToolHeadRatio[meta.tool.name] ?? cfg.headRatio
        return {
          ...result,
          content: truncateText(result.content, limit, headRatio, savedPath),
        }
      },
    })
  },
}

export default truncatePlugin
