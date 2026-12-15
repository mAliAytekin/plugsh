import type { Context } from 'cordis'
import type { ProviderDefinition } from '../../core/llm.ts'
import { fetchOpenAiModels, streamOpenAiChat } from './lib/openai-wire.ts'

export interface BifrostConfig {
  baseUrl: string
  apiKeyEnv: string
  headers: Record<string, string>
  discover: boolean
  stream?: boolean
  temperature?: number
  extraBody?: Record<string, unknown>
  localModels?: string[]
}

export const DEFAULT_BIFROST_CONFIG: BifrostConfig = {
  baseUrl: 'http://localhost:8080/v1',
  apiKeyEnv: 'BIFROST_API_KEY',
  headers: {},
  discover: true,
  stream: true,
}

export function createBifrostProvider(
  cfg: BifrostConfig,
  opts: { apiKey?: string; globalLocalModels: string[]; ctx?: Context },
): ProviderDefinition {
  const localSet = new Set(opts.globalLocalModels)

  return {
    id: 'bifrost',

    isLocalModel(modelName: string): boolean {
      return localSet.has(modelName)
    },

    async listModels() {
      if (!cfg.discover) return []
      return await fetchOpenAiModels({
        providerId: 'bifrost',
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
        providerId: 'bifrost',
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

export const bifrostPlugin = {
  name: 'bifrost',
  inject: ['config', 'llm', 'secrets'] as const,
  apply(ctx: Context) {
    const cfg = ctx.config.load('bifrost', DEFAULT_BIFROST_CONFIG)
    // D-55: localModels is strictly read from global scope only
    const globalCfg = ctx.config.load('bifrost', DEFAULT_BIFROST_CONFIG, { scope: 'global' })
    const globalLocalModels = Array.isArray(globalCfg.localModels) ? globalCfg.localModels : []

    const apiKey = cfg.apiKeyEnv ? process.env[cfg.apiKeyEnv] : undefined
    if (apiKey && cfg.apiKeyEnv) {
      // D-52: register secret so tool outputs, logs, and tmp never leak API keys
      ctx.secrets.register(cfg.apiKeyEnv, apiKey)
    }

    ctx.llm.registerProvider(
      createBifrostProvider(cfg, {
        apiKey,
        globalLocalModels,
        ctx,
      }),
    )
  },
}

export default bifrostPlugin
