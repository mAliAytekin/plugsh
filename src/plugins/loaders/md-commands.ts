import fs from 'node:fs'
import path from 'node:path'
import type { Context } from 'cordis'
import { lt } from '../../core/i18n.ts'
import type { LocalizedText } from '../../core/i18n.ts'
import { parseFrontmatter } from './md-agents.ts'

interface MdCommandEntry {
  name: string
  description: LocalizedText
  usage?: string
  aliases?: string[]
  agent?: string
  subagent?: string
  body: string
}

export const mdCommandsPlugin = {
  name: 'md-commands',
  inject: ['config', 'commands', 'agents', 'agent', 'ui'] as const,
  apply(ctx: Context) {
    const dirs: string[] = [path.join(ctx.config.paths.global, 'commands')]
    if (ctx.config.paths.project) {
      dirs.push(path.join(ctx.config.paths.project, 'commands'))
    }

    // Project overrides global by command name
    const discovered = new Map<string, MdCommandEntry>()

    for (const dir of dirs) {
      if (!fs.existsSync(dir)) continue
      for (const file of fs.readdirSync(dir).sort()) {
        if (!file.endsWith('.md')) continue
        const full = path.join(dir, file)
        if (!fs.statSync(full).isFile()) continue
        const name = path.basename(file, '.md')
        const raw = fs.readFileSync(full, 'utf8')
        const { meta, body } = parseFrontmatter(raw)

        discovered.set(name, {
          name,
          description:
            meta.description !== undefined
              ? String(meta.description)
              : lt(ctx, 'loaders.md_command.default_desc', { name }),
          usage: typeof meta.usage === 'string' ? meta.usage : undefined,
          aliases: Array.isArray(meta.aliases) ? meta.aliases.map(String) : undefined,
          agent: typeof meta.agent === 'string' && meta.agent ? meta.agent : undefined,
          subagent: typeof meta.subagent === 'string' && meta.subagent ? meta.subagent : undefined,
          body,
        })
      }
    }

    for (const entry of discovered.values()) {
      if (ctx.commands.get(entry.name)) continue
      ctx.commands.register({
        name: entry.name,
        description: entry.description,
        usage: entry.usage,
        aliases: entry.aliases,
        async run(args) {
          const expanded = entry.body.includes('$ARGUMENTS')
            ? entry.body.split('$ARGUMENTS').join(args)
            : args
              ? `${entry.body}\n\n${args}`
              : entry.body

          // Agent command: runs a subagent in an isolated context (concepts.md)
          if (entry.subagent) {
            const controller = new AbortController()
            const unsubscribe = ctx.on('ui:interrupt', () => {
              controller.abort()
              return true
            }, true)
            try {
              const res = await ctx.agent.runSubAgent(entry.subagent, expanded, {
                signal: controller.signal,
              })
              if (res.stopped === 'done' && res.text) ctx.ui.print(res.text)
            } finally {
              unsubscribe()
            }
            return
          }

          // Optional mode switch before sending template prompt
          if (entry.agent && ctx.agents.get(entry.agent)) {
            ctx.agents.setActive(entry.agent)
          }

          return { prompt: expanded }
        },
      })
    }
  },
}

export default mdCommandsPlugin
