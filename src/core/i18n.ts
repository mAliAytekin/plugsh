import { Context, Service } from 'cordis'
import type { Disposable } from 'cordis'
import { BUILTIN_LOCALES } from './locales/index.ts'

export type LocaleMessages = Record<string, string>
export type I18nVars = Record<string, string | number>

/** Text resolved when shown, so it follows `/lang` switches (D-94). */
export type LocalizedText = string | (() => string)

export function resolveText(text: LocalizedText | undefined): string {
  if (text === undefined) return ''
  return typeof text === 'function' ? text() : text
}

export interface LocaleInfo {
  code: string
  label: string
  keys: number
}

interface LocaleLayer {
  id: number
  code: string
  label?: string
  messages: LocaleMessages
}

/**
 * Pure in-memory internationalization service (D-91).
 * Plugins register locale dictionaries via `ctx.i18n.registerLocale(...)`
 * backed by `this.ctx.effect(...)` so hot-unloading a locale plugin cleanly
 * drops its translations and falls back to the default locale.
 */
export class I18nService extends Service {
  private readonly ownCtx: Context
  private layers: LocaleLayer[] = []
  private nextId = 1
  private activeLocale: string
  private readonly defaultLocale: string
  private readonly fallbackLocale: string

  constructor(
    ctx: Context,
    opts?: { defaultLocale?: string; fallbackLocale?: string },
  ) {
    super(ctx, 'i18n')
    this.ownCtx = ctx
    this.defaultLocale = normalizeLocale(opts?.defaultLocale ?? 'tr')
    this.fallbackLocale = normalizeLocale(opts?.fallbackLocale ?? 'en')
    this.activeLocale = this.defaultLocale
    // Built-in dictionaries are a permanent base layer (D-94); plugin packs stack on top.
    for (const pack of BUILTIN_LOCALES) {
      this.layers.push({ id: this.nextId++, code: pack.code, label: pack.label, messages: pack.messages })
    }
  }

  get locale(): string {
    return this.activeLocale
  }

  registerLocale(
    code: string,
    messages: LocaleMessages,
    meta?: { label?: string },
  ): Disposable {
    const norm = normalizeLocale(code)
    const id = this.nextId++
    const layer: LocaleLayer = {
      id,
      code: norm,
      label: meta?.label,
      messages: { ...messages },
    }
    return this.ctx.effect(() => {
      this.layers.push(layer)
      return () => {
        this.layers = this.layers.filter((l) => l.id !== id)
        if (this.activeLocale === norm && !this.hasLocale(norm)) {
          const prev = this.activeLocale
          this.activeLocale = this.hasLocale(this.defaultLocale)
            ? this.defaultLocale
            : this.fallbackLocale
          if (prev !== this.activeLocale) {
            this.ownCtx.emit('i18n:changed', this.activeLocale, prev)
          }
        }
      }
    })
  }

  hasLocale(code: string): boolean {
    const norm = normalizeLocale(code)
    return this.layers.some((l) => l.code === norm)
  }

  listLocales(): LocaleInfo[] {
    const map = new Map<string, { label: string; keys: Set<string> }>()
    for (const layer of this.layers) {
      let entry = map.get(layer.code)
      if (!entry) {
        entry = { label: layer.label ?? layer.code, keys: new Set<string>() }
        map.set(layer.code, entry)
      } else if (layer.label) {
        entry.label = layer.label
      }
      for (const k of Object.keys(layer.messages)) {
        entry.keys.add(k)
      }
    }
    return Array.from(map.entries())
      .map(([code, v]) => ({ code, label: v.label, keys: v.keys.size }))
      .sort((a, b) => a.code.localeCompare(b.code))
  }

  setLocale(code: string): boolean {
    const norm = normalizeLocale(code)
    if (!this.hasLocale(norm)) return false
    const prev = this.activeLocale
    this.activeLocale = norm
    if (prev !== norm) {
      this.ownCtx.emit('i18n:changed', norm, prev)
    }
    return true
  }

  t(key: string, vars?: I18nVars): string {
    const raw =
      this.lookup(this.activeLocale, key) ??
      this.lookup(this.defaultLocale, key) ??
      this.lookup(this.fallbackLocale, key) ??
      key
    return interpolate(raw, vars)
  }

  private lookup(code: string, key: string): string | undefined {
    // Later registrations override earlier ones for the same locale
    for (let i = this.layers.length - 1; i >= 0; i--) {
      const layer = this.layers[i]!
      if (layer.code === code && Object.prototype.hasOwnProperty.call(layer.messages, key)) {
        return layer.messages[key]
      }
    }
    return undefined
  }
}

function interpolate(raw: string, vars?: I18nVars): string {
  if (!vars) return raw
  return raw.replace(/\{([a-zA-Z0-9_.-]+)\}/g, (match, name: string) => {
    const val = vars[name]
    return val === undefined ? match : String(val)
  })
}

/**
 * Translate a user-facing message (D-94). Reads the service through `ctx.get`
 * so callers need no `inject: ['i18n']`; without the service (bare unit-test
 * contexts) it falls back to the built-in default dictionary.
 */
export function t(ctx: Context | undefined, key: string, vars?: I18nVars): string {
  const svc = ctx?.get('i18n') as I18nService | undefined
  if (svc) return svc.t(key, vars)
  for (const pack of BUILTIN_LOCALES) {
    const raw = pack.messages[key]
    if (raw !== undefined) return interpolate(raw, vars)
  }
  return key
}

/** Translate with the built-in dictionaries only, before any context exists (CLI parsing, `--help`). */
export function tBuiltin(locale: string, key: string, vars?: I18nVars): string {
  const code = normalizeLocale(locale)
  const pack = BUILTIN_LOCALES.find((p) => p.code === code) ?? BUILTIN_LOCALES[0]!
  return interpolate(pack.messages[key] ?? BUILTIN_LOCALES[0]!.messages[key] ?? key, vars)
}

/** Lazily translated text for registration-time fields such as command descriptions. */
export function lt(ctx: Context, key: string, vars?: I18nVars): () => string {
  return () => t(ctx, key, vars)
}

export function normalizeLocale(code: string): string {
  const cleaned = code.trim().toLowerCase().replace(/_/g, '-')
  if (!cleaned) return 'tr'
  // Accept short tags like "en-US" -> "en" when matching base locales if needed
  return cleaned.split('-')[0] || cleaned
}

declare module 'cordis' {
  interface Context {
    i18n: I18nService
  }
}
