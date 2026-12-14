import { Context, Service } from 'cordis'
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
      description: 'Kullanılabilir slash komutlarını listeler',
      run: () => {
        const lines = ctx.commands.list().map((cmd) => {
          const aliasPart =
            cmd.aliases && cmd.aliases.length > 0
              ? ` (${cmd.aliases.map((a) => `/${a}`).join(', ')})`
              : ''
          const usagePart = cmd.usage ? ` ${cmd.usage}` : ''
          return `  /${cmd.name}${usagePart}${aliasPart} — ${cmd.description}`
        })
        ctx.ui.panel('Komutlar', lines.join('\n'))
      },
    })

    ctx.commands.register({
      name: 'clear',
      aliases: ['cls'],
      usage: '[screen]',
      description: 'Ekranı ve konuşma geçmişini temizler (`/clear screen` yalnızca ekranı temizler)',
      run: (args) => {
        const screenOnly = args.trim().toLowerCase() === 'screen'
        ctx.ui.clearScreen()
        if (screenOnly) {
          ctx.ui.success('Ekran temizlendi (konuşma geçmişi korundu).')
          return
        }
        ctx.context.clear()
        ctx.ui.banner('plugsh', [
          `tema: ${ctx.ui.activeTheme} · mod: ${ctx.agents.active || 'build'} · oturum: ${ctx.session.id}`,
          `workspace: ${ctx.config.paths.workspace}`,
        ])
        ctx.ui.success('Ekran ve konuşma geçmişi temizlendi.')
      },
    })

    ctx.commands.register({
      name: 'tools',
      description: 'Aktif profilde kullanılabilen araçları listeler',
      run: () => {
        const list = ctx.tools.list()
        if (list.length === 0) {
          ctx.ui.info('Kayıtlı aktif araç yok.')
          return
        }
        const lines = list.map(
          (t) => `  ${t.name} [${t.tags.join(', ')}] — ${t.description}`,
        )
        ctx.ui.panel(`Araçlar (${list.length})`, lines.join('\n'))
      },
    })

    ctx.commands.register({
      name: 'mode',
      usage: '[ad]',
      description: 'Aktif çalışma modunu (plan/build) gösterir veya değiştirir (Shift+Tab)',
      run: (args) => {
        const target = args.trim()
        const primaries = ctx.agents.list('primary')
        if (!target) {
          const lines = primaries.map((a) => {
            const mark = a.name === ctx.agents.active ? '★ ' : '  '
            return `${mark}${a.name} — ${a.description}`
          })
          ctx.ui.panel('Modlar (Shift+Tab ile geçiş)', lines.join('\n'))
          return
        }
        try {
          ctx.agents.setActive(target)
          ctx.ui.success(ctx.i18n ? ctx.i18n.t('repl.mode.switched', { mode: target }) : `mod: ${target}`)
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          ctx.ui.error(msg)
        }
      },
    })

    ctx.commands.register({
      name: 'model',
      usage: '[id | auto]',
      description: 'Katalogdaki modelleri listeler veya bir modeli sabitler',
      run: (args) => {
        const arg = args.trim()
        if (arg === 'auto' || arg === 'clear' || arg === 'none') {
          ctx.llm.pin(undefined)
          ctx.ui.success('Model sabitlemesi kaldırıldı (otomatik seçim aktif).')
          return
        }
        if (arg) {
          const found = ctx.llm.models().find((m) => m.id === arg)
          if (!found) {
            ctx.ui.error(`Model katalogda bulunamadı: ${arg}`)
            return
          }
          ctx.llm.pin(found.id)
          ctx.ui.success(`Model sabitlendi: ${found.id} (${found.provider})`)
          return
        }

        const models = ctx.llm.models()
        if (models.length === 0) {
          ctx.ui.warn('Model kataloğu boş. Ollama çalışıyor mu?')
          return
        }
        const pinned = ctx.llm.pinned
        const lines = models.map((m) => {
          const mark = m.id === pinned ? '★ ' : '  '
          const caps = m.caps.length > 0 ? m.caps.join(', ') : 'yetenek yok'
          const localTag = m.local ? ' · yerel' : ''
          return `${mark}${m.id} (${m.provider}) · ${m.context} tok · [${caps}]${localTag}`
        })
        ctx.ui.panel(`Modeller (${models.length})`, lines.join('\n'))
      },
    })

    ctx.commands.register({
      name: 'plugins',
      usage: '[on <ad> | off <ad>]',
      description: 'Eklentileri listeler, açar veya kapatır',
      run: async (args) => {
        const parts = args.trim().split(/\s+/).filter(Boolean)
        const sub = parts[0]
        const target = parts[1]

        if (sub === 'on' && target) {
          try {
            await ctx.plugins.enable(target)
            ctx.ui.success(`Eklenti açıldı: ${target}`)
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err)
            ctx.ui.error(`Eklenti açılamadı (${target}): ${msg}`)
          }
          return
        }

        if (sub === 'off' && target) {
          try {
            await ctx.plugins.disable(target)
            ctx.ui.success(`Eklenti kapatıldı: ${target}`)
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err)
            ctx.ui.error(`Eklenti kapatılamadı (${target}): ${msg}`)
          }
          return
        }

        const statuses = ctx.plugins.list()
        const lines = statuses.map((p) => {
          const badge =
            p.state === 'active'
              ? ctx.ui.c.green('● aktif')
              : p.state === 'failed'
                ? ctx.ui.c.red('✗ hatalı')
                : ctx.ui.c.dim('○ kapalı')
          const req = p.required ? ' (zorunlu)' : ''
          const errPart = p.error ? ` — ${p.error}` : ''
          return `  ${p.name}${req} · ${badge}${errPart}`
        })
        ctx.ui.panel(`Eklentiler (${statuses.length})`, lines.join('\n'))
      },
    })

    ctx.commands.register({
      name: 'trust',
      usage: '[revoke]',
      description: 'Proje güven durumunu gösterir veya güveni geri alır',
      run: (args) => {
        const cfg = ctx.config
        if (!(cfg instanceof ConfigFsService)) {
          ctx.ui.info(`Proje güveni: ${cfg.projectTrusted ? 'güvenilir' : 'güvenilmiyor'}`)
          return
        }
        if (args.trim() === 'revoke') {
          const removed = cfg.revokeProjectTrust()
          if (removed) {
            ctx.ui.success(
              'Proje güveni geri alındı. Değişiklik bir sonraki başlatmada tam olarak geçerli olur.',
            )
          } else {
            ctx.ui.info('Bu proje zaten güvenilen projeler listesinde değildi.')
          }
          return
        }
        const status = cfg.getTrustStatus()
        const lines = [
          `Workspace:  ${status.workspace}`,
          `Durum:      ${status.state}${status.persisted ? ' (kalıcı)' : ''}`,
          `Onaylılar:  ${status.approvedFiles.length > 0 ? status.approvedFiles.join(', ') : '(yok)'}`,
          ...(status.ignoredFiles.length > 0
            ? [`Yok sayılan: ${status.ignoredFiles.join(', ')}`]
            : []),
        ]
        ctx.ui.panel('Proje Güveni', lines.join('\n'))
      },
    })

    ctx.commands.register({
      name: 'compact',
      usage: '[odak | undo]',
      description: 'Konuşma geçmişini özetler veya son özetlemeyi geri alır',
      run: async (args) => {
        const trimmed = args.trim()
        if (trimmed === 'undo') {
          const restored = await ctx.context.undoCompact()
          if (restored) {
            ctx.ui.success('Son compaction geri alındı; özgün mesajlar geri yüklendi.')
          } else {
            ctx.ui.info('Geri alınacak bir compaction kaydı yok.')
          }
          return
        }
        const didCompact = await ctx.context.compact({
          force: true,
          focus: trimmed || undefined,
        })
        if (!didCompact) {
          ctx.ui.info('Özetlenecek yeterli geçmiş yok.')
        }
      },
    })

    ctx.commands.register({
      name: 'context',
      usage: '[pipeline | dump]',
      description: 'Bağlam token dağılımını, pipeline adımlarını gösterir veya son isteği diske yazar',
      run: async (args) => {
        const sub = args.trim().toLowerCase()
        if (sub === 'dump') {
          const dumpedPath = await ctx.context.dumpLastRequest()
          ctx.ui.success(`Son istek yazıldı: ${dumpedPath}`)
          return
        }

        const info = await ctx.context.inspect(ctx.agents.active || 'build')

        if (sub === 'pipeline') {
          if (info.pipelineSteps.length === 0) {
            ctx.ui.info('Kayıtlı pipeline adımı yok.')
            return
          }
          const lines = info.pipelineSteps.map((s) => {
            const metric =
              s.lastDurationMs !== undefined
                ? ` · ${s.lastDurationMs.toFixed(1)} ms · Δ ${Math.round((s.lastDeltaChars ?? 0) / 4)} tok`
                : ' · (henüz çalışmadı)'
            return `  [${s.stage}] #${s.order} ${s.id}${metric}`
          })
          ctx.ui.panel('Context Pipeline', lines.join('\n'))
          return
        }

        const sectionLines = info.systemSections.map(
          (s) => `    ${s.id} (${s.kind}, #${s.order}): ~${s.tokens} tok (${s.chars} karakter)`,
        )
        const lines = [
          `Pencere:     ${formatTokensShort(info.estimatedTotal)} / ${formatTokensShort(info.window)} tok (eşik: %${Math.round(info.compactAt * 100)})`,
          `Araçlar:     ~${info.toolsTokens} tok`,
          `Geçmiş:      ~${info.historyTokens} tok`,
          `Son görünüm: ~${info.lastViewTokens} tok`,
          'System prompt bölümleri:',
          ...(sectionLines.length > 0 ? sectionLines : ['    (yok)']),
        ]
        ctx.ui.panel('Bağlam Özeti', lines.join('\n'))
      },
    })

    ctx.commands.register({
      name: 'sessions',
      description: 'Bu workspace için kayıtlı oturumları listeler',
      run: () => {
        const list = ctx.session.list({ workspace: ctx.config.paths.workspace })
        if (list.length === 0) {
          ctx.ui.info('Kayıtlı oturum bulunamadı.')
          return
        }
        const lines = list.slice(0, 15).map((s) => {
          const date = new Date(s.updatedAt).toISOString().replace('T', ' ').slice(0, 16)
          const mark = s.id === ctx.session.id ? '● ' : '  '
          return `${mark}${s.id} · ${date} · profil: ${s.profile}\n    devam: plugsh --resume ${s.id}`
        })
        ctx.ui.panel(`Oturumlar (${list.length})`, lines.join('\n'))
      },
    })

    ctx.commands.register({
      name: 'tmp',
      description: 'Bu oturumun geçici çıktı (tmp) klasörünü gösterir',
      run: () => {
        ctx.ui.info(`Oturum tmp klasörü: ${ctx.tmp.root}`)
      },
    })

    ctx.commands.register({
      name: 'retry',
      description: 'Son başarısız veya kesilmiş kullanıcı mesajını yeniden dener',
      run: async () => {
        await ctx.agent.retry()
      },
    })

    ctx.commands.register({
      name: 'exit',
      aliases: ['quit', 'q'],
      description: 'Oturumdan çıkar',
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
        ctx.logger('repl').warn(`repl:before-prompt hatası: ${msg}`)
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
          ctx.ui.info(`mod: ${next.name}`)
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
