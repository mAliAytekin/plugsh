import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import type { Context } from 'cordis'
import { DEFAULT_PERMISSIONS_CONFIG, matchesPermissionPattern } from './permissions.ts'
import { createTwoFilesPatch } from 'diff'
import { t as tx } from '../core/i18n.ts'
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

/** Model-facing English text with a short Turkish line for the terminal (D-75). */
function fail(content: string, display: string): ToolResult {
  return { content, display, isError: true }
}

/** Relative to the workspace when inside it, `/` separated; absolute otherwise. */
function shownPath(file: string, cwd: string): string {
  const rel = path.relative(cwd, file)
  if (!rel) return '.'
  if (rel.startsWith('..') || path.isAbsolute(rel)) return file
  return rel.split(path.sep).join('/')
}

function findByBasename(root: string, name: string, limit: number): string[] {
  const files: string[] = []
  walkFiles(root, files, 5000)
  return files.filter((file) => path.basename(file) === name).slice(0, limit)
}

function listDirBrief(dir: string, limit = 25): string {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return ''
  }
  const names = entries
    .filter((e) => !IGNORED_DIRS.has(e.name))
    .sort((a, b) =>
      a.isDirectory() !== b.isDirectory() ? (a.isDirectory() ? -1 : 1) : a.name.localeCompare(b.name),
    )
    .map((e) => (e.isDirectory() ? `${e.name}/` : e.name))
  if (names.length === 0) return '(empty)'
  const shown = names.slice(0, limit).join(', ')
  return names.length > limit ? `${shown}, … (${names.length - limit} more)` : shown
}

/**
 * Next-step hints for a path that does not exist (D-75): the workspace root,
 * a corrected path when a segment repeats (`repo/repo/x`), files with the same
 * name and the contents of the nearest existing directory.
 */
export function notFoundHints(target: string, cwd: string): string[] {
  const lines = [`Workspace root: ${cwd} (relative paths resolve from here).`]
  const rel = path.relative(cwd, target)
  const inside = rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
  if (inside) {
    const segs = rel.split(path.sep)
    const candidates = new Set<string>()
    if (segs.length > 1 && segs[0] === path.basename(cwd)) {
      candidates.add(path.join(cwd, ...segs.slice(1)))
    }
    const collapsed = segs.filter((seg, i) => i === 0 || seg !== segs[i - 1])
    if (collapsed.length !== segs.length) candidates.add(path.join(cwd, ...collapsed))
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        lines.push(`The path repeats a directory name. Did you mean "${shownPath(candidate, cwd)}"? That path exists.`)
      }
    }
  }
  const name = path.basename(target)
  const sameName = findByBasename(cwd, name, 5).filter((file) => file !== target)
  if (sameName.length > 0) {
    lines.push(`Files named ${name} in the workspace: ${sameName.map((f) => shownPath(f, cwd)).join(', ')}`)
  }
  let dir = path.dirname(target)
  while (!fs.existsSync(dir) && path.dirname(dir) !== dir) dir = path.dirname(dir)
  if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
    lines.push(`Nearest existing directory ${shownPath(dir, cwd)} contains: ${listDirBrief(dir)}`)
  }
  return lines
}

function notFound(ctx: Context, kind: 'File' | 'Directory' | 'Path', target: string, cwd: string): ToolResult {
  const key = kind === 'File' ? 'tools.not_found.file' : kind === 'Directory' ? 'tools.not_found.dir' : 'tools.not_found.path'
  return fail(
    [`${kind} not found: ${target}`, ...notFoundHints(target, cwd)].join('\n'),
    tx(ctx, key, { path: shownPath(target, cwd) }),
  )
}

function lineOfIndex(text: string, index: number): number {
  let line = 1
  for (let i = text.indexOf('\n'); i !== -1 && i < index; i = text.indexOf('\n', i + 1)) line += 1
  return line
}

function bigrams(text: string): Map<string, number> {
  const out = new Map<string, number>()
  const s = text.trim().replace(/\s+/g, ' ')
  for (let i = 0; i < s.length - 1; i++) {
    const pair = s.slice(i, i + 2)
    out.set(pair, (out.get(pair) ?? 0) + 1)
  }
  return out
}

/** Dice coefficient over character bigrams, 0..1. */
function similarity(a: string, b: string): number {
  const x = bigrams(a)
  const y = bigrams(b)
  let total = 0
  for (const n of x.values()) total += n
  for (const n of y.values()) total += n
  if (total === 0) return a.trim() === b.trim() ? 1 : 0
  let overlap = 0
  for (const [pair, n] of x) overlap += Math.min(n, y.get(pair) ?? 0)
  return (2 * overlap) / total
}

function numbered(lines: string[], from: number, to: number): string {
  const out: string[] = []
  for (let i = Math.max(0, from); i <= Math.min(lines.length - 1, to); i++) {
    const line = lines[i]!
    out.push(`${i + 1}: ${line.length > 200 ? `${line.slice(0, 200)}…` : line}`)
  }
  return out.join('\n')
}

/** Explains why `old_text` was not found and shows the closest lines (D-75). */
export function editMismatchHint(original: string, oldText: string): string {
  const fileLines = original.split(/\r?\n/)
  const needle = oldText.split(/\r?\n/)
  while (needle.length > 1 && !needle[needle.length - 1]!.trim()) needle.pop()
  while (needle.length > 1 && !needle[0]!.trim()) needle.shift()
  const norm = (line: string) => line.replace(/\s+/g, ' ').trim()
  const needleNorm = needle.map(norm)
  for (let i = 0; i + needle.length <= fileLines.length; i++) {
    let same = true
    for (let j = 0; j < needle.length && same; j++) {
      same = norm(fileLines[i + j]!) === needleNorm[j]
    }
    if (same) {
      return [
        `The text exists at lines ${i + 1}-${i + needle.length} but whitespace or indentation differs:`,
        numbered(fileLines, i, i + needle.length - 1),
        'Copy old_text exactly from these lines (keep the indentation) and retry.',
      ].join('\n')
    }
  }
  const probe = needle.find((line) => line.trim().length > 0) ?? ''
  let best = -1
  let bestScore = 0
  for (let i = 0; i < fileLines.length; i++) {
    const score = similarity(probe, fileLines[i]!)
    if (score > bestScore) {
      bestScore = score
      best = i
    }
  }
  if (best >= 0 && bestScore >= 0.5) {
    return [
      `Closest lines (best match at line ${best + 1}):`,
      numbered(fileLines, best - 2, best + needle.length + 1),
      'The file differs from what you expected. Re-read this range with read_file and copy old_text exactly.',
    ].join('\n')
  }
  return 'No similar lines found. Re-read the file with read_file before editing; it may have changed.'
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
  ctx: Context,
  command: string,
  cwd: string,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<ToolResult> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve(fail('[cancelled by the user]', tx(ctx, 'agent.cancelled')))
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
      resolve(fail(`Could not start the shell (${bin}): ${err.message}`, tx(ctx, 'tools.shell.spawn_failed', { error: err.message })))
    })

    child.on('close', (code) => {
      cleanup()
      const parts: string[] = []
      if (stdout.trimEnd()) parts.push(stdout.trimEnd())
      if (stderr.trimEnd()) parts.push(`[stderr]\n${stderr.trimEnd()}`)
      const output = parts.join('\n')
      const outputLine = output.split('\n').find((line) => line.trim() && line !== '[stderr]') ?? ''

      // The status comes first so it survives truncation and is read first (D-75)
      if (aborted) {
        resolve(fail(['[cancelled by the user]', output].filter(Boolean).join('\n'), tx(ctx, 'agent.cancelled')))
        return
      }
      if (timedOut) {
        resolve(fail(
          [`[timed out after ${timeoutMs} ms; the process was killed. Use a longer timeoutMs or a non-interactive command.]`, output]
            .filter(Boolean).join('\n'),
          tx(ctx, 'tools.shell.timeout', { ms: timeoutMs }),
        ))
        return
      }

      const exitCode = code ?? 0
      if (exitCode !== 0) {
        resolve(fail(
          [`[exit code: ${exitCode}]`, output || '(no output)'].join('\n'),
          tx(ctx, 'tools.shell.exit_code', { code: exitCode, output: outputLine ? `: ${outputLine}` : '' }),
        ))
        return
      }

      resolve({ content: output || '(no output; exit code 0)' })
    })
  })
}

function applyEditContent(
  ctx: Context,
  original: string,
  oldText: string,
  newText: string,
  replaceAll: boolean,
): { ok: true; updated: string; replacements: number } | { ok: false; error: string; display: string } {
  let target = oldText
  let replacement = newText

  if (!original.includes(target) && original.includes('\r\n')) {
    const crlfTarget = oldText.replace(/\r?\n/g, '\r\n')
    if (original.includes(crlfTarget)) {
      target = crlfTarget
      replacement = newText.replace(/\r?\n/g, '\r\n')
    }
  }

  if (!target) {
    return { ok: false, error: 'old_text is empty. Give the exact text to replace (use write_file to create a file).', display: tx(ctx, 'tools.edit.empty') }
  }

  if (!original.includes(target)) {
    return {
      ok: false,
      error: `old_text was not found in the file.\n${editMismatchHint(original, oldText)}`,
      display: tx(ctx, 'tools.edit.not_found'),
    }
  }

  if (replaceAll) {
    const parts = original.split(target)
    return { ok: true, updated: parts.join(replacement), replacements: parts.length - 1 }
  }

  const firstIdx = original.indexOf(target)
  const secondIdx = original.indexOf(target, firstIdx + target.length)
  if (secondIdx !== -1) {
    const lines: number[] = []
    for (let i = firstIdx; i !== -1 && lines.length < 20; i = original.indexOf(target, i + target.length)) {
      lines.push(lineOfIndex(original, i))
    }
    return {
      ok: false,
      error:
        `old_text matches ${lines.length}${lines.length === 20 ? '+' : ''} places (starting at lines ${lines.join(', ')}). ` +
        'Include more surrounding lines to make it unique, or set replace_all: true to change every occurrence.',
      display: tx(ctx, 'tools.edit.ambiguous'),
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
  inject: ['tools', 'config', 'tmp'] as const,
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
      description:
        'Run a short non-interactive shell command (bash on Unix, PowerShell on Windows) in the workspace root unless cwd is given. ' +
        'A failing command starts with [exit code: N]. Keep inline checks concise.',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'Shell command to execute' },
          cwd: { type: 'string', description: 'Working directory (default: workspace root)' },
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
        return await runShellCommand(ctx, args.command, workDir, timeoutMs, t.signal)
      },
    })

    ctx.tools.register({
      name: 'read_file',
      description:
        'Read a UTF-8 text file. Each line is prefixed with its 1-based number and ": " (the prefix is not part of the file). ' +
        'Use offset and limit for large files. Paths are relative to the workspace root.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path, relative to the workspace root or absolute' },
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
          return notFound(ctx, 'File', filePath, t.cwd)
        }
        const stat = fs.statSync(filePath)
        if (!stat.isFile()) {
          return fail(
            `Not a file: ${filePath} (it is a directory). Use list_dir to see its contents.`,
            tx(ctx, 'tools.not_a_file', { path: shownPath(filePath, t.cwd) }),
          )
        }

        const { deny } = ctx.config.load('permissions', DEFAULT_PERMISSIONS_CONFIG)
        const target = readablePath(filePath, deny, 'read_file')
        if (!target) {
          return fail('Reading this file is not allowed by the permission rules. Do not retry it.', tx(ctx, 'tools.read_denied'))
        }
        const raw = fs.readFileSync(target, 'utf8')
        if (raw.length === 0) return '(empty file)'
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
            `[… ${totalLines - shownEnd} more lines (file has ${totalLines}); continue with offset=${shownEnd + 1}]`,
          )
        }
        return formatted.join('\n')
      },
    })

    ctx.tools.register({
      name: 'write_file',
      description:
        'Create a new UTF-8 text file, or replace a whole file (parent directories are created). ' +
        'To change part of an existing file, use edit_file instead.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Target file path, relative to the workspace root or absolute' },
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
        const previous = fs.existsSync(filePath) && fs.statSync(filePath).isFile()
          ? fs.statSync(filePath).size
          : undefined
        try {
          fs.mkdirSync(path.dirname(filePath), { recursive: true })
          fs.writeFileSync(filePath, args.content, 'utf8')
        } catch (err) {
          const code = (err as NodeJS.ErrnoException)?.code
          if (code === 'EPERM' || code === 'EACCES' || code === 'EROFS') {
            const tmpHint = ctx.tmp?.root
              ? ` For temporary files, write inside the session tmp directory: ${ctx.tmp.root}`
              : ''
            return fail(
              `Cannot write ${filePath} (${code}: permission denied). Write workspace files using relative paths from ${t.cwd}.${tmpHint}`,
              tx(ctx, 'tools.write_failed', { code: code ?? '', path: shownPath(filePath, t.cwd) }),
            )
          }
          throw err
        }
        const bytes = Buffer.byteLength(args.content, 'utf8')
        if (previous === undefined) {
          return { content: `Created ${filePath} (${bytes} bytes).`, display: tx(ctx, 'tools.written', { path: filePath }) }
        }
        return {
          content:
            `Overwrote ${filePath} (${bytes} bytes; previously ${previous} bytes). ` +
            'For small changes to an existing file, prefer edit_file so unrelated code stays intact.',
          display: tx(ctx, 'tools.written', { path: filePath }),
        }
      },
    })

    ctx.tools.register({
      name: 'edit_file',
      description:
        'Replace an exact text segment in an existing file. old_text must match the file exactly, including ' +
        'indentation and line breaks (copy it from read_file output without the line-number prefix) and must be ' +
        'unique unless replace_all is true. Prefer this over write_file for changing existing files.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Target file path, relative to the workspace root or absolute' },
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
          ctx,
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
          const missing = notFound(ctx, 'File', filePath, t.cwd)
          return { ...missing, content: `${missing.content}\nTo create a new file, use write_file.` }
        }
        if (!fs.statSync(filePath).isFile()) {
          return fail(`Not a file: ${filePath}`, tx(ctx, 'tools.not_a_file', { path: shownPath(filePath, t.cwd) }))
        }
        const original = fs.readFileSync(filePath, 'utf8')
        const applied = applyEditContent(
          ctx,
          original,
          args.old_text,
          args.new_text,
          Boolean(args.replace_all),
        )
        if (!applied.ok) {
          return fail(`${applied.error}\nFile: ${filePath}`, applied.display)
        }
        try {
          fs.writeFileSync(filePath, applied.updated, 'utf8')
        } catch (err) {
          const code = (err as NodeJS.ErrnoException)?.code
          if (code === 'EPERM' || code === 'EACCES' || code === 'EROFS') {
            return fail(
              `Cannot write ${filePath} (${code}: permission denied).`,
              tx(ctx, 'tools.write_failed', { code: code ?? '', path: shownPath(filePath, t.cwd) }),
            )
          }
          throw err
        }
        return {
          content: `Edited ${filePath} (${applied.replacements} replacement${applied.replacements === 1 ? '' : 's'}).`,
          display: tx(ctx, 'tools.edited', { path: filePath }),
        }
      },
    })

    ctx.tools.register({
      name: 'list_dir',
      description:
        'List the files (with sizes) and subdirectories (ending in /) of one directory. Use find_files to search recursively.',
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
          return notFound(ctx, 'Directory', dirPath, t.cwd)
        }
        const stat = fs.statSync(dirPath)
        if (!stat.isDirectory()) {
          return fail(
            `Not a directory: ${dirPath} (it is a file). Use read_file to read it.`,
            tx(ctx, 'tools.not_a_dir', { path: shownPath(dirPath, t.cwd) }),
          )
        }
        const entries = fs.readdirSync(dirPath, { withFileTypes: true })
        entries.sort((a, b) => {
          if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1
          return a.name.localeCompare(b.name)
        })
        if (entries.length === 0) return '(empty directory)'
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
      description:
        'Search file contents with a JavaScript regular expression, recursively (skips .git, node_modules, dist, build). ' +
        'Returns path:line: text, up to 100 matches.',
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
          return fail(
            `Invalid regular expression: ${msg}. Escape special characters such as ( ) [ ] . * + ? or search for a simpler literal.`,
            tx(ctx, 'tools.bad_regex', { error: msg }),
          )
        }

        const rootPath = resolveUserPath(args.path ?? '.', t.cwd)
        if (!fs.existsSync(rootPath)) {
          return notFound(ctx, 'Path', rootPath, t.cwd)
        }

        const { deny } = ctx.config.load('permissions', DEFAULT_PERMISSIONS_CONFIG)
        if (!readablePath(rootPath, deny, 'grep')) {
          return fail('Reading this path is not allowed by the permission rules. Do not retry it.', tx(ctx, 'tools.read_denied'))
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

        if (matches.length === 0) {
          return `No matches for /${args.pattern}/ in ${shownPath(rootPath, t.cwd)} (${files.length} files searched).`
        }
        if (truncated) {
          matches.push(`[… stopped at ${MAX_GREP_RESULTS} matches; use a narrower pattern, path or glob]`)
        }
        return matches.join('\n')
      },
    })

    ctx.tools.register({
      name: 'find_files',
      description:
        'Find files by glob pattern (e.g. **/*.ts or feed.py) under a directory, recursively. Returns paths relative to that directory.',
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
          return notFound(ctx, 'Directory', rootPath, t.cwd)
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

        if (matched.length === 0) {
          return `No files match ${args.pattern ?? '**/*'} under ${shownPath(rootPath, t.cwd)}.`
        }
        if (matched.length >= MAX_FIND_RESULTS) {
          matched.push(`[… first ${MAX_FIND_RESULTS} files listed; use a narrower pattern]`)
        }
        return matched.join('\n')
      },
    })
  },
}

export default toolsBasePlugin
