import { Context, Service } from 'cordis'
import type { Disposable } from 'cordis'
import { t } from './i18n.ts'
import type { AgentDefinition } from './types.ts'

export class AgentRegistry extends Service {
  private readonly ownCtx: Context
  private readonly agents = new Map<string, AgentDefinition>()
  private _active = ''

  constructor(ctx: Context) {
    super(ctx, 'agents')
    this.ownCtx = ctx
  }

  private notifyChanged(): void {
    try {
      this.ownCtx.emit('agents:changed')
    } catch {
      // Ignore listener errors
    }
  }

  register(def: AgentDefinition): Disposable {
    if (this.agents.has(def.name)) {
      throw new Error(t(this.ctx, 'core.agent.duplicate', { name: def.name }))
    }
    return this.ctx.effect(() => {
      this.agents.set(def.name, def)
      this.notifyChanged()
      return () => {
        if (this.agents.get(def.name) === def) {
          this.agents.delete(def.name)
          if (this._active === def.name) {
            this._active = ''
          }
          this.notifyChanged()
        }
      }
    }, `agents.register(${def.name})`)
  }

  get(name: string): AgentDefinition | undefined {
    return this.agents.get(name)
  }

  list(mode?: AgentDefinition['mode']): AgentDefinition[] {
    const result: AgentDefinition[] = []
    for (const def of this.agents.values()) {
      if (!mode) {
        result.push(def)
      } else if (mode === 'primary') {
        if (def.mode === 'primary' || def.mode === 'all') result.push(def)
      } else if (mode === 'subagent') {
        if (def.mode === 'subagent' || def.mode === 'all') result.push(def)
      } else if (def.mode === 'all') {
        result.push(def)
      }
    }
    result.sort((a, b) => a.name.localeCompare(b.name))
    return result
  }

  get active(): string {
    return this._active
  }

  setActive(name: string): void {
    const def = this.agents.get(name)
    if (!def) {
      throw new Error(t(this.ctx, 'core.agent.unknown_mode', { name }))
    }
    if (def.mode !== 'primary' && def.mode !== 'all') {
      throw new Error(t(this.ctx, 'core.agent.not_primary', { name }))
    }
    const prev = this._active
    if (prev === name) return
    this._active = name
    try {
      this.ownCtx.emit('agent:mode-changed', name, prev)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      this.ownCtx.logger('agents').warn(t(this.ownCtx, 'core.listener_error', { event: 'agent:mode-changed', error: msg }))
    }
  }
}

declare module 'cordis' {
  interface Context {
    agents: AgentRegistry
  }
}
