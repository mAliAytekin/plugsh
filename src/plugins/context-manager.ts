import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { Context, Service } from 'cordis'
import type { Disposable } from 'cordis'
import type { ToolSpec } from '../core/llm.ts'
import type { LogEntry } from '../core/session.ts'
import type { Awaitable, ChatMessage, ToolEvent, ToolResult } from '../core/types.ts'

export interface ContextConfig {
  compactAt: number
  keepRecentTurns: number
  validate: boolean
}

export const DEFAULT_CONTEXT_CONFIG: ContextConfig = {
  compactAt: 0.75,
  keepRecentTurns: 3,
  validate: true,
}

export interface PromptSection {
  id: string
  kind: 'static' | 'dynamic'
  order?: number
  /** Whether subagents should see this prompt section (default true; memory sets false). */
  subagents?: boolean
  provide(): Awaitable<string | undefined>
}

export interface ToolResultStep {
  id: string
  order?: number
  run(result: ToolResult, meta: ToolEvent): Awaitable<ToolResult>
}

export interface PrepareMeta {
  agent: string
  model?: import('../core/llm.ts').ModelInfo
  isSubagent?: boolean
}

export interface PrepareStep {
  id: string
  order?: number
  run(messages: ChatMessage[], meta: PrepareMeta): Awaitable<ChatMessage[]>
}

export interface OverflowStep {
  id: string
  order?: number
  run(opts: {
    history: readonly ChatMessage[]
    focus?: string
    force?: boolean
    signal?: AbortSignal
  }): Awaitable<{ compacted: boolean; cutIndex?: number; summary?: string }>
}

export type PipelineStage = 'tool-result' | 'prepare' | 'overflow'

export type PipelineStep<S extends PipelineStage = PipelineStage> = S extends 'tool-result'
  ? ToolResultStep
  : S extends 'prepare'
    ? PrepareStep
    : OverflowStep

export interface StepMetric {
  stage: PipelineStage
  id: string
  order: number
  lastDurationMs: number
  lastDeltaChars: number
}

export interface BuiltRequest {
  system: string
  messages: ChatMessage[]
}

export interface InterruptedToolInfo {
  callId: string
  tool: string
  reason: 'in_progress' | 'not_started'
}

export interface ResumeReport {
  sessionId: string
  turns: number
  lastMessagePreview: string
  interruptedTools: InterruptedToolInfo[]
  repairedBytes: number
  mode?: string
  pinnedModel?: string
  previousWorkspace?: string
  workspaceMismatch: boolean
}

export interface ContextInspection {
  window: number
  estimatedTotal: number
  compactAt: number
  systemSections: { id: string; kind: 'static' | 'dynamic'; order: number; chars: number; tokens: number }[]
  toolsTokens: number
  historyTokens: number
  lastViewTokens: number
  pipelineSteps: {
    stage: PipelineStage
    id: string
    order: number
    lastDurationMs?: number
    lastDeltaChars?: number
  }[]
}

const BASE_SYSTEM_PROMPT = [
  'You are dsh, a helpful CLI coding assistant.',
  'Always respond in the same language as the user.',
  'Be concise, accurate, and use tools carefully to inspect files before making changes.',
  'Never fabricate file contents or command outputs.',
].join('\n')

const TRUNCATE_PATH_RE = /\[… (\d+) karakter kırpıldı; tamamı: ([^\]]+)\]/g

function messageChars(msg: ChatMessage): number {
  let total = 0
  if (typeof msg.content === 'string') {
    total += msg.content.length
  } else if (Array.isArray(msg.content)) {
    for (const part of msg.content) {
      if (part.type === 'text') total += part.text.length
      else if (part.type === 'image' && part.description) total += part.description.length
    }
  }
  if (msg.tool_calls) {
    for (const tc of msg.tool_calls) {
      total += tc.function.name.length + tc.function.arguments.length
    }
  }
  return total
}

function messageImages(msg: ChatMessage): number {
  if (!Array.isArray(msg.content)) return 0
  return msg.content.filter((p) => p.type === 'image' && Boolean(p.data)).length
}

export function estimateMessageTokens(messages: readonly ChatMessage[], system = ''): number {
  let chars = system.length
  let images = 0
  for (const m of messages) {
    chars += messageChars(m)
    images += messageImages(m)
  }
  return Math.ceil(chars / 4) + images * 1000
}

export function formatTokensShort(n: number): string {
  if (n >= 1000) {
    return `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k`
  }
  return String(n)
}

export function validateMessages(messages: readonly ChatMessage[]): string | null {
  let expectedToolIds: Set<string> | null = null

  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i]!

    if (msg.role === 'system') {
      return `Mesaj #${i} beklenmeyen 'system' rolü taşıyor`
    }

    if (expectedToolIds !== null) {
      if (msg.role === 'tool') {
        if (!msg.tool_call_id || !expectedToolIds.has(msg.tool_call_id)) {
          return `Mesaj #${i} eşleşmeyen tool_call_id içeriyor: ${msg.tool_call_id ?? '(yok)'}`
        }
        expectedToolIds.delete(msg.tool_call_id)
        if (expectedToolIds.size === 0) {
          expectedToolIds = null
        }
        continue
      }
      return `Mesaj #${i} öncesi eksik araç sonucu: ${Array.from(expectedToolIds).join(', ')}`
    }

    if (msg.role === 'tool') {
      return `Mesaj #${i} öncesinde eşleşen bir tool_call olmadan 'tool' rolü kullanılmış`
    }

    if (msg.role === 'assistant' && msg.tool_calls && msg.tool_calls.length > 0) {
      expectedToolIds = new Set(msg.tool_calls.map((tc) => tc.id))
    }
  }

  if (expectedToolIds !== null && expectedToolIds.size > 0) {
    return `Eksik araç sonucu: ${Array.from(expectedToolIds).join(', ')}`
  }

  return null
}

function annotateMissingFilesOnMessage(msg: ChatMessage): ChatMessage {
  if (typeof msg.content === 'string') {
    const updated = msg.content.replace(TRUNCATE_PATH_RE, (full, count: string, rawPath: string) => {
      const cleanedPath = rawPath.replace(/ \(dosya artık mevcut değil\)$/, '').trim()
      if (cleanedPath && !fs.existsSync(cleanedPath)) {
        return `[… ${count} karakter kırpıldı; tamamı: ${cleanedPath} (dosya artık mevcut değil)]`
      }
      return full
    })
    return updated === msg.content ? msg : { ...msg, content: updated }
  }

  if (Array.isArray(msg.content)) {
    const mapped = msg.content.map((part) => {
      if (part.type === 'text') {
        const updated = part.text.replace(TRUNCATE_PATH_RE, (full, count: string, rawPath: string) => {
          const cleanedPath = rawPath.replace(/ \(dosya artık mevcut değil\)$/, '').trim()
          if (cleanedPath && !fs.existsSync(cleanedPath)) {
            return `[… ${count} karakter kırpıldı; tamamı: ${cleanedPath} (dosya artık mevcut değil)]`
          }
          return full
        })
        return updated === part.text ? part : { ...part, text: updated }
      }
      if (part.type === 'image' && part.path && !fs.existsSync(part.path)) {
        const fallback =
          part.description ??
          `[görsel: ${path.basename(part.path)} | dosya artık mevcut değil]`
        return { type: 'text' as const, text: fallback }
      }
      return part
    })
    return { ...msg, content: mapped }
  }

  return msg
}

export interface ReplayedItem {
  seq: number
  msg: ChatMessage
}

export interface ReplayResult {
  items: ReplayedItem[]
  activeCompacts: Extract<LogEntry, { t: 'compact' }>[]
  interruptedTools: InterruptedToolInfo[]
  mode?: string
  pinnedModel?: string
  workspace?: string
}

/**
 * Deterministic replay of `log.jsonl` (D-47, D-49, D-59).
 * Shared by `--resume`, `compact()`, and `undoCompact()`.
 */
export function replaySessionLog(
  entries: readonly LogEntry[],
  opts: { checkFiles?: boolean } = {},
): ReplayResult {
  let rawMessages: ReplayedItem[] = []
  let toolStarts = new Map<string, { tool: string; args: string }>()
  let toolEnds = new Map<string, { seq: number; msg: ChatMessage }>()
  let compacts = new Map<string, Extract<LogEntry, { t: 'compact' }>>()
  let mode: string | undefined
  let pinnedModel: string | undefined
  let workspace: string | undefined

  for (const entry of entries) {
    // Subagent events carry `agent` for debugging only and never enter main session history
    if (entry.agent) continue

    switch (entry.t) {
      case 'session':
        if (!workspace) workspace = entry.workspace
        if (entry.mode) mode = entry.mode
        break
      case 'clear':
        // /clear resets all prior messages AND prior compactions (D-59)
        rawMessages = []
        toolStarts = new Map()
        toolEnds = new Map()
        compacts = new Map()
        break
      case 'mode':
        mode = entry.mode
        break
      case 'model':
        pinnedModel = entry.pinned ? entry.model : undefined
        break
      case 'message':
        rawMessages.push({ seq: entry.seq, msg: entry.msg })
        break
      case 'tool-start':
        toolStarts.set(entry.callId, { tool: entry.tool, args: entry.args })
        break
      case 'tool-end':
        toolEnds.set(entry.callId, { seq: entry.seq, msg: entry.result })
        break
      case 'compact':
        compacts.set(entry.id, entry)
        break
      case 'compact-undo':
        compacts.delete(entry.compactId)
        break
      default:
        break
    }
  }

  // Reconstruct message stream, inserting tool results right after each assistant tool_calls
  const interruptedTools: InterruptedToolInfo[] = []
  let timeline: ReplayedItem[] = []

  for (const item of rawMessages) {
    const msg = opts.checkFiles ? annotateMissingFilesOnMessage(item.msg) : item.msg
    timeline.push({ seq: item.seq, msg })

    if (msg.role === 'assistant' && msg.tool_calls && msg.tool_calls.length > 0) {
      for (const tc of msg.tool_calls) {
        const endRec = toolEnds.get(tc.id)
        if (endRec) {
          const toolMsg = opts.checkFiles
            ? annotateMissingFilesOnMessage(endRec.msg)
            : endRec.msg
          timeline.push({ seq: endRec.seq, msg: toolMsg })
        } else if (toolStarts.has(tc.id)) {
          interruptedTools.push({
            callId: tc.id,
            tool: tc.function.name,
            reason: 'in_progress',
          })
          timeline.push({
            seq: item.seq,
            msg: {
              role: 'tool',
              tool_call_id: tc.id,
              name: tc.function.name,
              content:
                '[Oturum bu araç çalışırken kesildi; sonucu bilinmiyor. Etkisini kontrol et (örneğin dosyanın şimdiki hali).]',
            },
          })
        } else {
          interruptedTools.push({
            callId: tc.id,
            tool: tc.function.name,
            reason: 'not_started',
          })
          timeline.push({
            seq: item.seq,
            msg: {
              role: 'tool',
              tool_call_id: tc.id,
              name: tc.function.name,
              content: '[Oturum kesildi; bu çağrı çalıştırılmadı.]',
            },
          })
        }
      }
    }
  }

  // Apply remaining active (non-undone) compactions in chronological seq order
  const activeCompacts = Array.from(compacts.values()).sort((a, b) => a.seq - b.seq)
  for (const compact of activeCompacts) {
    const firstIdx = timeline.findIndex(
      (it) => it.seq >= compact.fromSeq && it.seq <= compact.toSeq,
    )
    if (firstIdx === -1) continue
    let lastIdx = firstIdx
    for (let i = firstIdx; i < timeline.length; i++) {
      if (timeline[i]!.seq <= compact.toSeq) {
        lastIdx = i
      } else {
        break
      }
    }
    const summaryItem: ReplayedItem = {
      seq: compact.toSeq,
      msg: {
        role: 'user',
        content: `[Önceki konuşmanın özeti]\n${compact.summary}`,
      },
    }
    timeline = [
      ...timeline.slice(0, firstIdx),
      summaryItem,
      ...timeline.slice(lastIdx + 1),
    ]
  }

  return {
    items: timeline,
    activeCompacts,
    interruptedTools,
    mode,
    pinnedModel,
    workspace,
  }
}

export class ContextService extends Service {
  static inject = ['config', 'session', 'agents', 'tmp', 'ui', 'llm', 'secrets']

  readonly cfg: ContextConfig
  private readonly ownCtx: Context
  private readonly _history: ChatMessage[] = []
  private readonly promptSections = new Map<string, PromptSection>()
  private readonly toolResultSteps = new Map<string, ToolResultStep>()
  private readonly prepareSteps = new Map<string, PrepareStep>()
  private readonly overflowSteps = new Map<string, OverflowStep>()
  private readonly metrics = new Map<string, StepMetric>()
  private pendingLogWrites: Promise<unknown>[] = []

  private lastUsagePromptTokens = 0
  private lastUsageHistoryLen = 0
  private currentWindow = 32768
  private lastBuiltRequest?: BuiltRequest
  private lastToolSpecs: ToolSpec[] = []

  constructor(ctx: Context) {
    super(ctx, 'context')
    this.ownCtx = ctx
    this.cfg = ctx.config.load('context', DEFAULT_CONTEXT_CONFIG)

    ctx.on('llm:usage', (usage) => {
      this.lastUsagePromptTokens = usage.prompt_tokens
      this.lastUsageHistoryLen = this._history.length
    })

    // Header widget: `ctx ████░░░░ 38% (12k/32k)` styled by active theme
    ctx.ui.registerHeaderWidget({
      id: 'ctx',
      order: 25,
      render: () => {
        const { estimated, window } = this.usage()
        const ratio = window > 0 ? estimated / window : 0
        const pct = Math.min(100, Math.round(ratio * 100))
        const bar = ctx.ui.progressBar(ratio, 6)
        const nums = `${formatTokensShort(estimated)}/${formatTokensShort(window)}`
        const label = `ctx ${bar} ${pct}% (${nums})`
        if (ratio >= this.cfg.compactAt) return ctx.ui.colorize('error', label)
        if (ratio >= this.cfg.compactAt * 0.8) return ctx.ui.colorize('warn', label)
        return ctx.ui.colorize('muted', label)
      },
    })
  }

  get history(): readonly ChatMessage[] {
    return this._history
  }

  /** Satisfies MessageStore for runLoop (D-62). */
  get messages(): readonly ChatMessage[] {
    return this._history
  }

  setWindow(windowTokens: number): void {
    if (windowTokens > 0) {
      this.currentWindow = windowTokens
    }
  }

  setLastToolSpecs(specs: ToolSpec[]): void {
    this.lastToolSpecs = specs
  }

  private trackLogWrite(p: Promise<unknown>): void {
    this.pendingLogWrites.push(p)
    void p.finally(() => {
      this.pendingLogWrites = this.pendingLogWrites.filter((item) => item !== p)
    })
  }

  private async flushPendingLogs(): Promise<void> {
    if (this.pendingLogWrites.length > 0) {
      await Promise.allSettled([...this.pendingLogWrites])
    }
  }

  append(message: ChatMessage): void {
    const msg = this.ownCtx.secrets.maskMessage(message)
    this._history.push(msg)
    // Tool results are durably recorded via `tool-end` in agent-loop, not as `message` (D-49)
    if (msg.role !== 'tool') {
      this.trackLogWrite(this.ownCtx.session.append({ t: 'message', msg }))
    }
  }

  clear(): void {
    this._history.length = 0
    this.lastUsagePromptTokens = 0
    this.lastUsageHistoryLen = 0
    this.lastBuiltRequest = undefined
    this.trackLogWrite(this.ownCtx.session.append({ t: 'clear' }))
  }

  registerPromptSection(section: PromptSection): Disposable {
    return this.ctx.effect(() => {
      this.promptSections.set(section.id, section)
      return () => {
        if (this.promptSections.get(section.id) === section) {
          this.promptSections.delete(section.id)
        }
      }
    }, `context.promptSection(${section.id})`)
  }

  use<S extends PipelineStage>(stage: S, step: PipelineStep<S>): Disposable {
    return this.ctx.effect(() => {
      if (stage === 'tool-result') {
        const s = step as ToolResultStep
        this.toolResultSteps.set(s.id, s)
        return () => {
          if (this.toolResultSteps.get(s.id) === s) this.toolResultSteps.delete(s.id)
        }
      }
      if (stage === 'prepare') {
        const s = step as PrepareStep
        this.prepareSteps.set(s.id, s)
        return () => {
          if (this.prepareSteps.get(s.id) === s) this.prepareSteps.delete(s.id)
        }
      }
      const s = step as OverflowStep
      this.overflowSteps.set(s.id, s)
      return () => {
        if (this.overflowSteps.get(s.id) === s) this.overflowSteps.delete(s.id)
      }
    }, `context.use(${stage}:${step.id})`)
  }

  getMetrics(): StepMetric[] {
    return Array.from(this.metrics.values())
  }

  async collectDynamicSections(): Promise<string | undefined> {
    const dynamicSections = Array.from(this.promptSections.values())
      .filter((s) => s.kind === 'dynamic')
      .sort((a, b) => (a.order ?? 50) - (b.order ?? 50))

    const parts: string[] = []
    for (const section of dynamicSections) {
      try {
        const text = await section.provide()
        if (text && text.trim().length > 0) {
          parts.push(text.trim())
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        this.ownCtx.logger('context').warn(`Dinamik prompt bölümü hatası (${section.id}): ${msg}`)
      }
    }
    return parts.length > 0 ? parts.join('\n') : undefined
  }

  async processToolResult(result: ToolResult, meta: ToolEvent): Promise<ToolResult> {
    const steps = Array.from(this.toolResultSteps.values()).sort(
      (a, b) => (a.order ?? 50) - (b.order ?? 50),
    )
    let current = result
    for (const step of steps) {
      const start = performance.now()
      const beforeChars = current.content.length
      current = await step.run(current, meta)
      const afterChars = current.content.length
      this.metrics.set(`tool-result:${step.id}`, {
        stage: 'tool-result',
        id: step.id,
        order: step.order ?? 50,
        lastDurationMs: performance.now() - start,
        lastDeltaChars: afterChars - beforeChars,
      })
    }
    return current
  }

  async buildStaticSystemPrompt(agentName: string, isSubagent = false): Promise<string> {
    const parts: string[] = [BASE_SYSTEM_PROMPT]

    const agentDef = this.ownCtx.agents.get(agentName)
    if (agentDef?.prompt?.trim()) {
      parts.push(agentDef.prompt.trim())
    }

    const staticSections = Array.from(this.promptSections.values())
      .filter((s) => s.kind === 'static' && (!isSubagent || s.subagents !== false))
      .sort((a, b) => (a.order ?? 50) - (b.order ?? 50))

    for (const section of staticSections) {
      try {
        const text = await section.provide()
        if (text && text.trim().length > 0) {
          parts.push(text.trim())
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        this.ownCtx.logger('context').warn(`Prompt bölümü hatası (${section.id}): ${msg}`)
      }
    }

    return parts.join('\n\n')
  }

  async buildRequest(
    agent: string,
    messages: readonly ChatMessage[],
    systemOverride?: string,
    metaOpts?: { model?: import('../core/llm.ts').ModelInfo; isSubagent?: boolean },
  ): Promise<BuiltRequest> {
    const isSubagent = Boolean(metaOpts?.isSubagent)
    const system = systemOverride ?? (await this.buildStaticSystemPrompt(agent, isSubagent))
    let view: ChatMessage[] = messages.map((m) => ({ ...m }))

    const steps = Array.from(this.prepareSteps.values()).sort(
      (a, b) => (a.order ?? 50) - (b.order ?? 50),
    )

    if (this.cfg.validate) {
      const baseErr = validateMessages(view)
      if (baseErr) {
        throw new Error(`Bağlam doğrulama hatası (kaynak: history): ${baseErr}`)
      }
    }

    for (const step of steps) {
      const start = performance.now()
      const beforeChars = view.reduce((acc, m) => acc + messageChars(m), 0)
      view = await step.run(view, { agent, model: metaOpts?.model, isSubagent })
      const afterChars = view.reduce((acc, m) => acc + messageChars(m), 0)

      this.metrics.set(`prepare:${step.id}`, {
        stage: 'prepare',
        id: step.id,
        order: step.order ?? 50,
        lastDurationMs: performance.now() - start,
        lastDeltaChars: afterChars - beforeChars,
      })

      if (this.cfg.validate) {
        const stepErr = validateMessages(view)
        if (stepErr) {
          throw new Error(`Bağlam doğrulama hatası (adım: ${step.id}): ${stepErr}`)
        }
      }
    }

    const built: BuiltRequest = { system, messages: view }
    this.lastBuiltRequest = built
    return built
  }

  async compact(opts?: {
    force?: boolean
    focus?: string
    signal?: AbortSignal
  }): Promise<boolean> {
    const steps = Array.from(this.overflowSteps.values()).sort(
      (a, b) => (a.order ?? 50) - (b.order ?? 50),
    )

    if (steps.length === 0) {
      this.ownCtx.ui.warn(
        'Bağlam eşiği aşıldı ancak aktif bir overflow (compaction) eklentisi yok. /clear kullanabilirsiniz.',
      )
      return false
    }

    await this.flushPendingLogs()
    const entries: LogEntry[] = []
    for await (const e of this.ownCtx.session.read()) {
      entries.push(e)
    }
    const replayed = replaySessionLog(entries)
    const beforeTokens = estimateMessageTokens(this._history)

    for (const step of steps) {
      const start = performance.now()
      const res = await step.run({
        history: this._history,
        focus: opts?.focus,
        force: opts?.force,
        signal: opts?.signal,
      })
      if (!res.compacted || !res.summary || typeof res.cutIndex !== 'number') {
        continue
      }

      const cutIndex = res.cutIndex
      if (cutIndex <= 0 || cutIndex > this._history.length) {
        continue
      }

      const newHistory: ChatMessage[] = [
        { role: 'user', content: `[Önceki konuşmanın özeti]\n${res.summary}` },
        ...this._history.slice(cutIndex),
      ]

      if (this.cfg.validate) {
        const validationErr = validateMessages(newHistory)
        if (validationErr) {
          throw new Error(`Bağlam doğrulama hatası (adım: ${step.id}): ${validationErr}`)
        }
      }

      const olderItems = replayed.items.slice(0, cutIndex)
      const fromSeq = olderItems[0]?.seq ?? 1
      const toSeq = olderItems[olderItems.length - 1]?.seq ?? fromSeq
      const compactId = `cmp_${crypto.randomBytes(4).toString('hex')}`

      await this.ownCtx.session.append(
        {
          t: 'compact',
          id: compactId,
          fromSeq,
          toSeq,
          summary: res.summary,
        },
        { sync: true },
      )

      this._history.length = 0
      this._history.push(...newHistory)
      this.lastUsagePromptTokens = 0
      this.lastUsageHistoryLen = 0

      const afterTokens = estimateMessageTokens(this._history)
      this.metrics.set(`overflow:${step.id}`, {
        stage: 'overflow',
        id: step.id,
        order: step.order ?? 50,
        lastDurationMs: performance.now() - start,
        lastDeltaChars: (afterTokens - beforeTokens) * 4,
      })

      const info = {
        id: compactId,
        beforeTokens,
        afterTokens,
        summary: res.summary,
      }
      try {
        this.ownCtx.emit('context:compacted', info)
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        this.ownCtx.logger('context').warn(`context:compacted dinleyici hatası: ${msg}`)
      }
      this.ownCtx.ui.info(
        `Bağlam özetlendi (${formatTokensShort(beforeTokens)} → ${formatTokensShort(afterTokens)} token). Geri almak için: /compact undo`,
      )
      return true
    }

    return false
  }

  async undoCompact(): Promise<boolean> {
    await this.flushPendingLogs()
    const entries: LogEntry[] = []
    for await (const e of this.ownCtx.session.read()) {
      entries.push(e)
    }

    const replayed = replaySessionLog(entries)
    const lastCompact = replayed.activeCompacts[replayed.activeCompacts.length - 1]
    if (!lastCompact) {
      return false
    }

    await this.ownCtx.session.append(
      { t: 'compact-undo', compactId: lastCompact.id },
      { sync: true },
    )

    const updatedEntries: LogEntry[] = []
    for await (const e of this.ownCtx.session.read()) {
      updatedEntries.push(e)
    }
    const restored = replaySessionLog(updatedEntries)
    this._history.length = 0
    this._history.push(...restored.items.map((it) => this.ownCtx.secrets.maskMessage(it.msg)))
    this.lastUsagePromptTokens = 0
    this.lastUsageHistoryLen = 0
    return true
  }

  async resume(sessionId: string): Promise<ResumeReport> {
    const reopened = await this.ownCtx.session.reopen(sessionId)
    const entries: LogEntry[] = []
    for await (const e of this.ownCtx.session.read(sessionId)) {
      entries.push(e)
    }

    const replayed = replaySessionLog(entries, { checkFiles: true })
    this._history.length = 0
    this._history.push(...replayed.items.map((it) => this.ownCtx.secrets.maskMessage(it.msg)))
    this.lastUsagePromptTokens = 0
    this.lastUsageHistoryLen = 0

    if (replayed.mode && this.ownCtx.agents.get(replayed.mode)) {
      this.ownCtx.agents.setActive(replayed.mode)
    }
    this.ownCtx.llm.pin(replayed.pinnedModel)

    const userMessages = this._history.filter((m) => m.role === 'user')
    const lastUser = userMessages[userMessages.length - 1]
    const lastRaw =
      typeof lastUser?.content === 'string'
        ? lastUser.content
        : Array.isArray(lastUser?.content)
          ? lastUser.content
              .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
              .map((p) => p.text)
              .join(' ')
          : ''
    const cleanedPreview = lastRaw.replace(/\s+/g, ' ').trim()
    const lastMessagePreview =
      cleanedPreview.length > 60 ? `${cleanedPreview.slice(0, 60)}…` : cleanedPreview

    const currentWs = path.resolve(this.ownCtx.config.paths.workspace)
    const prevWs = replayed.workspace ? path.resolve(replayed.workspace) : undefined
    const workspaceMismatch = Boolean(prevWs && prevWs !== currentWs)

    return {
      sessionId,
      turns: userMessages.length,
      lastMessagePreview,
      interruptedTools: replayed.interruptedTools,
      repairedBytes: reopened.repairedBytes,
      mode: replayed.mode,
      pinnedModel: replayed.pinnedModel,
      previousWorkspace: replayed.workspace,
      workspaceMismatch,
    }
  }

  async inspect(agentName: string): Promise<ContextInspection> {
    const sectionsSorted = Array.from(this.promptSections.values()).sort(
      (a, b) => (a.order ?? 50) - (b.order ?? 50),
    )
    const systemSections: ContextInspection['systemSections'] = []
    for (const sec of sectionsSorted) {
      let text = ''
      try {
        text = (await sec.provide()) ?? ''
      } catch {
        text = ''
      }
      systemSections.push({
        id: sec.id,
        kind: sec.kind,
        order: sec.order ?? 50,
        chars: text.length,
        tokens: Math.ceil(text.length / 4),
      })
    }

    const toolsChars = JSON.stringify(this.lastToolSpecs).length
    const historyTokens = estimateMessageTokens(this._history)
    const lastViewTokens = this.lastBuiltRequest
      ? estimateMessageTokens(this.lastBuiltRequest.messages, this.lastBuiltRequest.system)
      : historyTokens

    const pipelineSteps: ContextInspection['pipelineSteps'] = []
    const pushStage = (
      stage: PipelineStage,
      map: Map<string, { id: string; order?: number }>,
    ) => {
      const sorted = Array.from(map.values()).sort(
        (a, b) => (a.order ?? 50) - (b.order ?? 50),
      )
      for (const s of sorted) {
        const m = this.metrics.get(`${stage}:${s.id}`)
        pipelineSteps.push({
          stage,
          id: s.id,
          order: s.order ?? 50,
          lastDurationMs: m?.lastDurationMs,
          lastDeltaChars: m?.lastDeltaChars,
        })
      }
    }
    pushStage('tool-result', this.toolResultSteps)
    pushStage('prepare', this.prepareSteps)
    pushStage('overflow', this.overflowSteps)

    const { estimated, window } = this.usage()
    void agentName
    return {
      window,
      estimatedTotal: estimated,
      compactAt: this.cfg.compactAt,
      systemSections,
      toolsTokens: Math.ceil(toolsChars / 4),
      historyTokens,
      lastViewTokens,
      pipelineSteps,
    }
  }

  async dumpLastRequest(): Promise<string> {
    const payload = {
      sessionId: this.ownCtx.session.id,
      timestamp: new Date().toISOString(),
      request: this.lastBuiltRequest ?? { system: '', messages: [...this._history] },
      tools: this.lastToolSpecs,
    }
    return await this.ownCtx.tmp.write(
      'last-request.json',
      `${JSON.stringify(payload, null, 2)}\n`,
    )
  }

  usage(): { estimated: number; window: number } {
    if (this.lastUsagePromptTokens > 0 && this.lastUsageHistoryLen <= this._history.length) {
      const tail = this._history.slice(this.lastUsageHistoryLen)
      return {
        estimated: this.lastUsagePromptTokens + estimateMessageTokens(tail),
        window: this.currentWindow,
      }
    }
    return {
      estimated: estimateMessageTokens(this._history),
      window: this.currentWindow,
    }
  }
}

declare module 'cordis' {
  interface Context {
    context: ContextService
  }
}
