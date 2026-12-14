import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { TurnNote, TurnState, TurnToolRecord } from '../../core/types.ts'

/** Directories that hold dependencies, build output or caches; never part of the fingerprint. */
export const FINGERPRINT_IGNORED_DIRS = new Set([
  '.git', '.hg', '.svn', 'node_modules', 'dist', 'build', 'target', 'out', '.next', '.nuxt',
  '__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache', '.tox', '.venv', 'venv',
  '.gradle', '.idea', '.vscode', 'coverage', '.plugsh',
])

export const FINGERPRINT_MAX_FILES = 5000

/** Path → `size:mtime`. Undefined when the workspace has more than `maxFiles` files. */
export type WorkspaceSnapshot = Map<string, string>

export function snapshotWorkspace(
  root: string,
  maxFiles = FINGERPRINT_MAX_FILES,
): WorkspaceSnapshot | undefined {
  const out: WorkspaceSnapshot = new Map()
  const stack = [root]
  while (stack.length > 0) {
    const dir = stack.pop()!
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (!FINGERPRINT_IGNORED_DIRS.has(entry.name)) stack.push(full)
        continue
      }
      if (!entry.isFile()) continue
      if (out.size >= maxFiles) return undefined
      try {
        const stat = fs.statSync(full)
        out.set(toWorkspacePath(root, full), `${stat.size}:${stat.mtimeMs}`)
      } catch {
        // Removed while walking
      }
    }
  }
  return out
}

export function diffSnapshots(before: WorkspaceSnapshot, after: WorkspaceSnapshot): string[] {
  const changed: string[] = []
  for (const [file, sig] of after) {
    if (before.get(file) !== sig) changed.push(file)
  }
  for (const file of before.keys()) {
    if (!after.has(file)) changed.push(file)
  }
  return changed.sort()
}

/** Workspace-relative, `/` separated; undefined when outside the workspace. */
export function workspaceRelative(root: string, file: string): string | undefined {
  const rel = path.relative(root, path.resolve(root, file))
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return undefined
  return rel.split(path.sep).join('/')
}

function toWorkspacePath(root: string, full: string): string {
  return path.relative(root, full).split(path.sep).join('/')
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = canonical((value as Record<string, unknown>)[key])
    }
    return out
  }
  return value
}

/** Canonical JSON of tool arguments, so key order and spacing do not matter. */
export function argsKeyOf(rawArgs: string): string {
  const raw = rawArgs.trim()
  if (!raw) return '{}'
  try {
    return JSON.stringify(canonical(JSON.parse(raw)))
  } catch {
    return raw
  }
}

export function hashText(text: string): string {
  return crypto.createHash('sha1').update(text).digest('hex').slice(0, 16)
}

/** Head and tail of a result, for notes and task state. */
export function excerptOf(text: string, head = 400, tail = 400): string {
  const trimmed = text.trim()
  if (trimmed.length <= head + tail + 20) return trimmed
  return `${trimmed.slice(0, head)}\n…\n${trimmed.slice(trimmed.length - tail)}`
}

export interface TurnLedgerInit {
  agent: string
  input: string
  isMainSession: boolean
  maxSteps: number
  workspace: string
  toolNames: readonly string[]
  signal: AbortSignal
  onNote?(note: TurnNote): void
}

/** Per-turn record of tool calls and workspace changes (D-76). */
export class TurnLedger implements TurnState {
  readonly agent: string
  readonly input: string
  readonly isMainSession: boolean
  readonly maxSteps: number
  readonly workspace: string
  readonly toolNames: readonly string[]
  readonly signal: AbortSignal
  readonly records: TurnToolRecord[] = []
  readonly changedFiles = new Map<string, number>()
  readonly notes: TurnNote[] = []
  step = 0
  epoch = 0
  compactions = 0
  stuck = 0
  finalAnswerReason?: string
  private snapshot: WorkspaceSnapshot | undefined
  /** False when the workspace was too large at turn start; later walks are skipped. */
  private readonly fingerprinting: boolean
  private readonly onNote?: (note: TurnNote) => void

  constructor(init: TurnLedgerInit) {
    this.agent = init.agent
    this.input = init.input
    this.isMainSession = init.isMainSession
    this.maxSteps = init.maxSteps
    this.workspace = init.workspace
    this.toolNames = init.toolNames
    this.signal = init.signal
    this.onNote = init.onNote
    this.snapshot = snapshotWorkspace(init.workspace)
    this.fingerprinting = this.snapshot !== undefined
  }

  note(kind: string, detail?: string, opts?: { stuck?: boolean }): void {
    const note: TurnNote = { step: this.step, kind, ...(detail ? { detail } : {}) }
    this.notes.push(note)
    if (opts?.stuck) this.stuck += 1
    this.onNote?.(note)
  }

  requestFinalAnswer(reason: string): void {
    if (!this.finalAnswerReason) {
      this.finalAnswerReason = reason
    }
  }

  /**
   * Compares the workspace with the last snapshot after a call that may write.
   * `hints` are paths the tool reports as written. Without a fingerprint every
   * such call counts as a change.
   */
  detectChanges(hints: readonly string[] = []): string[] {
    const next = this.fingerprinting ? snapshotWorkspace(this.workspace) : undefined
    const changed = new Set<string>()
    for (const hint of hints) {
      const rel = workspaceRelative(this.workspace, hint)
      if (rel) changed.add(rel)
    }
    let unknown = false
    if (next && this.snapshot) {
      for (const file of diffSnapshots(this.snapshot, next)) changed.add(file)
    } else {
      unknown = true
    }
    this.snapshot = next
    if (changed.size > 0 || unknown) this.epoch += 1
    for (const file of changed) this.changedFiles.set(file, this.step)
    return Array.from(changed).sort()
  }

  push(record: TurnToolRecord): void {
    this.records.push(record)
  }
}
