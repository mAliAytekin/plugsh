import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { Context } from 'cordis'
import { lt, t } from '../core/i18n.ts'

export interface MemoryConfig {
  indexMaxChars: number
  subagents: boolean
}

export const DEFAULT_MEMORY_CONFIG: MemoryConfig = {
  indexMaxChars: 2000,
  subagents: false,
}

export type MemoryScope = 'user' | 'project'
export type MemoryType = 'user' | 'feedback' | 'project'

interface ParsedNote {
  name: string
  description: string
  type: MemoryType
  content: string
  scope: MemoryScope
  filePath: string
}

const MEMORY_TOOL_NAMES = new Set(['memory_save', 'memory_read', 'memory_forget'])

const MEMORY_GUIDANCE = [
  '## Persistent Memory',
  'You have persistent memory across sessions (`memory_save`, `memory_read`, `memory_forget`).',
  'Save a note when the user states a preference, corrects your behavior, or makes a lasting project decision.',
  'Do NOT save information already readable from the repo, one-off conversation details, or secrets/credentials.',
].join('\n')

function sanitizeNoteName(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

export function computeProjectMemoryDir(globalDir: string, workspaceDir: string): string {
  let resolved = path.resolve(workspaceDir)
  try {
    resolved = fs.realpathSync(resolved)
  } catch {
    // Workspace may not exist yet
  }
  const normalized = resolved.split(path.sep).join('/')
  const hash = crypto.createHash('sha256').update(normalized, 'utf8').digest('hex').slice(0, 10)
  const dirLabel =
    path.basename(resolved).replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'project'
  return path.join(globalDir, 'projects', `${dirLabel}-${hash}`, 'memory')
}

function parseNoteFile(filePath: string, scope: MemoryScope): ParsedNote | null {
  try {
    const raw = fs.readFileSync(filePath, 'utf8')
    const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/)
    const fallbackName = path.basename(filePath, '.md')
    if (!match) {
      return {
        name: fallbackName,
        description: '',
        type: scope === 'project' ? 'project' : 'user',
        content: raw.trim(),
        scope,
        filePath,
      }
    }
    const fmLines = match[1]!.split(/\r?\n/)
    const fm: Record<string, string> = {}
    for (const line of fmLines) {
      const idx = line.indexOf(':')
      if (idx === -1) continue
      const k = line.slice(0, idx).trim()
      const v = line.slice(idx + 1).trim().replace(/^["']|["']$/g, '')
      fm[k] = v
    }
    const rawType = fm.type
    const type: MemoryType =
      rawType === 'user' || rawType === 'feedback' || rawType === 'project'
        ? rawType
        : scope === 'project'
          ? 'project'
          : 'user'
    return {
      name: fm.name || fallbackName,
      description: fm.description || '',
      type,
      content: match[2]!.trim(),
      scope,
      filePath,
    }
  } catch {
    return null
  }
}

function listNotesInDir(dir: string, scope: MemoryScope): ParsedNote[] {
  if (!fs.existsSync(dir)) return []
  const out: ParsedNote[] = []
  for (const entry of fs.readdirSync(dir).sort()) {
    if (!entry.endsWith('.md') || entry === 'MEMORY.md') continue
    const full = path.join(dir, entry)
    if (!fs.statSync(full).isFile()) continue
    const parsed = parseNoteFile(full, scope)
    if (parsed) out.push(parsed)
  }
  return out
}

function rebuildIndexFile(dir: string, scope: MemoryScope): void {
  fs.mkdirSync(dir, { recursive: true })
  const notes = listNotesInDir(dir, scope)
  const lines = notes.map(
    (n) => `- [${n.name}](${path.basename(n.filePath)}): ${n.description || n.type}`,
  )
  fs.writeFileSync(path.join(dir, 'MEMORY.md'), `${lines.join('\n')}\n`, 'utf8')
}

function readIndexText(dir: string): string {
  const indexPath = path.join(dir, 'MEMORY.md')
  if (!fs.existsSync(indexPath)) return ''
  try {
    return fs.readFileSync(indexPath, 'utf8').trim()
  } catch {
    return ''
  }
}

export const memoryPlugin = {
  name: 'memory',
  inject: ['config', 'context', 'tools', 'commands', 'secrets', 'ui', 'agent'] as const,
  apply(ctx: Context) {
    const cfg = ctx.config.load('memory', DEFAULT_MEMORY_CONFIG)
    const userDir = path.join(ctx.config.paths.global, 'memory')
    const projectDir = computeProjectMemoryDir(
      ctx.config.paths.global,
      ctx.config.paths.workspace,
    )

    const dirForScope = (scope: MemoryScope) =>
      scope === 'project' ? projectDir : userDir

    // Snapshot indices ONCE at session start so saving mid-session never invalidates prompt cache (D-39)
    const buildSessionSnapshot = (): string => {
      const userIdx = readIndexText(userDir)
      const projIdx = readIndexText(projectDir)
      const sections: string[] = [MEMORY_GUIDANCE]

      const indexParts: string[] = []
      if (userIdx) indexParts.push(`### User Memory\n${userIdx}`)
      if (projIdx) indexParts.push(`### Project Memory\n${projIdx}`)

      if (indexParts.length > 0) {
        let combined = indexParts.join('\n\n')
        if (cfg.indexMaxChars > 0 && combined.length > cfg.indexMaxChars) {
          combined = `${combined.slice(0, cfg.indexMaxChars)}\n[… memory index truncated]`
        }
        sections.push(combined)
      }
      return sections.join('\n\n')
    }

    const staticMemorySnapshot = buildSessionSnapshot()

    ctx.context.registerPromptSection({
      id: 'memory',
      kind: 'static',
      order: 30,
      subagents: cfg.subagents,
      provide: () => staticMemorySnapshot,
    })

    // Hide memory tools from subagents by default (`memory.json` -> `subagents: false`)
    if (!cfg.subagents) {
      ctx.agent.registerSubagentToolFilter((tool) => !MEMORY_TOOL_NAMES.has(tool.name))
    }

    ctx.tools.register({
      name: 'memory_save',
      description: 'Save or update a persistent memory note for future sessions.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Short kebab-case note identifier' },
          description: { type: 'string', description: 'One-line summary for MEMORY.md index' },
          type: { type: 'string', enum: ['user', 'feedback', 'project'] },
          content: { type: 'string', description: 'Markdown body of the note' },
          scope: { type: 'string', enum: ['user', 'project'] },
        },
        required: ['name', 'description', 'type', 'content', 'scope'],
      },
      tags: ['memory'],
      subject: (args: { name?: string; scope?: string }) =>
        `${args.scope ?? 'user'}:${args.name ?? ''}`,
      execute(args: {
        name: string
        description: string
        type: MemoryType
        content: string
        scope: MemoryScope
      }) {
        const safeName = sanitizeNoteName(args.name)
        if (!safeName) {
          return {
            content: 'Invalid note name. Use letters, digits, dashes or underscores.',
            display: t(ctx, 'memory.invalid_name'),
            isError: true,
          }
        }
        // Reject any note containing known secrets (D-39, D-52)
        if (
          ctx.secrets.mask(args.content) !== args.content ||
          ctx.secrets.mask(args.description) !== args.description ||
          ctx.secrets.mask(args.name) !== args.name
        ) {
          return {
            content: 'Not saved: the note contains a secret value. Remove the secret and save it again.',
            display: t(ctx, 'memory.secret_rejected'),
            isError: true,
          }
        }

        const dir = dirForScope(args.scope)
        fs.mkdirSync(dir, { recursive: true })
        const filePath = path.join(dir, `${safeName}.md`)
        const body = [
          '---',
          `name: ${safeName}`,
          `description: ${args.description.replace(/\r?\n/g, ' ').trim()}`,
          `type: ${args.type}`,
          '---',
          '',
          args.content.trim(),
          '',
        ].join('\n')

        fs.writeFileSync(filePath, body, 'utf8')
        rebuildIndexFile(dir, args.scope)
        ctx.ui.info(`● ${t(ctx, 'memory.saved_notice', { name: safeName })}`)
        return {
          content: `Memory note saved (${args.scope}): ${safeName}`,
          display: t(ctx, 'memory.saved', { scope: args.scope, name: safeName }),
        }
      },
    })

    ctx.tools.register({
      name: 'memory_read',
      description: 'Read a persistent memory note by name. Checks project scope first if scope is omitted.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Note name' },
          scope: { type: 'string', enum: ['user', 'project'] },
        },
        required: ['name'],
      },
      tags: ['read'],
      subject: (args: { name?: string }) => String(args.name ?? ''),
      execute(args: { name: string; scope?: MemoryScope }) {
        const safeName = sanitizeNoteName(args.name)
        const scopesToCheck: MemoryScope[] = args.scope ? [args.scope] : ['project', 'user']
        for (const sc of scopesToCheck) {
          const p = path.join(dirForScope(sc), `${safeName}.md`)
          if (fs.existsSync(p)) {
            const parsed = parseNoteFile(p, sc)
            if (parsed) {
              return `[${parsed.scope}/${parsed.type}] ${parsed.name}: ${parsed.description}\n\n${parsed.content}`
            }
          }
        }
        return {
          content: `Memory note not found: ${safeName}`,
          display: t(ctx, 'memory.not_found', { name: safeName }),
          isError: true,
        }
      },
    })

    ctx.tools.register({
      name: 'memory_forget',
      description: 'Delete a persistent memory note by name.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Note name' },
          scope: { type: 'string', enum: ['user', 'project'] },
        },
        required: ['name'],
      },
      tags: ['memory'],
      subject: (args: { name?: string; scope?: string }) =>
        args.scope ? `${args.scope}:${args.name ?? ''}` : String(args.name ?? ''),
      execute(args: { name: string; scope?: MemoryScope }) {
        const safeName = sanitizeNoteName(args.name)
        const projPath = path.join(projectDir, `${safeName}.md`)
        const userPath = path.join(userDir, `${safeName}.md`)
        const inProj = fs.existsSync(projPath)
        const inUser = fs.existsSync(userPath)

        // D-53: if name exists in both scopes and scope is omitted, require explicit scope
        if (!args.scope && inProj && inUser) {
          return {
            content: `'${safeName}' exists in both project and user memory. Call again with scope 'project' or 'user'.`,
            display: t(ctx, 'memory.ambiguous_scope', { name: safeName }),
            isError: true,
          }
        }

        const targetScope: MemoryScope | undefined =
          args.scope ?? (inProj ? 'project' : inUser ? 'user' : undefined)
        if (!targetScope) {
          return {
            content: `Memory note not found: ${safeName}`,
            display: t(ctx, 'memory.not_found', { name: safeName }),
            isError: true,
          }
        }
        const targetPath = path.join(dirForScope(targetScope), `${safeName}.md`)
        if (!fs.existsSync(targetPath)) {
          return {
            content: `Memory note not found (${targetScope}): ${safeName}`,
            display: t(ctx, 'memory.not_found_scope', { scope: targetScope, name: safeName }),
            isError: true,
          }
        }
        fs.unlinkSync(targetPath)
        rebuildIndexFile(dirForScope(targetScope), targetScope)
        return {
          content: `Memory note deleted (${targetScope}): ${safeName}`,
          display: t(ctx, 'memory.deleted', { scope: targetScope, name: safeName }),
        }
      },
    })

    ctx.commands.register({
      name: 'memory',
      usage: lt(ctx, 'memory.cmd.usage'),
      description: lt(ctx, 'memory.cmd.desc'),
      run(args) {
        const parts = args.trim().split(/\s+/).filter(Boolean)
        const sub = parts[0]

        if (sub === 'show' && parts[1]) {
          const safeName = sanitizeNoteName(parts[1])
          for (const sc of ['project', 'user'] as const) {
            const p = path.join(dirForScope(sc), `${safeName}.md`)
            if (fs.existsSync(p)) {
              const parsed = parseNoteFile(p, sc)
              if (parsed) {
                ctx.ui.panel(t(ctx, 'memory.show_title', { scope: sc, name: parsed.name }), parsed.content)
                return
              }
            }
          }
          ctx.ui.error(t(ctx, 'memory.not_found', { name: safeName }))
          return
        }

        if (sub === 'delete' && parts[1]) {
          const safeName = sanitizeNoteName(parts[1])
          const explicitScope =
            parts[2] === 'user' || parts[2] === 'project' ? parts[2] : undefined
          const projPath = path.join(projectDir, `${safeName}.md`)
          const userPath = path.join(userDir, `${safeName}.md`)
          if (!explicitScope && fs.existsSync(projPath) && fs.existsSync(userPath)) {
            ctx.ui.error(t(ctx, 'memory.delete_ambiguous', { name: safeName }))
            return
          }
          const targetScope: MemoryScope | undefined =
            explicitScope ?? (fs.existsSync(projPath) ? 'project' : fs.existsSync(userPath) ? 'user' : undefined)
          if (!targetScope) {
            ctx.ui.error(t(ctx, 'memory.not_found', { name: safeName }))
            return
          }
          const targetPath = path.join(dirForScope(targetScope), `${safeName}.md`)
          if (!fs.existsSync(targetPath)) {
            ctx.ui.error(t(ctx, 'memory.not_found_scope', { scope: targetScope, name: safeName }))
            return
          }
          fs.unlinkSync(targetPath)
          rebuildIndexFile(dirForScope(targetScope), targetScope)
          ctx.ui.success(t(ctx, 'memory.deleted', { scope: targetScope, name: safeName }))
          return
        }

        const projNotes = listNotesInDir(projectDir, 'project')
        const userNotes = listNotesInDir(userDir, 'user')
        if (projNotes.length === 0 && userNotes.length === 0) {
          ctx.ui.info(t(ctx, 'memory.none'))
          return
        }
        const lines: string[] = []
        if (projNotes.length > 0) {
          lines.push(t(ctx, 'memory.project_notes'))
          for (const n of projNotes) {
            lines.push(`  • ${n.name} (${n.type}) — ${n.description}`)
          }
        }
        if (userNotes.length > 0) {
          lines.push(t(ctx, 'memory.user_notes'))
          for (const n of userNotes) {
            lines.push(`  • ${n.name} (${n.type}) — ${n.description}`)
          }
        }
        ctx.ui.panel(t(ctx, 'memory.title'), lines.join('\n'))
      },
    })

    ctx.commands.register({
      name: 'remember',
      usage: lt(ctx, 'memory.remember.usage'),
      description: lt(ctx, 'memory.remember.desc'),
      run(args) {
        const text = args.trim()
        if (!text) {
          ctx.ui.warn(t(ctx, 'memory.remember.hint'))
          return
        }
        return {
          prompt: `Please save the following information to persistent memory using the memory_save tool (choose an appropriate scope and name): ${text}`,
        }
      },
    })
  },
}

export default memoryPlugin
