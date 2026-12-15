import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Context, Disposable } from 'cordis'
import { lt, t } from '../../core/i18n.ts'
import { parseFrontmatter } from './md-agents.ts'

export interface SkillsConfig {
  extraDirs: string[]
}

export const DEFAULT_SKILLS_CONFIG: SkillsConfig = {
  extraDirs: [],
}

export type SkillSource = 'extra' | 'global' | 'project'

export interface SkillEntry {
  name: string
  description: string
  skillFile: string
  dir: string
  source: SkillSource
  root: string
}

const VALID_SKILL_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/
const SUBCOMMANDS = ['list', 'new', 'add', 'show', 'remove', 'reload'] as const

function expandHome(p: string): string {
  if (p === '~') return os.homedir()
  if (p.startsWith('~/') || p.startsWith('~\\')) {
    return path.join(os.homedir(), p.slice(2))
  }
  return p
}

function validateSkillName(name: string): boolean {
  if (!name || name === '.' || name === '..') return false
  return VALID_SKILL_NAME.test(name)
}

function isWithinDir(parentDir: string, candidatePath: string): boolean {
  const rel = path.relative(path.resolve(parentDir), path.resolve(candidatePath))
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

/**
 * Splits a command argument string while honoring single and double quotes.
 */
function tokenizeArgs(input: string): string[] {
  const tokens: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!
    if (quote) {
      if (ch === quote) {
        quote = null
      } else if (ch === '\\' && quote === '"' && i + 1 < input.length) {
        current += input[i + 1]!
        i++
      } else {
        current += ch
      }
      continue
    }

    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current)
        current = ''
      }
      continue
    }
    current += ch
  }

  if (current.length > 0) {
    tokens.push(current)
  }
  return tokens
}

function hasNestedSkills(dir: string): boolean {
  if (!fs.existsSync(dir)) return false
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return false
  }
  for (const dirent of entries) {
    if (!dirent.isDirectory()) continue
    if (fs.existsSync(path.join(dir, dirent.name, 'SKILL.md'))) {
      return true
    }
  }
  return false
}

function buildSkillTemplate(ctx: Context, name: string, description: string): string {
  return [
    '---',
    `name: ${name}`,
    `description: ${description}`,
    '---',
    '',
    `# ${name}`,
    '',
    `## ${t(ctx, 'skills.template.when')}`,
    `- ${t(ctx, 'skills.template.when_hint')}`,
    '',
    `## ${t(ctx, 'skills.template.steps')}`,
    `1. ${t(ctx, 'skills.template.step1')}`,
    `2. ${t(ctx, 'skills.template.step2')}`,
    '',
  ].join('\n')
}

function ensureFrontmatter(raw: string, name: string, fallbackDesc: string): string {
  const trimmed = raw.trimStart()
  if (trimmed.startsWith('---')) {
    return raw
  }
  return [
    '---',
    `name: ${name}`,
    `description: ${fallbackDesc}`,
    '---',
    '',
    raw,
  ].join('\n')
}

export const skillsPlugin = {
  name: 'skills',
  inject: ['config', 'context', 'tools', 'commands', 'ui'] as const,
  apply(ctx: Context) {
    const skills = new Map<string, SkillEntry>()
    let dynamicDisposables: Disposable[] = []

    const disposeDynamic = () => {
      for (const d of dynamicDisposables) {
        try {
          d()
        } catch {
          // Ignore disposal errors during reload/teardown
        }
      }
      dynamicDisposables = []
    }

    // Ensure dynamic registrations are cleaned up when the plugin is disabled
    ctx.effect(() => () => {
      disposeDynamic()
    })

    const getSearchRoots = (): { dir: string; source: SkillSource }[] => {
      const cfg = ctx.config.load('skills', DEFAULT_SKILLS_CONFIG)
      const roots: { dir: string; source: SkillSource }[] = []
      for (const extra of cfg.extraDirs ?? []) {
        if (!extra || !extra.trim()) continue
        roots.push({ dir: path.resolve(expandHome(extra.trim())), source: 'extra' })
      }
      roots.push({
        dir: path.join(ctx.config.paths.global, 'skills'),
        source: 'global',
      })
      // Project overrides global when trusted
      if (ctx.config.paths.project) {
        roots.push({
          dir: path.join(ctx.config.paths.project, 'skills'),
          source: 'project',
        })
      }
      return roots
    }

    const scanAndSync = (): number => {
      skills.clear()
      const roots = getSearchRoots()

      for (const { dir: root, source } of roots) {
        if (!fs.existsSync(root)) continue
        let entries: fs.Dirent[]
        try {
          entries = fs.readdirSync(root, { withFileTypes: true })
        } catch {
          continue
        }
        for (const dirent of entries.sort((a, b) => a.name.localeCompare(b.name))) {
          if (!dirent.isDirectory()) continue
          const dir = path.join(root, dirent.name)
          const skillFile = path.join(dir, 'SKILL.md')
          if (!fs.existsSync(skillFile)) continue
          try {
            const raw = fs.readFileSync(skillFile, 'utf8')
            const { meta } = parseFrontmatter(raw)
            const name =
              typeof meta.name === 'string' && meta.name.trim() ? meta.name.trim() : dirent.name
            const description =
              typeof meta.description === 'string' && meta.description.trim()
                ? meta.description.trim()
                : `${name} skill`
            skills.set(name, { name, description, skillFile, dir, source, root })
          } catch {
            // Skip unreadable SKILL.md
          }
        }
      }

      disposeDynamic()

      if (skills.size === 0) {
        return 0
      }

      // Prompt carries ONLY skill names + short descriptions; body loads on demand via `skill` tool
      const indexLines = Array.from(skills.values())
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((s) => `- ${s.name}: ${s.description}`)
      const indexSection = [
        '## Available Skills',
        'Load a skill with the `skill` tool only when it is relevant to the current task:',
        ...indexLines,
      ].join('\n')

      const disposePrompt = ctx.context.registerPromptSection({
        id: 'skills',
        kind: 'static',
        order: 28,
        provide: () => indexSection,
      })

      const skillNames = Array.from(skills.keys()).sort()
      const disposeTool = ctx.tools.register({
        name: 'skill',
        description: 'Load the full instructions of an available skill by name.',
        parameters: {
          type: 'object',
          properties: {
            name: {
              type: 'string',
              description: 'Skill name',
              enum: skillNames,
            },
          },
          required: ['name'],
        },
        tags: ['read'],
        subject: (args: { name?: string }) => String(args.name ?? ''),
        execute(args: { name: string }) {
          const entry = skills.get(args.name)
          if (!entry) {
            return {
              content: `Skill not found: ${args.name}. Available skills: ${Array.from(skills.keys()).join(', ') || '(none)'}`,
              display: t(ctx, 'skills.not_found', { name: args.name }),
              isError: true,
            }
          }
          const raw = fs.readFileSync(entry.skillFile, 'utf8')
          const { body } = parseFrontmatter(raw)
          return `# Skill: ${entry.name}\n(Directory: ${entry.dir})\n\n${body}`
        },
      })

      dynamicDisposables = [disposePrompt, disposeTool]
      return skills.size
    }

    const addExtraDir = (resolvedDir: string): boolean => {
      const cfg = ctx.config.load('skills', DEFAULT_SKILLS_CONFIG, { scope: 'global' })
      const current = Array.isArray(cfg.extraDirs) ? [...cfg.extraDirs] : []
      const normalized = current.map((d) => path.resolve(expandHome(d)))
      if (normalized.includes(resolvedDir)) {
        return false
      }
      current.push(resolvedDir)
      ctx.config.save('skills', { ...cfg, extraDirs: current }, 'global')
      return true
    }

    const removeExtraDir = (resolvedDir: string): boolean => {
      const cfg = ctx.config.load('skills', DEFAULT_SKILLS_CONFIG, { scope: 'global' })
      const current = Array.isArray(cfg.extraDirs) ? cfg.extraDirs : []
      const next = current.filter((d) => path.resolve(expandHome(d)) !== resolvedDir)
      if (next.length === current.length) {
        return false
      }
      ctx.config.save('skills', { ...cfg, extraDirs: next }, 'global')
      return true
    }

    const resolveTargetRoot = (
      useProject: boolean,
    ): { root: string; projectUntrusted: boolean } => {
      if (useProject) {
        return {
          root: path.join(ctx.config.paths.workspace, '.plugsh', 'skills'),
          projectUntrusted: !ctx.config.projectTrusted,
        }
      }
      return {
        root: path.join(ctx.config.paths.global, 'skills'),
        projectUntrusted: false,
      }
    }

    const printSkillsList = (): void => {
      const roots = getSearchRoots()
      const sorted = Array.from(skills.values()).sort((a, b) => a.name.localeCompare(b.name))

      if (sorted.length === 0) {
        const lines = [
          t(ctx, 'skills.none'),
          '',
          t(ctx, 'skills.how_new'),
          `  ${t(ctx, 'skills.usage.new')}`,
          t(ctx, 'skills.how_add'),
          `  ${t(ctx, 'skills.usage.add_short')}`,
          '',
          t(ctx, 'skills.scanned_dirs'),
          ...roots.map((r) => `  [${r.source}] ${r.dir}`),
        ]
        ctx.ui.panel('Skills', lines.join('\n'))
        return
      }

      const lines = [
        ...sorted.map((s) => {
          const tag = ctx.ui.colorize(
            s.source === 'project' ? 'accent' : s.source === 'extra' ? 'warn' : 'muted',
            `[${s.source}]`,
          )
          return `${tag} ${ctx.ui.colorize('info', s.name)} — ${s.description}\n  ${ctx.ui.colorize('muted', s.dir)}`
        }),
        '',
        ctx.ui.colorize('muted', t(ctx, 'skills.scanned_dirs')),
        ...roots.map((r) => ctx.ui.colorize('muted', `  [${r.source}] ${r.dir}`)),
      ]
      ctx.ui.panel(`Skills (${sorted.length})`, lines.join('\n'))
    }

    // Initial scan on startup
    scanAndSync()

    // Register `/skills` (alias `/skill`) management command unconditionally
    ctx.commands.register({
      name: 'skills',
      aliases: ['skill'],
      description: lt(ctx, 'skills.cmd.desc'),
      usage: lt(ctx, 'skills.cmd.usage'),
      run(rawArgs) {
        const tokens = tokenizeArgs(rawArgs.trim())
        const sub = tokens[0]?.toLowerCase()

        if (!sub || sub === 'list') {
          printSkillsList()
          return
        }

        if (sub === 'reload') {
          const count = scanAndSync()
          ctx.ui.success(t(ctx, 'skills.reloaded', { count }))
          return
        }

        if (sub === 'show') {
          const name = tokens[1]
          if (!name) {
            ctx.ui.warn(t(ctx, 'skills.usage_prefix', { usage: t(ctx, 'skills.usage.show') }))
            return
          }
          const entry = skills.get(name)
          if (!entry) {
            ctx.ui.error(t(ctx, 'skills.not_found', { name }))
            return
          }
          const raw = fs.readFileSync(entry.skillFile, 'utf8')
          const { body } = parseFrontmatter(raw)
          ctx.ui.panel(
            `Skill: ${entry.name}`,
            t(ctx, 'skills.show_body', { source: entry.source, description: entry.description, file: entry.skillFile }),
          )
          if (body.trim()) {
            ctx.ui.print(body)
          }
          return
        }

        if (sub === 'new') {
          let name = ''
          let useProject = false
          let desc = ''

          for (let i = 1; i < tokens.length; i++) {
            const t = tokens[i]!
            if (t === '--project' || t === '-p') {
              useProject = true
            } else if (t === '--desc' || t === '-d') {
              desc = tokens[i + 1] ?? ''
              i++
            } else if (t.startsWith('--desc=')) {
              desc = t.slice('--desc='.length)
            } else if (!t.startsWith('-') && !name) {
              name = t
            }
          }

          if (!name) {
            ctx.ui.warn(t(ctx, 'skills.usage_prefix', { usage: t(ctx, 'skills.usage.new') }))
            return
          }
          if (!validateSkillName(name)) {
            ctx.ui.error(t(ctx, 'skills.invalid_name_hint', { name }))
            return
          }

          const { root, projectUntrusted } = resolveTargetRoot(useProject)
          const dir = path.join(root, name)
          const skillFile = path.join(dir, 'SKILL.md')

          if (fs.existsSync(skillFile)) {
            ctx.ui.warn(t(ctx, 'skills.exists', { path: skillFile }))
            return
          }

          fs.mkdirSync(dir, { recursive: true })
          const finalDesc = desc.trim() || t(ctx, 'skills.default_desc', { name })
          fs.writeFileSync(skillFile, buildSkillTemplate(ctx, name, finalDesc), 'utf8')

          const count = scanAndSync()
          ctx.ui.success(t(ctx, 'skills.created', { path: skillFile }))
          if (projectUntrusted) {
            ctx.ui.warn(t(ctx, 'skills.project_untrusted'))
          } else {
            ctx.ui.info(t(ctx, 'skills.count_after_create', { count }))
          }
          return
        }

        if (sub === 'add') {
          let rawPath = ''
          let useProject = false
          let asExtraDir = false
          let overrideName = ''

          for (let i = 1; i < tokens.length; i++) {
            const t = tokens[i]!
            if (t === '--project' || t === '-p') {
              useProject = true
            } else if (t === '--dir') {
              asExtraDir = true
            } else if (t === '--name' || t === '-n') {
              overrideName = tokens[i + 1] ?? ''
              i++
            } else if (t.startsWith('--name=')) {
              overrideName = t.slice('--name='.length)
            } else if (!t.startsWith('-') && !rawPath) {
              rawPath = t
            }
          }

          if (!rawPath) {
            ctx.ui.warn(t(ctx, 'skills.usage_prefix', { usage: t(ctx, 'skills.usage.add') }))
            return
          }

          const resolved = ctx.config.resolvePath(rawPath)
          if (!fs.existsSync(resolved)) {
            ctx.ui.error(t(ctx, 'tools.not_found.path', { path: resolved }))
            return
          }

          const stat = fs.statSync(resolved)

          if (asExtraDir) {
            if (!stat.isDirectory()) {
              ctx.ui.error(t(ctx, 'skills.dir_required', { path: resolved }))
              return
            }
            const added = addExtraDir(resolved)
            const count = scanAndSync()
            if (added) {
              ctx.ui.success(t(ctx, 'skills.extra_added', { path: resolved, count }))
            } else {
              ctx.ui.info(t(ctx, 'skills.extra_exists', { path: resolved, count }))
            }
            return
          }

          const { root, projectUntrusted } = resolveTargetRoot(useProject)

          if (stat.isDirectory()) {
            const directSkillFile = path.join(resolved, 'SKILL.md')
            if (fs.existsSync(directSkillFile)) {
              const raw = fs.readFileSync(directSkillFile, 'utf8')
              const { meta } = parseFrontmatter(raw)
              const inferred =
                overrideName.trim() ||
                (typeof meta.name === 'string' && meta.name.trim()) ||
                path.basename(resolved)
              if (!validateSkillName(inferred)) {
                ctx.ui.error(t(ctx, 'skills.invalid_name', { name: inferred }))
                return
              }
              const destDir = path.join(root, inferred)
              if (path.resolve(destDir) === path.resolve(resolved)) {
                const count = scanAndSync()
                ctx.ui.info(t(ctx, 'skills.already_in_place', { path: destDir, count }))
                return
              }
              fs.mkdirSync(root, { recursive: true })
              fs.cpSync(resolved, destDir, { recursive: true, force: true })
              const count = scanAndSync()
              ctx.ui.success(t(ctx, 'skills.added', { name: inferred, path: destDir }))
              if (projectUntrusted) {
                ctx.ui.warn(t(ctx, 'skills.project_untrusted'))
              } else {
                ctx.ui.info(t(ctx, 'skills.count', { count }))
              }
              return
            }

            // Directory without direct SKILL.md: check if it is a collection folder of skills
            if (hasNestedSkills(resolved)) {
              const added = addExtraDir(resolved)
              const count = scanAndSync()
              if (added) {
                ctx.ui.success(t(ctx, 'skills.collection_added', { path: resolved, count }))
              } else {
                ctx.ui.info(t(ctx, 'skills.collection_exists', { path: resolved, count }))
              }
              return
            }

            ctx.ui.error(t(ctx, 'skills.no_skill_md', { path: resolved }))
            return
          }

          if (stat.isFile() && resolved.toLowerCase().endsWith('.md')) {
            const raw = fs.readFileSync(resolved, 'utf8')
            const { meta } = parseFrontmatter(raw)
            const base = path.basename(resolved, path.extname(resolved))
            const inferred =
              overrideName.trim() ||
              (typeof meta.name === 'string' && meta.name.trim()) ||
              (base.toUpperCase() === 'SKILL' ? path.basename(path.dirname(resolved)) : base)

            if (!validateSkillName(inferred)) {
              ctx.ui.error(t(ctx, 'skills.invalid_name', { name: inferred }))
              return
            }

            const destDir = path.join(root, inferred)
            const destFile = path.join(destDir, 'SKILL.md')
            fs.mkdirSync(destDir, { recursive: true })
            fs.writeFileSync(
              destFile,
              ensureFrontmatter(raw, inferred, `${inferred} skill`),
              'utf8',
            )
            const count = scanAndSync()
            ctx.ui.success(t(ctx, 'skills.imported', { name: inferred, path: destFile }))
            if (projectUntrusted) {
              ctx.ui.warn(t(ctx, 'skills.project_untrusted'))
            } else {
              ctx.ui.info(t(ctx, 'skills.count', { count }))
            }
            return
          }

          ctx.ui.error(t(ctx, 'skills.add_kind'))
          return
        }

        if (sub === 'remove' || sub === 'rm' || sub === 'delete') {
          if (tokens[1] === '--dir') {
            const rawDir = tokens[2]
            if (!rawDir) {
              ctx.ui.warn(t(ctx, 'skills.usage_prefix', { usage: t(ctx, 'skills.usage.remove_dir') }))
              return
            }
            const resolved = ctx.config.resolvePath(rawDir)
            const removed = removeExtraDir(resolved)
            const count = scanAndSync()
            if (removed) {
              ctx.ui.success(t(ctx, 'skills.extra_removed', { path: resolved, count }))
            } else {
              ctx.ui.warn(t(ctx, 'skills.extra_missing', { path: resolved }))
            }
            return
          }

          const name = tokens[1]
          if (!name) {
            ctx.ui.warn(t(ctx, 'skills.usage_prefix', { usage: t(ctx, 'skills.usage.remove') }))
            return
          }

          const entry = skills.get(name)
          if (!entry) {
            ctx.ui.error(t(ctx, 'skills.not_found', { name }))
            return
          }

          if (entry.source === 'extra') {
            ctx.ui.warn(t(ctx, 'skills.extra_not_deleted', { name, root: entry.root }))
            return
          }

          const managedRoot =
            entry.source === 'project' && ctx.config.paths.project
              ? path.join(ctx.config.paths.project, 'skills')
              : path.join(ctx.config.paths.global, 'skills')

          if (!isWithinDir(managedRoot, entry.dir)) {
            ctx.ui.error(t(ctx, 'skills.outside_managed', { path: entry.dir }))
            return
          }

          fs.rmSync(entry.dir, { recursive: true, force: true })
          const count = scanAndSync()
          ctx.ui.success(t(ctx, 'skills.deleted', { name, count }))
          return
        }

        ctx.ui.warn(t(ctx, 'skills.unknown_sub', { sub: sub ?? '' }))
      },
    })

    // Register Tab completion for `/skills` and `/skill`
    ctx.ui.registerCompleter((line) => {
      const subMatch = line.match(/^\/skills?\s+([^\s]*)$/)
      if (subMatch) {
        const prefix = subMatch[1] ?? ''
        const items = SUBCOMMANDS.filter((s) => s.startsWith(prefix))
        return items.length > 0 ? { items: [...items], replace: prefix } : undefined
      }

      const nameArgMatch = line.match(/^\/skills?\s+(show|remove|rm|delete)\s+([^\s]*)$/)
      if (nameArgMatch) {
        const prefix = nameArgMatch[2] ?? ''
        const items = Array.from(skills.keys())
          .sort()
          .filter((name) => name.startsWith(prefix))
        return items.length > 0 ? { items, replace: prefix } : undefined
      }

      return undefined
    })
  },
}

export default skillsPlugin
