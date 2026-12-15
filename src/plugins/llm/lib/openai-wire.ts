import crypto from 'node:crypto'
import type { Context } from 'cordis'
import { t } from '../../../core/i18n.ts'
import { ProviderError } from '../../../core/llm.ts'
import type { ModelInfo, ProviderRequest, StreamEvent } from '../../../core/llm.ts'
import type { Cap, ChatMessage, ContentPart, ToolCall } from '../../../core/types.ts'

/**
 * Shared OpenAI-compatible wire protocol helpers (NOT a plugin; stateless).
 * Used by `bifrost`, `openai-compat`, and `openrouter` (D-34).
 */

export interface OpenAiWireOptions {
  providerId: string
  baseUrl: string
  apiKey?: string
  headers?: Record<string, string>
  temperature?: number
  extraBody?: Record<string, unknown>
  stream?: boolean
  /** Context for translating user-facing error messages (D-94). */
  ctx?: Context
}

type OpenAiContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }

interface OpenAiMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string | OpenAiContentPart[] | null
  reasoning_content?: string
  tool_calls?: {
    id: string
    type: 'function'
    function: { name: string; arguments: string }
  }[]
  tool_call_id?: string
  name?: string
}

interface OpenAiDeltaToolCall {
  index?: number
  id?: string
  function?: {
    name?: string
    arguments?: string
  }
}

interface OpenAiStreamChunk {
  error?: { message?: string; type?: string; code?: string } | string
  choices?: {
    delta?: {
      content?: string | null
      reasoning_content?: string | null
      reasoning?: string | null
      tool_calls?: OpenAiDeltaToolCall[]
    }
    message?: {
      content?: string | null
      reasoning_content?: string | null
      tool_calls?: {
        id?: string
        function?: { name?: string; arguments?: string }
      }[]
    }
    finish_reason?: string | null
  }[]
  usage?: {
    prompt_tokens?: number
    completion_tokens?: number
    total_tokens?: number
  }
}

function buildAuthHeaders(opts: {
  apiKey?: string
  headers?: Record<string, string>
}): Record<string, string> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    ...(opts.headers ?? {}),
  }
  if (opts.apiKey && !headers.authorization && !headers.Authorization) {
    headers.Authorization = `Bearer ${opts.apiKey}`
  }
  return headers
}

function convertContentParts(content: ChatMessage['content']): {
  wireContent: string | OpenAiContentPart[] | null
  toolText: string
  toolImages: OpenAiContentPart[]
} {
  if (content === null || content === undefined) {
    return { wireContent: null, toolText: '', toolImages: [] }
  }
  if (typeof content === 'string') {
    return { wireContent: content, toolText: content, toolImages: [] }
  }

  const parts: OpenAiContentPart[] = []
  const textChunks: string[] = []
  const images: OpenAiContentPart[] = []

  for (const part of content as ContentPart[]) {
    if (part.type === 'text') {
      parts.push({ type: 'text', text: part.text })
      textChunks.push(part.text)
    } else if (part.type === 'image') {
      if (part.data) {
        const imgPart: OpenAiContentPart = {
          type: 'image_url',
          image_url: { url: `data:${part.mediaType};base64,${part.data}` },
        }
        parts.push(imgPart)
        images.push(imgPart)
      } else if (part.description) {
        parts.push({ type: 'text', text: part.description })
        textChunks.push(part.description)
      }
    }
  }

  const hasImage = images.length > 0
  return {
    wireContent: hasImage ? parts : textChunks.join('\n'),
    toolText: textChunks.join('\n'),
    toolImages: images,
  }
}

/**
 * Convert standard ChatMessage[] to OpenAI chat-completions messages.
 * Images in `tool` messages are hoisted into a follow-up `user` message after the tool block (D-38).
 */
export function toOpenAiMessages(messages: ChatMessage[]): OpenAiMessage[] {
  const out: OpenAiMessage[] = []
  let pendingToolImages: OpenAiContentPart[] = []

  const flushToolImages = () => {
    if (pendingToolImages.length === 0) return
    out.push({
      role: 'user',
      content: pendingToolImages,
    })
    pendingToolImages = []
  }

  for (const msg of messages) {
    if (msg.role !== 'tool') {
      flushToolImages()
    }

    if (msg.role === 'tool') {
      const { toolText, toolImages } = convertContentParts(msg.content)
      out.push({
        role: 'tool',
        tool_call_id: msg.tool_call_id ?? '',
        content: toolText,
        ...(msg.name ? { name: msg.name } : {}),
      })
      if (toolImages.length > 0) {
        pendingToolImages.push({
          type: 'text',
          text: `[araç görseli: ${msg.name ?? 'tool'} (${msg.tool_call_id ?? ''})]`,
        })
        pendingToolImages.push(...toolImages)
      }
      continue
    }

    const { wireContent } = convertContentParts(msg.content)
    const converted: OpenAiMessage = {
      role: msg.role,
      content: wireContent,
    }

    if (msg.role === 'assistant' && msg.reasoning_content !== undefined) {
      converted.reasoning_content = msg.reasoning_content
    }

    if (msg.role === 'assistant' && msg.tool_calls && msg.tool_calls.length > 0) {
      converted.tool_calls = msg.tool_calls.map((tc) => ({
        id: tc.id,
        type: 'function',
        function: {
          name: tc.function.name,
          arguments: tc.function.arguments,
        },
      }))
    }

    out.push(converted)
  }

  flushToolImages()
  return out
}

export function mapOpenAiHttpError(
  providerId: string,
  status: number,
  body: string,
  retryAfterHeader?: string | null,
  ctx?: Context,
): ProviderError {
  const lower = body.toLowerCase()
  const retryAfterSec = retryAfterHeader ? Number(retryAfterHeader) : Number.NaN
  const retryAfterMs = Number.isFinite(retryAfterSec) ? retryAfterSec * 1000 : undefined

  if (status === 401 || status === 403) {
    return new ProviderError(
      'auth',
      t(ctx, 'llm.err.auth', { provider: providerId, status, body }),
      { status },
    )
  }
  if (status === 429) {
    return new ProviderError(
      'rate_limit',
      t(ctx, 'llm.err.rate_limit', { provider: providerId, status, body }),
      { status, retryAfterMs },
    )
  }
  if (status >= 500) {
    return new ProviderError(
      'server',
      t(ctx, 'llm.err.server', { provider: providerId, status, body }),
      { status, retryAfterMs },
    )
  }
  if (
    lower.includes('context_length_exceeded') ||
    lower.includes('maximum context length') ||
    lower.includes('context length') ||
    lower.includes('too many tokens')
  ) {
    return new ProviderError(
      'context_length',
      t(ctx, 'llm.err.context', { provider: providerId, body }),
      { status },
    )
  }
  return new ProviderError(
    'bad_request',
    t(ctx, 'llm.err.rejected', { provider: providerId, status, body }),
    { status },
  )
}

/** Maps an `error` field found in a response body (streamed chunk or JSON reply) to `ProviderError`. */
function bodyError(
  providerId: string,
  error: NonNullable<OpenAiStreamChunk['error']>,
  ctx?: Context,
): ProviderError {
  const errMsg = typeof error === 'string' ? error : error.message ?? JSON.stringify(error)
  const lower = errMsg.toLowerCase()
  if (lower.includes('context') || lower.includes('too many tokens')) {
    return new ProviderError('context_length', errMsg)
  }
  return new ProviderError('server', t(ctx, 'llm.err.response', { provider: providerId, error: errMsg }))
}

export async function* streamOpenAiChat(
  req: ProviderRequest,
  opts: OpenAiWireOptions,
): AsyncIterable<StreamEvent> {
  const baseUrl = opts.baseUrl.replace(/\/+$/, '')
  const useStream = opts.stream ?? true

  const body: Record<string, unknown> = {
    ...(opts.extraBody ?? {}),
    model: req.model.model,
    messages: toOpenAiMessages(req.messages),
    stream: useStream,
    ...(useStream ? { stream_options: { include_usage: true } } : {}),
    ...(opts.temperature !== undefined ? { temperature: opts.temperature } : {}),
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
    response = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: buildAuthHeaders(opts),
      body: JSON.stringify(body),
      signal: req.signal,
    })
  } catch (err) {
    if (req.signal.aborted) {
      throw new ProviderError('aborted', t(opts.ctx, 'llm.aborted'), { cause: err })
    }
    const msg = err instanceof Error ? err.message : String(err)
    throw new ProviderError('network', t(opts.ctx, 'llm.err.connection', { provider: opts.providerId, url: baseUrl, error: msg }), {
      cause: err,
    })
  }

  if (!response.ok) {
    const errText = await response.text().catch(() => '')
    throw mapOpenAiHttpError(
      opts.providerId,
      response.status,
      errText,
      response.headers.get('retry-after'),
      opts.ctx,
    )
  }

  // Non-streaming JSON response mode
  if (!useStream) {
    const payload = (await response.json()) as OpenAiStreamChunk
    // Some gateways (OpenRouter) report failures in a 200 body.
    if (payload.error) throw bodyError(opts.providerId, payload.error, opts.ctx)
    const choice = payload.choices?.[0]
    const msg = choice?.message
    if (typeof msg?.reasoning_content === 'string') {
      yield { type: 'reasoning', delta: msg.reasoning_content }
    }
    if (msg?.content) {
      yield { type: 'text', delta: msg.content }
    }
    if (msg?.tool_calls) {
      for (const tc of msg.tool_calls) {
        if (!tc.function?.name) continue
        yield {
          type: 'tool_call',
          call: {
            id: tc.id || `call_${crypto.randomBytes(4).toString('hex')}`,
            type: 'function',
            function: {
              name: tc.function.name,
              arguments: tc.function.arguments ?? '{}',
            },
          },
        }
      }
    }
    if (payload.usage) {
      const p = payload.usage.prompt_tokens ?? 0
      const c = payload.usage.completion_tokens ?? 0
      yield {
        type: 'usage',
        usage: {
          prompt_tokens: p,
          completion_tokens: c,
          total_tokens: payload.usage.total_tokens ?? p + c,
        },
      }
    }
    yield { type: 'done', finishReason: choice?.finish_reason ?? 'stop' }
    return
  }

  if (!response.body) {
    throw new ProviderError('server', t(opts.ctx, 'llm.err.empty_body', { provider: opts.providerId }))
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let sawDoneSentinel = false
  let finishReason: string | undefined
  const pendingTools = new Map<
    number,
    { id: string; name: string; arguments: string }
  >()
  let flushedTools = false

  // Some servers omit `index` on tool call deltas. A fragment then belongs to the call with the
  // same id; without an id it continues the latest call unless it starts a new name.
  const indexById = new Map<string, number>()
  let lastUnindexed: number | undefined
  const toolCallIndex = (part: { index?: number; id?: string; function?: { name?: string } }): number => {
    if (typeof part.index === 'number') return part.index
    if (part.id) {
      const known = indexById.get(part.id)
      if (known !== undefined) return known
    } else if (lastUnindexed !== undefined) {
      const last = pendingTools.get(lastUnindexed)
      if (last && !(part.function?.name && last.name)) return lastUnindexed
    }
    let idx = pendingTools.size
    while (pendingTools.has(idx)) idx += 1
    if (part.id) indexById.set(part.id, idx)
    lastUnindexed = idx
    return idx
  }

  const flushToolCalls = (): StreamEvent[] => {
    if (flushedTools || pendingTools.size === 0) return []
    flushedTools = true
    const sorted = Array.from(pendingTools.entries()).sort((a, b) => a[0] - b[0])
    const events: StreamEvent[] = []
    for (const [, tc] of sorted) {
      if (!tc.name) continue
      const call: ToolCall = {
        id: tc.id || `call_${crypto.randomBytes(4).toString('hex')}`,
        type: 'function',
        function: {
          name: tc.name,
          arguments: tc.arguments || '{}',
        },
      }
      events.push({ type: 'tool_call', call })
    }
    return events
  }

  const processDataLine = (rawData: string): StreamEvent[] => {
    const data = rawData.trim()
    if (!data) return []
    if (data === '[DONE]') {
      sawDoneSentinel = true
      const events = flushToolCalls()
      events.push({
        type: 'done',
        finishReason: finishReason ?? (pendingTools.size > 0 ? 'tool_calls' : 'stop'),
      })
      return events
    }

    let chunk: OpenAiStreamChunk
    try {
      chunk = JSON.parse(data) as OpenAiStreamChunk
    } catch (err) {
      throw new ProviderError(
        'server',
        t(opts.ctx, 'llm.err.bad_sse', { provider: opts.providerId, data: data.slice(0, 120) }),
        { cause: err },
      )
    }

    if (chunk.error) throw bodyError(opts.providerId, chunk.error, opts.ctx)

    const events: StreamEvent[] = []
    const choice = chunk.choices?.[0]
    const delta = choice?.delta

    if (typeof delta?.reasoning_content === 'string') {
      events.push({ type: 'reasoning', delta: delta.reasoning_content })
    } else if (typeof delta?.reasoning === 'string') {
      events.push({ type: 'reasoning', delta: delta.reasoning })
    }

    if (delta?.content) {
      events.push({ type: 'text', delta: delta.content })
    }

    if (delta?.tool_calls && delta.tool_calls.length > 0) {
      for (const part of delta.tool_calls) {
        const idx = toolCallIndex(part)
        let acc = pendingTools.get(idx)
        if (!acc) {
          acc = {
            id: part.id || `call_${crypto.randomBytes(4).toString('hex')}`,
            name: '',
            arguments: '',
          }
          pendingTools.set(idx, acc)
        } else if (part.id && acc.id.startsWith('call_') && acc.name === '') {
          acc.id = part.id
        }
        if (part.function?.name) {
          acc.name += part.function.name
        }
        if (part.function?.arguments) {
          acc.arguments += part.function.arguments
        }
      }
    }

    if (choice?.finish_reason) {
      finishReason = choice.finish_reason
    }

    if (chunk.usage) {
      const p = chunk.usage.prompt_tokens ?? 0
      const c = chunk.usage.completion_tokens ?? 0
      events.push({
        type: 'usage',
        usage: {
          prompt_tokens: p,
          completion_tokens: c,
          total_tokens: chunk.usage.total_tokens ?? p + c,
        },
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
        const line = buffer.slice(0, nl).replace(/\r$/, '')
        buffer = buffer.slice(nl + 1)
        if (line.startsWith('data:')) {
          const payload = line.slice('data:'.length)
          for (const ev of processDataLine(payload)) {
            yield ev
          }
        }
        nl = buffer.indexOf('\n')
      }
    }

    buffer += decoder.decode()
    if (buffer.trim().startsWith('data:')) {
      const payload = buffer.trim().slice('data:'.length)
      for (const ev of processDataLine(payload)) {
        yield ev
      }
    }
  } catch (err) {
    if (err instanceof ProviderError) throw err
    if (req.signal.aborted) {
      throw new ProviderError('aborted', t(opts.ctx, 'llm.aborted'), { cause: err })
    }
    const msg = err instanceof Error ? err.message : String(err)
    throw new ProviderError('network', t(opts.ctx, 'llm.err.stream_broken', { provider: opts.providerId, error: msg }), {
      cause: err,
    })
  } finally {
    reader.releaseLock()
  }

  if (!sawDoneSentinel) {
    if (finishReason) {
      for (const ev of flushToolCalls()) {
        yield ev
      }
      yield { type: 'done', finishReason }
    } else {
      throw new ProviderError('network', t(opts.ctx, 'llm.err.stream_incomplete', { provider: opts.providerId }))
    }
  }
}

interface OpenAiModelItem {
  id?: string
  context_length?: number
  context_window?: number
  capabilities?: string[]
  supported_parameters?: string[]
  input_modalities?: string[]
  effort?: { supported_levels?: string[] }
}

export async function fetchOpenAiModels(opts: {
  providerId: string
  baseUrl: string
  apiKey?: string
  headers?: Record<string, string>
  localModels?: string[]
  defaultContext?: number
  defaultCaps?: Cap[]
}): Promise<ModelInfo[]> {
  const baseUrl = opts.baseUrl.replace(/\/+$/, '')
  const res = await fetch(`${baseUrl}/models`, {
    headers: buildAuthHeaders(opts),
    signal: AbortSignal.timeout(3000),
  })
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`)
  }
  const json = (await res.json()) as { data?: OpenAiModelItem[] }
  const items = json.data ?? []
  const localSet = new Set(opts.localModels ?? [])

  return items
    .filter((item): item is OpenAiModelItem & { id: string } => typeof item.id === 'string' && item.id.length > 0)
    .map((item) => {
      const caps: Cap[] = []
      if (item.capabilities) {
        if (item.capabilities.includes('tools')) caps.push('tools')
        if (item.capabilities.includes('vision')) caps.push('vision')
        if (item.capabilities.includes('reasoning') || item.capabilities.includes('thinking')) {
          caps.push('reasoning')
        }
      } else if (item.supported_parameters) {
        if (item.supported_parameters.includes('tools')) caps.push('tools')
        if (item.supported_parameters.includes('reasoning')) caps.push('reasoning')
      } else if (opts.defaultCaps) {
        caps.push(...opts.defaultCaps)
      }
      if (item.input_modalities?.includes('image') && !caps.includes('vision')) {
        caps.push('vision')
      }
      if (item.effort?.supported_levels?.length && !caps.includes('reasoning')) {
        caps.push('reasoning')
      }
      if (caps.length > 0 && !caps.includes('tools') && (item.context_window || item.effort)) {
        caps.push('tools')
      }

      return {
        id: `${opts.providerId}:${item.id}`,
        provider: opts.providerId,
        model: item.id,
        context: item.context_length ?? item.context_window ?? opts.defaultContext ?? 128_000,
        caps,
        local: localSet.has(item.id),
      }
    })
}
