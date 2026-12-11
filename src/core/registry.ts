import { Context, Service } from 'cordis'
import type { Disposable } from 'cordis'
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
    return `Geçersiz parametre: ${path} (${types.join(' | ')} bekleniyordu)`
  }
  if (Array.isArray(value) && schema.items) {
    for (const [index, item] of value.entries()) {
      const error = invalidArgument(item, schema.items, `${path}[${index}]`)
      if (error) return error
    }
  } else if (value && typeof value === 'object') {
    const args = value as Record<string, unknown>
    for (const key of schema.required ?? []) {
      if (!Object.hasOwn(args, key)) return `Eksik zorunlu parametre: ${key}`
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
      throw new Error('İzin kapısı zaten kayıtlı')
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
      throw new Error(`Araç zaten kayıtlı: ${tool.name}`)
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
      return {
        content: `Bilinmeyen araç: ${call.function.name}`,
        isError: true,
      }
    }

    // Parse JSON arguments
    let parsed: unknown
    try {
      const raw = call.function.arguments.trim()
      parsed = raw === '' ? {} : JSON.parse(raw)
    } catch (err) {
      return {
        content: `Geçersiz araç argümanları (JSON hatası): ${formatError(err)}`,
        isError: true,
      }
    }

    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return {
        content: 'Geçersiz araç argümanları: JSON nesnesi bekleniyordu',
        isError: true,
      }
    }

    const args = parsed as Record<string, unknown>

    let subject: string
    try {
      const error = invalidArgument(args, tool.parameters, '')
      if (error) return { content: error, isError: true }
      subject = tool.subject?.(args) ?? ''
    } catch (err) {
      return { content: `Geçersiz araç argümanları: ${formatError(err)}`, isError: true }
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
          return { content: decision.reason, isError: true }
        }
      } catch (err) {
        return {
          content: `İzin kontrolü başarısız: ${formatError(err)}`,
          isError: true,
        }
      }
    } else if (!isReadOnlyTool(tool)) {
      return {
        content: 'İzin katmanı yüklü değil; bu araç çalıştırılamaz',
        isError: true,
      }
    }

    // Serial tool:before hook for other listeners
    try {
      const denied = await this.ctx.serial('tool:before', event)
      if (typeof denied === 'string') {
        return { content: denied, isError: true }
      }
    } catch (err) {
      this.ctx.logger('tools').warn(`tool:before dinleyici hatası: ${formatError(err)}`)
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
      result = {
        content: `Araç hatası (${tool.name}): ${formatError(err)}`,
        isError: true,
      }
    }

    // Notify observers; listener errors must not break the loop
    try {
      this.ctx.emit('tool:after', event, result)
    } catch (err) {
      this.ctx.logger('tools').warn(`tool:after dinleyici hatası: ${formatError(err)}`)
    }

    return result
  }
}

declare module 'cordis' {
  interface Context {
    tools: ToolRegistry
  }
}
