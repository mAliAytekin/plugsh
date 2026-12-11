import { Context, Service } from 'cordis'
import type { Disposable } from 'cordis'
import { MidStreamError, ProviderError } from '../core/llm.ts'
import type { ModelInfo, RouteResult, ToolSpec } from '../core/llm.ts'
import type {
  Awaitable,
  Cap,
  ChatMessage,
  ContentPart,
  RunResult,
  ToolCall,
  ToolDefinition,
  ToolEvent,
  ToolResult,
} from '../core/types.ts'
import { matchesToolPolicy } from '../core/registry.ts'
import { estimateMessageTokens } from './context-manager.ts'

export interface AgentConfig {
  maxSteps: number
  subAgentMaxSteps: number
  subAgentReportMaxChars: number
}

export const DEFAULT_AGENT_CONFIG: AgentConfig = {
  maxSteps: 40,
  subAgentMaxSteps: 25,
  subAgentReportMaxChars: 12000,
}

export interface MessageStore {
  readonly messages: readonly ChatMessage[]
  append(msg: ChatMessage): void
}

export interface RunOptions {
  agent: string
  store: MessageStore
  isMainSession?: boolean
  system?: string
  tools?: ToolDefinition[]
  model?: string
  maxSteps?: number
  signal: AbortSignal
  output: 'stream' | 'quiet'
}

export type InputPreprocessor = (
  content: string | ContentPart[],
) => Awaitable<string | ContentPart[]>

export type SubagentToolFilter = (tool: ToolDefinition) => boolean

const DEFAULT_BUILD_PROMPT = [
  'You are in build mode. You may read files, edit files, and run commands to solve the user request.',
  'Always verify your changes and keep responses clear and concise.',
].join('\n')

const DEFAULT_PLAN_PROMPT = [
  'You are in plan mode (read-only).',
  'Inspect the codebase, analyze requirements, and propose a clear step-by-step plan.',
  'Do NOT modify files or run mutating commands; wait for the user to switch to build mode before implementing.',
].join('\n')

function formatRouteFailure(res: Exclude<RouteResult, { ok: true }>): string {
  switch (res.reason) {
    case 'empty':
      return 'Model kataloğu boş; Bifrost/Ollama erişilebilir mi, router.json dolu mu?'
    case 'caps':
      return `Gereken yetenekleri (${res.missing.join(', ')}) taşıyan model yok; router.json veya sağlayıcı ayarlarını kontrol edin.`
    case 'require':
      if (res.missing.includes('local')) {
        return 'Bu iş yalnızca yerel bir modelle yapılabilir, ama yerel model yok (Ollama çalışıyor mu?).'
      }
      return `Zorunlu etiketleri (${res.missing.join(', ')}) taşıyan uygun model bulunamadı.`
    case 'context':
      return `Bağlam penceresi yeten model yok (en büyük pencere: ${res.largestWindow} token). /clear ile yeni konuşma başlatabilirsiniz.`
  }
}

function toToolSpec(def: ToolDefinition): ToolSpec {
  return {
    name: def.name,
    description: def.description,
    parameters: def.parameters,
  }
}

function extensionForMediaType(mediaType: string): string {
  if (mediaType.includes('png')) return 'png'
  if (mediaType.includes('webp')) return 'webp'
  if (mediaType.includes('gif')) return 'gif'
  return 'jpg'
}

/**
 * Partition tool calls into contiguous batches:
 * - non-`task` calls run one-by-one sequentially,
 * - consecutive `task` calls run in parallel via Promise.all (D-30).
 */
export function groupToolCalls(
  calls: ToolCall[],
): { parallel: boolean; calls: ToolCall[] }[] {
  const batches: { parallel: boolean; calls: ToolCall[] }[] = []
  for (const call of calls) {
    const isTask = call.function.name === 'task'
    const last = batches[batches.length - 1]
    if (isTask && last && last.parallel) {
      last.calls.push(call)
    } else {
      batches.push({ parallel: isTask, calls: [call] })
    }
  }
  return batches
}

export class AgentService extends Service {
  static inject = ['config', 'llm', 'tools', 'agents', 'context', 'ui', 'session', 'tmp', 'secrets']

  readonly cfg: AgentConfig
  private readonly ownCtx: Context
  private readonly inputPreprocessors = new Set<InputPreprocessor>()
  private readonly subagentToolFilters = new Set<SubagentToolFilter>()
  private readonly exposedAgentDisposers = new Map<string, Disposable>()
  private activeController?: AbortController
  private lastModelId?: string
  private lastWasFallback = false
  private lastUserInput?: string

  constructor(ctx: Context) {
    super(ctx, 'agent')
    this.ownCtx = ctx
    this.cfg = ctx.config.load('agent', DEFAULT_AGENT_CONFIG)

    // Register built-in primary modes: `plan` (read-only + reasoning pref) and `build`
    if (!ctx.agents.get('plan')) {
      ctx.agents.register({
        name: 'plan',
        description: 'Salt-okunur planlama ve tasarım modu',
        mode: 'primary',
        prompt: DEFAULT_PLAN_PROMPT,
        tools: { tags: ['read', 'agent'] },
        prefer: ['reasoning'],
      })
    }
    if (!ctx.agents.get('build')) {
      ctx.agents.register({
        name: 'build',
        description: 'Tüm araçlara erişimi olan varsayılan uygulama modu',
        mode: 'primary',
        prompt: DEFAULT_BUILD_PROMPT,
      })
    }

    this.registerTaskTool()
    this.syncExposedAgentTools()
    ctx.on('agents:changed', () => this.syncExposedAgentTools())

    ctx.on('ui:interrupt', () => this.interrupt())

    ctx.ui.registerHeaderWidget({
      id: 'mode',
      order: 10,
      render: () => {
        const mode = ctx.agents.active
        if (!mode) return undefined
        const label = ` ${mode.toUpperCase()} `
        return mode === 'plan'
          ? ctx.ui.badge(label, 'planBadge')
          : ctx.ui.badge(label, 'buildBadge')
      },
    })

    ctx.ui.registerHeaderWidget({
      id: 'model',
      order: 20,
      render: () => {
        const model = ctx.llm.pinned ?? this.lastModelId
        return model ? ctx.ui.colorize('accent', `⚙ ${model}`) : undefined
      },
    })
  }

  private getTaskEligibleSubagents() {
    return this.ownCtx.agents
      .list('subagent')
      .filter((def) => def.expose !== 'tool')
  }

  private registerTaskTool(): void {
    const ctx = this.ownCtx
    const self = this
    const taskTool: ToolDefinition<{ agent: string; prompt: string }> = {
      name: 'task',
      get description(): string {
        const subs = self.getTaskEligibleSubagents()
        if (subs.length === 0) {
          return 'Delegate a focused task to a subagent running in an isolated context.'
        }
        const list = subs.map((s) => `- ${s.name}: ${s.description}`).join('\n')
        return `Delegate a focused task to a subagent running in an isolated context. Available agents:\n${list}`
      },
      get parameters() {
        const names = self.getTaskEligibleSubagents().map((s) => s.name)
        return {
          type: 'object',
          properties: {
            agent: {
              type: 'string',
              description: 'Name of the subagent to run',
              ...(names.length > 0 ? { enum: names } : {}),
            },
            prompt: {
              type: 'string',
              description: 'Clear task prompt for the subagent',
            },
          },
          required: ['agent', 'prompt'],
        }
      },
      tags: ['agent'],
      subject: (args) => `${args.agent ?? ''}`,
      async execute(args, t) {
        const res = await self.runSubAgent(args.agent, args.prompt, { signal: t.signal, allowedTools: t.allowedTools })
        if (res.stopped === 'error') {
          return {
            content: res.error || res.text || `Alt-ajan hatası (${args.agent})`,
            isError: true,
          }
        }
        if (res.stopped === 'aborted') {
          return { content: '[iptal edildi]', isError: true }
        }
        const maxChars = self.cfg.subAgentReportMaxChars
        if (maxChars > 0 && res.text.length > maxChars) {
          return `${res.text.slice(0, maxChars)}\n[… alt-ajan raporu ${maxChars} karakterde sınırlandı]`
        }
        return res.text || '(alt-ajan boş rapor döndürdü)'
      },
    }

    ctx.tools.register(taskTool)
  }

  /**
   * Keeps dedicated tools in sync for agents declared with `expose: 'tool' | 'both'`.
   */
  private syncExposedAgentTools(): void {
    const ctx = this.ownCtx
    const desired = new Map(
      ctx.agents
        .list('subagent')
        .filter((d) => d.expose === 'tool' || d.expose === 'both')
        .map((d) => [d.name, d]),
    )

    for (const [name, dispose] of this.exposedAgentDisposers) {
      if (!desired.has(name)) {
        dispose()
        this.exposedAgentDisposers.delete(name)
      }
    }

    for (const [name, def] of desired) {
      if (this.exposedAgentDisposers.has(name)) continue
      if (ctx.tools.get(name)) continue
      const dispose = ctx.tools.register({
        name: def.name,
        description: def.description,
        parameters: def.parameters ?? {
          type: 'object',
          properties: {
            prompt: { type: 'string', description: 'Task instructions' },
          },
          required: ['prompt'],
        },
        tags: ['agent'],
        subject: () => def.name,
        execute: async (args: Record<string, unknown>, t) => {
          const prompt =
            typeof args.prompt === 'string'
              ? args.prompt
              : JSON.stringify(args, null, 2)
          const res = await this.runSubAgent(def.name, prompt, { signal: t.signal, allowedTools: t.allowedTools })
          if (res.stopped === 'error') {
            return { content: res.error || res.text || 'Alt-ajan hatası', isError: true }
          }
          if (res.stopped === 'aborted') {
            return { content: '[iptal edildi]', isError: true }
          }
          return res.text || '(alt-ajan boş rapor döndürdü)'
        },
      })
      this.exposedAgentDisposers.set(name, dispose)
    }
  }

  registerInputPreprocessor(fn: InputPreprocessor): Disposable {
    return this.ctx.effect(() => {
      this.inputPreprocessors.add(fn)
      return () => {
        this.inputPreprocessors.delete(fn)
      }
    }, 'agent.inputPreprocessor')
  }

  registerSubagentToolFilter(fn: SubagentToolFilter): Disposable {
    return this.ctx.effect(() => {
      this.subagentToolFilters.add(fn)
      return () => {
        this.subagentToolFilters.delete(fn)
      }
    }, 'agent.subagentToolFilter')
  }

  get currentModel(): string | undefined {
    return this.lastModelId
  }

  interrupt(): boolean {
    if (!this.activeController) return false
    this.activeController.abort()
    return true
  }

  async send(input: string): Promise<RunResult> {
    const trimmed = this.ownCtx.secrets.mask(input.trim())
    this.lastUserInput = trimmed

    let content: string | ContentPart[] = trimmed
    for (const preprocessor of this.inputPreprocessors) {
      content = await preprocessor(content)
    }

    this.ownCtx.context.append({ role: 'user', content })

    const controller = new AbortController()
    this.activeController = controller
    const agentName = this.ownCtx.agents.active || 'build'

    try {
      return await this.runLoop({
        agent: agentName,
        store: this.ownCtx.context,
        isMainSession: true,
        signal: controller.signal,
        output: 'stream',
      })
    } finally {
      if (this.activeController === controller) {
        this.activeController = undefined
      }
    }
  }

  async retry(): Promise<RunResult> {
    if (!this.lastUserInput) {
      this.ownCtx.ui.warn('Yeniden denenecek önceki kullanıcı mesajı yok.')
      return { text: '', steps: 0, stopped: 'error', error: 'Önceki mesaj yok' }
    }
    return await this.send(this.lastUserInput)
  }

  async runSubAgent(
    name: string,
    prompt: string,
    opts: { signal: AbortSignal; allowedTools?: readonly string[] },
  ): Promise<RunResult> {
    const ctx = this.ownCtx
    const def = ctx.agents.get(name)
    if (!def || (def.mode !== 'subagent' && def.mode !== 'all')) {
      return {
        text: '',
        steps: 0,
        stopped: 'error',
        error: `Bilinmeyen alt-ajan: ${name}`,
      }
    }

    // Isolated in-memory store; messages logged with `agent: name` for debugging only (never main history)
    const subMessages: ChatMessage[] = []
    const subStore: MessageStore = {
      get messages() {
        return subMessages
      },
      append(message: ChatMessage) {
        const msg = ctx.secrets.maskMessage(message)
        subMessages.push(msg)
        if (msg.role !== 'tool') {
          void ctx.session.append({ t: 'message', msg, agent: name })
        }
      },
    }

    subStore.append({ role: 'user', content: prompt })

    const modePolicy = ctx.agents.get(ctx.agents.active)?.tools
    const allowedTools = ctx.tools.list(def.tools).filter((tool) => {
      if (!matchesToolPolicy(tool, modePolicy)) return false
      if (opts.allowedTools && !opts.allowedTools.includes(tool.name)) return false
      if (!def.canDelegate && (tool.name === 'task' || this.exposedAgentDisposers.has(tool.name))) {
        return false
      }
      for (const filter of this.subagentToolFilters) {
        if (!filter(tool)) return false
      }
      return true
    })

    ctx.ui.info(`▸ ${ctx.ui.c.bold.magenta(name)} başlatıldı`)

    const res = await this.runLoop({
      agent: name,
      store: subStore,
      isMainSession: false,
      tools: allowedTools,
      maxSteps: def.maxSteps ?? this.cfg.subAgentMaxSteps,
      signal: opts.signal,
      output: 'quiet',
    })

    if (res.stopped === 'done' && res.text.trim().length > 0) {
      const preview =
        res.text.length > 400 ? `${res.text.slice(0, 400)}…` : res.text
      ctx.ui.panel(`Alt-ajan raporu: ${name}`, preview, { color: 'green' })
    } else if (res.stopped === 'aborted') {
      ctx.ui.warn(`[${name}] iptal edildi`)
    } else if (res.stopped === 'error') {
      ctx.ui.error(`[${name}] hata: ${res.error ?? 'bilinmeyen hata'}`)
    }

    return res
  }

  private async buildToolMessage(
    call: ToolCall,
    processed: ToolResult,
  ): Promise<ChatMessage> {
    if (!processed.images || processed.images.length === 0) {
      return {
        role: 'tool',
        tool_call_id: call.id,
        name: call.function.name,
        content: processed.content,
      }
    }

    const parts: ContentPart[] = []
    if (processed.content) {
      parts.push({ type: 'text', text: processed.content })
    }
    const safeCall = call.id.replace(/[^a-zA-Z0-9._-]+/g, '_')
    for (let i = 0; i < processed.images.length; i++) {
      const img = processed.images[i]!
      if ('path' in img) {
        parts.push({
          type: 'image',
          path: img.path,
          mediaType: img.mediaType,
        })
      } else {
        const ext = extensionForMediaType(img.mediaType)
        const buf = Buffer.from(img.data, 'base64')
        const savedPath = await this.ownCtx.tmp.write(
          `${safeCall}-${i + 1}.${ext}`,
          buf,
          'images',
        )
        parts.push({
          type: 'image',
          path: savedPath,
          mediaType: img.mediaType,
        })
      }
    }

    return {
      role: 'tool',
      tool_call_id: call.id,
      name: call.function.name,
      content: parts,
    }
  }

  async runLoop(opts: RunOptions): Promise<RunResult> {
    const ctx = this.ownCtx
    const agentDef = ctx.agents.get(opts.agent)
    const isMainSession = Boolean(opts.isMainSession)
    const maxSteps =
      opts.maxSteps ??
      agentDef?.maxSteps ??
      (isMainSession ? this.cfg.maxSteps : this.cfg.subAgentMaxSteps)

    const rawToolDefs = opts.tools ?? ctx.tools.list(agentDef?.tools)
    // Only expose `task` tool when at least one task-eligible subagent exists
    const hasSubagents = this.getTaskEligibleSubagents().length > 0
    const toolDefs = rawToolDefs.filter((t) => t.name !== 'task' || hasSubagents)
    const toolSpecs = toolDefs.map(toToolSpec)
    const allowedToolNames = toolDefs.map((tool) => tool.name)
    const needs = new Set<Cap>(agentDef?.needs ?? [])
    if (toolSpecs.length > 0) {
      needs.add('tools')
    }

    const lastUserMsg = [...opts.store.messages].reverse().find((m) => m.role === 'user')
    const turnInput =
      typeof lastUserMsg?.content === 'string'
        ? lastUserMsg.content
        : Array.isArray(lastUserMsg?.content)
          ? lastUserMsg.content
              .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
              .map((p) => p.text)
              .join('\n')
          : ''

    if (isMainSession) {
      ctx.context.setLastToolSpecs(toolSpecs)
    }

    // Route once at turn start; model stays fixed for the entire turn (llm.md §4, D-48)
    const excludedModels = new Set<string>()
    let selectedModelId = opts.model
    let selectedModelInfo: ModelInfo | undefined

    const system = opts.system ?? await ctx.context.buildStaticSystemPrompt(opts.agent, !isMainSession)
    const estimateRequest = () => estimateMessageTokens(opts.store.messages, system, toolSpecs)
    const routeForTurn = async () => {
      const est = estimateRequest()
      return await ctx.llm.route({
        needs: Array.from(needs),
        prefer: agentDef?.prefer,
        estimatedTokens: est,
        pin: isMainSession ? (ctx.llm.pinned ?? agentDef?.model) : agentDef?.model,
        agent: opts.agent,
        previous: isMainSession && !this.lastWasFallback ? this.lastModelId : undefined,
      })
    }

    if (!selectedModelId) {
      let routed = await routeForTurn()

      if (!routed.ok && routed.reason === 'context' && isMainSession) {
        const compacted = await ctx.context.compact({ force: true, signal: opts.signal })
        if (compacted) {
          routed = await routeForTurn()
        }
      }

      if (opts.signal.aborted) return { text: '', steps: 0, stopped: 'aborted' }
      if (!routed.ok) {
        const msg = formatRouteFailure(routed)
        if (opts.output === 'stream') ctx.ui.error(msg)
        return { text: '', steps: 0, stopped: 'error', error: msg }
      }

      const threshold = Math.floor(routed.model.context * ctx.context.cfg.compactAt)
      const currentEstimate = estimateRequest()
      if (isMainSession && threshold > 0 && currentEstimate >= threshold) {
        const compacted = await ctx.context.compact({ signal: opts.signal })
        if (compacted) {
          const rerouted = await routeForTurn()
          if (rerouted.ok) {
            routed = rerouted
          }
        }
      }

      selectedModelId = routed.model.id
      selectedModelInfo = routed.model
      if (isMainSession) {
        this.lastWasFallback = routed.fallback
        ctx.context.setWindow(routed.model.context)
      }
    } else {
      selectedModelInfo = ctx.llm.models().find((m) => m.id === selectedModelId)
      if (selectedModelInfo && isMainSession) {
        ctx.context.setWindow(selectedModelInfo.context)
        if (estimateRequest() >= selectedModelInfo.context * ctx.context.cfg.compactAt) {
          await ctx.context.compact({ signal: opts.signal })
        }
      }
      if (isMainSession) {
        this.lastWasFallback = false
      }
    }

    if (isMainSession) {
      this.lastModelId = selectedModelId
    }
    const turnInfo = { agent: opts.agent, input: turnInput, model: selectedModelId }

    if (isMainSession) {
      try {
        ctx.emit('agent:turn-start', turnInfo)
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        ctx.logger('agent').warn(`agent:turn-start dinleyici hatası: ${msg}`)
      }
    }

    let steps = 0
    let lastText = ''

    const finish = (result: RunResult): RunResult => {
      if (isMainSession) {
        try {
          ctx.emit('agent:turn-end', turnInfo, result)
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          ctx.logger('agent').warn(`agent:turn-end dinleyici hatası: ${msg}`)
        }
      }
      return result
    }

    const executeSingleToolCall = async (call: ToolCall): Promise<ChatMessage> => {
      if (opts.signal.aborted) {
        const cancelMsg: ChatMessage = {
          role: 'tool',
          tool_call_id: call.id,
          name: call.function.name,
          content: '[iptal edildi]',
        }
        await ctx.session.append(
          {
            t: 'tool-end',
            callId: call.id,
            result: cancelMsg,
            ...(isMainSession ? {} : { agent: opts.agent }),
          },
          { sync: true },
        )
        return cancelMsg
      }

      const toolDef = ctx.tools.get(call.function.name)
      const renderer = ctx.ui.getToolRenderer(call.function.name)
      const subjectPreview = (() => {
        if (!toolDef?.subject) return ''
        try {
          const parsed = JSON.parse(call.function.arguments || '{}') as Record<string, unknown>
          return toolDef.subject(parsed)
        } catch {
          return ''
        }
      })()
      const label = subjectPreview
        ? `${call.function.name} ${ctx.ui.c.dim(subjectPreview)}`
        : call.function.name

      if (opts.output === 'stream') {
        ctx.ui.info(`▸ ${label}`)
      } else {
        ctx.ui.info(ctx.ui.c.dim(`[${opts.agent}] ▸ ${label}`))
      }

      const toolCtx = {
        signal: opts.signal,
        cwd: ctx.config.paths.workspace,
        agent: opts.agent,
        callId: call.id,
        allowedTools: allowedToolNames,
      }

      let capturedEvent: ToolEvent | undefined
      const rawResult = await ctx.tools.invoke(call, toolCtx, agentDef?.tools, {
        beforeExecute: async (event) => {
          capturedEvent = event
          await ctx.session.append(
            {
              t: 'tool-start',
              callId: event.callId,
              tool: event.tool.name,
              args: event.rawArgs,
              ...(isMainSession ? {} : { agent: opts.agent }),
            },
            { sync: true },
          )
        },
      })

      const metaForPipeline: ToolEvent = capturedEvent ?? {
        callId: call.id,
        tool: toolDef ?? {
          name: call.function.name,
          description: '',
          parameters: { type: 'object' },
          tags: ['read'],
          execute: () => '',
        },
        args: {},
        rawArgs: call.function.arguments,
        subject: '',
        context: toolCtx,
      }

      const processed: ToolResult = await ctx.context.processToolResult(
        rawResult,
        metaForPipeline,
      )

      if (opts.output === 'stream') {
        const customRendered = renderer?.result?.(metaForPipeline, processed)
        if (customRendered) {
          ctx.ui.info(customRendered)
        } else if (processed.isError) {
          ctx.ui.warn(`↳ ${call.function.name}: ${processed.content.split('\n')[0] ?? ''}`)
        }
      }

      const toolMsg = await this.buildToolMessage(call, processed)
      await ctx.session.append(
        {
          t: 'tool-end',
          callId: call.id,
          result: toolMsg,
          ...(isMainSession ? {} : { agent: opts.agent }),
        },
        { sync: true },
      )
      return toolMsg
    }

    while (steps < maxSteps) {
      if (opts.signal.aborted) {
        return finish({ text: lastText, steps, stopped: 'aborted' })
      }
      steps += 1

      let chatResult
      let compactedOnContextLength = false
      while (true) {
        let built: { system: string; messages: ChatMessage[] }
        try {
          built = await ctx.context.buildRequest(
            opts.agent,
            opts.store.messages,
            system,
            { model: selectedModelInfo, isSubagent: !isMainSession, signal: opts.signal },
          )
        } catch (err) {
          if (opts.signal.aborted) return finish({ text: lastText, steps, stopped: 'aborted' })
          const msg = err instanceof Error ? err.message : String(err)
          if (opts.output === 'stream') ctx.ui.error(msg)
          return finish({ text: lastText, steps, stopped: 'error', error: msg })
        }

        const apiMessages: ChatMessage[] = [
          { role: 'system', content: built.system },
          ...built.messages,
        ]

        const streamWriter = opts.output === 'stream' ? ctx.ui.stream() : undefined
        const spinner =
          opts.output === 'stream' && ctx.ui.interactive
            ? ctx.ui.spinner(`${selectedModelId} düşünüyor...`)
            : undefined
        let spinnerStopped = false
        const stopSpinner = () => {
          if (!spinnerStopped) {
            spinnerStopped = true
            spinner?.stop()
          }
        }

        try {
          chatResult = await ctx.llm.chat({
            messages: apiMessages,
            tools: toolSpecs.length > 0 ? toolSpecs : undefined,
            signal: opts.signal,
            agent: opts.agent,
            model: selectedModelId,
            onText: (delta) => {
              stopSpinner()
              streamWriter?.push(delta)
            },
            onReasoning: (delta) => {
              if (ctx.ui.cfg.showReasoning && opts.output === 'stream') {
                stopSpinner()
                ctx.ui.writeRaw(ctx.ui.c.dim(delta))
              }
            },
          })
          break
        } catch (err) {
          stopSpinner()
          streamWriter?.end()

          if (err instanceof MidStreamError) {
            if (err.providerError.kind === 'aborted') {
              const interruptedText = `${err.partialText}\n[kullanıcı tarafından kesildi]`
              opts.store.append({ role: 'assistant', content: interruptedText })
              if (opts.output === 'stream') {
                ctx.ui.warn('Yanıt kullanıcı tarafından kesildi.')
              }
              return finish({ text: err.partialText, steps, stopped: 'aborted' })
            }

            const disconnectedText = err.partialText
              ? `${err.partialText}\n[bağlantı kesildi]`
              : '[bağlantı kesildi]'
            opts.store.append({ role: 'assistant', content: disconnectedText })
            if (opts.output === 'stream') {
              ctx.ui.error(
                `Bağlantı akış ortasında kesildi: ${err.providerError.message}. Tekrar denemek için /retry kullanabilirsiniz.`,
              )
            }
            return finish({
              text: err.partialText,
              steps,
              stopped: 'error',
              error: err.providerError.message,
            })
          }

          if (err instanceof ProviderError && err.kind === 'aborted') {
            opts.store.append({
              role: 'assistant',
              content: '[kullanıcı tarafından kesildi]',
            })
            if (opts.output === 'stream') {
              ctx.ui.warn('İstek kullanıcı tarafından kesildi.')
            }
            return finish({ text: lastText, steps, stopped: 'aborted' })
          }

          if (err instanceof ProviderError && err.kind === 'context_length') {
            if (!compactedOnContextLength && isMainSession) {
              compactedOnContextLength = true
              const compacted = await ctx.context.compact({
                force: true,
                signal: opts.signal,
              })
              if (opts.signal.aborted) return finish({ text: lastText, steps, stopped: 'aborted' })
              if (compacted) {
                if (!opts.model) {
                  const rerouted = await routeForTurn()
                  if (rerouted.ok) {
                    selectedModelId = rerouted.model.id
                    selectedModelInfo = rerouted.model
                    this.lastModelId = selectedModelId
                    ctx.context.setWindow(rerouted.model.context)
                  }
                }
                continue
              }
            }
            const msg = `Bağlam penceresi aşıldı: ${err.message}. /clear ile yeni konuşma başlatabilirsiniz.`
            if (opts.output === 'stream') ctx.ui.error(msg)
            return finish({ text: lastText, steps, stopped: 'error', error: msg })
          }

          if (err instanceof ProviderError && !opts.model) {
            excludedModels.add(selectedModelId)
            const fallbackRoute = await ctx.llm.route({
              needs: Array.from(needs),
              prefer: agentDef?.prefer,
              estimatedTokens: estimateRequest(),
              exclude: Array.from(excludedModels),
              agent: opts.agent,
            })
            if (fallbackRoute.ok) {
              selectedModelId = fallbackRoute.model.id
              selectedModelInfo = fallbackRoute.model
              if (isMainSession) {
                this.lastModelId = selectedModelId
                this.lastWasFallback = true
                ctx.context.setWindow(fallbackRoute.model.context)
              }
              if (opts.output === 'stream') {
                ctx.ui.info(`⤷ yedek model: ${selectedModelId}`)
              }
              continue
            }
          }

          const msg = err instanceof Error ? err.message : String(err)
          if (opts.output === 'stream') ctx.ui.error(`LLM hatası: ${msg}`)
          return finish({ text: lastText, steps, stopped: 'error', error: msg })
        } finally {
          stopSpinner()
          streamWriter?.end()
        }
      }

      const assistantMsg = chatResult.message
      lastText = typeof assistantMsg.content === 'string' ? assistantMsg.content : ''
      opts.store.append(assistantMsg)

      const toolCalls = assistantMsg.tool_calls
      if (!toolCalls || toolCalls.length === 0) {
        return finish({ text: lastText, steps, stopped: 'done' })
      }

      // Execute tool calls: sequential by default, consecutive `task` calls in parallel (D-30)
      const batches = groupToolCalls(toolCalls)
      const orderedResults: ChatMessage[] = []
      let abortedDuringTools = false

      for (const batch of batches) {
        if (batch.parallel && batch.calls.length > 1) {
          const results = await Promise.all(
            batch.calls.map((call) => executeSingleToolCall(call)),
          )
          orderedResults.push(...results)
        } else {
          for (const call of batch.calls) {
            orderedResults.push(await executeSingleToolCall(call))
          }
        }
        if (opts.signal.aborted) {
          abortedDuringTools = true
        }
      }

      // Always append results in original tool_calls order (D-30)
      for (const toolMsg of orderedResults) {
        opts.store.append(toolMsg)
      }

      if (abortedDuringTools) {
        if (opts.output === 'stream') {
          ctx.ui.warn('Araç çalıştırması kullanıcı tarafından kesildi.')
        }
        return finish({ text: lastText, steps, stopped: 'aborted' })
      }
    }

    if (opts.output === 'stream') {
      ctx.ui.warn(`Maksimum adım sınırına (${maxSteps}) ulaşıldı.`)
    }
    return finish({ text: lastText, steps, stopped: 'max_steps' })
  }
}

declare module 'cordis' {
  interface Context {
    agent: AgentService
  }
}
