import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { Context, Service } from 'cordis'

function sanitizeSegment(name: string): string {
  const cleaned = name.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '')
  return cleaned || 'plugin'
}

/**
 * Per-plugin persistent JSON storage under `~/.dev-shell-harness/data/<plugin>/` (D-45).
 * Uses atomic temp-file + rename writes and masks known secrets via `ctx.secrets`.
 */
export class StoreService extends Service {
  static inject = ['config', 'secrets']

  private readonly ownCtx: Context

  constructor(ctx: Context) {
    super(ctx, 'store')
    this.ownCtx = ctx
  }

  dir(): string {
    const pluginName = sanitizeSegment(this.ctx.fiber.name || 'misc')
    const target = path.join(this.ownCtx.config.paths.global, 'data', pluginName)
    fs.mkdirSync(target, { recursive: true })
    return target
  }

  private keyPath(key: string): string {
    const safeKey = sanitizeSegment(key)
    return path.join(this.dir(), `${safeKey}.json`)
  }

  async get<T>(key: string): Promise<T | undefined> {
    const target = this.keyPath(key)
    if (!fs.existsSync(target)) return undefined
    try {
      const raw = fs.readFileSync(target, 'utf8')
      return JSON.parse(raw) as T
    } catch {
      return undefined
    }
  }

  async set<T>(key: string, value: T): Promise<void> {
    const target = this.keyPath(key)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    const serialized = this.ownCtx.secrets.mask(`${JSON.stringify(value, null, 2)}\n`)
    const tmpFile = `${target}.${crypto.randomBytes(4).toString('hex')}.tmp`
    fs.writeFileSync(tmpFile, serialized, 'utf8')
    fs.renameSync(tmpFile, target)
  }

  async delete(key: string): Promise<void> {
    const target = this.keyPath(key)
    if (fs.existsSync(target)) {
      fs.unlinkSync(target)
    }
  }
}

declare module 'cordis' {
  interface Context {
    store: StoreService
  }
}
