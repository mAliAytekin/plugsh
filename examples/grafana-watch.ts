function htmlText(value: unknown): string {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

interface GrafanaQueryRule {
  id: string
  expr: string
  above: number
  level?: 'info' | 'warn' | 'critical'
}

interface GrafanaWatchConfig {
  baseUrl: string
  token?: { identity: string }
  intervalSeconds: number
  sources: {
    alerts: boolean
    queries: GrafanaQueryRule[]
  }
}

interface StoredGrafanaState {
  updatedAt: number
  alerts: { id: string; name: string; state: string; summary: string }[]
  metrics: Record<string, { ts: number; value: number }[]>
}

interface WatcherCtx {
  config: { load<T extends object>(name: string, defaults: T): T }
  identity: { secret(field: string): Promise<string> }
  store: {
    get<T>(key: string): Promise<T | undefined>
    set<T>(key: string, value: T): Promise<void>
  }
  notify: {
    send(n: {
      key: string
      title: string
      body?: string
      level: 'info' | 'warn' | 'critical'
      url?: string
    }): void
    resolve(key: string, body?: string): void
  }
  web: {
    route(
      method: 'GET' | 'POST' | 'PUT' | 'DELETE',
      path: string,
      handler: (req: Request) => Response | Promise<Response>,
    ): () => void
    sse(path: string): { send(event: string, data: unknown): void }
    url(path?: string): string
  }
  watch: {
    register(w: {
      id: string
      description: string
      intervalMs: number
      run(t: { signal: AbortSignal; lastRunAt?: number }): Promise<{
        summary?: string
        openAlerts?: number
        pageUrl?: string
      }>
    }): () => void
  }
  tools: {
    register(tool: {
      name: string
      description: string
      parameters: Record<string, unknown>
      tags: string[]
      execute(args: Record<string, unknown>): Promise<string> | string
    }): () => void
  }
}

const DEFAULT_CFG: GrafanaWatchConfig = {
  baseUrl: 'http://127.0.0.1:3000',
  intervalSeconds: 30,
  sources: {
    alerts: true,
    queries: [],
  },
}

/**
 * Example external watcher plugin (`.plugsh/ext/grafana-watch.ts`, D-44 & watchers.md).
 * Polls Grafana alerts/metrics, persists history in `ctx.store`, sends alerts via `ctx.notify`,
 * serves a local dashboard on `ctx.web`, and exposes read-only tools for chat queries.
 */
export default {
  name: 'grafana-watch',
  inject: ['config', 'watch', 'web', 'notify', 'store', 'identity', 'tools'],
  apply(ctx: WatcherCtx) {
    const cfg = ctx.config.load('grafana-watch', DEFAULT_CFG)
    const baseUrl = cfg.baseUrl.replace(/\/+$/, '')
    const activeAlertKeys = new Set<string>()
    const sse = ctx.web.sse('events')

    const getAuthHeaders = async (): Promise<Record<string, string>> => {
      if (!cfg.token?.identity) return {}
      const token = await ctx.identity.secret(cfg.token.identity)
      return { Authorization: `Bearer ${token}` }
    }

    // Dashboard page on shared local web server
    ctx.web.route('GET', '', async () => {
      const state = (await ctx.store.get<StoredGrafanaState>('state')) ?? {
        updatedAt: 0,
        alerts: [],
        metrics: {},
      }
      const alertRows =
        state.alerts.length > 0
          ? state.alerts
              .map(
                (a) =>
                  `<li><strong>${htmlText(a.name)}</strong> (${htmlText(a.state)}): ${htmlText(a.summary)}</li>`,
              )
              .join('')
          : '<li>Açık alarm yok</li>'
      const metricRows = Object.entries(state.metrics)
        .map(([id, pts]) => {
          const last = pts[pts.length - 1]
          return `<li><strong>${htmlText(id)}</strong>: ${htmlText(last?.value ?? '-')}</li>`
        })
        .join('')
      const html = `<!doctype html><html><head><meta charset="utf-8"><title>plugsh · grafana-watch</title></head><body><h1>Grafana İzleyici</h1><h2>Alarmlar (${state.alerts.length})</h2><ul>${alertRows}</ul><h2>Metrikler</h2><ul>${metricRows}</ul></body></html>`
      return new Response(html, {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      })
    })

    ctx.watch.register({
      id: 'grafana-watch',
      description: 'Grafana alarmlarını ve metrik eşiklerini takip eder',
      intervalMs: Math.max(10_000, cfg.intervalSeconds * 1000),
      async run({ signal }) {
        const headers = await getAuthHeaders()
        const prev = (await ctx.store.get<StoredGrafanaState>('state')) ?? {
          updatedAt: 0,
          alerts: [],
          metrics: {},
        }

        const alerts: StoredGrafanaState['alerts'] = []
        if (cfg.sources.alerts) {
          const res = await fetch(`${baseUrl}/api/alertmanager/grafana/api/v2/alerts`, {
            headers,
            signal,
          })
          if (!res.ok) throw new Error(`Grafana HTTP ${res.status}`)
          const data = (await res.json()) as {
            fingerprint?: string
            labels?: Record<string, string>
            annotations?: Record<string, string>
            status?: { state?: string }
          }[]
          for (const item of data) {
            if (item.status?.state && item.status.state !== 'active') continue
            const id = item.fingerprint ?? item.labels?.alertname ?? 'alert'
            const name = item.labels?.alertname ?? id
            const summary = item.annotations?.summary ?? item.annotations?.description ?? ''
            alerts.push({ id, name, state: item.status?.state ?? 'active', summary })
          }
        }

        const metrics = { ...prev.metrics }
        for (const q of cfg.sources.queries ?? []) {
          const res = await fetch(
            `${baseUrl}/api/ds/query?expr=${encodeURIComponent(q.expr)}`,
            { headers, signal },
          )
          if (!res.ok) throw new Error(`Grafana sorgu HTTP ${res.status}`)
          const body = (await res.json()) as { value?: number }
          if (typeof body.value === 'number') {
            const list = [...(metrics[q.id] ?? []), { ts: Date.now(), value: body.value }].slice(-100)
            metrics[q.id] = list
            if (body.value > q.above) {
              alerts.push({
                id: `query:${q.id}`,
                name: q.id,
                state: 'firing',
                summary: `${body.value} > ${q.above}`,
              })
            }
          }
        }

        const nextKeys = new Set(alerts.map((a) => `grafana:${a.id}`))
        const pageUrl = ctx.web.url('')

        for (const a of alerts) {
          const key = `grafana:${a.id}`
          activeAlertKeys.add(key)
          ctx.notify.send({
            key,
            title: `grafana-watch: ${a.name}`,
            body: a.summary,
            level: 'warn',
            url: pageUrl,
          })
        }

        for (const oldKey of Array.from(activeAlertKeys)) {
          if (!nextKeys.has(oldKey)) {
            activeAlertKeys.delete(oldKey)
            ctx.notify.resolve(oldKey, 'Alarm kapandı.')
          }
        }

        const nextState: StoredGrafanaState = {
          updatedAt: Date.now(),
          alerts,
          metrics,
        }
        await ctx.store.set('state', nextState)
        sse.send('update', nextState)

        return {
          summary: `${alerts.length} açık alarm`,
          openAlerts: alerts.length,
          pageUrl,
        }
      },
    })

    // Read-only chat tools (usable even in `plan` mode!)
    ctx.tools.register({
      name: 'grafana_alerts',
      description: 'List currently open Grafana alerts from the local watcher store.',
      parameters: { type: 'object', properties: {} },
      tags: ['read'],
      async execute() {
        const state = await ctx.store.get<StoredGrafanaState>('state')
        if (!state || state.alerts.length === 0) {
          return 'Açık Grafana alarmı yok.'
        }
        return state.alerts
          .map((a) => `- [${a.state}] ${a.name}: ${a.summary}`)
          .join('\n')
      },
    })

    ctx.tools.register({
      name: 'grafana_metric',
      description: 'Read stored history for a tracked Grafana metric query id.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Metric query id' },
        },
        required: ['id'],
      },
      tags: ['read'],
      async execute(args) {
        const state = await ctx.store.get<StoredGrafanaState>('state')
        const id = String(args.id ?? '')
        const pts = state?.metrics?.[id]
        if (!pts || pts.length === 0) {
          return `Metrik verisi bulunamadı: ${id}`
        }
        const last = pts[pts.length - 1]!
        return `${id}: son değer ${last.value} (${pts.length} ölçüm kayıtlı)`
      },
    })
  },
}
