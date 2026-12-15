import type { Context } from 'cordis'
import { lt, t } from '../core/i18n.ts'

export interface I18nConfig {
  locale: string
}

export const DEFAULT_I18N_CONFIG: I18nConfig = {
  locale: 'tr',
}

export interface I18nPluginOptions {
  cliLocale?: string
}

/**
 * Built-in i18n plugin (D-91, D-94): applies the configured/env/CLI locale and
 * provides `/lang [code [--save] | list]` + Tab completion. Built-in `tr`/`en`
 * dictionaries live in the core service, so they work without this plugin.
 */
export function createI18nPlugin(opts: I18nPluginOptions = {}) {
  return {
    name: 'i18n',
    inject: ['i18n', 'config', 'commands', 'ui'] as const,
    apply(ctx: Context) {
      const cfg = ctx.config.load<I18nConfig>('i18n', DEFAULT_I18N_CONFIG)
      const desired = opts.cliLocale ?? process.env.PLUGSH_LANG ?? cfg.locale
      if (desired && ctx.i18n.hasLocale(desired)) {
        ctx.i18n.setLocale(desired)
      }

      ctx.commands.register({
        name: 'lang',
        aliases: ['locale'],
        usage: lt(ctx, 'i18n.cmd.usage'),
        description: lt(ctx, 'i18n.cmd.desc'),
        run(rawArgs: string) {
          const tokens = rawArgs.trim().split(/\s+/).filter(Boolean)
          if (tokens.length === 0 || tokens[0] === 'list') {
            ctx.ui.info(t(ctx, 'i18n.active', { locale: ctx.i18n.locale }))
            const list = ctx.i18n.listLocales()
            const lines = list.map((l) => {
              const mark = l.code === ctx.i18n.locale ? '*' : ' '
              return `${mark} ${l.code.padEnd(6)} ${l.label} (${l.keys})`
            })
            ctx.ui.info(`${t(ctx, 'i18n.list.header')}\n${lines.join('\n')}`)
            return
          }

          const save = tokens.includes('--save')
          const target = tokens.find((tok) => !tok.startsWith('-'))
          if (!target) {
            ctx.ui.info(t(ctx, 'i18n.active', { locale: ctx.i18n.locale }))
            return
          }

          if (!ctx.i18n.setLocale(target)) {
            const avail = ctx.i18n.listLocales().map((l) => l.code).join(', ')
            ctx.ui.error(t(ctx, 'i18n.unknown', { locale: target, available: avail }))
            return
          }

          if (save) {
            ctx.config.save('i18n', { locale: ctx.i18n.locale }, 'global')
            ctx.ui.success(t(ctx, 'i18n.saved', { locale: ctx.i18n.locale }))
          } else {
            ctx.ui.success(t(ctx, 'i18n.switched', { locale: ctx.i18n.locale }))
          }
        },
      })

      ctx.ui.registerCompleter((line: string) => {
        const m = line.match(/^\/(?:lang|locale)\s+(.*)$/)
        if (!m) return undefined
        const rest = m[1] ?? ''
        const parts = rest.split(/\s+/)
        const prefix = parts[parts.length - 1] ?? ''
        const codes = [...ctx.i18n.listLocales().map((l) => l.code), 'list', '--save']
        const items = codes.filter((c) => c.startsWith(prefix))
        if (items.length === 0) return undefined
        return { items, replace: prefix }
      })
    },
  }
}
