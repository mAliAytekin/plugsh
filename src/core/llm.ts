import { estimateMessageTokens } from './token-estimate.ts'
import { Context, Service } from 'cordis'
import type { Disposable } from 'cordis'
import { t } from './i18n.ts'
import type { Cap, ChatMessage, JSONSchema, ToolCall, Usage } from './types.ts'

export interface ToolSpec {
  name: string
  description: string
  parameters: JSONSchema
}

export interface ModelInfo {
  id: string
  provider: string
  model: string
  context: number
  maxOutput?: number
  caps: Cap[]
  tags?: string[]
  local?: boolean
}

export interface ProviderRequest {
  model: ModelInfo
  messages: ChatMessage[]
  tools?: ToolSpec[]
  signal: AbortSignal
}

export type StreamEvent =
  | { type: 'text'; delta: string }
  | { type: 'reasoning'; delta: string }
  | { type: 'tool_call'; call: ToolCall }
  | { type: 'usage'; usage: Usage }
  | { type: 'done'; finishReason: string }

export interface ProviderDefinition {
  id: string
  chat(req: ProviderRequest): AsyncIterable<StreamEvent>
  listModels?(): Promise<ModelInfo[]>
  /** Provider-authoritative check for whether a model runs locally (D-55, D-61). */
  isLocalModel?(modelName: string): boolean
}

export type ProviderErrorKind =
  | 'auth'
  | 'rate_limit'
  | 'server'
  | 'network'
  | 'timeout'
  | 'context_length'
  | 'bad_request'
  | 'unsupported'
  | 'aborted'

export class ProviderError extends Error {
  readonly kind: ProviderErrorKind
  readonly status?: number
  readonly retryable: boolean
  readonly retryAfterMs?: number
  override readonly cause?: unknown

  constructor(
    kind: ProviderErrorKind,
    message: string,
    opts?: { status?: number; retryAfterMs?: number; cause?: unknown; retryable?: boolean },
  ) {
    super(message)
    this.name = 'ProviderError'
    this.kind = kind
    this.status = opts?.status
    this.retryAfterMs = opts?.retryAfterMs
    this.cause = opts?.cause
    this.retryable =
      opts?.retryable ??
      (kind === 'rate_limit' ||
        kind === 'server' ||
        kind === 'network' ||
        kind === 'timeout')
  }
}

/**
 * Thrown when a stream fails AFTER at least one event has already been emitted.
 * Callers must NOT retry or fallback; partial text is preserved and tool calls dropped (D-28).
 */
export class MidStreamError extends Error {
  readonly partialText: string
  readonly providerError: ProviderError

  constructor(partialText: string, providerError: ProviderError) {
    super(providerError.message)
    this.name = 'MidStreamError'
    this.partialText = partialText
    this.providerError = providerError
  }
}

export interface RouteRequest {
  needs: Cap[]
  prefer?: string[]
  require?: string[]
  estimatedTokens: number
  pin?: string
  exclude?: string[]
  agent: string
  previous?: string
}

export type RouteResult =
  | { ok: true; model: ModelInfo; fallback: boolean }
  | { ok: false; reason: 'context'; largestWindow: number }
  | { ok: false; reason: 'caps'; missing: Cap[] }
  | { ok: false; reason: 'require'; missing: string[] }
  | { ok: false; reason: 'empty' }

export type RouterFn = (req: RouteRequest, catalog: ModelInfo[]) => RouteResult

export interface ChatRequest {
  messages: ChatMessage[]
  tools?: ToolSpec[]
  signal?: AbortSignal
  agent: string
  needs?: Cap[]
  prefer?: string[]
  require?: string[]
  model?: string
  onText?(delta: string): void
  onReasoning?(delta: string): void
}

export interface ChatResult {
  message: ChatMessage
  usage?: Usage
  finishReason: string
  model: string
}

export interface LlmConfig {
  retries: number
  timeoutMs: number
}

export const DEFAULT_LLM_CONFIG: LlmConfig = {
  retries: 2,
  timeoutMs: 120_000,
}

const DEFAULT_OUTPUT_RESERVE = 8000

function sleep(ms: number, abortedMessage: string, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new ProviderError('aborted', abortedMessage))
      return
    }
    const timer = setTimeout(() => {
      cleanup()
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      cleanup()
      reject(new ProviderError('aborted', abortedMessage))
    }
    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort)
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function modelMatchesRequire(model: ModelInfo, req: string): boolean {
  if (req === 'local') {
    return model.local === true
  }
  return Boolean(model.tags?.includes(req))
}

export class LLMService extends Service {
  static inject = ['config', 'secrets']

  private readonly ownCtx: Context
  private readonly providers = new Map<string, ProviderDefinition>()
  private readonly modelSources = new Map<string, ModelInfo[]>()
  private readonly manualModels: ModelInfo[] = []
  private readonly pendingDiscoveries = new Set<Promise<void>>()
  private routerFn?: RouterFn
  private _pinned?: string
  private discoveryTimeoutMs = 3000
  private readonly cfg: LlmConfig

  constructor(ctx: Context) {
    super(ctx, 'llm')
    this.ownCtx = ctx
    this.cfg = ctx.config.load('llm', DEFAULT_LLM_CONFIG)
  }

  setDiscoveryTimeout(ms: number): void {
    this.discoveryTimeoutMs = ms
  }

  get pinned(): string | undefined {
    return this._pinned
  }

  pin(id?: string): void {
    const next = id || undefined
    if (next === this._pinned) return
    this._pinned = next
    this.ownCtx.emit('llm:pin-changed', next)
  }

  setManualModels(models: ModelInfo[]): Disposable {
    return this.ctx.effect(() => {
      this.manualModels.length = 0
      for (const m of models) {
        this.manualModels.push(m)
      }
      return () => {
        this.manualModels.length = 0
      }
    }, 'llm.setManualModels')
  }

  registerProvider(provider: ProviderDefinition): Disposable {
    if (this.providers.has(provider.id)) {
      throw new Error(t(this.ctx, 'llm.provider_duplicate', { id: provider.id }))
    }
    return this.ctx.effect(() => {
      this.providers.set(provider.id, provider)
      let discoveryDispose: Disposable | undefined
      let disposed = false

      if (provider.listModels) {
        const discoveryPromise = Promise.resolve()
          .then(() => provider.listModels!())
          .then((list) => {
            if (disposed || list.length === 0) return
            this.modelSources.set(`discover:${provider.id}`, list)
          })
          .catch((err) => {
            const msg = err instanceof Error ? err.message : String(err)
            this.ownCtx.logger('llm').warn(t(this.ownCtx, 'llm.discovery_failed', { id: provider.id, error: msg }))
          })
          .finally(() => {
            this.pendingDiscoveries.delete(discoveryPromise)
          })
        this.pendingDiscoveries.add(discoveryPromise)
        discoveryDispose = () => {
          disposed = true
          this.modelSources.delete(`discover:${provider.id}`)
        }
      }

      return () => {
        discoveryDispose?.()
        if (this.providers.get(provider.id) === provider) {
          this.providers.delete(provider.id)
        }
      }
    }, `llm.registerProvider(${provider.id})`)
  }

  getProvider(id: string): ProviderDefinition | undefined {
    return this.providers.get(id)
  }

  setRouter(router: RouterFn): Disposable {
    return this.ctx.effect(() => {
      this.routerFn = router
      return () => {
        if (this.routerFn === router) {
          this.routerFn = undefined
        }
      }
    }, 'llm.setRouter')
  }

  addModels(list: ModelInfo[], source: string): Disposable {
    return this.ctx.effect(() => {
      this.modelSources.set(source, list)
      return () => {
        if (this.modelSources.get(source) === list) {
          this.modelSources.delete(source)
        }
      }
    }, `llm.addModels(${source})`)
  }

  /**
   * Returns active models whose provider is currently loaded.
   * Manual models come first (preserving priority order), followed by discovered models.
   * Duplicate ids are resolved in favor of manual models.
   */
  models(): ModelInfo[] {
    const seen = new Set<string>()
    const result: ModelInfo[] = []

    const pushIfValid = (m: ModelInfo, fromManual: boolean) => {
      const provider = this.providers.get(m.provider)
      if (!provider) return
      if (seen.has(m.id)) return
      seen.add(m.id)
      // Manual entries inherit provider-authoritative `local` status (D-55)
      if (fromManual) {
        const isLocal = provider.isLocalModel ? provider.isLocalModel(m.model) : false
        result.push({ ...m, local: isLocal })
      } else {
        result.push(m)
      }
    }

    for (const m of this.manualModels) {
      pushIfValid(m, true)
    }
    for (const list of this.modelSources.values()) {
      for (const m of list) {
        pushIfValid(m, false)
      }
    }
    return result
  }

  private async waitForDiscoveryIfNeeded(req: RouteRequest): Promise<void> {
    if (this.pendingDiscoveries.size === 0) return
    // If an eligible model is already present, do not block
    const current = this.evaluateRoute(req, this.models())
    if (current.ok) return

    const pending = Array.from(this.pendingDiscoveries)
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        Promise.allSettled(pending),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, this.discoveryTimeoutMs)
          timer.unref?.()
        }),
      ])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  private evaluateRoute(req: RouteRequest, catalog: ModelInfo[]): RouteResult {
    if (this.routerFn) {
      return this.routerFn(req, catalog)
    }
    return this.defaultRoute(req, catalog)
  }

  /**
   * Default core router used when no router plugin is installed (Faz 1a):
   * respects pin, needs, require, exclude, and context window, then picks the first match.
   */
  private defaultRoute(req: RouteRequest, catalog: ModelInfo[]): RouteResult {
    if (catalog.length === 0) {
      return { ok: false, reason: 'empty' }
    }

    const excludeSet = new Set(req.exclude ?? [])
    const active = catalog.filter((m) => !excludeSet.has(m.id))
    if (active.length === 0) {
      return { ok: false, reason: 'empty' }
    }

    const pinId = req.pin ?? this._pinned
    if (pinId) {
      const pinned = active.find((m) => m.id === pinId)
      if (pinned) {
        const hasNeeds = req.needs.every((cap) => pinned.caps.includes(cap))
        const hasReq = (req.require ?? []).every((r) => modelMatchesRequire(pinned, r))
        const reserve = pinned.maxOutput ?? DEFAULT_OUTPUT_RESERVE
        const fits = pinned.context >= req.estimatedTokens + reserve
        if (hasNeeds && hasReq && fits) {
          return { ok: true, model: pinned, fallback: excludeSet.size > 0 }
        }
      }
    }

    // Filter by require first
    const requireList = req.require ?? []
    const byRequire = active.filter((m) =>
      requireList.every((r) => modelMatchesRequire(m, r)),
    )
    if (byRequire.length === 0) {
      return { ok: false, reason: 'require', missing: requireList }
    }

    // Filter by required capabilities
    const byCaps = byRequire.filter((m) =>
      req.needs.every((cap) => m.caps.includes(cap)),
    )
    if (byCaps.length === 0) {
      const missing = req.needs.filter(
        (cap) => !byRequire.some((m) => m.caps.includes(cap)),
      )
      return { ok: false, reason: 'caps', missing: missing.length > 0 ? missing : req.needs }
    }

    // Filter by context window
    const byContext = byCaps.filter((m) => {
      const reserve = m.maxOutput ?? DEFAULT_OUTPUT_RESERVE
      return m.context >= req.estimatedTokens + reserve
    })
    if (byContext.length === 0) {
      const largestWindow = Math.max(...byCaps.map((m) => m.context))
      return { ok: false, reason: 'context', largestWindow }
    }

    return { ok: true, model: byContext[0]!, fallback: excludeSet.size > 0 }
  }

  async route(req: RouteRequest): Promise<RouteResult> {
    await this.waitForDiscoveryIfNeeded(req)
    return this.evaluateRoute(req, this.models())
  }

  async chat(req: ChatRequest): Promise<ChatResult> {
    const needs = new Set<Cap>(req.needs ?? [])
    if (req.tools && req.tools.length > 0) {
      needs.add('tools')
    }

    let model: ModelInfo
    if (req.model) {
      const explicit = this.models().find((m) => m.id === req.model)
      if (!explicit) {
        throw new ProviderError('bad_request', t(this.ownCtx, 'llm.model_not_found', { model: req.model }))
      }
      model = explicit
    } else {
      const routed = await this.route({
        needs: Array.from(needs),
        prefer: req.prefer,
        require: req.require,
        estimatedTokens: estimateMessageTokens(req.messages, '', req.tools),
        pin: this._pinned,
        agent: req.agent,
      })
      if (!routed.ok) {
        throw new ProviderError(routed.reason === 'context' ? 'context_length' : 'unsupported', t(this.ownCtx, 'llm.no_route', { reason: routed.reason }))
      }
      model = routed.model
    }

    const hasCapabilities = [...needs].every((cap) => model.caps.includes(cap))
    const hasRequirements = (req.require ?? []).every((tag) => modelMatchesRequire(model, tag))
    if (!hasCapabilities || !hasRequirements) {
      throw new ProviderError('unsupported', t(this.ownCtx, 'llm.model_unfit', { model: model.id }))
    }
    const provider = this.providers.get(model.provider)
    if (!provider) {
      throw new ProviderError('unsupported', t(this.ownCtx, 'llm.provider_missing', { provider: model.provider }))
    }

    const maxAttempts = Math.max(0, this.cfg.retries) + 1
    let attempt = 0

    while (true) {
      attempt += 1
      let receivedAnyEvent = false
      let text = ''
      let reasoning = ''
      let sawReasoning = false
      const toolCalls: ToolCall[] = []
      let usage: Usage | undefined
      let finishReason = 'stop'

      const timeoutCtrl = new AbortController()
      let timedOut = false
      const timer =
        this.cfg.timeoutMs > 0
          ? setTimeout(() => {
              timedOut = true
              timeoutCtrl.abort()
            }, this.cfg.timeoutMs)
          : undefined

      const onCallerAbort = () => timeoutCtrl.abort()
      if (req.signal) {
        if (req.signal.aborted) {
          if (timer) clearTimeout(timer)
          throw new ProviderError('aborted', t(this.ownCtx, 'llm.aborted'))
        }
        req.signal.addEventListener('abort', onCallerAbort, { once: true })
      }

      try {
        for await (const ev of provider.chat({
          model,
          messages: req.messages.map((msg) => this.ownCtx.secrets.maskMessage(msg)),
          tools: req.tools,
          signal: timeoutCtrl.signal,
        })) {
          receivedAnyEvent = true
          if (ev.type === 'text') {
            text += ev.delta
            req.onText?.(ev.delta)
          } else if (ev.type === 'reasoning') {
            sawReasoning = true
            reasoning += ev.delta
            if (ev.delta.length > 0) req.onReasoning?.(ev.delta)
          } else if (ev.type === 'tool_call') {
            toolCalls.push(ev.call)
          } else if (ev.type === 'usage') {
            usage = ev.usage
          } else if (ev.type === 'done') {
            finishReason = ev.finishReason
          }
        }

        if (usage) {
          try {
            this.ownCtx.emit('llm:usage', usage, req.agent)
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err)
            this.ownCtx.logger('llm').warn(t(this.ownCtx, 'core.listener_error', { event: 'llm:usage', error: msg }))
          }
        }

        const message: ChatMessage = {
          role: 'assistant',
          content: text.length > 0 ? text : toolCalls.length > 0 ? null : '',
          ...(sawReasoning ? { reasoning_content: reasoning } : {}),
          ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
        }

        return {
          message,
          usage,
          finishReason,
          model: model.id,
        }
      } catch (rawErr) {
        let pErr: ProviderError
        if (req.signal?.aborted) {
          pErr = new ProviderError('aborted', t(this.ownCtx, 'llm.aborted'), { cause: rawErr })
        } else if (timedOut) {
          pErr = new ProviderError('timeout', t(this.ownCtx, 'llm.timeout', { ms: this.cfg.timeoutMs }), {
            cause: rawErr,
          })
        } else if (rawErr instanceof ProviderError) {
          pErr = rawErr
        } else {
          const msg = rawErr instanceof Error ? rawErr.message : String(rawErr)
          pErr = new ProviderError('network', msg, { cause: rawErr })
        }

        if (pErr.kind === 'aborted') {
          if (receivedAnyEvent && text.length > 0) {
            throw new MidStreamError(text, pErr)
          }
          throw pErr
        }

        // Mid-stream failure: never retry (D-28)
        if (receivedAnyEvent) {
          throw new MidStreamError(text, pErr)
        }

        if (pErr.retryable && attempt < maxAttempts) {
          const backoffMs = pErr.retryAfterMs ?? Math.min(4000, 300 * 2 ** (attempt - 1))
          await sleep(backoffMs, t(this.ownCtx, 'llm.aborted'), req.signal)
          continue
        }

        throw pErr
      } finally {
        if (timer) clearTimeout(timer)
        req.signal?.removeEventListener('abort', onCallerAbort)
      }
    }
  }
}

declare module 'cordis' {
  interface Context {
    llm: LLMService
  }
}
