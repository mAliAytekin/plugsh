import { Context, Service } from 'cordis'
import type { Component, Fiber } from 'cordis'
import { t } from './i18n.ts'

// Cordis declares FiberState as an ambient const enum in its .d.ts, which cannot be
// accessed as a runtime value under isolatedModules/verbatimModuleSyntax.
const FIBER_STATE = {
  ACTIVE: 2,
  FAILED: 3,
  DISPOSED: 4,
} as const

export interface PluginCatalogEntry {
  name: string
  component: Component
  required?: boolean
  source?: 'builtin' | 'ext'
}

export interface PluginStatus {
  name: string
  state: 'active' | 'failed' | 'disabled'
  required: boolean
  source: 'builtin' | 'ext'
  error?: string
}

interface PluginRecord {
  entry: PluginCatalogEntry
  state: 'active' | 'failed' | 'disabled'
  fiber?: Fiber
  error?: string
}

function formatError(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export class PluginManager extends Service {
  private readonly records = new Map<string, PluginRecord>()
  private readonly fiberToName = new WeakMap<Fiber, string>()

  constructor(ctx: Context) {
    super(ctx, 'plugins')

    // Track fiber lifecycle via Cordis's public internal/status event rather than private fields.
    const root = this.ctx[Context.root]
    this.ctx.effect(() => {
      return root.on('internal/status', (fiber) => {
        const name = this.fiberToName.get(fiber)
        if (!name) return
        const rec = this.records.get(name)
        if (!rec || rec.fiber !== fiber) return

        if (fiber.state === FIBER_STATE.ACTIVE) {
          rec.state = 'active'
          rec.error = undefined
        } else if (fiber.state === FIBER_STATE.FAILED) {
          rec.state = 'failed'
        } else if (fiber.state === FIBER_STATE.DISPOSED) {
          rec.state = 'disabled'
          rec.fiber = undefined
        }
      })
    }, 'plugins.status-tracker')
  }

  register(entry: PluginCatalogEntry): void {
    const existing = this.records.get(entry.name)
    if (existing) {
      existing.entry = entry
      return
    }
    this.records.set(entry.name, {
      entry,
      state: 'disabled',
    })
  }

  has(name: string): boolean {
    return this.records.has(name)
  }

  list(): PluginStatus[] {
    const out: PluginStatus[] = []
    for (const rec of this.records.values()) {
      out.push({
        name: rec.entry.name,
        state: rec.state,
        required: Boolean(rec.entry.required),
        source: rec.entry.source ?? 'builtin',
        error: rec.error,
      })
    }
    return out
  }

  async enable(name: string): Promise<void> {
    const rec = this.records.get(name)
    if (!rec) {
      throw new Error(t(this.ctx, 'core.plugin.unknown', { name }))
    }
    if (rec.state === 'active' && rec.fiber) {
      return
    }
    if (rec.fiber) {
      try {
        await rec.fiber.dispose()
      } catch {
        // Ignore cleanup failure from a previously failed fiber
      }
      rec.fiber = undefined
    }

    // Always attach plugins to the root context so their lifetime is independent
    // of whichever plugin invoked enable().
    const root = this.ctx[Context.root]
    const fiber = root.use(rec.entry.component)
    rec.fiber = fiber
    this.fiberToName.set(fiber, name)

    try {
      await fiber
      if (fiber.state === FIBER_STATE.ACTIVE) {
        rec.state = 'active'
        rec.error = undefined
      }
    } catch (err) {
      rec.state = 'failed'
      rec.error = formatError(err)
      throw err
    }
  }

  async disable(name: string): Promise<void> {
    const rec = this.records.get(name)
    if (!rec) {
      throw new Error(t(this.ctx, 'core.plugin.unknown', { name }))
    }
    if (rec.entry.required) {
      throw new Error(t(this.ctx, 'core.plugin.required', { name }))
    }
    if (!rec.fiber) {
      rec.state = 'disabled'
      rec.error = undefined
      return
    }
    const fiber = rec.fiber
    await fiber.dispose()
    rec.fiber = undefined
    rec.state = 'disabled'
    rec.error = undefined
  }
}

declare module 'cordis' {
  interface Context {
    plugins: PluginManager
  }
}
