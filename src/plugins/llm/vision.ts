import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from 'cordis'
import type { ChatMessage, ContentPart } from '../../core/types.ts'
import { t } from '../../core/i18n.ts'
import { isTurnStart } from '../../core/messages.ts'

export interface VisionConfig {
  maxImageMB: number
  maxImagesPerMessage: number
  keepImageTurns: number
  bridge: boolean
  toolImagesKeepLast: number
}

export const DEFAULT_VISION_CONFIG: VisionConfig = {
  maxImageMB: 20,
  maxImagesPerMessage: 4,
  keepImageTurns: 1,
  bridge: true,
  toolImagesKeepLast: 3,
}

const IMAGE_EXTENSIONS: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
}

// Matches: quoted paths ("..." / '...'), file:// URIs, or unquoted paths (including `\ ` escaped spaces)
const CANDIDATE_PATH_RE =
  /"([^"\r\n]+)"|'([^'\r\n]+)'|(file:\/\/[^\s"']+)|((?:~\/|\.\.?\/|\/|[A-Za-z]:\\)(?:\\ |[^\s"'<>])+)/g

function resolveCandidatePath(rawToken: string, cwd: string): string | null {
  let candidate = rawToken.trim()
  if (!candidate) return null

  if (candidate.startsWith('file://')) {
    try {
      candidate = fileURLToPath(candidate)
    } catch {
      return null
    }
  } else {
    // Unescape macOS terminal drag-and-drop escaped spaces (`\ `) and similar escapes
    candidate = candidate.replace(/\\ /g, ' ')
    if (candidate === '~') {
      candidate = os.homedir()
    } else if (candidate.startsWith('~/') || candidate.startsWith('~\\')) {
      candidate = path.join(os.homedir(), candidate.slice(2))
    } else if (!path.isAbsolute(candidate)) {
      candidate = path.resolve(cwd, candidate)
    }
  }

  const ext = path.extname(candidate).toLowerCase()
  if (!IMAGE_EXTENSIONS[ext]) return null
  return path.normalize(candidate)
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`
  return `${bytes} B`
}

export interface ParsedImageInput {
  text: string
  images: { path: string; mediaType: string; sizeBytes: number }[]
  warnings: string[]
}

/**
 * Extracts valid existing image paths from user prompt text (D-25).
 * Supports quoted paths, `file://`, `~/`, `./`, absolute paths, and macOS `\ ` escaped spaces.
 */
export function parseImagePathsFromText(
  text: string,
  cwd: string,
  cfg: Pick<VisionConfig, 'maxImageMB' | 'maxImagesPerMessage'>,
  ctx?: Context,
): ParsedImageInput {
  const images: { path: string; mediaType: string; sizeBytes: number }[] = []
  const warnings: string[] = []
  const maxBytes = cfg.maxImageMB * 1024 * 1024

  const replaced = text.replace(
    CANDIDATE_PATH_RE,
    (fullMatch, dq: string | undefined, sq: string | undefined, uri: string | undefined, plain: string | undefined) => {
      const inner = dq ?? sq ?? uri ?? plain ?? ''
      const resolved = resolveCandidatePath(inner, cwd)
      if (!resolved) return fullMatch

      if (!fs.existsSync(resolved)) return fullMatch
      let stat: fs.Stats
      try {
        stat = fs.statSync(resolved)
      } catch {
        return fullMatch
      }
      if (!stat.isFile()) return fullMatch

      if (images.length >= cfg.maxImagesPerMessage) {
        warnings.push(
          t(ctx, 'vision.too_many', { max: cfg.maxImagesPerMessage, name: path.basename(resolved) }),
        )
        return fullMatch
      }

      if (stat.size > maxBytes) {
        warnings.push(
          t(ctx, 'vision.too_large', { name: path.basename(resolved), max: cfg.maxImageMB, size: formatBytes(stat.size) }),
        )
        return fullMatch
      }

      const ext = path.extname(resolved).toLowerCase()
      const mediaType = IMAGE_EXTENSIONS[ext]!
      images.push({ path: resolved, mediaType, sizeBytes: stat.size })
      return `[görsel #${images.length}: ${path.basename(resolved)}]`
    },
  )

  return { text: replaced, images, warnings }
}

function readImageAsBase64(filePath: string): string | null {
  try {
    if (!fs.existsSync(filePath)) return null
    return fs.readFileSync(filePath).toString('base64')
  } catch {
    return null
  }
}

function textFromMessage(msg: ChatMessage): string {
  if (typeof msg.content === 'string') return msg.content
  if (Array.isArray(msg.content)) {
    return msg.content
      .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
      .map((p) => p.text)
      .join('\n')
  }
  return ''
}

const BRIDGE_SYSTEM_PROMPT = [
  'You are a visual bridge assistant describing an image for a coding assistant that cannot see images.',
  'Transcribe all visible text, error messages, terminal output, and code lines verbatim.',
  'Describe the UI layout, highlighted elements, and anything relevant to the question concisely and accurately.',
].join('\n')

export const visionPlugin = {
  name: 'vision',
  inject: ['config', 'context', 'llm', 'agent', 'tools', 'ui'] as const,
  apply(ctx: Context) {
    const cfg = ctx.config.load('vision', DEFAULT_VISION_CONFIG)
    const descriptionCache = new Map<string, string>()

    const findVisionModel = () =>
      ctx.llm.models().find((m) => m.caps.includes('vision'))

    const describeWithBridge = async (
      imagePath: string,
      mediaType: string,
      question: string,
      signal?: AbortSignal,
    ): Promise<string | null> => {
      const visionModel = findVisionModel()
      if (!visionModel) return null

      const data = readImageAsBase64(imagePath)
      if (!data) return null

      const res = await ctx.llm.chat({
        model: visionModel.id,
        agent: 'vision-bridge',
        signal,
        messages: [
          { role: 'system', content: BRIDGE_SYSTEM_PROMPT },
          {
            role: 'user',
            content: [
              { type: 'text', text: question },
              { type: 'image', path: imagePath, mediaType, data },
            ],
          },
        ],
      })
      const desc = typeof res.message.content === 'string' ? res.message.content.trim() : ''
      if (desc) {
        descriptionCache.set(imagePath, desc)
      }
      return desc || null
    }

    // 1. Input preprocessor: parse pasted image paths into ContentPart[] (no base64 in history)
    ctx.agent.registerInputPreprocessor((content) => {
      if (typeof content !== 'string') return content
      const parsed = parseImagePathsFromText(content, ctx.config.paths.workspace, cfg, ctx)
      for (const w of parsed.warnings) {
        ctx.ui.warn(w)
      }
      if (parsed.images.length === 0) return content

      const parts: ContentPart[] = [{ type: 'text', text: parsed.text }]
      for (const img of parsed.images) {
        ctx.ui.info(`🖼 ${path.basename(img.path)} (${formatBytes(img.sizeBytes)})`)
        parts.push({
          type: 'image',
          path: img.path,
          mediaType: img.mediaType,
        })
      }
      return parts
    })

    // 2. Prepare step (order 50): handles direct vision, vision bridge, and old-turn/tool-image pruning
    // Runs independently of `prune` plugin (roadmap Faz 3 acceptance criterion).
    ctx.context.use('prepare', {
      id: 'vision',
      order: 50,
      async run(messages, meta) {
        const userIndices: number[] = []
        for (let i = 0; i < messages.length; i++) {
          if (isTurnStart(messages[i]!)) userIndices.push(i)
        }

        const keepTurns = Math.max(1, cfg.keepImageTurns)
        const activeStartIdx =
          userIndices.length > keepTurns
            ? userIndices[userIndices.length - keepTurns]!
            : 0

        const turnSupportsVision = Boolean(meta.model?.caps.includes('vision'))
        const lastUserText =
          userIndices.length > 0
            ? textFromMessage(messages[userIndices[userIndices.length - 1]!]!)
            : ''

        // Track tool-image positions in the current turn so only the last `toolImagesKeepLast` stay full (Q-12)
        const currentTurnToolImageKeys: string[] = []
        for (let i = activeStartIdx; i < messages.length; i++) {
          const msg = messages[i]!
          if (msg.role === 'tool' && Array.isArray(msg.content)) {
            msg.content.forEach((p, pIdx) => {
              if (p.type === 'image') {
                currentTurnToolImageKeys.push(`${i}:${pIdx}`)
              }
            })
          }
        }
        const allowedToolImageKeys = new Set(
          currentTurnToolImageKeys.slice(-Math.max(0, cfg.toolImagesKeepLast)),
        )

        let warnedNoVision = false
        const out: ChatMessage[] = []

        for (let i = 0; i < messages.length; i++) {
          const msg = messages[i]!
          if (!Array.isArray(msg.content)) {
            out.push(msg)
            continue
          }

          const hasImage = msg.content.some((p) => p.type === 'image')
          if (!hasImage) {
            out.push(msg)
            continue
          }

          const isOldTurn = i < activeStartIdx
          const newParts: ContentPart[] = []

          for (let pIdx = 0; pIdx < msg.content.length; pIdx++) {
            const part = msg.content[pIdx]!
            if (part.type !== 'image') {
              newParts.push(part)
              continue
            }

            const base = path.basename(part.path)
            const isPrunedToolImg =
              !isOldTurn &&
              msg.role === 'tool' &&
              !allowedToolImageKeys.has(`${i}:${pIdx}`)

            // Older turns or excess tool images -> concise text summary (no base64)
            if (isOldTurn || isPrunedToolImg) {
              const summary = part.description ?? descriptionCache.get(part.path)
              const text = summary
                ? `[görsel: ${base} | özet: ${summary} | tekrar bakmak için look_at_image]`
                : `[görsel: ${base} | tekrar bakmak için look_at_image]`
              newParts.push({ type: 'text', text })
              continue
            }

            // Current turn + model natively supports vision -> load base64 into VIEW ONLY
            if (turnSupportsVision) {
              const data = readImageAsBase64(part.path)
              if (data) {
                newParts.push({
                  type: 'image',
                  path: part.path,
                  mediaType: part.mediaType,
                  data,
                  ...(part.description ? { description: part.description } : {}),
                })
              } else {
                newParts.push({
                  type: 'text',
                  text:
                    part.description ??
                    `[görsel: ${base} | dosya artık mevcut değil]`,
                })
              }
              continue
            }

            // Current turn + non-vision model -> vision bridge (D-24)
            if (cfg.bridge) {
              let desc = part.description ?? descriptionCache.get(part.path)
              if (!desc) {
                const question =
                  msg.role === 'tool'
                    ? `This is the output of tool '${msg.name ?? 'tool'}'. Describe what is visible in the image.`
                    : lastUserText || 'Describe this image in detail.'
                const generated = await describeWithBridge(part.path, part.mediaType, question, meta.signal)
                if (generated) {
                  desc = generated
                  // Persist description on the history part (never storing base64) for future turns/models
                  part.description = desc
                }
              }

              if (desc) {
                newParts.push({
                  type: 'text',
                  text: `[görsel açıklaması (${base}): ${desc}]`,
                })
                continue
              }
            }

            // No vision-capable model available -> warn once, fall back to plain path text
            if (!warnedNoVision) {
              warnedNoVision = true
              ctx.ui.warn(t(ctx, 'vision.no_model_fallback'))
            }
            newParts.push({
              type: 'text',
              text: `[görsel: ${part.path}]`,
            })
          }

          out.push({ ...msg, content: newParts })
        }

        return out
      },
    })

    // 3. `look_at_image(path, question)` follow-up tool (`read` tag)
    ctx.tools.register({
      name: 'look_at_image',
      description: 'Inspect an image file using a vision-capable model to answer a specific question.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Image file path' },
          question: { type: 'string', description: 'Specific question about the image' },
        },
        required: ['path', 'question'],
      },
      tags: ['read'],
      subject: (args: { path?: string }) =>
        args.path ? ctx.config.resolvePath(args.path) : '',
      async execute(args: { path: string; question: string }, toolCtx) {
        const resolved = ctx.config.resolvePath(args.path)
        if (!fs.existsSync(resolved)) {
          return {
            content: `Image file not found: ${resolved}`,
            display: t(ctx, 'vision.file_missing', { path: resolved }),
            isError: true,
          }
        }
        const ext = path.extname(resolved).toLowerCase()
        const mediaType = IMAGE_EXTENSIONS[ext]
        if (!mediaType) {
          return {
            content: `Unsupported image extension: ${ext}. Supported: ${Object.keys(IMAGE_EXTENSIONS).join(', ')}`,
            display: t(ctx, 'vision.bad_ext', { ext }),
            isError: true,
          }
        }
        const visionModel = findVisionModel()
        if (!visionModel) {
          return {
            content: 'No vision-capable model is available in the catalog; this image cannot be inspected.',
            display: t(ctx, 'vision.no_model'),
            isError: true,
          }
        }
        const desc = await describeWithBridge(resolved, mediaType, args.question, toolCtx.signal)
        if (!desc) {
          return {
            content: 'The image could not be inspected. Continue without it or ask the user to describe it.',
            display: t(ctx, 'vision.failed'),
            isError: true,
          }
        }
        return desc
      },
    })
  },
}

export default visionPlugin
