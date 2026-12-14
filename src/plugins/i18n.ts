import type { Context } from 'cordis'
import type { LocaleMessages } from '../core/i18n.ts'

export interface I18nConfig {
  locale: string
}

export const DEFAULT_I18N_CONFIG: I18nConfig = {
  locale: 'tr',
}

export const TR_MESSAGES: LocaleMessages = {
  // i18n / /lang
  'i18n.cmd.desc': 'Arayüz dilini listeler veya değiştirir',
  'i18n.active': 'Aktif dil: {locale}',
  'i18n.list.header': 'Kayıtlı diller:',
  'i18n.switched': 'Arayüz dili değiştirildi: {locale}',
  'i18n.saved': 'Arayüz dili kaydedildi ({locale}): plugins/i18n.json',
  'i18n.unknown': "Bilinmeyen dil: '{locale}'. Mevcut diller: {available}",

  // REPL & commands
  'repl.banner.subtitle': 'Eklenti tabanlı CLI kodlama ajanı',
  'repl.banner.hint': 'Komutlar için /help, mod değişimi için Shift+Tab, çıkmak için /exit yazın.',
  'repl.cmd.help.desc': 'Kullanılabilir slash komutlarını listeler',
  'repl.cmd.clear.desc': 'Ekranı ve konuşma geçmişini temizler (`/clear screen` yalnızca ekranı temizler)',
  'repl.cmd.tools.desc': 'Aktif profilde kullanılabilen araçları listeler',
  'repl.cmd.mode.desc': 'Aktif çalışma modunu (plan/build) gösterir veya değiştirir (Shift+Tab)',
  'repl.cmd.model.desc': 'Katalogdaki modelleri listeler veya bir modeli sabitler',
  'repl.cmd.plugins.desc': 'Eklentileri listeler, açar veya kapatır',
  'repl.cmd.trust.desc': 'Proje güven durumunu gösterir veya güveni geri alır',
  'repl.cmd.compact.desc': 'Konuşma geçmişini özetler veya son özetlemeyi geri alır',
  'repl.cmd.context.desc': 'Bağlam token dağılımını, pipeline adımlarını gösterir veya son isteği diske yazar',
  'repl.cmd.sessions.desc': 'Bu workspace için kayıtlı oturumları listeler',
  'repl.cmd.tmp.desc': 'Bu oturumun geçici çıktı (tmp) klasörünü gösterir',
  'repl.cmd.retry.desc': 'Son başarısız veya kesilmiş kullanıcı mesajını yeniden dener',
  'repl.cmd.exit.desc': 'Oturumdan çıkar',
  'repl.cleared.screen': 'Ekran temizlendi (konuşma geçmişi korundu).',
  'repl.cleared.all': 'Ekran ve konuşma geçmişi temizlendi.',
  'repl.mode.active': 'Aktif mod: {mode} (mevcut: {available})',
  'repl.mode.switched': 'Mod değiştirildi: {mode}',
  'repl.mode.unknown': "Bilinmeyen mod: '{mode}'. Mevcut modlar: {available}",
  'repl.bye': 'Görüşmek üzere.',

  // Permissions
  'perm.panel.title': 'İzin onayı: {tool}',
  'perm.panel.agent': 'Ajan: {agent}',
  'perm.panel.subject': 'Konu: {subject}',
  'perm.choice.yes': 'Evet',
  'perm.choice.no': 'Hayır',
  'perm.choice.session': 'Oturum boyunca evet',
  'perm.prompt.question': 'Bu araç çağrısına izin verilsin mi?',
  'perm.denied.rule': 'İzin kuralı tarafından reddedildi: {rule}',
  'perm.denied.noninteractive': 'Etkileşimsiz modda onay verilemiyor; allow listesine ekleyin ya da --yes kullanın.',
  'perm.denied.user': 'Kullanıcı reddetti',
  'perm.not_loaded': 'İzin katmanı yüklü değil; bu araç çalıştırılamaz',

  // Agent loop
  'agent.max_steps': 'Maksimum adım sınırına ({maxSteps}) ulaşıldı.',
  'agent.interrupted': '[kullanıcı tarafından kesildi]',
  'agent.disconnected': '[bağlantı kesildi]',
  'agent.subagent.started': '{name} başlatıldı',
  'agent.subagent.report': 'Alt-ajan raporu: {name}',
  'agent.subagent.aborted': '[{name}] iptal edildi',
  'agent.subagent.error': '[{name}] hata: {error}',
  'agent.no_prev_msg': 'Yeniden denenecek önceki kullanıcı mesajı yok.',
  'llm.catalog.empty':
    'Model kataloğu boş. Yerel Ollama başlatın ya da OpenRouter (OPENROUTER_API_KEY + plugins/openrouter.json) veya OpenAI uyumlu bir API (plugins/openai-compat.json — DeepSeek, vLLM vb.) bağlayın. Ayarları tarayıcıdan düzenlemek için /dashboard kullanabilirsiniz.',
}

export const EN_MESSAGES: LocaleMessages = {
  // i18n / /lang
  'i18n.cmd.desc': 'List or switch the interface language',
  'i18n.active': 'Active language: {locale}',
  'i18n.list.header': 'Registered languages:',
  'i18n.switched': 'Interface language switched to: {locale}',
  'i18n.saved': 'Interface language saved ({locale}): plugins/i18n.json',
  'i18n.unknown': "Unknown language: '{locale}'. Available: {available}",

  // REPL & commands
  'repl.banner.subtitle': 'Plugin-based CLI coding agent',
  'repl.banner.hint': 'Type /help for commands, Shift+Tab to switch mode, /exit to quit.',
  'repl.cmd.help.desc': 'List available slash commands',
  'repl.cmd.clear.desc': 'Clear screen and conversation history (`/clear screen` keeps history)',
  'repl.cmd.tools.desc': 'List tools available in the active profile',
  'repl.cmd.mode.desc': 'Show or switch active working mode (plan/build, Shift+Tab)',
  'repl.cmd.model.desc': 'List catalog models or pin a model',
  'repl.cmd.plugins.desc': 'List, enable, or disable plugins at runtime',
  'repl.cmd.trust.desc': 'Show project trust status or revoke trust',
  'repl.cmd.compact.desc': 'Summarize conversation history or undo last compaction',
  'repl.cmd.context.desc': 'Show context token breakdown, pipeline steps, or dump last request',
  'repl.cmd.sessions.desc': 'List saved sessions for this workspace',
  'repl.cmd.tmp.desc': 'Show the temporary output directory for this session',
  'repl.cmd.retry.desc': 'Retry the last failed or interrupted user message',
  'repl.cmd.exit.desc': 'Exit the session',
  'repl.cleared.screen': 'Screen cleared (conversation history preserved).',
  'repl.cleared.all': 'Screen and conversation history cleared.',
  'repl.mode.active': 'Active mode: {mode} (available: {available})',
  'repl.mode.switched': 'Mode switched to: {mode}',
  'repl.mode.unknown': "Unknown mode: '{mode}'. Available modes: {available}",
  'repl.bye': 'Goodbye.',

  // Permissions
  'perm.panel.title': 'Permission approval: {tool}',
  'perm.panel.agent': 'Agent: {agent}',
  'perm.panel.subject': 'Subject: {subject}',
  'perm.choice.yes': 'Yes',
  'perm.choice.no': 'No',
  'perm.choice.session': 'Allow for session',
  'perm.prompt.question': 'Allow this tool call?',
  'perm.denied.rule': 'Denied by permission rule: {rule}',
  'perm.denied.noninteractive': 'Denied in non-interactive mode (add to allow list or pass --yes).',
  'perm.denied.user': 'Denied by user',
  'perm.not_loaded': 'Permission layer is not loaded; this tool cannot run',

  // Agent loop
  'agent.max_steps': 'Maximum step limit ({maxSteps}) reached.',
  'agent.interrupted': '[interrupted by user]',
  'agent.disconnected': '[connection lost]',
  'agent.subagent.started': '{name} started',
  'agent.subagent.report': 'Subagent report: {name}',
  'agent.subagent.aborted': '[{name}] aborted',
  'agent.subagent.error': '[{name}] error: {error}',
  'agent.no_prev_msg': 'No previous user message to retry.',
  'llm.catalog.empty':
    'Model catalog is empty. Start local Ollama, or connect OpenRouter (OPENROUTER_API_KEY + plugins/openrouter.json) or an OpenAI-compatible API (plugins/openai-compat.json — DeepSeek, vLLM, etc.). Run /dashboard to edit configs in your browser.',
}

export interface I18nPluginOptions {
  cliLocale?: string
}

/**
 * Built-in i18n plugin (D-91): registers `tr` and `en` dictionaries, applies
 * configured/env/CLI locale, and provides `/lang [code [--save] | list]` + Tab completion.
 */
export function createI18nPlugin(opts: I18nPluginOptions = {}) {
  return {
    name: 'i18n',
    inject: ['i18n', 'config', 'commands', 'ui'] as const,
    apply(ctx: Context) {
      ctx.i18n.registerLocale('tr', TR_MESSAGES, { label: 'Türkçe' })
      ctx.i18n.registerLocale('en', EN_MESSAGES, { label: 'English' })

      const cfg = ctx.config.load<I18nConfig>('i18n', DEFAULT_I18N_CONFIG)
      const desired = opts.cliLocale ?? process.env.PLUGSH_LANG ?? cfg.locale
      if (desired && ctx.i18n.hasLocale(desired)) {
        ctx.i18n.setLocale(desired)
      }

      ctx.commands.register({
        name: 'lang',
        aliases: ['locale'],
        usage: '[kod [--save] | list]',
        description: ctx.i18n.t('i18n.cmd.desc'),
        run(rawArgs: string) {
          const tokens = rawArgs.trim().split(/\s+/).filter(Boolean)
          if (tokens.length === 0 || tokens[0] === 'list') {
            ctx.ui.info(ctx.i18n.t('i18n.active', { locale: ctx.i18n.locale }))
            const list = ctx.i18n.listLocales()
            const lines = list.map((l) => {
              const mark = l.code === ctx.i18n.locale ? '*' : ' '
              return `${mark} ${l.code.padEnd(6)} ${l.label} (${l.keys})`
            })
            ctx.ui.info(`${ctx.i18n.t('i18n.list.header')}\n${lines.join('\n')}`)
            return
          }

          const save = tokens.includes('--save')
          const target = tokens.find((tok) => !tok.startsWith('-'))
          if (!target) {
            ctx.ui.info(ctx.i18n.t('i18n.active', { locale: ctx.i18n.locale }))
            return
          }

          if (!ctx.i18n.setLocale(target)) {
            const avail = ctx.i18n.listLocales().map((l) => l.code).join(', ')
            ctx.ui.error(ctx.i18n.t('i18n.unknown', { locale: target, available: avail }))
            return
          }

          if (save) {
            ctx.config.save('i18n', { locale: ctx.i18n.locale }, 'global')
            ctx.ui.success(ctx.i18n.t('i18n.saved', { locale: ctx.i18n.locale }))
          } else {
            ctx.ui.success(ctx.i18n.t('i18n.switched', { locale: ctx.i18n.locale }))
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
