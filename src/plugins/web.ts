import crypto from 'node:crypto'
import http from 'node:http'
import { Context, Service } from 'cordis'
import type { Disposable } from 'cordis'

export interface WebConfig {
  port: number
  maxBodyBytes: number
}

export const DEFAULT_WEB_CONFIG: WebConfig = {
  port: 4545,
  maxBodyBytes: 1024 * 1024,
}

/** Content-Security-Policy for every response (D-74). Scripts run only with the per-response nonce. */
export function contentSecurityPolicy(nonce?: string): string {
  return [
    "default-src 'self'",
    nonce ? `script-src 'nonce-${nonce}'` : "script-src 'none'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "object-src 'none'",
  ].join('; ')
}

function securityHeaders(nonce?: string): Record<string, string> {
  return {
    'content-security-policy': contentSecurityPolicy(nonce),
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
  }
}

/** Adds the nonce to every opening script tag the plugin wrote. */
export function addScriptNonce(html: string, nonce: string): string {
  return html.replace(/<script\b/gi, `<script nonce="${nonce}"`)
}

class BodyTooLargeError extends Error {}

async function readBody(req: http.IncomingMessage, limit: number): Promise<Buffer<ArrayBuffer>> {
  const declared = Number(req.headers['content-length'])
  if (Number.isFinite(declared) && declared > limit) throw new BodyTooLargeError()
  const chunks: Buffer[] = []
  let size = 0
  let tooLarge = false
  for await (const ch of req) {
    const buf = Buffer.isBuffer(ch) ? ch : Buffer.from(ch)
    size += buf.length
    // Keep draining so the response can still be written, but stop buffering.
    if (size > limit) tooLarge = true
    if (!tooLarge) chunks.push(buf)
  }
  if (tooLarge) throw new BodyTooLargeError()
  return Buffer.concat(chunks)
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
    if (k === 'plugsh_token') {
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
      this.handleHttp(req, res).catch(() => {
        // A malformed request must not become an unhandled rejection.
        if (res.headersSent) {
          res.destroy()
          return
        }
        res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8', ...securityHeaders() })
        res.end('Bad request')
      })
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

  private sendText(
    res: http.ServerResponse,
    status: number,
    text: string,
    extra: Record<string, string> = {},
  ): void {
    res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', ...securityHeaders(), ...extra })
    res.end(text)
  }

  private async handleHttp(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    // 1. Validate local Host header (prevents DNS rebinding attacks, D-45)
    if (!isLocalHostHeader(req.headers.host, this.actualPort)) {
      this.sendText(res, 403, 'Forbidden: non-local Host')
      return
    }

    const url = new URL(req.url ?? '/', `http://127.0.0.1:${this.actualPort}`)
    const method = (req.method ?? 'GET').toUpperCase() as HttpMethod

    // 2. Validate token via ?t= query or plugsh_token cookie
    const queryToken = url.searchParams.get('t')
    const cookieToken = parseCookieToken(req.headers.cookie)
    const tokenValid = queryToken === this.token || cookieToken === this.token
    if (!tokenValid) {
      this.sendText(res, 401, 'Unauthorized: missing or invalid token')
      return
    }

    // 3. Validate Origin on mutating methods (CSRF defense)
    if (method !== 'GET' && !isLocalOrigin(req.headers.origin, this.actualPort)) {
      this.sendText(res, 403, 'Forbidden: foreign Origin')
      return
    }

    const setCookieHeader =
      queryToken === this.token
        ? `plugsh_token=${this.token}; HttpOnly; SameSite=Strict; Path=/`
        : undefined

    // SSE endpoint check
    if (method === 'GET' && this.sseClients.has(url.pathname)) {
      const headers: Record<string, string> = {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
        ...securityHeaders(),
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
      this.sendText(res, 404, 'Not found')
      return
    }

    let body: Buffer<ArrayBuffer> | undefined
    if (method !== 'GET') {
      const limit = this.cfg.maxBodyBytes > 0 ? this.cfg.maxBodyBytes : DEFAULT_WEB_CONFIG.maxBodyBytes
      try {
        body = await readBody(req, limit)
      } catch (err) {
        if (!(err instanceof BodyTooLargeError)) throw err
        this.sendText(res, 413, `Payload too large: limit ${limit} bytes`, { connection: 'close' })
        return
      }
    }

    let status: number
    let outHeaders: Record<string, string | string[]>
    let bodyBuf: Buffer
    try {
      const webHeaders = new Headers()
      for (const [k, v] of Object.entries(req.headers)) {
        if (typeof v === 'string') webHeaders.set(k, v)
        else if (Array.isArray(v)) webHeaders.set(k, v.join(', '))
      }
      const webReq = new Request(url.toString(), {
        method,
        headers: webHeaders,
        ...(body && body.length > 0 ? { body } : {}),
      })
      const webRes = await route.handler(webReq)
      const pluginHeaders: Record<string, string> = {}
      webRes.headers.forEach((v, k) => {
        pluginHeaders[k] = v
      })
      const isHtml = (pluginHeaders['content-type'] ?? '').toLowerCase().includes('text/html')
      const nonce = isHtml ? crypto.randomBytes(16).toString('base64') : undefined
      bodyBuf = nonce
        ? Buffer.from(addScriptNonce(await webRes.text(), nonce), 'utf8')
        : Buffer.from(await webRes.arrayBuffer())
      if (nonce) delete pluginHeaders['content-length']

      // A plugin's own policy is kept; the browser enforces both (D-74).
      const pluginCsp = pluginHeaders['content-security-policy']
      outHeaders = { ...pluginHeaders, ...securityHeaders(nonce) }
      if (pluginCsp) outHeaders['content-security-policy'] = [contentSecurityPolicy(nonce), pluginCsp]
      if (setCookieHeader) outHeaders['set-cookie'] = setCookieHeader
      status = webRes.status
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      this.sendText(res, 500, `Internal error: ${msg}`)
      return
    }
    res.writeHead(status, outHeaders)
    res.end(bodyBuf)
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
