import { Context, Service } from 'cordis'
import type { Disposable } from 'cordis'
import { lt, t } from '../core/i18n.ts'
import type { WatchReport } from '../core/types.ts'

export interface WatchConfig {
  disabled: string[]
}

export const DEFAULT_WATCH_CONFIG: WatchConfig = {
  disabled: [],
}

export interface WatcherDefinition {
  id: string
  description: string
  intervalMs: number
  run(t: { signal: AbortSignal; lastRunAt?: number }): Promise<WatchReport | void>
}

export interface WatcherStatus {
  id: string
  description: string
  state: 'running' | 'paused' | 'off' | 'error'
  intervalMs: number
  currentIntervalMs: number
  lastRunAt?: number
  lastError?: string
  pausedUntil?: number
  report?: WatchReport
}

interface WatcherRecord {
  def: WatcherDefinition
  state: 'running' | 'paused' | 'off' | 'error'
  currentIntervalMs: number
  inFlight: boolean
  lastRunAt?: number
  lastError?: string
  pausedUntil?: number
  report?: WatchReport
  timer?: ReturnType<typeof setTimeout>
  resumeTimer?: ReturnType<typeof setTimeout>
  abortController?: AbortController
  disposed: boolean
}

const MIN_INTERVAL_MS = 10_000
const MAX_BACKOFF_MS = 10 * 60 * 1000

export function parseDurationMs(text: string): number | undefined {
  const m = text.trim().match(/^(\d+)\s*(s|sn|m|dk|h|sa)?$/i)
  if (!m) return undefined
  const num = Number(m[1])
  if (!Number.isFinite(num) || num <= 0) return undefined
  const unit = (m[2] ?? 'm').toLowerCase()
  if (unit === 's' || unit === 'sn') return num * 1000
  if (unit === 'h' || unit === 'sa') return num * 60 * 60 * 1000
  return num * 60 * 1000
}

/**
 * Shared scheduler for background watcher plugins (D-44).
 * Independent of primary agent modes (`plan` / `build`); enforces no-overlap,
 * staggered start, exponential error backoff, and automatic cleanup on plugin dispose.
 */
export class WatchService extends Service {
  static inject = ['config', 'commands', 'ui']

  private readonly ownCtx: Context
  private readonly cfg: WatchConfig
  private readonly watchers = new Map<string, WatcherRecord>()
  private readonly disabledSet: Set<string>

  constructor(ctx: Context) {
    super(ctx, 'watch')
    this.ownCtx = ctx
    this.cfg = ctx.config.load('watch', DEFAULT_WATCH_CONFIG)
    this.disabledSet = new Set(this.cfg.disabled ?? [])

    this.registerWatchCommand()
    ctx.ui.registerCompleter((line) => {
      const sub = line.match(/^\/watch\s+([^\s]*)$/)
      if (sub) {
        const prefix = sub[1] ?? ''
        return {
          items: ['pause', 'off', 'on'].filter((s) => s.startsWith(prefix)),
          replace: prefix,
        }
      }
      const arg = line.match(/^\/watch\s+(?:pause|off|on)\s+([^\s]*)$/)
      if (arg) {
        const prefix = arg[1] ?? ''
        return {
          items: this.list()
            .map((w) => w.id)
            .filter((id) => id.startsWith(prefix)),
          replace: prefix,
        }
      }
      return undefined
    })
  }

  private scheduleNext(rec: WatcherRecord, delayMs: number): void {
    if (rec.disposed || rec.state === 'off' || rec.state === 'paused') return
    if (rec.timer) clearTimeout(rec.timer)
    rec.timer = setTimeout(() => {
      rec.timer = undefined
      void this.trigger(rec.def.id)
    }, delayMs)
    rec.timer.unref?.()
  }

  /**
   * Executes one tick for watcher `id` (also callable directly in deterministic tests).
   * Respects no-overlap, error backoff, and AbortSignal.
   */
  async trigger(id: string): Promise<boolean> {
    const rec = this.watchers.get(id)
    if (!rec || rec.disposed || rec.state === 'off' || rec.state === 'paused') {
      return false
    }
    // No overlapping runs (watchers.md)
    if (rec.inFlight) {
      this.scheduleNext(rec, rec.currentIntervalMs)
      return false
    }

    rec.inFlight = true
    const controller = new AbortController()
    rec.abortController = controller
    const prevRunAt = rec.lastRunAt

    try {
      const report = await rec.def.run({
        signal: controller.signal,
        lastRunAt: prevRunAt,
      })
      if (!rec.disposed && !controller.signal.aborted) {
        rec.lastRunAt = Date.now()
        rec.lastError = undefined
        rec.currentIntervalMs = Math.max(MIN_INTERVAL_MS, rec.def.intervalMs)
        if (rec.state === 'error') {
          rec.state = 'running'
        }
        if (report) {
          rec.report = report
          try {
            this.ownCtx.emit('watch:report', rec.def.id, report)
          } catch {
            // Listener error must not affect watcher
          }
        }
      }
      return true
    } catch (err) {
      if (!rec.disposed && !controller.signal.aborted) {
        rec.lastRunAt = Date.now()
        rec.lastError = err instanceof Error ? err.message : String(err)
        rec.state = 'error'
        rec.currentIntervalMs = Math.min(MAX_BACKOFF_MS, rec.currentIntervalMs * 2)
      }
      return false
    } finally {
      rec.inFlight = false
      if (rec.abortController === controller) {
        rec.abortController = undefined
      }
      if (!rec.disposed && (rec.state === 'running' || rec.state === 'error')) {
        this.scheduleNext(rec, rec.currentIntervalMs)
      }
    }
  }

  register(def: WatcherDefinition): Disposable {
    if (this.watchers.has(def.id)) {
      throw new Error(t(this.ownCtx, 'watch.duplicate', { id: def.id }))
    }
    const baseInterval = Math.max(MIN_INTERVAL_MS, def.intervalMs)
    const isDisabled = this.disabledSet.has(def.id)

    const rec: WatcherRecord = {
      def,
      state: isDisabled ? 'off' : 'running',
      currentIntervalMs: baseInterval,
      inFlight: false,
      disposed: false,
    }

    return this.ctx.effect(() => {
      this.watchers.set(def.id, rec)
      if (!isDisabled) {
        // Small staggered startup delay (1–3s) so watchers don't stampede at boot
        const staggerMs = 1000 + Math.floor(Math.random() * 2000)
        this.scheduleNext(rec, staggerMs)
      }

      return () => {
        rec.disposed = true
        if (rec.timer) clearTimeout(rec.timer)
        if (rec.resumeTimer) clearTimeout(rec.resumeTimer)
        rec.abortController?.abort()
        if (this.watchers.get(def.id) === rec) {
          this.watchers.delete(def.id)
        }
      }
    }, `watch.register(${def.id})`)
  }

  list(): WatcherStatus[] {
    return Array.from(this.watchers.values())
      .sort((a, b) => a.def.id.localeCompare(b.def.id))
      .map((rec) => ({
        id: rec.def.id,
        description: rec.def.description,
        state: rec.state,
        intervalMs: Math.max(MIN_INTERVAL_MS, rec.def.intervalMs),
        currentIntervalMs: rec.currentIntervalMs,
        lastRunAt: rec.lastRunAt,
        lastError: rec.lastError,
        pausedUntil: rec.pausedUntil,
        report: rec.report,
      }))
  }

  pause(id: string, ms?: number): void {
    const rec = this.watchers.get(id)
    if (!rec) throw new Error(t(this.ownCtx, 'watch.not_found', { id }))
    rec.state = 'paused'
    if (rec.timer) {
      clearTimeout(rec.timer)
      rec.timer = undefined
    }
    if (rec.resumeTimer) {
      clearTimeout(rec.resumeTimer)
      rec.resumeTimer = undefined
    }
    rec.abortController?.abort()

    if (ms && ms > 0) {
      rec.pausedUntil = Date.now() + ms
      rec.resumeTimer = setTimeout(() => {
        rec.resumeTimer = undefined
        if (!rec.disposed && rec.state === 'paused') {
          this.resume(id)
        }
      }, ms)
      rec.resumeTimer.unref?.()
    } else {
      rec.pausedUntil = undefined
    }
  }

  resume(id: string): void {
    const rec = this.watchers.get(id)
    if (!rec) throw new Error(t(this.ownCtx, 'watch.not_found', { id }))
    if (rec.resumeTimer) {
      clearTimeout(rec.resumeTimer)
      rec.resumeTimer = undefined
    }
    rec.pausedUntil = undefined
    rec.state = 'running'
    rec.currentIntervalMs = Math.max(MIN_INTERVAL_MS, rec.def.intervalMs)
    this.scheduleNext(rec, 100)
  }

  setEnabled(id: string, on: boolean, opts?: { save?: boolean }): void {
    const rec = this.watchers.get(id)
    if (!rec) throw new Error(t(this.ownCtx, 'watch.not_found', { id }))

    if (on) {
      this.disabledSet.delete(id)
      rec.state = 'running'
      rec.currentIntervalMs = Math.max(MIN_INTERVAL_MS, rec.def.intervalMs)
      this.scheduleNext(rec, 100)
    } else {
      this.disabledSet.add(id)
      rec.state = 'off'
      rec.pausedUntil = undefined
      if (rec.timer) {
        clearTimeout(rec.timer)
        rec.timer = undefined
      }
      if (rec.resumeTimer) {
        clearTimeout(rec.resumeTimer)
        rec.resumeTimer = undefined
      }
      rec.abortController?.abort()
    }

    if (opts?.save) {
      this.ownCtx.config.save(
        'watch',
        { disabled: Array.from(this.disabledSet).sort() },
        'global',
      )
    }
  }

  private registerWatchCommand(): void {
    const ctx = this.ownCtx
    ctx.commands.register({
      name: 'watch',
      usage: lt(ctx, 'watch.cmd.usage'),
      description: lt(ctx, 'watch.cmd.desc'),
      run: (args) => {
        const parts = args.trim().split(/\s+/).filter(Boolean)
        const sub = parts[0]
        const target = parts[1]

        if (sub === 'pause' && target) {
          const durMs = parts[2] ? parseDurationMs(parts[2]) : undefined
          this.pause(target, durMs)
          ctx.ui.info(
            t(ctx, 'watch.paused', { id: target, duration: durMs ? ` (${parts[2]})` : '' }),
          )
          return
        }

        if (sub === 'off' && target) {
          const save = parts.includes('--save')
          this.setEnabled(target, false, { save })
          ctx.ui.info(
            t(ctx, save ? 'watch.disabled_saved' : 'watch.disabled_session', { id: target }),
          )
          return
        }

        if (sub === 'on' && target) {
          const save = parts.includes('--save')
          this.setEnabled(target, true, { save })
          ctx.ui.success(t(ctx, 'watch.enabled', { id: target }))
          return
        }

        const list = this.list()
        if (list.length === 0) {
          ctx.ui.info(t(ctx, 'watch.none'))
          return
        }
        const lines = list.map((w) => {
          const badge =
            w.state === 'running'
              ? ctx.ui.c.green(`● ${t(ctx, 'watch.state.running')}`)
              : w.state === 'paused'
                ? ctx.ui.c.yellow(`⏸ ${t(ctx, 'watch.state.paused')}`)
                : w.state === 'error'
                  ? ctx.ui.c.red(`✗ ${t(ctx, 'repl.plugins.state.failed')}`)
                  : ctx.ui.c.dim(`○ ${t(ctx, 'repl.plugins.state.disabled')}`)
          const summary = w.report?.summary ? ` · ${w.report.summary}` : ''
          const alerts =
            w.report?.openAlerts !== undefined ? ` · ${t(ctx, 'watch.open_alerts', { count: w.report.openAlerts })}` : ''
          const err = w.lastError ? ` · ${t(ctx, 'watch.error', { error: w.lastError })}` : ''
          const page = w.report?.pageUrl ? ` · ${w.report.pageUrl}` : ''
          return `  ${w.id}  ${badge}  ${t(ctx, 'watch.interval', { seconds: Math.round(w.intervalMs / 1000) })}${summary}${alerts}${err}${page}`
        })
        ctx.ui.panel(t(ctx, 'watch.title', { count: list.length }), lines.join('\n'))
      },
    })
  }
}

declare module 'cordis' {
  interface Context {
    watch: WatchService
  }
}
