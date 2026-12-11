import { spawn } from 'node:child_process'
import { Context, Service } from 'cordis'
import type { Notification } from '../core/types.ts'

export interface NotifyConfig {
  channels: ('terminal' | 'os')[]
  cooldownMinutes: number
  quietHours?: { from: string; to: string }
}

export const DEFAULT_NOTIFY_CONFIG: NotifyConfig = {
  channels: ['terminal', 'os'],
  cooldownMinutes: 15,
  quietHours: { from: '22:00', to: '08:00' },
}

export interface NotifyInput {
  key: string
  title: string
  body?: string
  level: 'info' | 'warn' | 'critical'
  url?: string
}

export interface NotifyOptions {
  now?: () => number
  sendOs?: (n: Notification) => void
}

function parseHHMM(hhmm: string): number | null {
  const m = hhmm.trim().match(/^(\d{1,2}):(\d{2})$/)
  if (!m) return null
  const h = Number(m[1])
  const min = Number(m[2])
  if (h < 0 || h > 23 || min < 0 || min > 59) return null
  return h * 60 + min
}

export function isWithinQuietHours(
  ts: number,
  quiet?: { from: string; to: string },
): boolean {
  if (!quiet) return false
  const from = parseHHMM(quiet.from)
  const to = parseHHMM(quiet.to)
  if (from === null || to === null) return false
  const d = new Date(ts)
  const cur = d.getHours() * 60 + d.getMinutes()
  if (from <= to) {
    return cur >= from && cur < to
  }
  // Wraps across midnight (e.g. 22:00 -> 08:00)
  return cur >= from || cur < to
}

function defaultSendOsNotification(n: Notification): void {
  const title = n.title.replace(/["'\\]/g, '')
  const body = (n.body ?? '').replace(/["'\\]/g, '')
  try {
    if (process.platform === 'darwin') {
      const child = spawn(
        'osascript',
        ['-e', `display notification "${body}" with title "dsh: ${title}"`],
        { stdio: 'ignore', detached: true },
      )
      child.unref()
    } else if (process.platform === 'linux') {
      const child = spawn('notify-send', [`dsh: ${title}`, body], {
        stdio: 'ignore',
        detached: true,
      })
      child.on('error', () => {})
      child.unref()
    } else if (process.platform === 'win32') {
      const script = `[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null`
      const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
        stdio: 'ignore',
        detached: true,
      })
      child.on('error', () => {})
      child.unref()
    }
  } catch {
    // OS notification failures must never interrupt dsh
  }
}

/**
 * Shared notification service (D-45).
 * Defers terminal notifications while an agent turn is active so streaming is never disrupted.
 */
export class NotifyService extends Service {
  static inject = ['config', 'ui']

  private readonly ownCtx: Context
  private readonly cfg: NotifyConfig
  private readonly now: () => number
  private readonly sendOsFn: (n: Notification) => void
  private readonly lastSentByKey = new Map<string, number>()
  private readonly history: Notification[] = []
  private readonly deferredTerminal: Notification[] = []
  private inTurn = false

  constructor(ctx: Context, opts: NotifyOptions = {}) {
    super(ctx, 'notify')
    this.ownCtx = ctx
    // Global-only config (D-45)
    this.cfg = ctx.config.load('notify', DEFAULT_NOTIFY_CONFIG, { scope: 'global' })
    this.now = opts.now ?? (() => Date.now())
    this.sendOsFn = opts.sendOs ?? defaultSendOsNotification

    ctx.on('agent:turn-start', () => {
      this.inTurn = true
    })
    ctx.on('agent:turn-end', () => {
      this.inTurn = false
      this.flushDeferred()
    })
  }

  setClock(fn: () => number): void {
    ;(this as unknown as { now: () => number }).now = fn
  }

  private printToTerminal(n: Notification): void {
    const suffix = n.url ? ` · ${n.url}` : ''
    const detail = n.body ? ` ${n.body}` : ''
    const msg = `${n.title}${detail}${suffix}`
    if (n.level === 'critical') {
      this.ownCtx.ui.error(msg)
    } else if (n.level === 'warn') {
      this.ownCtx.ui.warn(msg)
    } else {
      this.ownCtx.ui.info(msg)
    }
  }

  private flushDeferred(): void {
    if (this.deferredTerminal.length === 0) return
    const batch = this.deferredTerminal.splice(0, this.deferredTerminal.length)
    for (const n of batch) {
      this.printToTerminal(n)
    }
  }

  send(input: NotifyInput): void {
    const ts = this.now()
    const cooldownMs = Math.max(0, this.cfg.cooldownMinutes) * 60_000
    const prevTs = this.lastSentByKey.get(input.key)
    if (prevTs !== undefined && ts - prevTs < cooldownMs) {
      return
    }
    this.lastSentByKey.set(input.key, ts)
    this.dispatch({ ...input, ts })
  }

  resolve(key: string, body?: string): void {
    this.lastSentByKey.delete(key)
    const ts = this.now()
    this.dispatch({
      key: `${key}:resolved`,
      title: `${key} (düzeldi)`,
      body: body ?? 'Durum normale döndü.',
      level: 'info',
      ts,
    })
  }

  private dispatch(n: Notification): void {
    this.history.push(n)
    if (this.history.length > 50) {
      this.history.shift()
    }

    if (this.cfg.channels.includes('terminal')) {
      if (this.inTurn) {
        this.deferredTerminal.push(n)
      } else {
        this.printToTerminal(n)
      }
    }

    if (this.cfg.channels.includes('os')) {
      const quiet = isWithinQuietHours(n.ts, this.cfg.quietHours)
      if (!quiet || n.level === 'critical') {
        this.sendOsFn(n)
      }
    }

    try {
      this.ownCtx.emit('notify:sent', n)
    } catch {
      // Listener errors must not break watchers
    }
  }

  recent(): Notification[] {
    return [...this.history]
  }
}

declare module 'cordis' {
  interface Context {
    notify: NotifyService
  }
}
