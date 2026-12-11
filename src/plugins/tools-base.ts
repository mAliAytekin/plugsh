import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import type { Context } from 'cordis'
import { DEFAULT_PERMISSIONS_CONFIG, matchesPermissionPattern } from './permissions.ts'
import { createTwoFilesPatch } from 'diff'
import type { ToolContext, ToolResult } from '../core/types.ts'

const MAX_READ_LINES = 2000
const MAX_LINE_CHARS = 2000
const MAX_GREP_RESULTS = 100
const MAX_FIND_RESULTS = 200
const DEFAULT_SHELL_TIMEOUT_MS = 60_000
const IGNORED_DIRS = new Set(['.git', 'node_modules', 'dist', '.next', 'target', 'build'])

function resolveUserPath(input: string, cwd: string): string {
  return path.isAbsolute(input) ? path.normalize(input) : path.resolve(cwd, input)
}

function globToRegExp(glob: string): RegExp {
  let out = '^'
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i]!
    if (ch === '*') {
      if (glob[i + 1] === '*') {
        out += '.*'
        i += 1
        if (glob[i + 1] === '/') i += 1
      } else {
        out += '[^/]*'
      }
    } else if (ch === '?') {
      out += '[^/]'
    } else if ('\\^$.|+()[]{}'.includes(ch)) {
      out += `\\${ch}`
    } else {
      out += ch
    }
  }
  out += '$'
  return new RegExp(out)
}

function getShellInvocation(command: string): { bin: string; args: string[] } {
  if (process.platform === 'win32') {
    const pwsh = Bun.which('pwsh')
    const bin = pwsh ?? 'powershell.exe'
    return { bin, args: ['-NoProfile', '-NonInteractive', '-Command', command] }
  }
  const bin = fs.existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh'
  return { bin, args: ['-c', command] }
}

function killProcessTree(pid: number): void {
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' })
    } else {
      process.kill(-pid, 'SIGTERM')
      setTimeout(() => {
        try {
          process.kill(-pid, 'SIGKILL')
        } catch {
          // Process group already exited
        }
      }, 400).unref()
    }
  } catch {
    // Process already exited
  }
}

function runShellCommand(
  command: string,
  cwd: string,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<ToolResult> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve({ content: '[iptal edildi]', isError: true })
      return
    }

    const { bin, args } = getShellInvocation(command)
    const child = spawn(bin, args, {
      cwd,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    let stdout = ''
    let stderr = ''
    let timedOut = false
    let aborted = false

    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })

    const onAbort = () => {
      aborted = true
      if (child.pid) killProcessTree(child.pid)
    }
    signal.addEventListener('abort', onAbort, { once: true })

    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true
            if (child.pid) killProcessTree(child.pid)
          }, timeoutMs)
        : undefined

    const cleanup = () => {
      if (timer) clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
    }

    child.on('error', (err) => {
      cleanup()
      resolve({
        content: `Kabuk komutu başlatılamadı: ${err.message}`,
        isError: true,
      })
    })

    child.on('close', (code) => {
      cleanup()
      const parts: string[] = []
      if (stdout.trimEnd()) parts.push(stdout.trimEnd())
      if (stderr.trimEnd()) parts.push(`[stderr]\n${stderr.trimEnd()}`)

      if (aborted) {
        parts.push('[iptal edildi]')
        resolve({ content: parts.join('\n'), isError: true })
        return
      }
      if (timedOut) {
        parts.push(`[zaman aşımı: ${timeoutMs} ms]`)
        resolve({ content: parts.join('\n'), isError: true })
        return
      }

      const exitCode = code ?? 0
      if (exitCode !== 0) {
        parts.push(`[çıkış kodu: ${exitCode}]`)
        resolve({ content: parts.join('\n'), isError: true })
        return
      }

      resolve({ content: parts.join('\n') || '(çıktı yok)' })
    })
  })
}

function applyEditContent(
  original: string,
  oldText: string,
  newText: string,
  replaceAll: boolean,
): { ok: true; updated: string; replacements: number } | { ok: false; error: string } {
  let target = oldText
  let replacement = newText

  if (!original.includes(target) && original.includes('\r\n')) {
    const crlfTarget = oldText.replace(/\r?\n/g, '\r\n')
    if (original.includes(crlfTarget)) {
      target = crlfTarget
      replacement = newText.replace(/\r?\n/g, '\r\n')
    }
  }

  if (!original.includes(target)) {
    return { ok: false, error: 'Aranan metin dosyada bulunamadı.' }
  }

  if (replaceAll) {
    const parts = original.split(target)
    return { ok: true, updated: parts.join(replacement), replacements: parts.length - 1 }
  }

  const firstIdx = original.indexOf(target)
  const secondIdx = original.indexOf(target, firstIdx + target.length)
  if (secondIdx !== -1) {
    return {
      ok: false,
      error:
        'Aranan metin dosyada birden fazla kez geçiyor. Daha fazla bağlam ekleyin veya replace_all: true kullanın.',
    }
  }

  const updated =
    original.slice(0, firstIdx) + replacement + original.slice(firstIdx + target.length)
  return { ok: true, updated, replacements: 1 }
}

function walkFiles(dir: string, out: string[], maxFiles: number, signal?: AbortSignal): void {
  if (out.length >= maxFiles || signal?.aborted) return
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  entries.sort((a, b) => a.name.localeCompare(b.name))
  for (const entry of entries) {
    if (out.length >= maxFiles || signal?.aborted) return
    if (entry.isDirectory()) {
      if (IGNORED_DIRS.has(entry.name)) continue
      walkFiles(path.join(dir, entry.name), out, maxFiles, signal)
    } else if (entry.isFile()) {
      out.push(path.join(dir, entry.name))
    }
  }
}

export const toolsBasePlugin = {
  name: 'tools-base',
  inject: ['tools', 'config'] as const,
  apply(ctx: Context) {
    const defaultCwd = ctx.config.paths.workspace

    const identityPath = path.join(ctx.config.paths.global, 'plugins', 'identity.json')
    function readablePath(file: string, deny: readonly string[], tool: 'read_file' | 'grep'): string | undefined {
      const target = fs.realpathSync(file)
      const identity = fs.existsSync(identityPath) ? fs.realpathSync(identityPath) : identityPath
      for (const candidate of [file, target]) {
        const sameIdentity = process.platform === 'linux'
          ? candidate === identity : candidate.toLowerCase() === identity.toLowerCase()
        if (sameIdentity || deny.some(rule =>
          matchesPermissionPattern(rule, 'read_file', candidate) || matchesPermissionPattern(rule, tool, candidate)
        )) return undefined
      }
      return target
    }

    ctx.tools.register({
      name: 'shell',
      description: 'Execute a shell command in the workspace and return stdout/stderr.',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'Shell command to execute' },
          cwd: { type: 'string', description: 'Optional working directory' },
          timeoutMs: { type: 'number', description: 'Timeout in milliseconds (default 60000)' },
        },
        required: ['command'],
      },
      tags: ['exec'],
      subject: (args: { command?: string }) => String(args.command ?? ''),
      async execute(args: { command: string; cwd?: string; timeoutMs?: number }, t: ToolContext) {
        const workDir = args.cwd ? resolveUserPath(args.cwd, t.cwd) : t.cwd
        const timeoutMs =
          typeof args.timeoutMs === 'number' && args.timeoutMs > 0
            ? args.timeoutMs
            : DEFAULT_SHELL_TIMEOUT_MS
        return await runShellCommand(args.command, workDir, timeoutMs, t.signal)
      },
    })

    ctx.tools.register({
      name: 'read_file',
      description:
        'Read a UTF-8 text file with 1-based line numbers. Supports offset and limit for large files.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path (relative to workspace or absolute)' },
          offset: { type: 'number', description: '1-based start line (default 1)' },
          limit: { type: 'number', description: 'Maximum number of lines to read (default 2000)' },
        },
        required: ['path'],
      },
      tags: ['read'],
      subject: (args: { path?: string }) =>
        args.path ? resolveUserPath(args.path, defaultCwd) : '',
      execute(args: { path: string; offset?: number; limit?: number }, t: ToolContext) {
        const filePath = resolveUserPath(args.path, t.cwd)
        if (!fs.existsSync(filePath)) {
          return { content: `Dosya bulunamadı: ${filePath}`, isError: true }
        }
        const stat = fs.statSync(filePath)
        if (!stat.isFile()) {
          return { content: `Bu yol bir dosya değil: ${filePath}`, isError: true }
        }

        const { deny } = ctx.config.load('permissions', DEFAULT_PERMISSIONS_CONFIG)
        const target = readablePath(filePath, deny, 'read_file')
        if (!target) return { content: 'Dosya okuma izni reddedildi.', isError: true }
        const raw = fs.readFileSync(target, 'utf8')
        const lines = raw.split(/\r?\n/)
        const startLine = Math.max(1, Math.floor(args.offset ?? 1))
        const limit = Math.max(1, Math.min(MAX_READ_LINES, Math.floor(args.limit ?? MAX_READ_LINES)))
        const slice = lines.slice(startLine - 1, startLine - 1 + limit)

        const formatted = slice.map((line, i) => {
          const num = startLine + i
          const clipped =
            line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS)}…` : line
          return `${num}: ${clipped}`
        })

        const totalLines = lines.length
        const shownEnd = startLine - 1 + slice.length
        if (shownEnd < totalLines) {
          formatted.push(
            `[… ${totalLines - shownEnd} satır daha var; devamı için offset=${shownEnd + 1} kullanın]`,
          )
        }
        return formatted.join('\n')
      },
    })

    ctx.tools.register({
      name: 'write_file',
      description: 'Create or overwrite a UTF-8 text file (creates parent directories automatically).',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Target file path' },
          content: { type: 'string', description: 'Full content to write' },
        },
        required: ['path', 'content'],
      },
      tags: ['write'],
      subject: (args: { path?: string }) =>
        args.path ? resolveUserPath(args.path, defaultCwd) : '',
      preview(args: { path: string; content: string }, t: ToolContext) {
        const filePath = resolveUserPath(args.path, t.cwd)
        const prev = fs.existsSync(filePath) && fs.statSync(filePath).isFile()
          ? fs.readFileSync(filePath, 'utf8')
          : ''
        return createTwoFilesPatch(args.path, args.path, prev, args.content)
      },
      execute(args: { path: string; content: string }, t: ToolContext) {
        const filePath = resolveUserPath(args.path, t.cwd)
        fs.mkdirSync(path.dirname(filePath), { recursive: true })
        fs.writeFileSync(filePath, args.content, 'utf8')
        return `Dosya yazıldı: ${filePath} (${Buffer.byteLength(args.content, 'utf8')} bayt)`
      },
    })

    ctx.tools.register({
      name: 'edit_file',
      description: 'Replace an exact text segment inside an existing file.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Target file path' },
          old_text: { type: 'string', description: 'Exact text to replace' },
          new_text: { type: 'string', description: 'Replacement text' },
          replace_all: { type: 'boolean', description: 'Replace every occurrence (default false)' },
        },
        required: ['path', 'old_text', 'new_text'],
      },
      tags: ['write'],
      subject: (args: { path?: string }) =>
        args.path ? resolveUserPath(args.path, defaultCwd) : '',
      preview(
        args: { path: string; old_text: string; new_text: string; replace_all?: boolean },
        t: ToolContext,
      ) {
        const filePath = resolveUserPath(args.path, t.cwd)
        if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) return undefined
        const original = fs.readFileSync(filePath, 'utf8')
        const applied = applyEditContent(
          original,
          args.old_text,
          args.new_text,
          Boolean(args.replace_all),
        )
        if (!applied.ok) return undefined
        return createTwoFilesPatch(args.path, args.path, original, applied.updated)
      },
      execute(
        args: { path: string; old_text: string; new_text: string; replace_all?: boolean },
        t: ToolContext,
      ) {
        const filePath = resolveUserPath(args.path, t.cwd)
        if (!fs.existsSync(filePath)) {
          return { content: `Dosya bulunamadı: ${filePath}`, isError: true }
        }
        const original = fs.readFileSync(filePath, 'utf8')
        const applied = applyEditContent(
          original,
          args.old_text,
          args.new_text,
          Boolean(args.replace_all),
        )
        if (!applied.ok) {
          return { content: applied.error, isError: true }
        }
        fs.writeFileSync(filePath, applied.updated, 'utf8')
        return `Dosya düzenlendi: ${filePath} (${applied.replacements} değişiklik)`
      },
    })

    ctx.tools.register({
      name: 'list_dir',
      description: 'List files and subdirectories in a directory.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Directory path (default: workspace root)' },
        },
      },
      tags: ['read'],
      subject: (args: { path?: string }) =>
        resolveUserPath(args.path ?? '.', defaultCwd),
      execute(args: { path?: string }, t: ToolContext) {
        const dirPath = resolveUserPath(args.path ?? '.', t.cwd)
        if (!fs.existsSync(dirPath)) {
          return { content: `Dizin bulunamadı: ${dirPath}`, isError: true }
        }
        const stat = fs.statSync(dirPath)
        if (!stat.isDirectory()) {
          return { content: `Bu yol bir dizin değil: ${dirPath}`, isError: true }
        }
        const entries = fs.readdirSync(dirPath, { withFileTypes: true })
        entries.sort((a, b) => {
          if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1
          return a.name.localeCompare(b.name)
        })
        if (entries.length === 0) return '(boş dizin)'
        return entries
          .map((e) => {
            if (e.isDirectory()) return `${e.name}/`
            try {
              const s = fs.statSync(path.join(dirPath, e.name))
              return `${e.name} (${s.size} B)`
            } catch {
              return e.name
            }
          })
          .join('\n')
      },
    })

    ctx.tools.register({
      name: 'grep',
      description: 'Search text or regex pattern across files (up to 100 matches).',
      parameters: {
        type: 'object',
        properties: {
          pattern: { type: 'string', description: 'Regular expression pattern' },
          path: { type: 'string', description: 'File or directory to search (default workspace)' },
          glob: { type: 'string', description: 'Optional file path glob filter (e.g. *.ts)' },
          ignore_case: { type: 'boolean', description: 'Case-insensitive search' },
        },
        required: ['pattern'],
      },
      tags: ['read'],
      subject: (args: { path?: string }) =>
        resolveUserPath(args.path ?? '.', defaultCwd),
      execute(
        args: { pattern: string; path?: string; glob?: string; ignore_case?: boolean },
        t: ToolContext,
      ) {
        let regex: RegExp
        try {
          regex = new RegExp(args.pattern, args.ignore_case ? 'i' : '')
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          return { content: `Geçersiz düzenli ifade: ${msg}`, isError: true }
        }

        const rootPath = resolveUserPath(args.path ?? '.', t.cwd)
        if (!fs.existsSync(rootPath)) {
          return { content: `Yol bulunamadı: ${rootPath}`, isError: true }
        }

        const { deny } = ctx.config.load('permissions', DEFAULT_PERMISSIONS_CONFIG)
        if (!readablePath(rootPath, deny, 'grep')) {
          return { content: 'Dosya okuma izni reddedildi.', isError: true }
        }
        const globRe = args.glob ? globToRegExp(args.glob) : undefined
        const files: string[] = []
        if (fs.statSync(rootPath).isFile()) {
          files.push(rootPath)
        } else {
          walkFiles(rootPath, files, 5000, t.signal)
        }

        const matches: string[] = []
        let truncated = false

        for (const file of files) {
          if (t.signal.aborted) break
          const rel = path.relative(t.cwd, file).split(path.sep).join('/')
          if (globRe && !globRe.test(rel) && !globRe.test(path.basename(file))) {
            continue
          }
          let buf: Buffer
          try {
            const target = readablePath(file, deny, 'grep')
            if (!target) continue
            buf = fs.readFileSync(target)
          } catch {
            continue
          }
          // Skip binary files containing NUL bytes
          if (buf.includes(0)) continue
          const lines = buf.toString('utf8').split(/\r?\n/)
          for (let i = 0; i < lines.length; i++) {
            const line = lines[i]!
            if (regex.test(line)) {
              const clipped =
                line.length > 300 ? `${line.slice(0, 300)}…` : line
              matches.push(`${rel}:${i + 1}: ${clipped}`)
              if (matches.length >= MAX_GREP_RESULTS) {
                truncated = true
                break
              }
            }
          }
          if (truncated) break
        }

        if (matches.length === 0) return 'Eşleşme bulunamadı.'
        if (truncated) {
          matches.push(`[… sonuçlar ${MAX_GREP_RESULTS} eşleşmeyle sınırlandı]`)
        }
        return matches.join('\n')
      },
    })

    ctx.tools.register({
      name: 'find_files',
      description: 'Find files matching a glob pattern (e.g. **/*.ts) in a directory.',
      parameters: {
        type: 'object',
        properties: {
          pattern: { type: 'string', description: 'Glob pattern (default: **/*)' },
          path: { type: 'string', description: 'Base directory (default: workspace)' },
        },
      },
      tags: ['read'],
      subject: (args: { path?: string }) =>
        resolveUserPath(args.path ?? '.', defaultCwd),
      execute(args: { pattern?: string; path?: string }, t: ToolContext) {
        const rootPath = resolveUserPath(args.path ?? '.', t.cwd)
        if (!fs.existsSync(rootPath)) {
          return { content: `Dizin bulunamadı: ${rootPath}`, isError: true }
        }
        const allFiles: string[] = []
        walkFiles(rootPath, allFiles, 5000, t.signal)

        const globRe = args.pattern ? globToRegExp(args.pattern) : undefined
        const matched: string[] = []

        for (const file of allFiles) {
          const rel = path.relative(rootPath, file).split(path.sep).join('/')
          if (!globRe || globRe.test(rel) || globRe.test(path.basename(file))) {
            matched.push(rel)
            if (matched.length >= MAX_FIND_RESULTS) break
          }
        }

        if (matched.length === 0) return 'Dosya bulunamadı.'
        if (matched.length >= MAX_FIND_RESULTS) {
          matched.push(`[… ilk ${MAX_FIND_RESULTS} dosya listelendi]`)
        }
        return matched.join('\n')
      },
    })
  },
}

export default toolsBasePlugin
