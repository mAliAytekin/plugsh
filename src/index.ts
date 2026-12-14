import { Context } from 'cordis'
import { AgentRegistry } from './core/agents.ts'
import { CommandRegistry } from './core/commands.ts'
import { I18nService, normalizeLocale } from './core/i18n.ts'
import { LLMService } from './core/llm.ts'
import { PluginManager } from './core/plugins.ts'
import type { PluginCatalogEntry } from './core/plugins.ts'
import { ToolRegistry } from './core/registry.ts'
import { SecretRegistry } from './core/secrets.ts'
import type { HarnessConfig } from './core/types.ts'
import { AgentService } from './plugins/agent-loop.ts'
import { completionGatePlugin } from './plugins/agent/completion-gate.ts'
import { loopGuardPlugin } from './plugins/agent/loop-guard.ts'
import { subagentsPlugin } from './plugins/agent/subagents.ts'
import { ConfigFsService, SessionFsService, TmpFsService } from './plugins/config-fs.ts'
import type { TrustPromptHandlers } from './plugins/config-fs.ts'
import { ContextService } from './plugins/context-manager.ts'
import type { ResumeReport } from './plugins/context-manager.ts'
import { dashboardPlugin } from './plugins/dashboard.ts'
import { createI18nPlugin } from './plugins/i18n.ts'
import { compactSummaryPlugin } from './plugins/context/compact-summary.ts'
import { envInfoPlugin } from './plugins/context/env-info.ts'
import { instructionsPlugin } from './plugins/context/instructions.ts'
import { prunePlugin } from './plugins/context/prune.ts'
import { secretMaskerPlugin } from './plugins/context/secret-masker.ts'
import { stateInjectorPlugin } from './plugins/context/state-injector.ts'
import { taskStatePlugin } from './plugins/context/task-state.ts'
import { truncatePlugin } from './plugins/context/truncate.ts'
import { IdentityService } from './plugins/identity.ts'
import { bifrostPlugin } from './plugins/llm/bifrost.ts'
import { ollamaPlugin } from './plugins/llm/ollama.ts'
import { openaiCompatPlugin } from './plugins/llm/openai-compat.ts'
import { openrouterPlugin } from './plugins/llm/openrouter.ts'
import { routerPlugin } from './plugins/llm/router.ts'
import { visionPlugin } from './plugins/llm/vision.ts'
import { extLoaderPlugin } from './plugins/loaders/ext.ts'
import { mcpLoaderPlugin } from './plugins/loaders/mcp.ts'
import { mdAgentsPlugin } from './plugins/loaders/md-agents.ts'
import { mdCommandsPlugin } from './plugins/loaders/md-commands.ts'
import { skillsPlugin } from './plugins/loaders/skills.ts'
import { memoryPlugin } from './plugins/memory.ts'
import { NotifyService } from './plugins/notify.ts'
import { createPermissionsPlugin } from './plugins/permissions.ts'
import { ReplService } from './plugins/repl.ts'
import { StoreService } from './plugins/store.ts'
import { toolsBasePlugin } from './plugins/tools-base.ts'
import { uiCompleterPlugin } from './plugins/ui-completer.ts'
import { uiThemesPlugin } from './plugins/ui-themes.ts'
import { TerminalUI } from './plugins/ui.ts'
import type { UiOptions } from './plugins/ui.ts'
import { WatchService } from './plugins/watch.ts'
import { WebService } from './plugins/web.ts'

export const VERSION = '0.1.0'

const DEFAULT_PROFILE_PLUGINS = [
  'i18n',
  'context-manager',
  'identity',
  'ollama',
  'bifrost',
  'openrouter',
  'openai-compat',
  'router',
  'env-info',
  'instructions',
  'secret-masker',
  'truncate',
  'prune',
  'state-injector',
  'task-state',
  'compact-summary',
  'permissions',
  'tools-base',
  'agent-loop',
  'loop-guard',
  'completion-gate',
  'memory',
  'vision',
  'md-agents',
  'subagents',
  'md-commands',
  'skills',
  'mcp',
  'store',
  'notify',
  'web',
  'watch',
  'dashboard',
  'ui-themes',
  'ui-completer',
  'ext',
  'repl',
]

export const DEFAULT_HARNESS_CONFIG: HarnessConfig = {
  defaultProfile: 'default',
  defaultMode: 'build',
  profiles: {
    default: {
      plugins: [...DEFAULT_PROFILE_PLUGINS],
    },
    review: {
      plugins: [...DEFAULT_PROFILE_PLUGINS],
      tools: { tags: ['read'] },
    },
  },
  ext: { enabled: true },
  discoveryTimeoutMs: 3000,
}

export interface CliArgs {
  profile?: string
  mode?: string
  model?: string
  lang?: string
  cwd?: string
  prompt?: string
  yes: boolean
  resume?: string | true
  help: boolean
  version: boolean
  message?: string
}

export type ParseArgsResult =
  | { ok: true; args: CliArgs }
  | { ok: false; error: string }

export function parseArgs(argv: string[]): ParseArgsResult {
  const args: CliArgs = {
    yes: false,
    help: false,
    version: false,
  }
  const positional: string[] = []

  const takeValue = (flag: string, i: number): { value: string; nextIdx: number } | null => {
    const next = argv[i + 1]
    if (next === undefined || next.startsWith('-')) {
      return null
    }
    return { value: next, nextIdx: i + 1 }
  }

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]
    if (token === undefined) continue

    if (token === '--') {
      positional.push(...argv.slice(i + 1))
      break
    }

    if (token === '-h' || token === '--help') {
      args.help = true
      continue
    }
    if (token === '-v' || token === '--version') {
      args.version = true
      continue
    }
    if (token === '--yes' || token === '-y') {
      args.yes = true
      continue
    }

    if (token.startsWith('--profile=')) {
      args.profile = token.slice('--profile='.length)
      continue
    }
    if (token === '--profile') {
      const taken = takeValue(token, i)
      if (!taken) return { ok: false, error: '--profile bir değer gerektirir' }
      args.profile = taken.value
      i = taken.nextIdx
      continue
    }

    if (token.startsWith('--mode=')) {
      args.mode = token.slice('--mode='.length)
      continue
    }
    if (token === '--mode') {
      const taken = takeValue(token, i)
      if (!taken) return { ok: false, error: '--mode bir değer gerektirir' }
      args.mode = taken.value
      i = taken.nextIdx
      continue
    }

    if (token.startsWith('--model=')) {
      args.model = token.slice('--model='.length)
      continue
    }
    if (token === '--model') {
      const taken = takeValue(token, i)
      if (!taken) return { ok: false, error: '--model bir değer gerektirir' }
      args.model = taken.value
      i = taken.nextIdx
      continue
    }

    if (token.startsWith('--lang=')) {
      args.lang = token.slice('--lang='.length)
      continue
    }
    if (token === '--lang') {
      const taken = takeValue(token, i)
      if (!taken) return { ok: false, error: '--lang bir değer gerektirir' }
      args.lang = taken.value
      i = taken.nextIdx
      continue
    }

    if (token.startsWith('--cwd=')) {
      args.cwd = token.slice('--cwd='.length)
      continue
    }
    if (token === '--cwd') {
      const taken = takeValue(token, i)
      if (!taken) return { ok: false, error: '--cwd bir değer gerektirir' }
      args.cwd = taken.value
      i = taken.nextIdx
      continue
    }

    if (token.startsWith('-p=')) {
      args.prompt = token.slice('-p='.length)
      continue
    }
    if (token.startsWith('--prompt=')) {
      args.prompt = token.slice('--prompt='.length)
      continue
    }
    if (token === '-p' || token === '--prompt') {
      const taken = takeValue(token, i)
      if (!taken) return { ok: false, error: `${token} bir mesaj gerektirir` }
      args.prompt = taken.value
      i = taken.nextIdx
      continue
    }

    if (token.startsWith('--resume=')) {
      args.resume = token.slice('--resume='.length) || true
      continue
    }
    if (token === '--resume') {
      const next = argv[i + 1]
      if (next !== undefined && !next.startsWith('-')) {
        args.resume = next
        i += 1
      } else {
        args.resume = true
      }
      continue
    }

    if (token.startsWith('-')) {
      return { ok: false, error: `Bilinmeyen seçenek: ${token}` }
    }

    positional.push(token)
  }

  if (positional.length > 0) {
    args.message = positional.join(' ')
  }

  return { ok: true, args }
}

export function formatHelp(lang?: string): string {
  const active = normalizeLocale(lang ?? process.env.DEV_SHELL_LANG ?? 'tr')
  if (active === 'en') {
    return [
      `dsh v${VERSION} — plugin-based CLI coding agent`,
      '',
      'Usage:',
      '  dsh [message]               Start an interactive session',
      '  dsh -p "message"            Run a single non-interactive prompt',
      '',
      'Options:',
      '  --profile=<name>            Profile to load (default: default)',
      '  --mode=<name>               Initial mode (e.g., plan, build)',
      '  --model=<id>                Pin a model (id from router.json)',
      '  --lang=<code>               Interface language (e.g., en, tr)',
      '  --cwd=<path>                Workspace root directory',
      '  --yes, -y                   Auto-approve permission prompts (except deny)',
      '  --resume [id]               Resume a previous session',
      '  -p, --prompt <message>      Send a single-shot prompt',
      '  -h, --help                  Show this help text',
      '  -v, --version               Show version info',
      '',
      'Environment variables:',
      '  DEV_SHELL_HOME              Global config directory (default: ~/.dev-shell-harness)',
      '  DEV_SHELL_LANG              Default interface language (e.g., en, tr)',
      '  NO_COLOR                    Disable colored output',
    ].join('\n')
  }
  return [
    `dsh v${VERSION} — eklenti tabanlı CLI kodlama ajanı`,
    '',
    'Kullanım:',
    '  dsh [mesaj]                 Etkileşimli oturum başlatır',
    '  dsh -p "mesaj"              Tek seferlik, etkileşimsiz çalıştırır',
    '',
    'Seçenekler:',
    '  --profile=<ad>              Kullanılacak profil (varsayılan: default)',
    '  --mode=<ad>                 Başlangıç modu (ör. plan, build)',
    '  --model=<id>                Modeli sabitle (router.json içindeki id)',
    '  --lang=<kod>                Arayüz dili (ör. tr, en)',
    '  --cwd=<yol>                 Workspace kök dizini',
    '  --yes, -y                   İzin sorularını otomatik onayla (deny hariç)',
    '  --resume [id]               Önceki oturuma devam et',
    '  -p, --prompt <mesaj>        Tek seferlik istem gönder',
    '  -h, --help                  Bu yardım metnini gösterir',
    '  -v, --version               Sürüm bilgisini gösterir',
    '',
    'Ortam değişkenleri:',
    '  DEV_SHELL_HOME              Global ayar klasörü (varsayılan: ~/.dev-shell-harness)',
    '  DEV_SHELL_LANG              Varsayılan arayüz dili (ör. tr, en)',
    '  NO_COLOR                    Renkli çıktıyı kapatır',
  ].join('\n')
}

export interface BootstrapOptions {
  args: CliArgs
  globalDir?: string
  catalog?: PluginCatalogEntry[]
  uiOptions?: UiOptions
  trustPrompts?: TrustPromptHandlers
  stdout?: (line: string) => void
  stderr?: (line: string) => void
}

export interface BootstrapResult {
  ctx: Context
  profileName: string
  harnessConfig: HarnessConfig
  failedPlugins: { name: string; error: string }[]
  resumeReport?: ResumeReport
}

export class UnknownProfileError extends Error {
  readonly profile: string
  readonly available: string[]

  constructor(profile: string, available: string[]) {
    super(
      `Bilinmeyen profil: '${profile}'. Mevcut profiller: ${available.length > 0 ? available.join(', ') : '(yok)'}`,
    )
    this.profile = profile
    this.available = available
  }
}

export function buildBuiltinCatalog(args: CliArgs): PluginCatalogEntry[] {
  return [
    { name: 'i18n', component: createI18nPlugin({ cliLocale: args.lang }), source: 'builtin' },
    { name: 'context-manager', component: ContextService, required: true, source: 'builtin' },
    { name: 'identity', component: IdentityService, source: 'builtin' },
    { name: 'ollama', component: ollamaPlugin, source: 'builtin' },
    { name: 'bifrost', component: bifrostPlugin, source: 'builtin' },
    { name: 'openrouter', component: openrouterPlugin, source: 'builtin' },
    { name: 'openai-compat', component: openaiCompatPlugin, source: 'builtin' },
    { name: 'router', component: routerPlugin, source: 'builtin' },
    { name: 'env-info', component: envInfoPlugin, source: 'builtin' },
    { name: 'instructions', component: instructionsPlugin, source: 'builtin' },
    { name: 'secret-masker', component: secretMaskerPlugin, source: 'builtin' },
    { name: 'truncate', component: truncatePlugin, source: 'builtin' },
    { name: 'prune', component: prunePlugin, source: 'builtin' },
    { name: 'state-injector', component: stateInjectorPlugin, source: 'builtin' },
    { name: 'task-state', component: taskStatePlugin, source: 'builtin' },
    { name: 'compact-summary', component: compactSummaryPlugin, source: 'builtin' },
    {
      name: 'permissions',
      component: createPermissionsPlugin({ yes: args.yes }),
      required: true,
      source: 'builtin',
    },
    { name: 'tools-base', component: toolsBasePlugin, source: 'builtin' },
    { name: 'agent-loop', component: AgentService, required: true, source: 'builtin' },
    { name: 'loop-guard', component: loopGuardPlugin, source: 'builtin' },
    { name: 'completion-gate', component: completionGatePlugin, source: 'builtin' },
    { name: 'memory', component: memoryPlugin, source: 'builtin' },
    { name: 'vision', component: visionPlugin, source: 'builtin' },
    { name: 'md-agents', component: mdAgentsPlugin, source: 'builtin' },
    { name: 'subagents', component: subagentsPlugin, source: 'builtin' },
    { name: 'md-commands', component: mdCommandsPlugin, source: 'builtin' },
    { name: 'skills', component: skillsPlugin, source: 'builtin' },
    { name: 'mcp', component: mcpLoaderPlugin, source: 'builtin' },
    { name: 'store', component: StoreService, source: 'builtin' },
    { name: 'notify', component: NotifyService, source: 'builtin' },
    { name: 'web', component: WebService, source: 'builtin' },
    { name: 'watch', component: WatchService, source: 'builtin' },
    { name: 'dashboard', component: dashboardPlugin, source: 'builtin' },
    { name: 'ui-themes', component: uiThemesPlugin, source: 'builtin' },
    { name: 'ui-completer', component: uiCompleterPlugin, source: 'builtin' },
    { name: 'ext', component: extLoaderPlugin, source: 'builtin' },
    { name: 'repl', component: ReplService, required: true, source: 'builtin' },
  ]
}

export async function bootstrap(options: BootstrapOptions): Promise<BootstrapResult> {
  const ctx = new Context()
  try {
    return await initialize(ctx, options)
  } catch (err) {
    await ctx.fiber.dispose()
    throw err
  }
}

async function initialize(ctx: Context, options: BootstrapOptions): Promise<BootstrapResult> {
  const stderr = options.stderr ?? ((line) => process.stderr.write(`${line}\n`))
  const oneShot = options.args.prompt !== undefined

  // 1. Core secrets & i18n registries first
  await ctx.use(SecretRegistry)
  await ctx.use(I18nService)

  // 2. Disk-backed config, session log & session tmp services
  await ctx.use(ConfigFsService, {
    workspace: options.args.cwd,
    globalDir: options.globalDir,
    onInfo: (msg) => stderr(msg),
    onWarn: (msg) => stderr(`uyarı: ${msg}`),
  })
  const isResume = options.args.resume !== undefined

  // 3. Resolve harness config & profile from global scope first (architecture.md step 3)
  let harnessConfig = ctx.config.load('harness', DEFAULT_HARNESS_CONFIG, { scope: 'global' })
  let profileName = options.args.profile ?? harnessConfig.defaultProfile
  let profile = harnessConfig.profiles[profileName]
  if (!profile) {
    throw new UnknownProfileError(profileName, Object.keys(harnessConfig.profiles))
  }

  // 4. Remaining core services
  await ctx.use(PluginManager)
  await ctx.use(ToolRegistry)
  await ctx.use(CommandRegistry)
  await ctx.use(AgentRegistry)

  ctx.tools.setProfilePolicy(profile.tools)

  // 5. Load UI service, then verify project trust and `.dsh/plugins/*.json` hashes (D-26, D-57, D-60)
  const uiOpts: UiOptions = {
    ...options.uiOptions,
    ...(oneShot ? { interactive: false } : {}),
  }
  await ctx.use(TerminalUI, uiOpts)

  const configFs = ctx.config as ConfigFsService
  const interactiveTrust = !oneShot && ctx.ui.interactive

  const defaultTrustPrompts: TrustPromptHandlers = {
    async askInitialTrust(summary) {
      ctx.ui.panel(
        'Proje Güveni',
        [
          `Workspace: ${ctx.config.paths.workspace}`,
          `Bu projede .dsh var: ${summary.configFiles.length} ayar dosyası, ${summary.extFiles.length} eklenti, ${summary.contentCount} agent/komut/skill.`,
        ].join('\n'),
        { color: 'yellow' },
      )
      const choice = await ctx.ui.choose<'e' | 'h' | 'b'>(
        'Bu projeye güveniyor musun?',
        [
          { key: 'e', label: 'Evet' },
          { key: 'h', label: 'Hayır' },
          { key: 'b', label: 'Bu oturumluk' },
        ],
        'e',
      )
      if (choice === 'e') return 'yes'
      if (choice === 'b') return 'session'
      return 'no'
    },
    async askFileChange({ relPath, isNew, diff }) {
      ctx.ui.panel(
        isNew ? `Yeni Proje Ayarı: ${relPath}` : `Değişen Proje Ayarı: ${relPath}`,
        ctx.ui.diff(diff),
        { color: 'yellow' },
      )
      const ok = await ctx.ui.confirm(`${relPath} dosyası onaylansın mı?`, false)
      return ok === true
    },
  }

  const trustReport = await configFs.verifyProjectTrust({
    interactive: interactiveTrust,
    prompts: options.trustPrompts ?? defaultTrustPrompts,
    warn: (msg) => stderr(`uyarı: ${msg}`),
  })

  // If project is trusted, reload harness.json (project may override defaultProfile/profiles)
  if (trustReport.state === 'trusted' || trustReport.state === 'session') {
    harnessConfig = ctx.config.load('harness', DEFAULT_HARNESS_CONFIG)
    profileName = options.args.profile ?? harnessConfig.defaultProfile
    profile = harnessConfig.profiles[profileName]
    if (!profile) {
      throw new UnknownProfileError(profileName, Object.keys(harnessConfig.profiles))
    }
    ctx.tools.setProfilePolicy(profile.tools)
  }

  await ctx.use(SessionFsService, { deferCreate: isResume })
  await ctx.use(TmpFsService)
  await ctx.use(LLMService)
  ctx.llm.setDiscoveryTimeout(harnessConfig.discoveryTimeoutMs)

  // Record initial session header in log.jsonl for fresh sessions (resume appends after reopen)
  if (!isResume) {
    await ctx.session.append({
      t: 'session',
      v: 1,
      workspace: ctx.config.paths.workspace,
      profile: profileName,
      mode: options.args.mode ?? harnessConfig.defaultMode,
    })
  }

  // 6. Register built-in + custom plugin catalog and enable profile plugins
  for (const entry of buildBuiltinCatalog(options.args)) {
    ctx.plugins.register(entry)
  }
  for (const entry of options.catalog ?? []) {
    ctx.plugins.register(entry)
  }

  const failedPlugins: { name: string; error: string }[] = []
  for (const pluginName of profile.plugins) {
    if (pluginName === 'ui') continue // already loaded in step 5
    if (oneShot && pluginName === 'repl') continue // REPL not required for -p mode
    try {
      await ctx.plugins.enable(pluginName)
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err)
      failedPlugins.push({ name: pluginName, error })
      stderr(`✗ Eklenti yüklenemedi (${pluginName}): ${error}`)
      if (pluginName === 'permissions') {
        stderr(
          'uyarı: permissions yüklenemedi; fail-closed modu aktif (yalnızca okuma araçları çalışır)',
        )
      }
    }
  }

  // 7. Resume prior session from log.jsonl if --resume was provided (D-47, D-49, D-56)
  let resumeReport: ResumeReport | undefined
  if (isResume && ctx.context) {
    let targetId: string | undefined
    if (typeof options.args.resume === 'string') {
      targetId = options.args.resume
    } else {
      const prior = ctx.session.list({ workspace: ctx.config.paths.workspace })
      targetId = prior[0]?.id
    }
    if (!targetId) {
      throw new Error('Bu workspace için devam edilecek kayıtlı bir oturum bulunamadı.')
    }

    resumeReport = await ctx.context.resume(targetId)
    await ctx.session.append({
      t: 'session',
      v: 1,
      workspace: ctx.config.paths.workspace,
      profile: profileName,
      mode: ctx.agents.active || harnessConfig.defaultMode,
      resumedFrom: targetId,
    })

    if (resumeReport.workspaceMismatch) {
      ctx.ui.warn(
        `Uyarı: oturum farklı bir workspace'te başlatılmıştı (${resumeReport.previousWorkspace}).`,
      )
    }
    if (resumeReport.repairedBytes > 0) {
      ctx.ui.warn(
        `Bozuk günlük kuyruğu onarıldı (${resumeReport.repairedBytes} bayt .bad dosyasına taşındı).`,
      )
    }

    const interruptedPart =
      resumeReport.interruptedTools.length > 0
        ? ` · ${resumeReport.interruptedTools.length} araç çağrısı kesik (${resumeReport.interruptedTools.map((t) => t.tool).join(', ')})`
        : ''
    ctx.ui.info(
      `Oturum devam ediyor: ${resumeReport.turns} tur · son mesaj: "${resumeReport.lastMessagePreview}"${interruptedPart}`,
    )
  }

  // Replay is complete. Journal subsequent changes from every entry point.
  ctx.on('llm:pin-changed', (model) => {
    void ctx.session.append({ t: 'model', model: model ?? '', pinned: model !== undefined })
  })
  if (options.args.model) ctx.llm.pin(options.args.model)
  if (ctx.agent) {
    const resumedMode = isResume ? ctx.agents.active : undefined
    const initialMode = options.args.mode ?? (resumedMode || harnessConfig.defaultMode)
    ctx.agents.setActive(initialMode)
    if (isResume && initialMode !== resumeReport?.mode) {
      await ctx.session.append({ t: 'mode', mode: initialMode })
    }
  }
  ctx.on('agent:mode-changed', (mode) => {
    void ctx.session.append({ t: 'mode', mode })
  })

  return {
    ctx,
    profileName,
    harnessConfig,
    failedPlugins,
    resumeReport,
  }
}

export async function runCli(
  argv: string[],
  io?: { stdout?: (line: string) => void; stderr?: (line: string) => void },
): Promise<number> {
  const stdout = io?.stdout ?? ((line) => process.stdout.write(`${line}\n`))
  const stderr = io?.stderr ?? ((line) => process.stderr.write(`${line}\n`))

  const parsed = parseArgs(argv)
  if (!parsed.ok) {
    stderr(`Hata: ${parsed.error}`)
    stderr('Yardım için: dsh --help')
    return 1
  }

  const { args } = parsed
  if (args.help) {
    stdout(formatHelp(args.lang))
    return 0
  }
  if (args.version) {
    stdout(`dsh ${VERSION}`)
    return 0
  }

  let result: BootstrapResult
  try {
    result = await bootstrap({ args, stdout, stderr })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    stderr(`Hata: ${msg}`)
    return 1
  }

  const { ctx } = result
  const oneShot = args.prompt !== undefined

  try {
    if (!ctx.agent) {
      stderr('Hata: agent-loop eklentisi yüklenemedi; oturum başlatılamıyor.')
      return 1
    }
    if (!oneShot && !ctx.repl) {
      stderr('Hata: repl eklentisi yüklenemedi; etkileşimli oturum başlatılamıyor.')
      return 1
    }

    if (oneShot) {
      const run = await ctx.agent.send(args.prompt!)
      await ctx.session.append({
        t: 'end',
        reason: run.stopped === 'done' ? 'exit' : run.stopped === 'aborted' ? 'interrupt' : 'error',
      })
      return run.stopped === 'done' ? 0 : 1
    }

    ctx.ui.banner(`dsh v${VERSION}`, [
      `profil: ${result.profileName} · tema: ${ctx.ui.activeTheme} · oturum: ${ctx.session.id}`,
      `workspace: ${ctx.config.paths.workspace}`,
      `ipucu: Tab ile tamamlama · Shift+Tab ile mod geçişi · /theme · /help`,
    ])
    await ctx.repl.start(args.message)
    await ctx.session.append({ t: 'end', reason: 'exit' })
    return 0
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    stderr(`Hata: ${msg}`)
    await ctx.session.append({ t: 'end', reason: 'error' })
    return 1
  } finally {
    await ctx.fiber.dispose()
  }
}

if (import.meta.main) {
  const code = await runCli(process.argv.slice(2))
  process.exitCode = code
}
