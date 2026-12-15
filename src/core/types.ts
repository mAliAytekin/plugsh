import type { LocalizedText } from './i18n.ts'

export type Awaitable<T> = T | PromiseLike<T>

export interface JSONSchema {
  type?: string | string[]
  description?: string
  properties?: Record<string, JSONSchema>
  required?: string[]
  enum?: unknown[]
  items?: JSONSchema
  additionalProperties?: boolean | JSONSchema
  default?: unknown
  [key: string]: unknown
}

// --- LLM standard message & capability types ---

export type Cap = 'tools' | 'vision' | 'reasoning'

export type ContentPart =
  | { type: 'text'; text: string }
  | { type: 'image'; path: string; mediaType: string; data?: string; description?: string }

export interface ToolCall {
  id: string
  type: 'function'
  function: {
    name: string
    arguments: string
  }
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string | ContentPart[] | null
  tool_calls?: ToolCall[]
  tool_call_id?: string
  name?: string
  /** Preserved assistant reasoning text for thinking models that require it back on tool calls (D-87). */
  reasoning_content?: string
  /** Marks a user message written by the harness, not by the user (D-76). */
  origin?: 'harness'
}

export interface Usage {
  prompt_tokens: number
  completion_tokens: number
  total_tokens: number
}

// --- Tool types ---

export type ToolTag = 'read' | 'write' | 'exec' | 'network' | 'agent' | 'memory'

export interface ToolContext {
  signal: AbortSignal
  cwd: string
  agent: string
  callId: string
  allowedTools?: readonly string[]
}

export type ToolImage =
  | { path: string; mediaType: string; label?: string }
  | { data: string; mediaType: string; label?: string }

export interface ToolResult {
  content: string
  isError?: boolean
  display?: string
  data?: unknown
  images?: ToolImage[]
}

// `any` is used as the default generic parameter so heterogeneous ToolDefinition
// instances can be stored and invoked in a single ToolRegistry without variance errors.
export interface ToolDefinition<A = any> {
  name: string
  description: string
  parameters: JSONSchema
  tags: ToolTag[]
  execute(args: A, t: ToolContext): Awaitable<string | ToolResult>
  subject?(args: A): string
  preview?(args: A, t: ToolContext): Awaitable<string | undefined>
}

export interface ToolEvent {
  callId: string
  tool: ToolDefinition
  args: Record<string, unknown>
  rawArgs: string
  subject: string
  context: ToolContext
}

export interface ToolPolicy {
  tags?: ToolTag[]
  allow?: string[]
  deny?: string[]
}

export type PermissionDecision =
  | { allow: true }
  | { allow: false; reason: string }

export type PermissionGate = (e: ToolEvent) => Promise<PermissionDecision>

// --- Command types ---

export interface CommandContext {
  cwd: string
}

export interface CommandResult {
  prompt?: string
  exit?: boolean
}

export interface CommandDefinition {
  name: string
  /** Resolved when shown (`resolveText`), so a function follows `/lang` switches (D-94). */
  description: LocalizedText
  usage?: LocalizedText
  aliases?: string[]
  run(args: string, c: CommandContext): Awaitable<void | CommandResult>
}

// --- Agent types ---

export interface AgentDefinition {
  name: string
  /** Resolved when shown or sent (`resolveText`) (D-94). */
  description: LocalizedText
  mode: 'primary' | 'subagent' | 'all'
  prompt: string
  tools?: ToolPolicy
  model?: string
  needs?: Cap[]
  prefer?: string[]
  maxSteps?: number
  expose?: 'task' | 'tool' | 'both'
  parameters?: JSONSchema
  canDelegate?: boolean
}

export interface TurnInfo {
  agent: string
  input: string
  model?: string
}

export interface RunResult {
  text: string
  steps: number
  stopped: 'done' | 'max_steps' | 'aborted' | 'error'
  error?: string
}

// --- Turn ledger (D-76) ---

export interface TurnToolRecord {
  step: number
  callId: string
  tool: string
  tags: readonly ToolTag[]
  /** Arguments as canonical JSON (sorted keys). */
  argsKey: string
  subject: string
  /** Hash of the result the model saw, before turn hooks added notes. */
  resultKey: string
  isError: boolean
  /** A turn hook answered and the tool did not run. */
  skipped: boolean
  /** Workspace-relative paths this call changed (`/` separated). */
  changed: readonly string[]
  epochBefore: number
  epochAfter: number
  /** Head and tail of the result, for notes and task state. */
  excerpt: string
  truncated: boolean
}

export interface TurnNote {
  step: number
  kind: string
  detail?: string
}

export interface TurnState {
  readonly agent: string
  readonly input: string
  readonly isMainSession: boolean
  readonly step: number
  readonly maxSteps: number
  readonly workspace: string
  readonly toolNames: readonly string[]
  readonly records: readonly TurnToolRecord[]
  /** Workspace-relative path → step of its last change. */
  readonly changedFiles: ReadonlyMap<string, number>
  /** Increments whenever the workspace changes. */
  readonly epoch: number
  readonly compactions: number
  /** Number of interventions marked as stuck. */
  readonly stuck: number
  readonly notes: readonly TurnNote[]
  readonly signal: AbortSignal
  /** Set when a turn hook requests stopping tool calls and producing a final answer (D-88). */
  readonly finalAnswerReason?: string
  note(kind: string, detail?: string, opts?: { stuck?: boolean }): void
  /** Ask agent-loop to disable tools on the next step and produce a final answer (D-88). */
  requestFinalAnswer(reason: string): void
}

export interface TurnToolCall {
  callId: string
  name: string
  tool?: ToolDefinition
  args?: Record<string, unknown>
  argsKey: string
}

export interface FinishNudge {
  /** Model-facing text, appended as a harness user message. */
  message: string
  /** Short user-facing line. */
  display?: string
}

export interface TurnHook {
  id: string
  order?: number
  /** Return a result to answer without running the tool. */
  beforeTool?(call: TurnToolCall, turn: TurnState): Awaitable<ToolResult | void>
  /** Runs after the tool-result pipeline; `turn.records` does not yet include `record`. */
  afterTool?(record: TurnToolRecord, result: ToolResult, turn: TurnState): Awaitable<ToolResult | void>
  /** The model answered without tool calls. Return a nudge to continue the turn. */
  beforeFinish?(text: string, turn: TurnState): Awaitable<FinishNudge | void>
}

export interface CompactionInfo {
  id: string
  beforeTokens: number
  afterTokens: number
  summary: string
}

export interface WatchReport {
  summary?: string
  openAlerts?: number
  pageUrl?: string
}

export interface Notification {
  key: string
  title: string
  body?: string
  level: 'info' | 'warn' | 'critical'
  url?: string
  ts: number
}

// --- Harness configuration ---

export interface ProfileConfig {
  plugins: string[]
  tools?: ToolPolicy
}

export interface HarnessConfig {
  defaultProfile: string
  defaultMode: string
  profiles: Record<string, ProfileConfig>
  ext: { enabled: boolean }
  discoveryTimeoutMs: number
}

export type ProjectTrustState = 'trusted' | 'session' | 'denied'

// --- Cordis Events augmentation ---

declare module 'cordis' {
  interface Events {
    'tool:before'(e: ToolEvent): Awaitable<string | void>
    'tool:after'(e: ToolEvent, r: ToolResult): void
    'agent:turn-start'(info: TurnInfo): void
    'agent:turn-end'(info: TurnInfo, r: RunResult): void
    'llm:pin-changed'(id?: string): void
    'agent:mode-changed'(mode: string, prev: string): void
    'agents:changed'(): void
    'llm:usage'(usage: Usage, agent: string): void
    'context:compacted'(info: CompactionInfo): void
    'ui:interrupt'(): boolean | void
    'repl:before-prompt'(): Awaitable<void>
    'watch:report'(id: string, report: WatchReport): void
    'notify:sent'(n: Notification): void
    'i18n:changed'(locale: string, prev: string): void
  }
}
