import fs from 'node:fs'
import path from 'node:path'
import type { Context } from 'cordis'
import type { AgentDefinition, Cap, ToolPolicy, ToolTag } from '../../core/types.ts'

/**
 * Lightweight YAML-subset frontmatter parser supporting scalars, inline arrays `[a, b]`,
 * inline objects `{ tags: [read], deny: [shell] }`, and quoted strings.
 */
export function parseFrontmatter(raw: string): {
  meta: Record<string, unknown>
  body: string
} {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/)
  if (!match) {
    return { meta: {}, body: raw.trim() }
  }

  const meta: Record<string, unknown> = {}
  const lines = match[1]!.split(/\r?\n/)
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const colon = trimmed.indexOf(':')
    if (colon === -1) continue
    const key = trimmed.slice(0, colon).trim()
    // Strip trailing inline comments outside quotes
    const rawVal = stripInlineComment(trimmed.slice(colon + 1).trim())
    meta[key] = parseYamlValue(rawVal)
  }
  return { meta, body: match[2]!.trim() }
}

function stripInlineComment(val: string): string {
  let inSingle = false
  let inDouble = false
  for (let i = 0; i < val.length; i++) {
    const ch = val[i]!
    if (ch === "'" && !inDouble) inSingle = !inSingle
    else if (ch === '"' && !inSingle) inDouble = !inDouble
    else if (ch === '#' && !inSingle && !inDouble && (i === 0 || /\s/.test(val[i - 1]!))) {
      return val.slice(0, i).trim()
    }
  }
  return val
}

function splitTopLevel(inner: string): string[] {
  const parts: string[] = []
  let cur = ''
  let depth = 0
  let inSingle = false
  let inDouble = false
  for (const ch of inner) {
    if (ch === "'" && !inDouble) inSingle = !inSingle
    else if (ch === '"' && !inSingle) inDouble = !inDouble
    else if (!inSingle && !inDouble) {
      if (ch === '[' || ch === '{') depth += 1
      else if (ch === ']' || ch === '}') depth -= 1
      else if (ch === ',' && depth === 0) {
        parts.push(cur.trim())
        cur = ''
        continue
      }
    }
    cur += ch
  }
  if (cur.trim().length > 0) parts.push(cur.trim())
  return parts
}

function parseYamlValue(raw: string): unknown {
  if (!raw) return ''
  if (
    (raw.startsWith('"') && raw.endsWith('"')) ||
    (raw.startsWith("'") && raw.endsWith("'"))
  ) {
    return raw.slice(1, -1)
  }
  if (raw === 'true') return true
  if (raw === 'false') return false
  if (/^-?\d+(\.\d+)?$/.test(raw)) return Number(raw)

  if (raw.startsWith('[') && raw.endsWith(']')) {
    const inner = raw.slice(1, -1).trim()
    if (!inner) return []
    return splitTopLevel(inner).map((item) => parseYamlValue(item))
  }

  if (raw.startsWith('{') && raw.endsWith('}')) {
    const inner = raw.slice(1, -1).trim()
    const obj: Record<string, unknown> = {}
    if (!inner) return obj
    for (const pair of splitTopLevel(inner)) {
      const idx = pair.indexOf(':')
      if (idx === -1) continue
      const k = pair.slice(0, idx).trim().replace(/^["']|["']$/g, '')
      const v = pair.slice(idx + 1).trim()
      obj[k] = parseYamlValue(v)
    }
    return obj
  }

  return raw
}

function parseToolPolicy(val: unknown): ToolPolicy | undefined {
  if (typeof val !== 'object' || val === null || Array.isArray(val)) return undefined
  const obj = val as Record<string, unknown>
  const policy: ToolPolicy = {}
  if (Array.isArray(obj.tags)) policy.tags = obj.tags.map(String) as ToolTag[]
  if (Array.isArray(obj.allow)) policy.allow = obj.allow.map(String)
  if (Array.isArray(obj.deny)) policy.deny = obj.deny.map(String)
  return policy
}

export const mdAgentsPlugin = {
  name: 'md-agents',
  inject: ['config', 'agents'] as const,
  apply(ctx: Context) {
    const dirs: string[] = [path.join(ctx.config.paths.global, 'agents')]
    // Only scan project `.plugsh/agents` when project is trusted (`config.paths.project`)
    if (ctx.config.paths.project) {
      dirs.push(path.join(ctx.config.paths.project, 'agents'))
    }

    // Later directory (project) overrides earlier directory (global) by agent name
    const discovered = new Map<string, AgentDefinition>()

    for (const dir of dirs) {
      if (!fs.existsSync(dir)) continue
      for (const file of fs.readdirSync(dir).sort()) {
        if (!file.endsWith('.md')) continue
        const full = path.join(dir, file)
        if (!fs.statSync(full).isFile()) continue
        const name = path.basename(file, '.md')
        const raw = fs.readFileSync(full, 'utf8')
        const { meta, body } = parseFrontmatter(raw)

        const rawMode = String(meta.mode ?? 'subagent')
        const mode: AgentDefinition['mode'] =
          rawMode === 'primary' || rawMode === 'subagent' || rawMode === 'all'
            ? rawMode
            : 'subagent'

        const rawExpose = meta.expose ? String(meta.expose) : undefined
        const expose =
          rawExpose === 'task' || rawExpose === 'tool' || rawExpose === 'both'
            ? rawExpose
            : undefined

        discovered.set(name, {
          name,
          description: String(meta.description ?? `${name} ajanı`),
          mode,
          prompt: body,
          tools: parseToolPolicy(meta.tools),
          model: typeof meta.model === 'string' && meta.model ? meta.model : undefined,
          needs: Array.isArray(meta.needs) ? (meta.needs.map(String) as Cap[]) : undefined,
          prefer: Array.isArray(meta.prefer) ? meta.prefer.map(String) : undefined,
          maxSteps: typeof meta.maxSteps === 'number' ? meta.maxSteps : undefined,
          expose,
          canDelegate: typeof meta.canDelegate === 'boolean' ? meta.canDelegate : undefined,
        })
      }
    }

    for (const def of discovered.values()) {
      if (!ctx.agents.get(def.name)) {
        ctx.agents.register(def)
      }
    }
  },
}

export default mdAgentsPlugin
