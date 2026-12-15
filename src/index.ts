import { Context } from 'cordis'
import { AgentRegistry } from './core/agents.ts'
import { CommandRegistry } from './core/commands.ts'
import { I18nService, normalizeLocale, t, tBuiltin } from './core/i18n.ts'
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
import { createI18nPlugin, DEFAULT_I18N_CONFIG } from './plugins/i18n.ts'
import type { I18nConfig } from './plugins/i18n.ts'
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
import { yesNoChoices } from './plugins/ui.ts'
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

function unknownProfile(ctx: Context, profile: string, available: string[]): UnknownProfileError {
  return new UnknownProfileError(
    profile,
    available,
    t(ctx, 'cli.profile.unknown', {
      profile,
      available: available.length > 0 ? available.join(', ') : t(ctx, 'common.none'),
    }),
  )
}

/** UI language before any context exists: `--lang` > `PLUGSH_LANG` > default (D-94). */
function cliLocale(argv: string[]): string {
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!
    if (token.startsWith('--lang=')) return token.slice('--lang='.length)
    if (token === '--lang' && argv[i + 1]) return argv[i + 1]!
  }
  return process.env.PLUGSH_LANG ?? 'tr'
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
  const locale = cliLocale(argv)
  const cliT = (key: string, vars?: Record<string, string>) => tBuiltin(locale, key, vars)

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
      if (!taken) return { ok: false, error: cliT('cli.arg.needs_value', { flag: '--profile' }) }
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
      if (!taken) return { ok: false, error: cliT('cli.arg.needs_value', { flag: '--mode' }) }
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
      if (!taken) return { ok: false, error: cliT('cli.arg.needs_value', { flag: '--model' }) }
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
      if (!taken) return { ok: false, error: cliT('cli.arg.needs_value', { flag: '--lang' }) }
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
      if (!taken) return { ok: false, error: cliT('cli.arg.needs_value', { flag: '--cwd' }) }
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
      if (!taken) return { ok: false, error: cliT('cli.arg.needs_message', { flag: token }) }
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
      return { ok: false, error: cliT('cli.arg.unknown', { flag: token }) }
    }

    positional.push(token)
  }

  if (positional.length > 0) {
    args.message = positional.join(' ')
  }

  return { ok: true, args }
}

export function formatHelp(lang?: string): string {
  return tBuiltin(lang ?? process.env.PLUGSH_LANG ?? 'tr', 'cli.help', { version: VERSION })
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

  constructor(profile: string, available: string[], message?: string) {
    super(
      message ??
        t(undefined, 'cli.profile.unknown', {
          profile,
          available: available.length > 0 ? available.join(', ') : t(undefined, 'common.none'),
        }),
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

  // Built-in dictionaries are loaded; pick the CLI/env language before any prompt (D-94)
  const earlyLocale = options.args.lang ?? process.env.PLUGSH_LANG
  if (earlyLocale) ctx.i18n.setLocale(earlyLocale)

  // 2. Disk-backed config, session log & session tmp services
  await ctx.use(ConfigFsService, {
    workspace: options.args.cwd,
    globalDir: options.globalDir,
    onInfo: (msg) => stderr(msg),
    onWarn: (msg) => stderr(t(ctx, 'common.warning_prefix', { message: msg })),
  })
  const isResume = options.args.resume !== undefined
  if (!earlyLocale) {
    const i18nCfg = ctx.config.load<I18nConfig>('i18n', DEFAULT_I18N_CONFIG, { scope: 'global' })
    if (i18nCfg.locale) ctx.i18n.setLocale(i18nCfg.locale)
  }

  // 3. Resolve harness config & profile from global scope first (architecture.md step 3)
  let harnessConfig = ctx.config.load('harness', DEFAULT_HARNESS_CONFIG, { scope: 'global' })
  let profileName = options.args.profile ?? harnessConfig.defaultProfile
  let profile = harnessConfig.profiles[profileName]
  if (!profile) {
    throw unknownProfile(ctx, profileName, Object.keys(harnessConfig.profiles))
  }

  // 4. Remaining core services
  await ctx.use(PluginManager)
  await ctx.use(ToolRegistry)
  await ctx.use(CommandRegistry)
  await ctx.use(AgentRegistry)

  ctx.tools.setProfilePolicy(profile.tools)

  // 5. Load UI service, then verify project trust and `.plugsh/plugins/*.json` hashes (D-26, D-57, D-60)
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
        t(ctx, 'trust.title'),
        [
          t(ctx, 'trust.workspace', { path: ctx.config.paths.workspace }),
          t(ctx, 'trust.summary', {
            configs: summary.configFiles.length,
            exts: summary.extFiles.length,
            content: summary.contentCount,
          }),
        ].join('\n'),
        { color: 'yellow' },
      )
      const choice = await ctx.ui.choose<'e' | 'h' | 'b'>(
        t(ctx, 'trust.question'),
        [
          ...yesNoChoices(ctx),
          { key: 'b', label: t(ctx, 'trust.session'), hotkey: t(ctx, 'trust.session.key') },
        ],
        'e',
      )
      if (choice === 'e') return 'yes'
      if (choice === 'b') return 'session'
      return 'no'
    },
    async askFileChange({ relPath, isNew, diff }) {
      ctx.ui.panel(
        t(ctx, isNew ? 'trust.file.new' : 'trust.file.changed', { path: relPath }),
        ctx.ui.diff(diff),
        { color: 'yellow' },
      )
      const ok = await ctx.ui.confirm(t(ctx, 'trust.file.confirm', { path: relPath }), false)
      return ok === true
    },
  }

  const trustReport = await configFs.verifyProjectTrust({
    interactive: interactiveTrust,
    prompts: options.trustPrompts ?? defaultTrustPrompts,
    warn: (msg) => stderr(t(ctx, 'common.warning_prefix', { message: msg })),
  })

  // If project is trusted, reload harness.json (project may override defaultProfile/profiles)
  if (trustReport.state === 'trusted' || trustReport.state === 'session') {
    harnessConfig = ctx.config.load('harness', DEFAULT_HARNESS_CONFIG)
    profileName = options.args.profile ?? harnessConfig.defaultProfile
    profile = harnessConfig.profiles[profileName]
    if (!profile) {
      throw unknownProfile(ctx, profileName, Object.keys(harnessConfig.profiles))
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
      stderr(`✗ ${t(ctx, 'cli.plugin.load_failed', { name: pluginName, error })}`)
      if (pluginName === 'permissions') {
        stderr(t(ctx, 'common.warning_prefix', { message: t(ctx, 'cli.permissions.fail_closed') }))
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
      throw new Error(t(ctx, 'cli.resume.none'))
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
      ctx.ui.warn(t(ctx, 'cli.resume.workspace_mismatch', { path: resumeReport.previousWorkspace ?? '' }))
    }
    if (resumeReport.repairedBytes > 0) {
      ctx.ui.warn(t(ctx, 'cli.resume.repaired', { bytes: resumeReport.repairedBytes }))
    }

    const interruptedPart =
      resumeReport.interruptedTools.length > 0
        ? ` · ${t(ctx, 'cli.resume.interrupted', {
            count: resumeReport.interruptedTools.length,
            tools: resumeReport.interruptedTools.map((it) => it.tool).join(', '),
          })}`
        : ''
    ctx.ui.info(
      t(ctx, 'cli.resume.info', {
        turns: resumeReport.turns,
        preview: resumeReport.lastMessagePreview,
        interrupted: interruptedPart,
      }),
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
    const locale = cliLocale(argv)
    stderr(tBuiltin(locale, 'common.error_prefix', { message: parsed.error }))
    stderr(tBuiltin(locale, 'cli.help_hint'))
    return 1
  }

  const { args } = parsed
  if (args.help) {
    stdout(formatHelp(args.lang))
    return 0
  }
  if (args.version) {
    stdout(`plugsh ${VERSION}`)
    return 0
  }

  let result: BootstrapResult
  try {
    result = await bootstrap({ args, stdout, stderr })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    stderr(tBuiltin(cliLocale(argv), 'common.error_prefix', { message: msg }))
    return 1
  }

  const { ctx } = result
  const oneShot = args.prompt !== undefined

  try {
    if (!ctx.agent) {
      stderr(t(ctx, 'common.error_prefix', { message: t(ctx, 'cli.agent_loop_missing') }))
      return 1
    }
    if (!oneShot && !ctx.repl) {
      stderr(t(ctx, 'common.error_prefix', { message: t(ctx, 'cli.repl_missing') }))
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

    ctx.ui.banner(`plugsh v${VERSION}`, [
      t(ctx, 'cli.banner.meta', { profile: result.profileName, theme: ctx.ui.activeTheme, session: ctx.session.id }),
      t(ctx, 'repl.banner.workspace', { path: ctx.config.paths.workspace }),
      t(ctx, 'cli.banner.hint'),
    ])
    await ctx.repl.start(args.message)
    await ctx.session.append({ t: 'end', reason: 'exit' })
    return 0
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    stderr(t(ctx, 'common.error_prefix', { message: msg }))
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
