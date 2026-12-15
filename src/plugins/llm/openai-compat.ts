import type { Context } from 'cordis'
import type { ProviderDefinition } from '../../core/llm.ts'
import { fetchOpenAiModels, streamOpenAiChat } from './lib/openai-wire.ts'

export interface OpenAiCompatEndpointConfig {
  baseUrl: string
  apiKeyEnv?: string
  headers?: Record<string, string>
  discover?: boolean
  stream?: boolean
  temperature?: number
  extraBody?: Record<string, unknown>
  localModels?: string[]
}

export interface OpenAiCompatConfig {
  endpoints: Record<string, OpenAiCompatEndpointConfig>
}

export const DEFAULT_OPENAI_COMPAT_CONFIG: OpenAiCompatConfig = {
  endpoints: {},
}

export function createOpenAiCompatProvider(
  name: string,
  cfg: OpenAiCompatEndpointConfig,
  opts: { apiKey?: string; globalLocalModels: string[]; ctx?: Context },
): ProviderDefinition {
  const providerId = `openai-compat:${name}`
  const localSet = new Set(opts.globalLocalModels)

  return {
    id: providerId,

    isLocalModel(modelName: string): boolean {
      return localSet.has(modelName)
    },

    async listModels() {
      if (cfg.discover === false) return []
      return await fetchOpenAiModels({
        providerId,
        baseUrl: cfg.baseUrl,
        apiKey: opts.apiKey,
        headers: cfg.headers,
        localModels: opts.globalLocalModels,
        defaultContext: 128_000,
      })
    },

    chat(req) {
      return streamOpenAiChat(req, {
        ctx: opts.ctx,
        providerId,
        baseUrl: cfg.baseUrl,
        apiKey: opts.apiKey,
        headers: cfg.headers,
        temperature: cfg.temperature,
        extraBody: cfg.extraBody,
        stream: cfg.stream ?? true,
      })
    },
  }
}

export const openaiCompatPlugin = {
  name: 'openai-compat',
  inject: ['config', 'llm', 'secrets'] as const,
  apply(ctx: Context) {
    const cfg = ctx.config.load('openai-compat', DEFAULT_OPENAI_COMPAT_CONFIG)
    // D-55: localModels is strictly read from global scope only
    const globalCfg = ctx.config.load('openai-compat', DEFAULT_OPENAI_COMPAT_CONFIG, {
      scope: 'global',
    })

    for (const [name, ep] of Object.entries(cfg.endpoints ?? {})) {
      if (!ep?.baseUrl) continue
      const globalEp = globalCfg.endpoints?.[name]
      const globalLocalModels = Array.isArray(globalEp?.localModels) ? globalEp.localModels : []

      const apiKey = ep.apiKeyEnv ? process.env[ep.apiKeyEnv] : undefined
      if (apiKey && ep.apiKeyEnv) {
        ctx.secrets.register(ep.apiKeyEnv, apiKey)
      }

      ctx.llm.registerProvider(
        createOpenAiCompatProvider(name, ep, {
          apiKey,
          globalLocalModels,
          ctx,
        }),
      )
    }
  },
}

export default openaiCompatPlugin
