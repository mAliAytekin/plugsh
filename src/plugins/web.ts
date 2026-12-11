import crypto from 'node:crypto'
import http from 'node:http'
import { Context, Service } from 'cordis'
import type { Disposable } from 'cordis'

export interface WebConfig {
  port: number
}

export const DEFAULT_WEB_CONFIG: WebConfig = {
  port: 4545,
}

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'DELETE'
export type RouteHandler = (req: Request) => Response | Promise<Response>

interface RegisteredRoute {
  plugin: string
  subPath: string
  method: HttpMethod
  fullPath: string
  handler: RouteHandler
}

export interface WebPageInfo {
  plugin: string
  path: string
  url: string
}

export interface SseChannel {
  send(event: string, data: unknown): void
}

function sanitizeSegment(name: string): string {
  const cleaned = name.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '')
  return cleaned || 'plugin'
}

function normalizePath(pluginName: string, subPath: string): string {
  const cleanSub = subPath.replace(/^\/+/, '')
  return `/${sanitizeSegment(pluginName)}/${cleanSub}`
}

function isLocalHostHeader(hostHeader: string | undefined, port: number): boolean {
  if (!hostHeader) return false
  const lower = hostHeader.trim().toLowerCase()
  return (
    lower === `127.0.0.1:${port}` ||
    lower === `localhost:${port}` ||
    lower === `[::1]:${port}` ||
    lower === '127.0.0.1' ||
    lower === 'localhost'
  )
}

function isLocalOrigin(origin: string | undefined, port: number): boolean {
  if (!origin) return true
  const lower = origin.trim().toLowerCase()
  return (
    lower === `http://127.0.0.1:${port}` ||
    lower === `http://localhost:${port}`
  )
}

function parseCookieToken(cookieHeader?: string): string | undefined {
  if (!cookieHeader) return undefined
  for (const part of cookieHeader.split(';')) {
    const [k, ...rest] = part.trim().split('=')
    if (k === 'dsh_token') {
      return rest.join('=')
    }
  }
  return undefined
}

/**
 * Single shared local web server bound strictly to 127.0.0.1 with startup token,
 * Host header validation, and Origin checks on mutating requests (D-45).
 * Opens lazily when the first route is registered and closes when the last route disposes.
 */
export class WebService extends Service {
  static inject = ['config']

  private readonly cfg: WebConfig
  private readonly token: string
  private readonly routes = new Map<string, RegisteredRoute>()
  private server?: http.Server
  private actualPort = 0
  private serverStarting?: Promise<void>
  private readonly sseClients = new Map<string, Set<http.ServerResponse>>()

  constructor(ctx: Context) {
    super(ctx, 'web')
    // Global-only config (D-45)
    this.cfg = ctx.config.load('web', DEFAULT_WEB_CONFIG, { scope: 'global' })
    this.token = crypto.randomBytes(16).toString('hex')

    ctx.effect(() => {
      return () => this.stopServer()
    }, 'web.server-shutdown')
  }

  get port(): number {
    return this.actualPort
  }

  get authToken(): string {
    return this.token
  }

  private ensureServerStarted(): void {
    if (this.server || this.serverStarting) return
    this.serverStarting = this.startServer().finally(() => {
      this.serverStarting = undefined
    })
  }

  async ready(): Promise<void> {
    if (this.serverStarting) {
      await this.serverStarting
    }
  }

  private async startServer(): Promise<void> {
    const srv = http.createServer((req, res) => {
      void this.handleHttp(req, res)
    })

    const tryListen = (port: number): Promise<number> =>
      new Promise((resolve, reject) => {
        const onErr = (err: NodeJS.ErrnoException) => {
          srv.off('listening', onListen)
          reject(err)
        }
        const onListen = () => {
          srv.off('error', onErr)
          const addr = srv.address()
          if (addr && typeof addr !== 'string') {
            resolve(addr.port)
          } else {
            resolve(port)
          }
        }
        srv.once('error', onErr)
        srv.once('listening', onListen)
        srv.listen(port, '127.0.0.1')
      })

    try {
      this.actualPort = await tryListen(this.cfg.port)
    } catch {
      this.actualPort = await tryListen(0)
    }
    this.server = srv
  }

  private stopServer(): void {
    for (const clients of this.sseClients.values()) {
      for (const client of clients) {
        try {
          client.end()
        } catch {
          // Ignore
        }
      }
      clients.clear()
    }
    if (this.server) {
      const srv = this.server
      this.server = undefined
      this.actualPort = 0
      srv.close()
      srv.closeAllConnections?.()
    }
  }

  private async handleHttp(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    // 1. Validate local Host header (prevents DNS rebinding attacks, D-45)
    if (!isLocalHostHeader(req.headers.host, this.actualPort)) {
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('Forbidden: non-local Host')
      return
    }

    const url = new URL(req.url ?? '/', `http://127.0.0.1:${this.actualPort}`)
    const method = (req.method ?? 'GET').toUpperCase() as HttpMethod

    // 2. Validate token via ?t= query or dsh_token cookie
    const queryToken = url.searchParams.get('t')
    const cookieToken = parseCookieToken(req.headers.cookie)
    const tokenValid = queryToken === this.token || cookieToken === this.token
    if (!tokenValid) {
      res.writeHead(401, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('Unauthorized: missing or invalid token')
      return
    }

    // 3. Validate Origin on mutating methods (CSRF defense)
    if (method !== 'GET' && !isLocalOrigin(req.headers.origin, this.actualPort)) {
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('Forbidden: foreign Origin')
      return
    }

    const setCookieHeader =
      queryToken === this.token
        ? `dsh_token=${this.token}; HttpOnly; SameSite=Strict; Path=/`
        : undefined

    // SSE endpoint check
    if (method === 'GET' && this.sseClients.has(url.pathname)) {
      const headers: Record<string, string> = {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      }
      if (setCookieHeader) headers['set-cookie'] = setCookieHeader
      res.writeHead(200, headers)
      res.write(': connected\n\n')
      const set = this.sseClients.get(url.pathname)!
      set.add(res)
      req.on('close', () => {
        set.delete(res)
      })
      return
    }

    const routeKey = `${method} ${url.pathname}`
    const route = this.routes.get(routeKey)
    if (!route) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('Not found')
      return
    }

    try {
      const chunks: Buffer[] = []
      if (method !== 'GET') {
        for await (const ch of req) {
          chunks.push(Buffer.isBuffer(ch) ? ch : Buffer.from(ch))
        }
      }
      const webHeaders = new Headers()
      for (const [k, v] of Object.entries(req.headers)) {
        if (typeof v === 'string') webHeaders.set(k, v)
        else if (Array.isArray(v)) webHeaders.set(k, v.join(', '))
      }
      const webReq = new Request(url.toString(), {
        method,
        headers: webHeaders,
        ...(chunks.length > 0 ? { body: Buffer.concat(chunks) } : {}),
      })
      const webRes = await route.handler(webReq)
      const outHeaders: Record<string, string> = {}
      webRes.headers.forEach((v, k) => {
        outHeaders[k] = v
      })
      if (setCookieHeader) {
        outHeaders['set-cookie'] = setCookieHeader
      }
      res.writeHead(webRes.status, outHeaders)
      const bodyBuf = Buffer.from(await webRes.arrayBuffer())
      res.end(bodyBuf)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' })
      res.end(`Internal error: ${msg}`)
    }
  }

  route(method: HttpMethod, subPath: string, handler: RouteHandler): Disposable {
    const pluginName = this.ctx.fiber.name || 'plugin'
    const cleanSub = subPath.replace(/^\/+/, '')
    const fullPath = normalizePath(pluginName, cleanSub)
    const key = `${method} ${fullPath}`

    return this.ctx.effect(() => {
      this.routes.set(key, { plugin: pluginName, subPath: cleanSub, method, fullPath, handler })
      this.ensureServerStarted()
      return () => {
        if (this.routes.get(key)?.handler === handler) {
          this.routes.delete(key)
        }
        if (this.routes.size === 0 && this.sseClients.size === 0) {
          this.stopServer()
        }
      }
    }, `web.route(${key})`)
  }

  sse(subPath: string): SseChannel {
    const pluginName = this.ctx.fiber.name || 'plugin'
    const fullPath = normalizePath(pluginName, subPath)
    const clients = new Set<http.ServerResponse>()

    this.ctx.effect(() => {
      this.sseClients.set(fullPath, clients)
      this.ensureServerStarted()
      return () => {
        for (const c of clients) {
          try {
            c.end()
          } catch {
            // Ignore
          }
        }
        clients.clear()
        if (this.sseClients.get(fullPath) === clients) {
          this.sseClients.delete(fullPath)
        }
        if (this.routes.size === 0 && this.sseClients.size === 0) {
          this.stopServer()
        }
      }
    }, `web.sse(${fullPath})`)

    return {
      send(event: string, data: unknown) {
        const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
        for (const res of clients) {
          if (!res.writableEnded && !res.destroyed) {
            res.write(payload)
          }
        }
      },
    }
  }

  url(subPath = ''): string {
    const pluginName = this.ctx.fiber.name || 'plugin'
    const fullPath = normalizePath(pluginName, subPath)
    const port = this.actualPort || this.cfg.port
    return `http://127.0.0.1:${port}${fullPath}?t=${this.token}`
  }

  /**
   * Lists mounted plugin root pages (`GET /<plugin>/`) so a dashboard plugin can discover them (D-65).
   */
  listPages(): WebPageInfo[] {
    const port = this.actualPort || this.cfg.port
    const pages: WebPageInfo[] = []
    for (const r of this.routes.values()) {
      if (r.method === 'GET' && r.subPath === '') {
        pages.push({
          plugin: r.plugin,
          path: r.fullPath,
          url: `http://127.0.0.1:${port}${r.fullPath}?t=${this.token}`,
        })
      }
    }
    return pages.sort((a, b) => a.plugin.localeCompare(b.plugin))
  }
}

declare module 'cordis' {
  interface Context {
    web: WebService
  }
}
