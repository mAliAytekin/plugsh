import fs from 'node:fs'
import path from 'node:path'
import type { Context } from 'cordis'
import type { CompletionMatch } from './ui.ts'

const IGNORED_DIRS = new Set(['.git', 'node_modules', 'dist'])

function completeWorkspacePath(token: string, workspace: string): CompletionMatch | undefined {
  const hasAt = token.startsWith('@')
  const raw = hasAt ? token.slice(1) : token
  const looksLikePath =
    hasAt ||
    raw.startsWith('./') ||
    raw.startsWith('../') ||
    raw.includes('/') ||
    raw.startsWith('.')

  if (!looksLikePath && raw.length === 0) return undefined

  const slashIdx = raw.lastIndexOf('/')
  const dirPart = slashIdx === -1 ? '' : raw.slice(0, slashIdx + 1)
  const basePart = slashIdx === -1 ? raw : raw.slice(slashIdx + 1)

  const searchDir = path.resolve(workspace, dirPart || '.')
  if (!fs.existsSync(searchDir)) return undefined

  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(searchDir, { withFileTypes: true })
  } catch {
    return undefined
  }

  const matches: string[] = []
  for (const e of entries) {
    if (IGNORED_DIRS.has(e.name)) continue
    if (!e.name.startsWith(basePart)) continue
    const suffix = e.isDirectory() ? '/' : ''
    const rel = `${dirPart}${e.name}${suffix}`
    matches.push(hasAt ? `@${rel}` : rel)
  }

  if (matches.length === 0) return undefined
  return { items: matches.slice(0, 40), replace: token }
}

/**
 * Plugin providing Tab autocomplete for slash commands, subcommand arguments,
 * live models/modes/plugins/watchers, and workspace file paths (D-64).
 */
export const uiCompleterPlugin = {
  name: 'ui-completer',
  inject: ['ui', 'commands', 'agents', 'llm', 'plugins', 'config'] as const,
  apply(ctx: Context) {
    const workspace = ctx.config.paths.workspace

    ctx.ui.registerCompleter((line): CompletionMatch | undefined => {
      // 1. Slash command name completion: `/...` (single token, no space yet)
      if (/^\/[^\s]*$/.test(line)) {
        const names = ctx.commands
          .list()
          .map((c) => `/${c.name}`)
          .filter((n) => n.startsWith(line))
        return names.length > 0 ? { items: names, replace: line } : undefined
      }

      // 2. `/mode <primary>`
      const modeMatch = line.match(/^\/mode\s+([^\s]*)$/)
      if (modeMatch) {
        const prefix = modeMatch[1] ?? ''
        const items = ctx.agents
          .list('primary')
          .map((a) => a.name)
          .filter((n) => n.startsWith(prefix))
        return { items, replace: prefix }
      }

      // 3. `/model <id | auto>`
      const modelMatch = line.match(/^\/model\s+([^\s]*)$/)
      if (modelMatch) {
        const prefix = modelMatch[1] ?? ''
        const items = ['auto', ...ctx.llm.models().map((m) => m.id)].filter((id) =>
          id.startsWith(prefix),
        )
        return { items, replace: prefix }
      }

      // 4. `/plugins [on|off] [<name>]`
      const pluginsSub = line.match(/^\/plugins\s+([^\s]*)$/)
      if (pluginsSub) {
        const prefix = pluginsSub[1] ?? ''
        const items = ['on', 'off'].filter((s) => s.startsWith(prefix))
        return { items, replace: prefix }
      }
      const pluginsArg = line.match(/^\/plugins\s+(on|off)\s+([^\s]*)$/)
      if (pluginsArg) {
        const action = pluginsArg[1]!
        const prefix = pluginsArg[2] ?? ''
        const items = ctx.plugins
          .list()
          .filter((p) =>
            action === 'off' ? p.state === 'active' && !p.required : p.state !== 'active',
          )
          .map((p) => p.name)
          .filter((n) => n.startsWith(prefix))
        return { items, replace: prefix }
      }

      // 5. `/context <pipeline|dump>`, `/compact <undo>`, `/trust <revoke>`, `/mcp <restart>`, `/memory <show|delete>`
      const simpleSub = line.match(/^\/(context|compact|trust|mcp|memory)\s+([^\s]*)$/)
      if (simpleSub) {
        const cmd = simpleSub[1]!
        const prefix = simpleSub[2] ?? ''
        const map: Record<string, string[]> = {
          context: ['pipeline', 'dump'],
          compact: ['undo'],
          trust: ['revoke'],
          mcp: ['restart'],
          memory: ['show', 'delete'],
        }
        const items = (map[cmd] ?? []).filter((s) => s.startsWith(prefix))
        return { items, replace: prefix }
      }

      // 6. Workspace file/directory path completion for the trailing token
      const tokenMatch = line.match(/(?:^|\s)([^\s]+)$/)
      if (tokenMatch) {
        const token = tokenMatch[1]!
        if (!token.startsWith('/')) {
          return completeWorkspacePath(token, workspace)
        }
      }

      return undefined
    })
  },
}

export default uiCompleterPlugin
