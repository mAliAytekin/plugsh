import crypto from 'node:crypto'
import type { Context } from 'cordis'
import { t } from '../../core/i18n.ts'
import { ProviderError } from '../../core/llm.ts'
import type {
  ModelInfo,
  ProviderDefinition,
  ProviderRequest,
  StreamEvent,
} from '../../core/llm.ts'
import type { Cap, ChatMessage, ContentPart, ToolCall } from '../../core/types.ts'

export interface OllamaConfig {
  baseUrl: string
  keepAlive: string
  discover: boolean
  defaultNumCtx: number
}

export const DEFAULT_OLLAMA_CONFIG: OllamaConfig = {
  baseUrl: 'http://localhost:11434',
  keepAlive: '10m',
  discover: true,
  defaultNumCtx: 32768,
}

interface OllamaTagModel {
  name: string
  model?: string
  capabilities?: string[]
  details?: {
    context_length?: number
  }
  remote_host?: string
  remote_model?: string
}

interface OllamaShowResponse {
  capabilities?: string[]
  model_info?: Record<string, unknown>
  remote_host?: string
}

interface OllamaToolCall {
  id?: string
  function?: {
    name?: string
    arguments?: Record<string, unknown> | string
  }
}

interface OllamaStreamChunk {
  error?: string
  done?: boolean
  done_reason?: string
  prompt_eval_count?: number
  eval_count?: number
  message?: {
    role?: string
    content?: string
    thinking?: string
    tool_calls?: OllamaToolCall[]
  }
}

interface OllamaMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string
  images?: string[]
  tool_name?: string
  tool_calls?: {
    function: {
      name: string
      arguments: Record<string, unknown>
    }
  }[]
}

export function isLoopbackUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    const host = parsed.hostname.toLowerCase()
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]'
  } catch {
    return false
  }
}

export function isOllamaCloudModel(name: string, meta?: { remote_host?: string; remote_model?: string }): boolean {
  if (meta?.remote_host || meta?.remote_model) return true
  const lower = name.toLowerCase()
  return lower.endsWith(':cloud') || lower.includes('-cloud') || lower.includes(':cloud-')
}

function parseJsonObject(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw) as unknown
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    // Fallback to empty object if historical args were malformed
  }
  return {}
}

function extractTextAndImages(content: ChatMessage['content']): {
  text: string
  images: string[]
} {
  if (content === null || content === undefined) {
    return { text: '', images: [] }
  }
  if (typeof content === 'string') {
    return { text: content, images: [] }
  }
  const texts: string[] = []
  const images: string[] = []
  for (const part of content as ContentPart[]) {
    if (part.type === 'text') {
      texts.push(part.text)
    } else if (part.type === 'image') {
      if (part.data) {
        images.push(part.data)
      } else if (part.description) {
        texts.push(part.description)
      }
    }
  }
  return { text: texts.join('\n'), images }
}

/**
 * Convert standard ChatMessage[] to Ollama `/api/chat` wire messages.
 * Tool images (D-38) are carried into a follow-up `user` message after the tool block.
 */
export function toOllamaMessages(messages: ChatMessage[]): OllamaMessage[] {
  const out: OllamaMessage[] = []
  let pendingToolImages: { label: string; data: string }[] = []

  const flushToolImages = () => {
    if (pendingToolImages.length === 0) return
    out.push({
      role: 'user',
      content: pendingToolImages.map((img) => img.label).join('\n'),
      images: pendingToolImages.map((img) => img.data),
    })
    pendingToolImages = []
  }

  for (const msg of messages) {
    if (msg.role !== 'tool') {
      flushToolImages()
    }

    if (msg.role === 'tool') {
      const { text, images } = extractTextAndImages(msg.content)
      out.push({
        role: 'tool',
        tool_name: msg.name ?? '',
        content: text,
      })
      for (const data of images) {
        pendingToolImages.push({
          label: `[araç görseli: ${msg.name ?? 'tool'} (${msg.tool_call_id ?? ''})]`,
          data,
        })
      }
      continue
    }

    const { text, images } = extractTextAndImages(msg.content)
    const converted: OllamaMessage = {
      role: msg.role,
      content: text,
      ...(images.length > 0 ? { images } : {}),
    }

    if (msg.role === 'assistant' && msg.tool_calls && msg.tool_calls.length > 0) {
      converted.tool_calls = msg.tool_calls.map((tc) => ({
        function: {
          name: tc.function.name,
          arguments: parseJsonObject(tc.function.arguments),
        },
      }))
    }

    out.push(converted)
  }

  flushToolImages()
  return out
}

function mapHttpError(
  status: number,
  body: string,
  retryAfterHeader: string | null | undefined,
  ctx?: Context,
): ProviderError {
  const lower = body.toLowerCase()
  const retryAfterMs = retryAfterHeader ? Number(retryAfterHeader) * 1000 : undefined
  const parsedRetryAfter =
    retryAfterMs !== undefined && Number.isFinite(retryAfterMs) ? retryAfterMs : undefined

  if (status === 401 || status === 403) {
    return new ProviderError('auth', t(ctx, 'llm.err.auth', { provider: 'Ollama', status, body }), { status })
  }
  if (status === 429) {
    return new ProviderError('rate_limit', t(ctx, 'llm.err.rate_limit', { provider: 'Ollama', status, body }), {
      status,
      retryAfterMs: parsedRetryAfter,
    })
  }
  if (status >= 500) {
    return new ProviderError('server', t(ctx, 'llm.err.server', { provider: 'Ollama', status, body }), {
      status,
      retryAfterMs: parsedRetryAfter,
    })
  }
  if (
    lower.includes('context length') ||
    lower.includes('too many tokens') ||
    lower.includes('num_ctx')
  ) {
    return new ProviderError('context_length', t(ctx, 'llm.err.context', { provider: 'Ollama', body }), { status })
  }
  return new ProviderError('bad_request', t(ctx, 'llm.err.rejected', { provider: 'Ollama', status, body }), { status })
}

function parseCapabilities(rawCaps?: string[]): Cap[] {
  if (!rawCaps) return []
  const caps: Cap[] = []
  if (rawCaps.includes('tools')) caps.push('tools')
  if (rawCaps.includes('vision')) caps.push('vision')
  if (rawCaps.includes('thinking') || rawCaps.includes('reasoning')) caps.push('reasoning')
  return caps
}

function extractContextLength(modelInfo?: Record<string, unknown>): number | undefined {
  if (!modelInfo) return undefined
  for (const [k, v] of Object.entries(modelInfo)) {
    if (k.endsWith('.context_length') && typeof v === 'number' && v > 0) {
      return v
    }
  }
  return undefined
}

export function createOllamaProvider(cfg: OllamaConfig, ctx?: Context): ProviderDefinition {
  const baseUrl = cfg.baseUrl.replace(/\/+$/, '')
  const loopback = isLoopbackUrl(baseUrl)

  return {
    id: 'ollama',

    isLocalModel(modelName: string): boolean {
      return loopback && !isOllamaCloudModel(modelName)
    },

    async listModels(): Promise<ModelInfo[]> {
      if (!cfg.discover) return []
      const res = await fetch(`${baseUrl}/api/tags`, {
        signal: AbortSignal.timeout(3000),
      })
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`)
      }
      const data = (await res.json()) as { models?: OllamaTagModel[] }
      const rawModels = data.models ?? []

      const results = await Promise.all(
        rawModels.map(async (m): Promise<ModelInfo | undefined> => {
          const modelName = m.name || m.model
          if (!modelName) return
          let showData: OllamaShowResponse | undefined
          if (!m.capabilities) {
            try {
              const showRes = await fetch(`${baseUrl}/api/show`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ model: modelName }),
                signal: AbortSignal.timeout(2500),
              })
              if (showRes.ok) {
                showData = (await showRes.json()) as OllamaShowResponse
              }
            } catch {
              // If /api/show fails, fall back to conservative defaults
            }
          }

          const rawCaps = m.capabilities ?? showData?.capabilities
          const caps = rawCaps ? parseCapabilities(rawCaps) : []
          const isCloud = isOllamaCloudModel(modelName, {
            remote_host: m.remote_host ?? showData?.remote_host,
            remote_model: m.remote_model,
          })
          const nativeCtx =
            m.details?.context_length ?? extractContextLength(showData?.model_info)
          // Cap num_ctx at defaultNumCtx so huge 256k models don't exhaust local RAM by default
          const context =
            nativeCtx && nativeCtx > 0
              ? Math.min(nativeCtx, cfg.defaultNumCtx)
              : cfg.defaultNumCtx

          return {
            id: modelName,
            provider: 'ollama',
            model: modelName,
            context,
            caps,
            local: loopback && !isCloud,
          }
        }),
      )

      return results.filter((model): model is ModelInfo => model !== undefined)
    },

    async *chat(req: ProviderRequest): AsyncIterable<StreamEvent> {
      const body: Record<string, unknown> = {
        model: req.model.model,
        messages: toOllamaMessages(req.messages),
        stream: true,
        keep_alive: cfg.keepAlive,
        options: {
          num_ctx: req.model.context || cfg.defaultNumCtx,
        },
      }

      if (req.tools && req.tools.length > 0) {
        body.tools = req.tools.map((t) => ({
          type: 'function',
          function: {
            name: t.name,
            description: t.description,
            parameters: t.parameters,
          },
        }))
      }

      let response: Response
      try {
        response = await fetch(`${baseUrl}/api/chat`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
          signal: req.signal,
        })
      } catch (err) {
        if (req.signal.aborted) {
          throw new ProviderError('aborted', t(ctx, 'llm.aborted'), { cause: err })
        }
        const msg = err instanceof Error ? err.message : String(err)
        throw new ProviderError('network', t(ctx, 'llm.err.connection', { provider: 'Ollama', url: baseUrl, error: msg }), {
          cause: err,
        })
      }

      if (!response.ok) {
        const errText = await response.text().catch(() => '')
        throw mapHttpError(response.status, errText, response.headers.get('retry-after'), ctx)
      }

      if (!response.body) {
        throw new ProviderError('server', t(ctx, 'llm.err.empty_body', { provider: 'Ollama' }))
      }

      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let sawDone = false
      let sawToolCalls = false

      const processLine = (line: string): StreamEvent[] => {
        const trimmed = line.trim()
        if (!trimmed) return []
        let chunk: OllamaStreamChunk
        try {
          chunk = JSON.parse(trimmed) as OllamaStreamChunk
        } catch (err) {
          throw new ProviderError('server', t(ctx, 'llm.err.bad_ndjson', { data: trimmed.slice(0, 120) }), {
            cause: err,
          })
        }

        if (chunk.error) {
          const lower = chunk.error.toLowerCase()
          if (lower.includes('context') || lower.includes('too many tokens')) {
            throw new ProviderError('context_length', chunk.error)
          }
          throw new ProviderError('server', t(ctx, 'llm.err.response', { provider: 'Ollama', error: chunk.error }))
        }

        const events: StreamEvent[] = []
        if (chunk.message?.thinking) {
          events.push({ type: 'reasoning', delta: chunk.message.thinking })
        }
        if (chunk.message?.content) {
          events.push({ type: 'text', delta: chunk.message.content })
        }
        if (chunk.message?.tool_calls && chunk.message.tool_calls.length > 0) {
          for (const tc of chunk.message.tool_calls) {
            const name = tc.function?.name
            if (!name) continue
            sawToolCalls = true
            const rawArgs = tc.function?.arguments
            const argsJson =
              typeof rawArgs === 'string' ? rawArgs : JSON.stringify(rawArgs ?? {})
            const call: ToolCall = {
              id: tc.id || `call_${crypto.randomBytes(4).toString('hex')}`,
              type: 'function',
              function: {
                name,
                arguments: argsJson,
              },
            }
            events.push({ type: 'tool_call', call })
          }
        }
        if (chunk.done) {
          sawDone = true
          if (
            typeof chunk.prompt_eval_count === 'number' ||
            typeof chunk.eval_count === 'number'
          ) {
            const promptTokens = chunk.prompt_eval_count ?? 0
            const completionTokens = chunk.eval_count ?? 0
            events.push({
              type: 'usage',
              usage: {
                prompt_tokens: promptTokens,
                completion_tokens: completionTokens,
                total_tokens: promptTokens + completionTokens,
              },
            })
          }
          events.push({
            type: 'done',
            finishReason: chunk.done_reason ?? (sawToolCalls ? 'tool_calls' : 'stop'),
          })
        }
        return events
      }

      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          let nl = buffer.indexOf('\n')
          while (nl !== -1) {
            const line = buffer.slice(0, nl)
            buffer = buffer.slice(nl + 1)
            for (const ev of processLine(line)) {
              yield ev
            }
            nl = buffer.indexOf('\n')
          }
        }
        buffer += decoder.decode()
        if (buffer.trim().length > 0) {
          for (const ev of processLine(buffer)) {
            yield ev
          }
        }
      } catch (err) {
        if (err instanceof ProviderError) throw err
        if (req.signal.aborted) {
          throw new ProviderError('aborted', t(ctx, 'llm.aborted'), { cause: err })
        }
        const msg = err instanceof Error ? err.message : String(err)
        throw new ProviderError('network', t(ctx, 'llm.err.stream_broken', { provider: 'Ollama', error: msg }), { cause: err })
      } finally {
        reader.releaseLock()
      }

      if (!sawDone) {
        throw new ProviderError('network', t(ctx, 'llm.err.stream_incomplete', { provider: 'Ollama' }))
      }
    },
  }
}

export const ollamaPlugin = {
  name: 'ollama',
  inject: ['config', 'llm'] as const,
  apply(ctx: Context) {
    const cfg = ctx.config.load('ollama', DEFAULT_OLLAMA_CONFIG)
    ctx.llm.registerProvider(createOllamaProvider(cfg, ctx))
  },
}

export default ollamaPlugin
