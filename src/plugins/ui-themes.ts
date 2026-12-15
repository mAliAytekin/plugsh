import type { Context } from 'cordis'
import { lt, t } from '../core/i18n.ts'
import type { UiThemePalette } from './ui.ts'

export const BUILTIN_THEMES: Record<string, Partial<UiThemePalette>> = {
  'tokyo-night': {
    accent: '#4f46e5',
    border: '#6366f1',
    prompt: '#7c3aed',
    muted: '#6b7280',
    info: '#3b82f6',
    success: '#10b981',
    warn: '#d97706',
    error: '#e11d48',
    diffAdd: '#10b981',
    diffDel: '#e11d48',
    diffHunk: '#7c3aed',
    planBadge: '#d97706',
    buildBadge: '#4f46e5',
    badgeFg: '#ffffff',
    barFill: '#6366f1',
    barEmpty: '#9ca3af',
  },
  nord: {
    accent: '#5e81ac',
    border: '#4c566a',
    prompt: '#88c0d0',
    muted: '#6c7a96',
    info: '#5e81ac',
    success: '#8fbcbb',
    warn: '#d08770',
    error: '#bf616a',
    diffAdd: '#a3be8c',
    diffDel: '#bf616a',
    diffHunk: '#b48ead',
    planBadge: '#d08770',
    buildBadge: '#5e81ac',
    badgeFg: '#eceff4',
    barFill: '#5e81ac',
    barEmpty: '#4c566a',
  },
  dracula: {
    accent: '#9333ea',
    border: '#ec4899',
    prompt: '#db2777',
    muted: '#7e22ce',
    info: '#a855f7',
    success: '#16a34a',
    warn: '#ea580c',
    error: '#dc2626',
    diffAdd: '#16a34a',
    diffDel: '#dc2626',
    diffHunk: '#ec4899',
    planBadge: '#ec4899',
    buildBadge: '#9333ea',
    badgeFg: '#ffffff',
    barFill: '#ec4899',
    barEmpty: '#6b21a8',
  },
  gruvbox: {
    accent: '#b45309',
    border: '#d97706',
    prompt: '#65a30d',
    muted: '#78716c',
    info: '#0f766e',
    success: '#65a30d',
    warn: '#ea580c',
    error: '#b91c1c',
    diffAdd: '#65a30d',
    diffDel: '#b91c1c',
    diffHunk: '#b45309',
    planBadge: '#ea580c',
    buildBadge: '#b45309',
    badgeFg: '#fef3c7',
    barFill: '#d97706',
    barEmpty: '#78716c',
  },
  sunset: {
    accent: '#e11d48',
    border: '#f97316',
    prompt: '#ea580c',
    muted: '#78716c',
    info: '#e11d48',
    success: '#16a34a',
    warn: '#f59e0b',
    error: '#991b1b',
    diffAdd: '#16a34a',
    diffDel: '#e11d48',
    diffHunk: '#f97316',
    planBadge: '#f97316',
    buildBadge: '#e11d48',
    badgeFg: '#ffffff',
    barFill: '#f97316',
    barEmpty: '#a8a29e',
  },
  'high-contrast': {
    accent: '#00bcd4',
    border: '#00bcd4',
    prompt: '#00c853',
    muted: '#757575',
    info: '#00bcd4',
    success: '#00c853',
    warn: '#ffab00',
    error: '#ff1744',
    diffAdd: '#00c853',
    diffDel: '#ff1744',
    diffHunk: '#d500f9',
    planBadge: '#ffab00',
    buildBadge: '#00bcd4',
    badgeFg: '#000000',
    barFill: '#00c853',
    barEmpty: '#757575',
  },
  mono: {
    accent: 'none',
    border: 'none',
    prompt: 'none',
    muted: 'none',
    info: 'none',
    success: 'none',
    warn: 'none',
    error: 'none',
    diffAdd: 'none',
    diffDel: 'none',
    diffHunk: 'none',
    planBadge: 'none',
    buildBadge: 'none',
    badgeFg: 'none',
    barFill: 'none',
    barEmpty: 'none',
  },
}

function renderThemePreview(ctx: Context): void {
  const sample = [
    `${ctx.ui.badge(' BUILD ', 'buildBadge')} ${ctx.ui.badge(' PLAN ', 'planBadge')}  ${ctx.ui.colorize('accent', `● ${t(ctx, 'theme.sample.accent')}`)}  ${ctx.ui.colorize('prompt', `❯ ${t(ctx, 'theme.sample.prompt')}`)}`,
    [
      ctx.ui.colorize('info', `ℹ ${t(ctx, 'theme.sample.info')}`),
      ctx.ui.colorize('success', `✓ ${t(ctx, 'theme.sample.success')}`),
      ctx.ui.colorize('warn', `⚠ ${t(ctx, 'theme.sample.warn')}`),
      ctx.ui.colorize('error', `✗ ${t(ctx, 'theme.sample.error')}`),
    ].join(' · '),
    `${t(ctx, 'theme.sample.context')}: ${ctx.ui.progressBar(0.45)} %45 · ${ctx.ui.progressBar(0.85)} %85`,
    ctx.ui.diff(`@@ -1,2 +1,2 @@\n-${t(ctx, 'theme.sample.old_line')}\n+${t(ctx, 'theme.sample.new_line')}`),
  ].join('\n')
  ctx.ui.panel(t(ctx, 'theme.preview_title', { theme: ctx.ui.activeTheme }), sample)
}

/**
 * Plugin providing built-in terminal color themes, `/theme` command, and `/theme <Tab>` completion (D-64).
 * Disabling this plugin removes its themes via `ctx.effect` and reverts cleanly to `default`.
 */
export const uiThemesPlugin = {
  name: 'ui-themes',
  inject: ['ui', 'commands'] as const,
  apply(ctx: Context) {
    for (const [name, palette] of Object.entries(BUILTIN_THEMES)) {
      ctx.ui.registerTheme(name, palette)
    }

    ctx.ui.registerCompleter((line) => {
      const m = line.match(/^\/theme\s+([^\s]*)$/)
      if (!m) return undefined
      const prefix = m[1] ?? ''
      const candidates = [...ctx.ui.listThemes(), 'preview'].filter((t) =>
        t.startsWith(prefix),
      )
      return { items: candidates, replace: prefix }
    })

    ctx.commands.register({
      name: 'theme',
      usage: lt(ctx, 'theme.cmd.usage'),
      description: lt(ctx, 'theme.cmd.desc'),
      run(args) {
        const parts = args.trim().split(/\s+/).filter(Boolean)
        const target = parts[0]
        const save = parts.includes('--save') || parts.includes('save')

        if (!target) {
          const active = ctx.ui.activeTheme
          const lines = ctx.ui.listThemes().map((name) => {
            const mark = name === active ? '★ ' : '  '
            return `${mark}${name}`
          })
          ctx.ui.panel(
            t(ctx, 'theme.list_title', { active }),
            `${lines.join('\n')}\n\n${t(ctx, 'theme.usage_hint')}`,
          )
          return
        }

        if (target === 'preview') {
          renderThemePreview(ctx)
          return
        }

        try {
          ctx.ui.setTheme(target, { save })
          ctx.ui.success(
            t(ctx, save ? 'theme.switched_saved' : 'theme.switched', { theme: target }),
          )
          renderThemePreview(ctx)
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          ctx.ui.error(msg)
        }
      },
    })
  },
}

export default uiThemesPlugin
