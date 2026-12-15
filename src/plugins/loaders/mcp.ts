import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import type { Context, Disposable } from 'cordis'
import { lt, t } from '../../core/i18n.ts'
import type { JSONSchema, ToolImage, ToolResult, ToolTag } from '../../core/types.ts'

export interface McpServerConfig {
  command: string
  args?: string[]
  cwd?: string
  tags?: ToolTag[]
  toolTags?: Record<string, ToolTag[]>
  envFrom?: string[]
  secretEnv?: Record<string, string>
  timeoutMs?: number
  enabled?: boolean
}

export interface McpConfig {
  servers: Record<string, McpServerConfig>
}

export const DEFAULT_MCP_CONFIG: McpConfig = {
  servers: {},
}

interface JsonRpcResponse {
  jsonrpc: '2.0'
  id?: number
  result?: unknown
  error?: { code: number; message: string; data?: unknown }
  method?: string
  params?: unknown
}

interface McpRemoteTool {
  name: string
  description?: string
  inputSchema?: JSONSchema
}

interface McpCallContentItem {
  type: string
  text?: string
  data?: string
  mimeType?: string
}

interface McpCallResponse {
  content?: McpCallContentItem[]
  isError?: boolean
}

const BASE_ENV_KEYS = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'USERPROFILE',
  'SystemRoot',
  'COMSPEC',
  'TMPDIR',
  'TEMP',
  'TMP',
  'LANG',
  'LC_ALL',
]

async function killChildTree(child: ChildProcess): Promise<void> {
  const pid = child.pid
  if (!pid) return
  try {
    if (process.platform === 'win32') {
      await new Promise<void>((resolve, reject) => {
        const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' })
        killer.once('error', reject)
        killer.once('close', () => resolve())
      })
    } else {
      process.kill(-pid, 'SIGTERM')
      await new Promise(resolve => setTimeout(resolve, 300))
      try {
        process.kill(-pid, 'SIGKILL')
      } catch { /* The process group has already exited. */ }
    }
  } catch {
    try {
      child.kill('SIGKILL')
    } catch {
      // Already exited
    }
  }
}

class StdioMcpConnection {
  readonly name: string
  readonly cfg: McpServerConfig
  state: 'starting' | 'ready' | 'crashed' | 'stopped' = 'starting'
  lastError?: string
  toolCount = 0

  private readonly ctx: Context
  private child?: ChildProcess
  private nextId = 1
  private readonly pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
  >()
  private toolDisposers: Disposable[] = []
  private stopping = false
  private stdoutBuf = ''

  constructor(ctx: Context, name: string, cfg: McpServerConfig) {
    this.ctx = ctx
    this.name = name
    this.cfg = cfg
  }

  private async buildEnv(): Promise<Record<string, string>> {
    const env: Record<string, string> = {}
    for (const k of BASE_ENV_KEYS) {
      if (process.env[k] !== undefined) {
        env[k] = process.env[k]!
      }
    }
    for (const k of this.cfg.envFrom ?? []) {
      if (process.env[k] !== undefined) {
        env[k] = process.env[k]!
      }
    }
    for (const [envVar, identityField] of Object.entries(this.cfg.secretEnv ?? {})) {
      const secretVal = await this.ctx.identity.secret(identityField)
      env[envVar] = secretVal
      this.ctx.secrets.register(envVar, secretVal)
    }
    return env
  }

  async start(): Promise<void> {
    this.state = 'starting'
    this.lastError = undefined

    const env = await this.buildEnv()
    if (this.stopping) throw new Error(t(this.ctx, 'mcp.closed'))
    const cwd = this.cfg.cwd
      ? this.ctx.config.resolvePath(this.cfg.cwd)
      : this.ctx.config.paths.workspace

    const child = spawn(this.cfg.command, this.cfg.args ?? [], {
      cwd,
      env,
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    this.child = child

    child.stdout?.on('data', (chunk: Buffer) => {
      if (this.stopping) return
      this.stdoutBuf += chunk.toString('utf8')
      let nl = this.stdoutBuf.indexOf('\n')
      while (nl !== -1) {
        const line = this.stdoutBuf.slice(0, nl).trim()
        this.stdoutBuf = this.stdoutBuf.slice(nl + 1)
        if (line) this.handleLine(line)
        nl = this.stdoutBuf.indexOf('\n')
      }
    })

    child.on('exit', (code, signal) => {
      this.rejectAllPending(
        new Error(
          t(this.ctx, 'mcp.exited', {
            name: this.name,
            code: code ?? t(this.ctx, 'common.none'),
            signal: signal ?? t(this.ctx, 'common.none'),
          }),
        ),
      )
      this.disposeTools()
      if (!this.stopping) {
        this.state = 'crashed'
        this.lastError = t(this.ctx, 'mcp.crashed', { code: code ?? t(this.ctx, 'common.none') })
        this.ctx.ui.warn(t(this.ctx, 'mcp.crashed_notice', { name: this.name, error: this.lastError }))
      } else {
        this.state = 'stopped'
      }
    })

    child.on('error', (err) => {
      this.rejectAllPending(err)
      this.disposeTools()
      this.state = 'crashed'
      this.lastError = err.message
    })

    // JSON-RPC MCP initialize handshake
    await this.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'plugsh', version: '0.1.0' },
    })
    this.notify('notifications/initialized', {})

    await this.refreshTools()
    if (!this.stopping) this.state = 'ready'
  }

  private handleLine(line: string): void {
    let msg: JsonRpcResponse
    try {
      msg = JSON.parse(line) as JsonRpcResponse
    } catch {
      return
    }

    if (typeof msg.id === 'number' && this.pending.has(msg.id)) {
      const p = this.pending.get(msg.id)!
      this.pending.delete(msg.id)
      clearTimeout(p.timer)
      if (msg.error) {
        p.reject(new Error(t(this.ctx, 'mcp.rpc_error', { code: msg.error.code, error: msg.error.message })))
      } else {
        p.resolve(msg.result)
      }
      return
    }

    if (msg.method === 'notifications/tools/list_changed') {
      void this.refreshTools().catch((err) => {
        const m = err instanceof Error ? err.message : String(err)
        this.ctx.logger('mcp').warn(t(this.ctx, 'mcp.refresh_failed', { name: this.name, error: m }))
      })
    }
  }

  private sendRaw(payload: Record<string, unknown>): void {
    if (!this.child?.stdin || this.child.stdin.destroyed) {
      throw new Error(t(this.ctx, 'mcp.not_running', { name: this.name }))
    }
    this.child.stdin.write(`${JSON.stringify(payload)}\n`)
  }

  private notify(method: string, params: Record<string, unknown>): void {
    this.sendRaw({ jsonrpc: '2.0', method, params })
  }

  private request(
    method: string,
    params: Record<string, unknown>,
    timeoutMs?: number,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const id = this.nextId++
    const limit = timeoutMs ?? this.cfg.timeoutMs ?? 30_000
    let onAbort: (() => void) | undefined
    return new Promise<unknown>((resolve, reject) => {
      signal?.throwIfAborted()
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(t(this.ctx, 'mcp.timeout', { name: this.name, method, ms: limit })))
      }, limit)
      this.pending.set(id, { resolve, reject, timer })
      onAbort = () => {
        if (!this.pending.delete(id)) return
        clearTimeout(timer)
        reject(new Error(t(this.ctx, 'mcp.aborted')))
        try {
          this.notify('notifications/cancelled', { requestId: id, reason: 'User cancelled' })
        } catch { /* The server may already have exited. */ }
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      try {
        this.sendRaw({ jsonrpc: '2.0', id, method, params })
      } catch (err) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    }).finally(() => {
      if (onAbort) signal?.removeEventListener('abort', onAbort)
    })
  }

  private rejectAllPending(err: Error): void {
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer)
      p.reject(err)
      this.pending.delete(id)
    }
  }

  private disposeTools(): void {
    for (const d of this.toolDisposers) {
      try {
        d()
      } catch {
        // Ignore cleanup errors
      }
    }
    this.toolDisposers = []
    this.toolCount = 0
  }

  async refreshTools(): Promise<void> {
    const allTools: McpRemoteTool[] = []
    let cursor: string | undefined

    do {
      const res = (await this.request('tools/list', cursor ? { cursor } : {})) as {
        tools?: McpRemoteTool[]
        nextCursor?: string
      }
      if (Array.isArray(res?.tools)) {
        allTools.push(...res.tools)
      }
      cursor = res?.nextCursor
    } while (cursor)

    if (this.stopping) return
    this.disposeTools()
    const defaultTags: ToolTag[] = this.cfg.tags ?? ['exec', 'network']

    for (const remote of allTools) {
      const localName = `${this.name}_${remote.name}`
      const tags = this.cfg.toolTags?.[remote.name] ?? defaultTags
      if (this.ctx.tools.get(localName)) continue

      const dispose = this.ctx.tools.register({
        name: localName,
        description: remote.description || `MCP tool ${remote.name} (${this.name})`,
        parameters: remote.inputSchema ?? { type: 'object', properties: {} },
        tags,
        subject: (args: Record<string, unknown>) =>
          `${this.name}:${remote.name} ${JSON.stringify(args).slice(0, 120)}`,
        execute: async (args: Record<string, unknown>, t) => {
          const res = (await this.request(
            'tools/call',
            { name: remote.name, arguments: args },
            this.cfg.timeoutMs,
            t.signal,
          )) as McpCallResponse

          const textParts: string[] = []
          const images: ToolImage[] = []

          for (const item of res?.content ?? []) {
            if (item.type === 'text' && typeof item.text === 'string') {
              textParts.push(item.text)
            } else if (item.type === 'image' && typeof item.data === 'string') {
              images.push({
                data: item.data,
                mediaType: item.mimeType || 'image/png',
                label: `${localName}`,
              })
            }
          }

          const toolResult: ToolResult = {
            content: textParts.join('\n') || (images.length > 0 ? '[image generated]' : '(empty result)'),
            ...(res?.isError ? { isError: true } : {}),
            ...(images.length > 0 ? { images } : {}),
          }
          return toolResult
        },
      })

      this.toolDisposers.push(dispose)
    }

    this.toolCount = this.toolDisposers.length
  }

  async stop(): Promise<void> {
    this.stopping = true
    this.rejectAllPending(new Error(t(this.ctx, 'mcp.stopped', { name: this.name })))
    this.disposeTools()
    if (this.child) {
      const child = this.child
      this.child = undefined
      await killChildTree(child)
    }
    this.state = 'stopped'
  }
}

export const mcpLoaderPlugin = {
  name: 'mcp',
  inject: ['config', 'tools', 'commands', 'identity', 'secrets', 'ui'] as const,
  async apply(ctx: Context) {
    const cfg = ctx.config.load('mcp', DEFAULT_MCP_CONFIG)
    const connections = new Map<string, StdioMcpConnection>()

    for (const [name, serverCfg] of Object.entries(cfg.servers ?? {})) {
      if (!serverCfg || serverCfg.enabled === false || !serverCfg.command) continue
      const conn = new StdioMcpConnection(ctx, name, serverCfg)
      connections.set(name, conn)

      ctx.effect(() => {
        return () => connections.get(name)?.stop()
      }, `mcp.server(${name})`)

      try {
        await conn.start()
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        await conn.stop()
        conn.state = 'crashed'
        conn.lastError = msg
        ctx.ui.warn(t(ctx, 'mcp.start_failed', { name, error: msg }))
      }
    }

    ctx.commands.register({
      name: 'mcp',
      usage: lt(ctx, 'mcp.cmd.usage'),
      description: lt(ctx, 'mcp.cmd.desc'),
      async run(args) {
        const parts = args.trim().split(/\s+/).filter(Boolean)
        if (parts[0] === 'restart' && parts[1]) {
          const target = connections.get(parts[1])
          if (!target) {
            ctx.ui.error(t(ctx, 'mcp.not_found', { name: parts[1] }))
            return
          }
          await target.stop()
          const replacement = new StdioMcpConnection(ctx, target.name, target.cfg)
          connections.set(target.name, replacement)
          try {
            await replacement.start()
            ctx.ui.success(t(ctx, 'mcp.restarted', { name: target.name, count: replacement.toolCount }))
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err)
            await replacement.stop()
            replacement.state = 'crashed'
            replacement.lastError = msg
            ctx.ui.error(t(ctx, 'mcp.restart_failed', { name: target.name, error: msg }))
          }
          return
        }

        if (connections.size === 0) {
          ctx.ui.info(t(ctx, 'mcp.none'))
          return
        }
        const lines = Array.from(connections.values()).map((c) => {
          const badge =
            c.state === 'ready'
              ? ctx.ui.c.green(`● ${t(ctx, 'mcp.state.ready')}`)
              : c.state === 'crashed'
                ? ctx.ui.c.red(`✗ ${t(ctx, 'repl.plugins.state.failed')}`)
                : ctx.ui.c.dim(`○ ${c.state}`)
          const errPart = c.lastError ? ` — ${c.lastError}` : ''
          return `  ${c.name} · ${badge} · ${t(ctx, 'mcp.tool_count', { count: c.toolCount })}${errPart}`
        })
        ctx.ui.panel(t(ctx, 'mcp.title', { count: connections.size }), lines.join('\n'))
      },
    })
  },
}

export default mcpLoaderPlugin
