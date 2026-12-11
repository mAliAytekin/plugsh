import type { Context } from 'cordis'
import type { ModelInfo, RouteRequest, RouteResult, RouterFn } from '../../core/llm.ts'

export interface RouterConfig {
  models: ModelInfo[]
  stickToPrevious: boolean
  fallback: boolean
  outputReserve: number
}

export const DEFAULT_ROUTER_CONFIG: RouterConfig = {
  models: [],
  stickToPrevious: true,
  fallback: true,
  outputReserve: 8000,
}

function modelMatchesRequire(model: ModelInfo, req: string): boolean {
  if (req === 'local') {
    return model.local === true
  }
  return Boolean(model.tags?.includes(req))
}

function preferenceScore(model: ModelInfo, prefer?: string[]): number {
  if (!prefer || prefer.length === 0) return 0
  let score = 0
  for (const pref of prefer) {
    if ((model.caps as string[]).includes(pref) || model.tags?.includes(pref)) {
      score += 1
    }
  }
  return score
}

/**
 * Strips any manual `local` flag or `'local'` tag from router.json entries (D-55).
 * Only providers may assert whether a model is local.
 */
export function sanitizeRouterModels(
  models: ModelInfo[],
  onWarn: (msg: string) => void,
): ModelInfo[] {
  return models.map((raw) => {
    let warned = false
    const copy: ModelInfo = {
      id: raw.id,
      provider: raw.provider,
      model: raw.model,
      context: raw.context,
      ...(raw.maxOutput !== undefined ? { maxOutput: raw.maxOutput } : {}),
      caps: Array.isArray(raw.caps) ? [...raw.caps] : [],
      ...(Array.isArray(raw.tags) ? { tags: [...raw.tags] } : {}),
    }

    if ('local' in raw && raw.local !== undefined) {
      warned = true
    }
    if (copy.tags?.includes('local')) {
      copy.tags = copy.tags.filter((t) => t !== 'local')
      warned = true
    }
    if (warned) {
      onWarn(
        `router.json içindeki '${raw.id}' modelinde 'local' yok sayıldı; yerel bilgisi yalnızca sağlayıcıdan gelir.`,
      )
    }
    return copy
  })
}

export function createCapabilityRouter(
  cfg: RouterConfig,
  opts: { onWarn?: (msg: string) => void } = {},
): RouterFn {
  return (req: RouteRequest, catalog: ModelInfo[]): RouteResult => {
    if (catalog.length === 0) {
      return { ok: false, reason: 'empty' }
    }

    const excludeSet = new Set(req.exclude ?? [])
    const isFallback = excludeSet.size > 0
    if (isFallback && !cfg.fallback) {
      return { ok: false, reason: 'empty' }
    }

    const active = catalog.filter((m) => !excludeSet.has(m.id))
    if (active.length === 0) {
      return { ok: false, reason: 'empty' }
    }

    // 1. Mandatory tags / reserved `local` check (D-46, D-55)
    const requireList = req.require ?? []
    const byRequire = active.filter((m) =>
      requireList.every((r) => modelMatchesRequire(m, r)),
    )
    if (byRequire.length === 0) {
      return { ok: false, reason: 'require', missing: requireList }
    }

    // 2. Required capabilities (`needs`)
    const byCaps = byRequire.filter((m) =>
      req.needs.every((cap) => m.caps.includes(cap)),
    )
    if (byCaps.length === 0) {
      const missing = req.needs.filter(
        (cap) => !byRequire.some((m) => m.caps.includes(cap)),
      )
      return {
        ok: false,
        reason: 'caps',
        missing: missing.length > 0 ? missing : req.needs,
      }
    }

    // 3. Context window check
    const byContext = byCaps.filter((m) => {
      const reserve = m.maxOutput ?? cfg.outputReserve
      return m.context >= req.estimatedTokens + reserve
    })
    if (byContext.length === 0) {
      const largestWindow = Math.max(...byCaps.map((m) => m.context))
      return { ok: false, reason: 'context', largestWindow }
    }

    // 4. Pinned model (if eligible)
    if (req.pin) {
      const pinnedEligible = byContext.find((m) => m.id === req.pin)
      if (pinnedEligible) {
        return { ok: true, model: pinnedEligible, fallback: isFallback }
      }
      if (!excludeSet.has(req.pin) && catalog.some((m) => m.id === req.pin)) {
        opts.onWarn?.(
          `Sabitlenen model '${req.pin}' bu isteğin gereksinimlerini karşılamıyor; uygun başka bir model seçiliyor.`,
        )
      }
    }

    // 5. Stick to previous turn's model to preserve prompt caching (llm.md §4)
    if (cfg.stickToPrevious && req.previous && !isFallback) {
      const prevEligible = byContext.find((m) => m.id === req.previous)
      if (prevEligible) {
        return { ok: true, model: prevEligible, fallback: false }
      }
    }

    // 6. Score by `prefer` (capabilities + tags); ties keep catalog priority order
    if (req.prefer && req.prefer.length > 0) {
      const ranked = byContext
        .map((model, index) => ({
          model,
          index,
          score: preferenceScore(model, req.prefer),
        }))
        .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.index - b.index))
      return { ok: true, model: ranked[0]!.model, fallback: isFallback }
    }

    return { ok: true, model: byContext[0]!, fallback: isFallback }
  }
}

export const routerPlugin = {
  name: 'router',
  inject: ['config', 'llm', 'ui'] as const,
  apply(ctx: Context) {
    const cfg = ctx.config.load('router', DEFAULT_ROUTER_CONFIG)
    const sanitized = sanitizeRouterModels(cfg.models ?? [], (msg) => ctx.ui.warn(msg))

    ctx.llm.setManualModels(sanitized)
    ctx.llm.setRouter(
      createCapabilityRouter(
        { ...cfg, models: sanitized },
        { onWarn: (msg) => ctx.ui.warn(msg) },
      ),
    )
  },
}

export default routerPlugin
