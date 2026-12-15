import { Context, Service } from 'cordis'
import type { Disposable } from 'cordis'
import { t as tx } from './i18n.ts'
import type {
  Awaitable,
  JSONSchema,
  PermissionGate,
  ToolCall,
  ToolContext,
  ToolDefinition,
  ToolEvent,
  ToolPolicy,
  ToolResult,
} from './types.ts'

export function matchesToolPolicy(tool: ToolDefinition, policy?: ToolPolicy): boolean {
  if (!policy) return true
  if (policy.tags !== undefined) {
    if (tool.tags.length === 0) return false
    for (const tag of tool.tags) {
      if (!policy.tags.includes(tag)) return false
    }
  }
  if (policy.deny?.includes(tool.name)) return false
  if (policy.allow && policy.allow.length > 0 && !policy.allow.includes(tool.name)) {
    return false
  }
  return true
}

function matchesType(value: unknown, expected: string): boolean {
  if (expected === 'null') return value === null
  if (expected === 'array') return Array.isArray(value)
  if (expected === 'integer') return Number.isInteger(value)
  if (expected === 'object') return value !== null && typeof value === 'object' && !Array.isArray(value)
  return typeof value === expected
}

function invalidArgument(value: unknown, schema: JSONSchema, path: string): string | undefined {
  const types = schema.type === undefined ? [] : [schema.type].flat()
  if (types.length && !types.some((type) => matchesType(value, type))) {
    return `Invalid parameter: ${path} (expected ${types.join(' | ')})`
  }
  if (Array.isArray(value) && schema.items) {
    for (const [index, item] of value.entries()) {
      const error = invalidArgument(item, schema.items, `${path}[${index}]`)
      if (error) return error
    }
  } else if (value && typeof value === 'object') {
    const args = value as Record<string, unknown>
    for (const key of schema.required ?? []) {
      if (!Object.hasOwn(args, key)) return `Missing required parameter: ${key}`
    }
    for (const [key, child] of Object.entries(schema.properties ?? {})) {
      if (!Object.hasOwn(args, key)) continue
      const error = invalidArgument(args[key], child, path ? `${path}.${key}` : key)
      if (error) return error
    }
  }
}

function isReadOnlyTool(tool: ToolDefinition): boolean {
  return tool.tags.length > 0 && tool.tags.every((tag) => tag === 'read')
}

function formatError(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** Model-facing English text with a Turkish line for the terminal (D-75). */
function failure(content: string, display: string): ToolResult {
  return { content, display, isError: true }
}

export class ToolRegistry extends Service {
  private readonly tools = new Map<string, ToolDefinition>()
  private profilePolicy?: ToolPolicy
  private permissionGate?: PermissionGate

  constructor(ctx: Context) {
    super(ctx, 'tools')
  }

  setProfilePolicy(policy?: ToolPolicy): void {
    this.profilePolicy = policy
  }

  getProfilePolicy(): ToolPolicy | undefined {
    return this.profilePolicy
  }

  setPermissionGate(gate: PermissionGate): Disposable {
    if (this.permissionGate) {
      throw new Error(tx(this.ctx, 'core.tools.gate_duplicate'))
    }
    return this.ctx.effect(() => {
      this.permissionGate = gate
      return () => {
        if (this.permissionGate === gate) {
          this.permissionGate = undefined
        }
      }
    }, 'tools.setPermissionGate')
  }

  hasPermissionGate(): boolean {
    return this.permissionGate !== undefined
  }

  register(tool: ToolDefinition): Disposable {
    if (this.tools.has(tool.name)) {
      throw new Error(tx(this.ctx, 'core.tools.duplicate', { name: tool.name }))
    }
    return this.ctx.effect(() => {
      this.tools.set(tool.name, tool)
      return () => {
        if (this.tools.get(tool.name) === tool) {
          this.tools.delete(tool.name)
        }
      }
    }, `tools.register(${tool.name})`)
  }

  get(name: string): ToolDefinition | undefined {
    return this.tools.get(name)
  }

  list(filter?: ToolPolicy): ToolDefinition[] {
    const result: ToolDefinition[] = []
    for (const tool of this.tools.values()) {
      if (!matchesToolPolicy(tool, this.profilePolicy)) continue
      if (!matchesToolPolicy(tool, filter)) continue
      result.push(tool)
    }
    result.sort((a, b) => a.name.localeCompare(b.name))
    return result
  }

  async invoke(
    call: ToolCall,
    t: ToolContext,
    activePolicy?: ToolPolicy,
    hooks?: { beforeExecute?: (e: ToolEvent) => Awaitable<void> },
  ): Promise<ToolResult> {
    const tool = this.tools.get(call.function.name)
    if (
      !tool ||
      (t.allowedTools !== undefined && !t.allowedTools.includes(tool.name)) ||
      !matchesToolPolicy(tool, this.profilePolicy) ||
      !matchesToolPolicy(tool, activePolicy)
    ) {
      const available = t.allowedTools ?? this.list(activePolicy).map((def) => def.name)
      return failure(
        `Unknown tool: ${call.function.name}. Available tools: ${available.join(', ') || '(none)'}.`,
        tx(this.ctx, 'core.tools.unknown', { name: call.function.name }),
      )
    }

    // Parse JSON arguments
    let parsed: unknown
    try {
      const raw = call.function.arguments.trim()
      parsed = raw === '' ? {} : JSON.parse(raw)
    } catch (err) {
      return failure(
        `Invalid tool arguments (JSON parse error: ${formatError(err)}). Send the arguments as one JSON object that matches the tool schema.`,
        tx(this.ctx, 'core.tools.bad_json', { error: formatError(err) }),
      )
    }

    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return failure(
        'Invalid tool arguments: expected a JSON object that matches the tool schema.',
        tx(this.ctx, 'core.tools.not_object'),
      )
    }

    const args = parsed as Record<string, unknown>

    let subject: string
    try {
      const error = invalidArgument(args, tool.parameters, '')
      if (error) {
        const expected = Object.keys(tool.parameters.properties ?? {}).join(', ')
        return failure(
          `${error}. Parameters of ${tool.name}: ${expected || '(none)'}; required: ${(tool.parameters.required ?? []).join(', ') || '(none)'}.`,
          tx(this.ctx, 'core.tools.bad_args', { error }),
        )
      }
      subject = tool.subject?.(args) ?? ''
    } catch (err) {
      return failure(`Invalid tool arguments: ${formatError(err)}`, tx(this.ctx, 'core.tools.bad_args', { error: formatError(err) }))
    }

    const event: ToolEvent = {
      callId: call.id,
      tool,
      args,
      rawArgs: call.function.arguments,
      subject,
      context: t,
    }

    // Permission gate (D-63: fail closed when permissions plugin is unavailable)
    if (this.permissionGate) {
      try {
        const decision = await this.permissionGate(event)
        if (!decision.allow) {
          return failure(
            `Permission denied: ${decision.reason}. Do not repeat this call; choose another approach or ask the user.`,
            decision.reason,
          )
        }
      } catch (err) {
        return failure(`Permission check failed: ${formatError(err)}`, tx(this.ctx, 'core.tools.perm_check_failed', { error: formatError(err) }))
      }
    } else if (!isReadOnlyTool(tool)) {
      return failure(
        'Permission layer is not loaded; this tool cannot run. Only read-only tools are available.',
        tx(this.ctx, 'perm.not_loaded'),
      )
    }

    // Serial tool:before hook for other listeners
    try {
      const denied = await this.ctx.serial('tool:before', event)
      if (typeof denied === 'string') {
        return failure(`Blocked: ${denied}`, denied)
      }
    } catch (err) {
      this.ctx.logger('tools').warn(tx(this.ctx, 'core.listener_error', { event: 'tool:before', error: formatError(err) }))
    }

    // Optional hook invoked after validation & permission pass, immediately before execute()
    if (hooks?.beforeExecute) {
      await hooks.beforeExecute(event)
    }

    // Execute the tool; errors always return to the model as ToolResult
    let result: ToolResult
    try {
      const rawResult = await tool.execute(args, t)
      result = typeof rawResult === 'string' ? { content: rawResult } : rawResult
    } catch (err) {
      result = failure(`Tool error (${tool.name}): ${formatError(err)}`, tx(this.ctx, 'core.tools.error', { name: tool.name, error: formatError(err) }))
    }

    // Notify observers; listener errors must not break the loop
    try {
      this.ctx.emit('tool:after', event, result)
    } catch (err) {
      this.ctx.logger('tools').warn(tx(this.ctx, 'core.listener_error', { event: 'tool:after', error: formatError(err) }))
    }

    return result
  }
}

declare module 'cordis' {
  interface Context {
    tools: ToolRegistry
  }
}
