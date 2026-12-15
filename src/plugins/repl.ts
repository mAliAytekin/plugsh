import { Context, Service } from 'cordis'
import { lt, resolveText, t } from '../core/i18n.ts'
import { ConfigFsService } from './config-fs.ts'
import { formatTokensShort } from './context-manager.ts'
import { CYCLE_MODE, INTERRUPT } from './ui.ts'

export class ReplService extends Service {
  static inject = [
    'ui',
    'commands',
    'tools',
    'agents',
    'plugins',
    'llm',
    'context',
    'agent',
    'config',
    'session',
    'tmp',
    'i18n',
  ]

  private readonly ownCtx: Context

  constructor(ctx: Context) {
    super(ctx, 'repl')
    this.ownCtx = ctx
    this.registerBuiltinCommands()
  }

  private registerBuiltinCommands(): void {
    const ctx = this.ownCtx

    ctx.commands.register({
      name: 'help',
      aliases: ['?'],
      description: lt(ctx, 'repl.cmd.help.desc'),
      run: () => {
        const lines = ctx.commands.list().map((cmd) => {
          const aliasPart =
            cmd.aliases && cmd.aliases.length > 0
              ? ` (${cmd.aliases.map((a) => `/${a}`).join(', ')})`
              : ''
          const usage = resolveText(cmd.usage)
          const usagePart = usage ? ` ${usage}` : ''
          return `  /${cmd.name}${usagePart}${aliasPart} — ${resolveText(cmd.description)}`
        })
        ctx.ui.panel(t(ctx, 'repl.help.title'), lines.join('\n'))
      },
    })

    ctx.commands.register({
      name: 'clear',
      aliases: ['cls'],
      usage: '[screen]',
      description: lt(ctx, 'repl.cmd.clear.desc'),
      run: (args) => {
        const screenOnly = args.trim().toLowerCase() === 'screen'
        ctx.ui.clearScreen()
        if (screenOnly) {
          ctx.ui.success(t(ctx, 'repl.cleared.screen'))
          return
        }
        ctx.context.clear()
        ctx.ui.banner('plugsh', [
          t(ctx, 'repl.clear.banner', {
            theme: ctx.ui.activeTheme,
            mode: ctx.agents.active || 'build',
            session: ctx.session.id,
          }),
          t(ctx, 'repl.banner.workspace', { path: ctx.config.paths.workspace }),
        ])
        ctx.ui.success(t(ctx, 'repl.cleared.all'))
      },
    })

    ctx.commands.register({
      name: 'tools',
      description: lt(ctx, 'repl.cmd.tools.desc'),
      run: () => {
        const list = ctx.tools.list()
        if (list.length === 0) {
          ctx.ui.info(t(ctx, 'repl.tools.none'))
          return
        }
        const lines = list.map(
          (tool) => `  ${tool.name} [${tool.tags.join(', ')}] — ${tool.description}`,
        )
        ctx.ui.panel(t(ctx, 'repl.tools.title', { count: list.length }), lines.join('\n'))
      },
    })

    ctx.commands.register({
      name: 'mode',
      usage: lt(ctx, 'repl.cmd.mode.usage'),
      description: lt(ctx, 'repl.cmd.mode.desc'),
      run: (args) => {
        const target = args.trim()
        const primaries = ctx.agents.list('primary')
        if (!target) {
          const lines = primaries.map((a) => {
            const mark = a.name === ctx.agents.active ? '★ ' : '  '
            return `${mark}${a.name} — ${resolveText(a.description)}`
          })
          ctx.ui.panel(t(ctx, 'repl.mode.title'), lines.join('\n'))
          return
        }
        try {
          ctx.agents.setActive(target)
          ctx.ui.success(t(ctx, 'repl.mode.switched', { mode: target }))
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          ctx.ui.error(msg)
        }
      },
    })

    ctx.commands.register({
      name: 'model',
      usage: '[id | auto]',
      description: lt(ctx, 'repl.cmd.model.desc'),
      run: (args) => {
        const arg = args.trim()
        if (arg === 'auto' || arg === 'clear' || arg === 'none') {
          ctx.llm.pin(undefined)
          ctx.ui.success(t(ctx, 'repl.model.unpinned'))
          return
        }
        if (arg) {
          const found = ctx.llm.models().find((m) => m.id === arg)
          if (!found) {
            ctx.ui.error(t(ctx, 'llm.model_not_found', { model: arg }))
            return
          }
          ctx.llm.pin(found.id)
          ctx.ui.success(t(ctx, 'repl.model.pinned', { model: found.id, provider: found.provider }))
          return
        }

        const models = ctx.llm.models()
        if (models.length === 0) {
          ctx.ui.warn(t(ctx, 'llm.catalog.empty'))
          return
        }
        const pinned = ctx.llm.pinned
        const lines = models.map((m) => {
          const mark = m.id === pinned ? '★ ' : '  '
          const caps = m.caps.length > 0 ? m.caps.join(', ') : t(ctx, 'repl.model.no_caps')
          const localTag = m.local ? ` · ${t(ctx, 'repl.model.local')}` : ''
          return `${mark}${m.id} (${m.provider}) · ${m.context} tok · [${caps}]${localTag}`
        })
        ctx.ui.panel(t(ctx, 'repl.model.title', { count: models.length }), lines.join('\n'))
      },
    })

    ctx.commands.register({
      name: 'plugins',
      usage: lt(ctx, 'repl.cmd.plugins.usage'),
      description: lt(ctx, 'repl.cmd.plugins.desc'),
      run: async (args) => {
        const parts = args.trim().split(/\s+/).filter(Boolean)
        const sub = parts[0]
        const target = parts[1]

        if (sub === 'on' && target) {
          try {
            await ctx.plugins.enable(target)
            ctx.ui.success(t(ctx, 'repl.plugins.enabled', { name: target }))
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err)
            ctx.ui.error(t(ctx, 'repl.plugins.enable_failed', { name: target, error: msg }))
          }
          return
        }

        if (sub === 'off' && target) {
          try {
            await ctx.plugins.disable(target)
            ctx.ui.success(t(ctx, 'repl.plugins.disabled', { name: target }))
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err)
            ctx.ui.error(t(ctx, 'repl.plugins.disable_failed', { name: target, error: msg }))
          }
          return
        }

        const statuses = ctx.plugins.list()
        const lines = statuses.map((p) => {
          const badge =
            p.state === 'active'
              ? ctx.ui.c.green(`● ${t(ctx, 'repl.plugins.state.active')}`)
              : p.state === 'failed'
                ? ctx.ui.c.red(`✗ ${t(ctx, 'repl.plugins.state.failed')}`)
                : ctx.ui.c.dim(`○ ${t(ctx, 'repl.plugins.state.disabled')}`)
          const req = p.required ? ` (${t(ctx, 'repl.plugins.required')})` : ''
          const errPart = p.error ? ` — ${p.error}` : ''
          return `  ${p.name}${req} · ${badge}${errPart}`
        })
        ctx.ui.panel(t(ctx, 'repl.plugins.title', { count: statuses.length }), lines.join('\n'))
      },
    })

    ctx.commands.register({
      name: 'trust',
      usage: '[revoke]',
      description: lt(ctx, 'repl.cmd.trust.desc'),
      run: (args) => {
        const cfg = ctx.config
        if (!(cfg instanceof ConfigFsService)) {
          ctx.ui.info(t(ctx, cfg.projectTrusted ? 'repl.trust.trusted' : 'repl.trust.untrusted'))
          return
        }
        if (args.trim() === 'revoke') {
          const removed = cfg.revokeProjectTrust()
          if (removed) {
            ctx.ui.success(t(ctx, 'repl.trust.revoked'))
          } else {
            ctx.ui.info(t(ctx, 'repl.trust.not_listed'))
          }
          return
        }
        const status = cfg.getTrustStatus()
        const lines = [
          t(ctx, 'repl.trust.workspace', { path: status.workspace }),
          t(ctx, 'repl.trust.state', {
            state: status.state,
            persisted: status.persisted ? ` (${t(ctx, 'repl.trust.persisted')})` : '',
          }),
          t(ctx, 'repl.trust.approved', {
            files: status.approvedFiles.length > 0 ? status.approvedFiles.join(', ') : t(ctx, 'common.none'),
          }),
          ...(status.ignoredFiles.length > 0
            ? [t(ctx, 'repl.trust.ignored', { files: status.ignoredFiles.join(', ') })]
            : []),
        ]
        ctx.ui.panel(t(ctx, 'trust.title'), lines.join('\n'))
      },
    })

    ctx.commands.register({
      name: 'compact',
      usage: lt(ctx, 'repl.cmd.compact.usage'),
      description: lt(ctx, 'repl.cmd.compact.desc'),
      run: async (args) => {
        const trimmed = args.trim()
        if (trimmed === 'undo') {
          const restored = await ctx.context.undoCompact()
          if (restored) {
            ctx.ui.success(t(ctx, 'repl.compact.undone'))
          } else {
            ctx.ui.info(t(ctx, 'repl.compact.nothing_to_undo'))
          }
          return
        }
        const didCompact = await ctx.context.compact({
          force: true,
          focus: trimmed || undefined,
        })
        if (!didCompact) {
          ctx.ui.info(t(ctx, 'repl.compact.not_enough'))
        }
      },
    })

    ctx.commands.register({
      name: 'context',
      usage: '[pipeline | dump]',
      description: lt(ctx, 'repl.cmd.context.desc'),
      run: async (args) => {
        const sub = args.trim().toLowerCase()
        if (sub === 'dump') {
          const dumpedPath = await ctx.context.dumpLastRequest()
          ctx.ui.success(t(ctx, 'repl.context.dumped', { path: dumpedPath }))
          return
        }

        const info = await ctx.context.inspect(ctx.agents.active || 'build')

        if (sub === 'pipeline') {
          if (info.pipelineSteps.length === 0) {
            ctx.ui.info(t(ctx, 'repl.context.no_steps'))
            return
          }
          const lines = info.pipelineSteps.map((s) => {
            const metric =
              s.lastDurationMs !== undefined
                ? ` · ${s.lastDurationMs.toFixed(1)} ms · Δ ${Math.round((s.lastDeltaChars ?? 0) / 4)} tok`
                : ` · (${t(ctx, 'repl.context.not_run')})`
            return `  [${s.stage}] #${s.order} ${s.id}${metric}`
          })
          ctx.ui.panel('Context Pipeline', lines.join('\n'))
          return
        }

        const sectionLines = info.systemSections.map(
          (s) => `    ${s.id} (${s.kind}, #${s.order}): ~${s.tokens} tok (${t(ctx, 'repl.context.chars', { count: s.chars })})`,
        )
        const lines = [
          t(ctx, 'repl.context.window', {
            used: formatTokensShort(info.estimatedTotal),
            window: formatTokensShort(info.window),
            percent: Math.round(info.compactAt * 100),
          }),
          t(ctx, 'repl.context.tools', { tokens: info.toolsTokens }),
          t(ctx, 'repl.context.history', { tokens: info.historyTokens }),
          t(ctx, 'repl.context.last_view', { tokens: info.lastViewTokens }),
          t(ctx, 'repl.context.sections'),
          ...(sectionLines.length > 0 ? sectionLines : [`    ${t(ctx, 'common.none')}`]),
        ]
        ctx.ui.panel(t(ctx, 'repl.context.title'), lines.join('\n'))
      },
    })

    ctx.commands.register({
      name: 'sessions',
      description: lt(ctx, 'repl.cmd.sessions.desc'),
      run: () => {
        const list = ctx.session.list({ workspace: ctx.config.paths.workspace })
        if (list.length === 0) {
          ctx.ui.info(t(ctx, 'repl.sessions.none'))
          return
        }
        const lines = list.slice(0, 15).map((s) => {
          const date = new Date(s.updatedAt).toISOString().replace('T', ' ').slice(0, 16)
          const mark = s.id === ctx.session.id ? '● ' : '  '
          return `${mark}${t(ctx, 'repl.sessions.line', { id: s.id, date, profile: s.profile })}`
        })
        ctx.ui.panel(t(ctx, 'repl.sessions.title', { count: list.length }), lines.join('\n'))
      },
    })

    ctx.commands.register({
      name: 'tmp',
      description: lt(ctx, 'repl.cmd.tmp.desc'),
      run: () => {
        ctx.ui.info(t(ctx, 'repl.tmp.path', { path: ctx.tmp.root }))
      },
    })

    ctx.commands.register({
      name: 'retry',
      description: lt(ctx, 'repl.cmd.retry.desc'),
      run: async () => {
        await ctx.agent.retry()
      },
    })

    ctx.commands.register({
      name: 'exit',
      aliases: ['quit', 'q'],
      description: lt(ctx, 'repl.cmd.exit.desc'),
      run: () => ({ exit: true }),
    })
  }

  async start(initialMessage?: string): Promise<void> {
    const ctx = this.ownCtx
    if (initialMessage && initialMessage.trim().length > 0) {
      await ctx.agent.send(initialMessage)
    }

    while (true) {
      try {
        await ctx.parallel('repl:before-prompt')
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        ctx.logger('repl').warn(t(ctx, 'core.listener_error', { event: 'repl:before-prompt', error: msg }))
      }

      ctx.ui.printHeader()
      const line = await ctx.ui.readLine(`${ctx.ui.colorize('prompt', ctx.ui.c.bold('❯'))} `)

      if (line === null) {
        break
      }
      if (line === INTERRUPT) {
        continue
      }
      if (line === CYCLE_MODE) {
        const primaries = ctx.agents.list('primary')
        if (primaries.length > 1) {
          const idx = primaries.findIndex((a) => a.name === ctx.agents.active)
          const next = primaries[(idx + 1) % primaries.length]!
          ctx.agents.setActive(next.name)
          ctx.ui.info(t(ctx, 'repl.mode.cycled', { mode: next.name }))
        }
        continue
      }

      const trimmed = line.trim()
      if (!trimmed) continue

      if (trimmed.startsWith('/')) {
        try {
          const res = await ctx.commands.execute(trimmed, {
            cwd: ctx.config.paths.workspace,
          })
          if (res?.exit) {
            break
          }
          if (res?.prompt) {
            await ctx.agent.send(res.prompt)
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          ctx.ui.error(msg)
        }
        continue
      }

      await ctx.agent.send(trimmed)
    }
  }
}

declare module 'cordis' {
  interface Context {
    repl: ReplService
  }
}
