import { execSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { Context, Service } from 'cordis'

export interface IdentityFieldSpec {
  value?: string
  env?: string
  cmd?: string
  secret?: boolean
  allow?: string[]
  exposeToModel?: boolean
}

export interface IdentityConfig {
  fields: Record<string, IdentityFieldSpec>
}

export const DEFAULT_IDENTITY_CONFIG: IdentityConfig = {
  fields: {},
}

export interface IdentityFieldMeta {
  name: string
  secret: boolean
  exposeToModel: boolean
}

/**
 * Corporate identity & secret manager (D-40, D-52).
 * Reads ONLY global `~/.dev-shell-harness/plugins/identity.json` — project configs are never loaded.
 */
export class IdentityService extends Service {
  static inject = ['config', 'secrets', 'context', 'commands', 'ui']

  private readonly ownCtx: Context
  private readonly cfg: IdentityConfig
  private readonly cmdCache = new Map<string, string>()

  constructor(ctx: Context) {
    super(ctx, 'identity')
    this.ownCtx = ctx
    // D-40: strictly global scope only; trusted project cannot define or override identity.json
    this.cfg = ctx.config.load('identity', DEFAULT_IDENTITY_CONFIG, { scope: 'global' })

    this.checkFilePermissions()
    this.registerEagerSecrets()
    this.registerPromptSection()
    this.registerWhoamiCommand()
  }

  private checkFilePermissions(): void {
    if (process.platform === 'win32') return
    const idPath = path.join(this.ownCtx.config.paths.global, 'plugins', 'identity.json')
    if (!fs.existsSync(idPath)) return
    try {
      const mode = fs.statSync(idPath).mode & 0o777
      if ((mode & 0o077) !== 0 && Object.keys(this.cfg.fields ?? {}).length > 0) {
        this.ownCtx.ui.warn(
          `identity.json dosya izinleri çok geniş (${mode.toString(8)}); önerilen: chmod 600 ${idPath}`,
        )
      }
    } catch {
      // Ignore stat errors
    }
  }

  private registerEagerSecrets(): void {
    for (const [name, spec] of Object.entries(this.cfg.fields ?? {})) {
      if (!spec?.secret) continue
      const val = this.resolveNonCmdValue(spec)
      if (val) {
        this.ownCtx.secrets.register(name, val)
      }
    }
  }

  private resolveNonCmdValue(spec: IdentityFieldSpec): string | undefined {
    if (typeof spec.value === 'string') return spec.value
    if (typeof spec.env === 'string') return process.env[spec.env]
    return undefined
  }

  private resolveFieldValue(name: string, spec: IdentityFieldSpec): string | undefined {
    const direct = this.resolveNonCmdValue(spec)
    if (direct !== undefined) return direct

    if (typeof spec.cmd === 'string' && spec.cmd.trim().length > 0) {
      if (this.cmdCache.has(name)) {
        return this.cmdCache.get(name)
      }
      const output = execSync(spec.cmd, {
        encoding: 'utf8',
        timeout: 5000,
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim()
      this.cmdCache.set(name, output)
      if (spec.secret && output) {
        this.ownCtx.secrets.register(name, output)
      }
      return output
    }
    return undefined
  }

  private registerPromptSection(): void {
    const exposedPairs: string[] = []
    for (const [name, spec] of Object.entries(this.cfg.fields ?? {})) {
      // Secret fields are NEVER exposed to the model even if exposeToModel is set (D-40)
      if (!spec || spec.secret || !spec.exposeToModel) continue
      try {
        const val = this.resolveFieldValue(name, spec)
        if (val) {
          exposedPairs.push(`${name}=${val}`)
        }
      } catch {
        // Skip failing fields
      }
    }

    if (exposedPairs.length === 0) return
    const sectionText = `User identity: ${exposedPairs.join(', ')}`

    this.ownCtx.context.registerPromptSection({
      id: 'identity',
      kind: 'static',
      order: 25,
      provide: () => sectionText,
    })
  }

  private registerWhoamiCommand(): void {
    this.ownCtx.commands.register({
      name: 'whoami',
      description: 'Tanımlı kimlik alanlarını gösterir (gizli değerler maskelenir)',
      run: () => {
        const entries = Object.entries(this.cfg.fields ?? {})
        if (entries.length === 0) {
          this.ownCtx.ui.info(
            `identity.json içinde tanımlı alan yok (${path.join(this.ownCtx.config.paths.global, 'plugins', 'identity.json')}).`,
          )
          return
        }
        const lines = entries.map(([name, spec]) => {
          if (spec.secret) {
            const allowStr = spec.allow?.length ? `allow: [${spec.allow.join(', ')}]` : 'allow: []'
            return `  ${name}: •••• (gizli · ${allowStr})`
          }
          const val = this.resolveNonCmdValue(spec) ?? (spec.cmd ? '(cmd)' : '(boş)')
          const exposeTag = spec.exposeToModel ? ' · modele açık' : ''
          return `  ${name}: ${val}${exposeTag}`
        })
        this.ownCtx.ui.panel('Kimlik (identity.json)', lines.join('\n'))
      },
    })
  }

  get(field: string): string | undefined {
    const spec = this.cfg.fields?.[field]
    if (!spec) return undefined
    if (spec.secret) {
      throw new Error(`'${field}' gizli bir alandır; get() yerine secret() kullanın.`)
    }
    return this.resolveFieldValue(field, spec)
  }

  async secret(field: string): Promise<string> {
    const spec = this.cfg.fields?.[field]
    if (!spec) {
      throw new Error(`Kimlik alanı bulunamadı: ${field}`)
    }
    const caller = this.ctx.fiber.name || ''
    const allowList = Array.isArray(spec.allow) ? spec.allow : []
    if (!caller || !allowList.includes(caller)) {
      throw new Error(
        `'${caller || 'bilinmeyen'}' eklentisinin '${field}' gizli alanına erişim izni yok.`,
      )
    }
    const val = this.resolveFieldValue(field, spec)
    if (val === undefined) {
      throw new Error(`'${field}' gizli alanının değeri çözümlenemedi.`)
    }
    this.ownCtx.secrets.register(field, val)
    return val
  }

  mask(text: string): string {
    return this.ownCtx.secrets.mask(text)
  }

  fields(): IdentityFieldMeta[] {
    return Object.entries(this.cfg.fields ?? {}).map(([name, spec]) => ({
      name,
      secret: Boolean(spec.secret),
      exposeToModel: !spec.secret && Boolean(spec.exposeToModel),
    }))
  }
}

declare module 'cordis' {
  interface Context {
    identity: IdentityService
  }
}
