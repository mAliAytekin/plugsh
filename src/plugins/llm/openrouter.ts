import type { Context } from 'cordis'
import type { ModelInfo, ProviderDefinition } from '../../core/llm.ts'
import type { Cap } from '../../core/types.ts'
import { streamOpenAiChat } from './lib/openai-wire.ts'

export interface OpenRouterConfig {
  baseUrl: string
  apiKeyEnv: string
  appTitle: string
  referer?: string
  discover: boolean
  include: string[]
  models?: string[]
  provider: Record<string, unknown>
  reasoning?: Record<string, unknown>
  stream?: boolean
  temperature?: number
  extraBody?: Record<string, unknown>
}

export const DEFAULT_OPENROUTER_CONFIG: OpenRouterConfig = {
  baseUrl: 'https://openrouter.ai/api/v1',
  apiKeyEnv: 'OPENROUTER_API_KEY',
  appTitle: 'plugsh',
  discover: true,
  include: ['anthropic/*', 'qwen/*'],
  provider: {},
  stream: true,
}

export interface OpenRouterApiModel {
  id: string
  context_length?: number
  top_provider?: {
    context_length?: number | null
    max_completion_tokens?: number | null
  }
  supported_parameters?: string[]
  architecture?: {
    modality?: string
    input_modalities?: string[]
    output_modalities?: string[]
  }
  pricing?: {
    prompt?: string | number
    completion?: string | number
  }
}

function globMatches(pattern: string, value: string): boolean {
  let regexStr = '^'
  for (const ch of pattern) {
    if (ch === '*') {
      regexStr += '.*'
    } else if (ch === '?') {
      regexStr += '.'
    } else if ('\\^$.|+()[]{}'.includes(ch)) {
      regexStr += `\\${ch}`
    } else {
      regexStr += ch
    }
  }
  regexStr += '$'
  return new RegExp(regexStr, 'i').test(value)
}

export function shouldIncludeOpenRouterModel(
  modelId: string,
  cfg: Pick<OpenRouterConfig, 'include' | 'models'>,
): boolean {
  if (cfg.models && cfg.models.includes(modelId)) {
    return true
  }
  if (!cfg.include || cfg.include.length === 0) {
    return false
  }
  return cfg.include.some((pat) => globMatches(pat, modelId))
}

export function mapOpenRouterModel(item: OpenRouterApiModel): ModelInfo {
  const params = item.supported_parameters ?? []
  const caps: Cap[] = []

  if (params.includes('tools')) {
    caps.push('tools')
  }
  if (params.includes('reasoning') || params.includes('include_reasoning')) {
    caps.push('reasoning')
  }

  const inputModalities = item.architecture?.input_modalities
  const hasImageModality = Array.isArray(inputModalities)
    ? inputModalities.includes('image')
    : typeof item.architecture?.modality === 'string' &&
      item.architecture.modality.toLowerCase().includes('image')

  if (hasImageModality) {
    caps.push('vision')
  }

  const baseCtx = typeof item.context_length === 'number' && item.context_length > 0
    ? item.context_length
    : 32_768
  const topCtx = item.top_provider?.context_length
  const context =
    typeof topCtx === 'number' && topCtx > 0 ? Math.min(baseCtx, topCtx) : baseCtx

  const maxOut = item.top_provider?.max_completion_tokens
  const tags: string[] = []
  if (item.pricing?.prompt !== undefined) {
    const promptPrice = Number(item.pricing.prompt)
    // Prompt price <= $1 / 1M tokens (0.000001 per token) -> 'cheap' tag
    if (Number.isFinite(promptPrice) && promptPrice >= 0 && promptPrice <= 0.000001) {
      tags.push('cheap')
    }
  }

  return {
    id: `openrouter:${item.id}`,
    provider: 'openrouter',
    model: item.id,
    context,
    ...(typeof maxOut === 'number' && maxOut > 0 ? { maxOutput: maxOut } : {}),
    caps,
    ...(tags.length > 0 ? { tags } : {}),
    local: false,
  }
}

export function createOpenRouterProvider(
  cfg: OpenRouterConfig,
  opts: { apiKey?: string; ctx?: Context },
): ProviderDefinition {
  const baseUrl = cfg.baseUrl.replace(/\/+$/, '')

  const customHeaders: Record<string, string> = {}
  if (cfg.referer) {
    customHeaders['HTTP-Referer'] = cfg.referer
  }
  if (cfg.appTitle) {
    customHeaders['X-Title'] = cfg.appTitle
  }

  const mergedExtraBody: Record<string, unknown> = {
    ...(cfg.extraBody ?? {}),
    ...(cfg.provider && Object.keys(cfg.provider).length > 0 ? { provider: cfg.provider } : {}),
    ...(cfg.reasoning && Object.keys(cfg.reasoning).length > 0
      ? { reasoning: cfg.reasoning }
      : {}),
  }

  return {
    id: 'openrouter',

    isLocalModel(): boolean {
      return false
    },

    async listModels(): Promise<ModelInfo[]> {
      if (!cfg.discover) return []
      // Skip remote discovery when an API key env is configured but unset so offline users
      // and tests don't pollute the catalog with unauthenticated cloud models.
      if (cfg.apiKeyEnv && !opts.apiKey) return []
      const headers: Record<string, string> = { ...customHeaders }
      if (opts.apiKey) {
        headers.Authorization = `Bearer ${opts.apiKey}`
      }

      const res = await fetch(`${baseUrl}/models`, {
        headers,
        signal: AbortSignal.timeout(5000),
      })
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`)
      }
      const payload = (await res.json()) as { data?: OpenRouterApiModel[] }
      const raw = payload.data ?? []

      return raw
        .filter((item) => typeof item.id === 'string' && shouldIncludeOpenRouterModel(item.id, cfg))
        .map(mapOpenRouterModel)
    },

    chat(req) {
      return streamOpenAiChat(req, {
        ctx: opts.ctx,
        providerId: 'openrouter',
        baseUrl,
        apiKey: opts.apiKey,
        headers: customHeaders,
        temperature: cfg.temperature,
        extraBody: Object.keys(mergedExtraBody).length > 0 ? mergedExtraBody : undefined,
        stream: cfg.stream ?? true,
      })
    },
  }
}

export const openrouterPlugin = {
  name: 'openrouter',
  inject: ['config', 'llm', 'secrets'] as const,
  apply(ctx: Context) {
    const cfg = ctx.config.load('openrouter', DEFAULT_OPENROUTER_CONFIG)
    const apiKey = cfg.apiKeyEnv ? process.env[cfg.apiKeyEnv] : undefined
    if (apiKey && cfg.apiKeyEnv) {
      ctx.secrets.register(cfg.apiKeyEnv, apiKey)
    }

    ctx.llm.registerProvider(createOpenRouterProvider(cfg, { apiKey, ctx }))
  },
}

export default openrouterPlugin
