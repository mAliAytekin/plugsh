import { Context, Service } from 'cordis'
import type { Disposable } from 'cordis'
import { t } from './i18n.ts'
import type { CommandContext, CommandDefinition, CommandResult } from './types.ts'

function normalizeCommandName(raw: string): string {
  return raw.startsWith('/') ? raw.slice(1) : raw
}

export class CommandRegistry extends Service {
  private readonly commands = new Map<string, CommandDefinition>()
  private readonly aliases = new Map<string, string>()

  constructor(ctx: Context) {
    super(ctx, 'commands')
  }

  register(cmd: CommandDefinition): Disposable {
    const name = normalizeCommandName(cmd.name)
    if (this.commands.has(name) || this.aliases.has(name)) {
      throw new Error(t(this.ctx, 'core.cmd.duplicate', { name }))
    }
    const aliasList = (cmd.aliases ?? []).map(normalizeCommandName)
    for (const alias of aliasList) {
      if (this.commands.has(alias) || this.aliases.has(alias)) {
        throw new Error(t(this.ctx, 'core.cmd.alias_duplicate', { alias }))
      }
    }

    const normalized: CommandDefinition = { ...cmd, name, aliases: aliasList }

    return this.ctx.effect(() => {
      this.commands.set(name, normalized)
      for (const alias of aliasList) {
        this.aliases.set(alias, name)
      }
      return () => {
        if (this.commands.get(name) === normalized) {
          this.commands.delete(name)
        }
        for (const alias of aliasList) {
          if (this.aliases.get(alias) === name) {
            this.aliases.delete(alias)
          }
        }
      }
    }, `commands.register(${name})`)
  }

  get(name: string): CommandDefinition | undefined {
    const key = normalizeCommandName(name)
    const direct = this.commands.get(key)
    if (direct) return direct
    const target = this.aliases.get(key)
    return target ? this.commands.get(target) : undefined
  }

  list(): CommandDefinition[] {
    return Array.from(this.commands.values()).sort((a, b) => a.name.localeCompare(b.name))
  }

  async execute(
    line: string,
    c: CommandContext = { cwd: '.' },
  ): Promise<CommandResult | void> {
    const trimmed = line.trim()
    if (!trimmed) return
    const withoutSlash = normalizeCommandName(trimmed)
    const spaceIdx = withoutSlash.search(/\s/)
    const name = spaceIdx === -1 ? withoutSlash : withoutSlash.slice(0, spaceIdx)
    const args = spaceIdx === -1 ? '' : withoutSlash.slice(spaceIdx).trim()

    const cmd = this.get(name)
    if (!cmd) {
      throw new Error(t(this.ctx, 'core.cmd.unknown', { name }))
    }
    return await cmd.run(args, c)
  }
}

declare module 'cordis' {
  interface Context {
    commands: CommandRegistry
  }
}
