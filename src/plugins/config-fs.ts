import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Context } from 'cordis'
import { createTwoFilesPatch } from 'diff'
import { ConfigService } from '../core/config.ts'
import type { ConfigLoadOptions, ConfigPaths } from '../core/config.ts'
import { SessionLog } from '../core/session.ts'
import type {
  LogEntry,
  LogEntryInput,
  ReopenResult,
  SessionInfo,
} from '../core/session.ts'
import { TmpService } from '../core/tmp.ts'
import { t } from '../core/i18n.ts'
import type { ChatMessage, ProjectTrustState } from '../core/types.ts'

export interface ConfigFsOptions {
  workspace?: string
  globalDir?: string
  onInfo?: (message: string) => void
  onWarn?: (message: string) => void
}

export interface SessionConfig {
  tmpKeepDays: number
  logKeepDays: number
}

export const DEFAULT_SESSION_CONFIG: SessionConfig = {
  tmpKeepDays: 7,
  logKeepDays: 30,
}

export interface TrustEntry {
  trustedAt: number
  pluginHashes: Record<string, string>
  extHashes?: Record<string, string>
}

export interface TrustFile {
  projects: Record<string, TrustEntry>
}

export interface ProjectPlugshSummary {
  exists: boolean
  configFiles: { name: string; relPath: string; absPath: string; hash: string; content: string }[]
  extFiles: { name: string; relPath: string; absPath: string; hash: string; content: string }[]
  contentCount: number
}

export interface TrustPromptHandlers {
  askInitialTrust(summary: ProjectPlugshSummary): Promise<'yes' | 'no' | 'session'>
  askFileChange(info: {
    relPath: string
    isNew: boolean
    diff: string
  }): Promise<boolean>
}

export interface ProjectTrustReport {
  hasProjectPlugsh: boolean
  state: ProjectTrustState
  approvedFiles: string[]
  ignoredFiles: string[]
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Deep-merge plain objects; arrays and primitives from `override` replace `base`.
 * Never mutates either input.
 */
export function deepMerge<T>(base: T, override: unknown): T {
  if (override === undefined) {
    return cloneValue(base)
  }
  if (isPlainObject(base) && isPlainObject(override)) {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(base)) {
      out[key] = cloneValue(base[key])
    }
    for (const key of Object.keys(override)) {
      const nextVal = override[key]
      if (nextVal === undefined) continue
      const prevVal = out[key]
      if (isPlainObject(prevVal) && isPlainObject(nextVal)) {
        out[key] = deepMerge(prevVal, nextVal)
      } else {
        out[key] = cloneValue(nextVal)
      }
    }
    return out as T
  }
  return cloneValue(override) as T
}

function cloneValue<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => cloneValue(item)) as unknown as T
  }
  if (isPlainObject(value)) {
    const copy: Record<string, unknown> = {}
    for (const key of Object.keys(value)) {
      copy[key] = cloneValue(value[key])
    }
    return copy as T
  }
  return value
}

function expandHome(inputPath: string): string {
  if (inputPath === '~') return os.homedir()
  if (inputPath.startsWith('~/') || inputPath.startsWith('~\\')) {
    return path.join(os.homedir(), inputPath.slice(2))
  }
  return inputPath
}

function sha256(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex')
}

function normalizeWorkspaceKey(workspaceDir: string): string {
  let resolved = path.resolve(workspaceDir)
  try {
    resolved = fs.realpathSync(resolved)
  } catch {
    // Directory may not exist yet; keep path.resolve result
  }
  return resolved.split(path.sep).join('/')
}

function sanitizeSegment(name: string): string {
  const cleaned = name.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '')
  return cleaned || 'workspace'
}

function stripImageData(msg: ChatMessage): ChatMessage {
  if (!Array.isArray(msg.content)) return msg
  return {
    ...msg,
    content: msg.content.map((part) => {
      if (part.type === 'image') {
        const { data: _ignored, ...rest } = part
        return rest
      }
      return part
    }),
  }
}

export class ConfigFsService extends ConfigService {
  private readonly globalDir: string
  private readonly workspaceDir: string
  private readonly projectPlugshDir: string
  private trustState: ProjectTrustState = 'denied'
  private approvedProjectConfigs = new Map<string, string>()
  private approvedProjectExts = new Map<string, string>()
  private ignoredProjectConfigs: string[] = []
  private readonly onInfo: (message: string) => void
  private readonly onWarn: (message: string) => void

  constructor(ctx: Context, options: ConfigFsOptions = {}) {
    super(ctx)
    const envHome = process.env.PLUGSH_HOME
    this.globalDir = options.globalDir
      ? path.resolve(expandHome(options.globalDir))
      : envHome
        ? path.resolve(expandHome(envHome))
        : path.join(os.homedir(), '.plugsh')
    this.workspaceDir = path.resolve(expandHome(options.workspace ?? process.cwd()))
    this.projectPlugshDir = path.join(this.workspaceDir, '.plugsh')
    this.onInfo = options.onInfo ?? ((msg) => process.stderr.write(`${msg}\n`))
    this.onWarn =
      options.onWarn ?? ((msg) => process.stderr.write(`${t(ctx, 'common.warning_prefix', { message: msg })}\n`))
  }

  get projectTrusted(): boolean {
    return this.trustState === 'trusted' || this.trustState === 'session'
  }

  get paths(): ConfigPaths {
    return {
      global: this.globalDir,
      project: this.projectTrusted ? this.projectPlugshDir : undefined,
      workspace: this.workspaceDir,
    }
  }

  setProjectTrust(state: ProjectTrustState): void {
    this.trustState = state
    this.approvedProjectConfigs.clear()
    this.approvedProjectExts.clear()
    if (this.projectTrusted) {
      const summary = this.inspectProjectPlugsh()
      for (const file of summary.configFiles) this.approvedProjectConfigs.set(file.name, file.hash)
    }
  }

  readApprovedProjectExt(absPath: string): { source: string; hash: string } | undefined {
    const hash = this.approvedProjectExts.get(path.resolve(absPath))
    if (!this.projectTrusted || !hash) return undefined
    const source = fs.readFileSync(absPath, 'utf8')
    if (sha256(source) === hash) return { source, hash }
    this.onWarn(t(this.ctx, 'config.ext_changed', { path: absPath }))
    return undefined
  }

  resolvePath(p: string): string {
    const expanded = expandHome(p)
    return path.isAbsolute(expanded)
      ? path.normalize(expanded)
      : path.resolve(this.workspaceDir, expanded)
  }

  private get trustFilePath(): string {
    return path.join(this.globalDir, 'trust.json')
  }

  private snapshotPath(hash: string): string {
    return path.join(this.globalDir, 'trust-snapshots', `${hash}.txt`)
  }

  private saveSnapshot(hash: string, content: string): void {
    const target = this.snapshotPath(hash)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    if (!fs.existsSync(target)) {
      fs.writeFileSync(target, content, 'utf8')
    }
  }

  private loadSnapshot(hash: string): string {
    const target = this.snapshotPath(hash)
    if (!fs.existsSync(target)) return ''
    try {
      return fs.readFileSync(target, 'utf8')
    } catch {
      return ''
    }
  }

  private readTrustFile(): TrustFile {
    if (!fs.existsSync(this.trustFilePath)) {
      return { projects: {} }
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.trustFilePath, 'utf8')) as unknown
      if (isPlainObject(parsed) && isPlainObject(parsed.projects)) {
        return parsed as unknown as TrustFile
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      this.onWarn(t(this.ctx, 'config.trust_unreadable', { error: msg }))
    }
    return { projects: {} }
  }

  private writeTrustFile(data: TrustFile): void {
    this.writeJsonFile(this.trustFilePath, data)
  }

  inspectProjectPlugsh(): ProjectPlugshSummary {
    if (!fs.existsSync(this.projectPlugshDir)) {
      return { exists: false, configFiles: [], extFiles: [], contentCount: 0 }
    }

    const configFiles: ProjectPlugshSummary['configFiles'] = []
    const pluginsDir = path.join(this.projectPlugshDir, 'plugins')
    if (fs.existsSync(pluginsDir)) {
      for (const entry of fs.readdirSync(pluginsDir).sort()) {
        if (!entry.endsWith('.json') || entry.toLowerCase() === 'identity.json') continue
        const absPath = path.join(pluginsDir, entry)
        if (!fs.statSync(absPath).isFile()) continue
        const content = fs.readFileSync(absPath, 'utf8')
        configFiles.push({
          name: entry.slice(0, -'.json'.length),
          relPath: `.plugsh/plugins/${entry}`,
          absPath,
          hash: sha256(content),
          content,
        })
      }
    }

    const extFiles: ProjectPlugshSummary['extFiles'] = []
    const extDir = path.join(this.projectPlugshDir, 'ext')
    if (fs.existsSync(extDir)) {
      for (const entry of fs.readdirSync(extDir).sort()) {
        if (!entry.endsWith('.ts') && !entry.endsWith('.js')) continue
        const absPath = path.join(extDir, entry)
        if (!fs.statSync(absPath).isFile()) continue
        const content = fs.readFileSync(absPath, 'utf8')
        extFiles.push({
          name: path.basename(entry, path.extname(entry)),
          relPath: `.plugsh/ext/${entry}`,
          absPath: path.resolve(absPath),
          hash: sha256(content),
          content,
        })
      }
    }

    let contentCount = 0
    for (const sub of ['agents', 'commands']) {
      const dir = path.join(this.projectPlugshDir, sub)
      if (fs.existsSync(dir)) {
        contentCount += fs.readdirSync(dir).filter((f) => f.endsWith('.md')).length
      }
    }
    const skillsDir = path.join(this.projectPlugshDir, 'skills')
    if (fs.existsSync(skillsDir)) {
      for (const entry of fs.readdirSync(skillsDir)) {
        if (fs.existsSync(path.join(skillsDir, entry, 'SKILL.md'))) {
          contentCount += 1
        }
      }
    }

    return { exists: true, configFiles, extFiles, contentCount }
  }

  /**
   * Evaluates project trust and per-file `.plugsh/plugins/*.json` hashes (D-26, D-57, D-60).
   * In non-interactive mode (`-p`), fails closed for untrusted projects and changed/new files.
   */
  async verifyProjectTrust(opts: {
    interactive: boolean
    prompts?: TrustPromptHandlers
    warn?: (msg: string) => void
  }): Promise<ProjectTrustReport> {
    const warn = opts.warn ?? this.onWarn
    const summary = this.inspectProjectPlugsh()
    if (!summary.exists) {
      this.trustState = 'denied'
      this.approvedProjectConfigs.clear()
      this.approvedProjectExts.clear()
      this.ignoredProjectConfigs = []
      return {
        hasProjectPlugsh: false,
        state: 'denied',
        approvedFiles: [],
        ignoredFiles: [],
      }
    }

    const key = normalizeWorkspaceKey(this.workspaceDir)
    const trustData = this.readTrustFile()
    const existing = trustData.projects[key]

    // Case 1: Workspace not yet trusted
    if (!existing) {
      if (!opts.interactive || !opts.prompts) {
        this.trustState = 'denied'
        this.approvedProjectConfigs.clear()
        this.approvedProjectExts.clear()
        this.ignoredProjectConfigs = [
          ...summary.configFiles.map((f) => f.relPath),
          ...summary.extFiles.map((f) => f.relPath),
        ]
        warn(t(this.ctx, 'config.untrusted_ignored'))
        return {
          hasProjectPlugsh: true,
          state: 'denied',
          approvedFiles: [],
          ignoredFiles: [...this.ignoredProjectConfigs],
        }
      }

      const answer = await opts.prompts.askInitialTrust(summary)
      if (answer === 'no') {
        this.trustState = 'denied'
        this.approvedProjectConfigs.clear()
        this.approvedProjectExts.clear()
        this.ignoredProjectConfigs = [
          ...summary.configFiles.map((f) => f.relPath),
          ...summary.extFiles.map((f) => f.relPath),
        ]
        return {
          hasProjectPlugsh: true,
          state: 'denied',
          approvedFiles: [],
          ignoredFiles: [...this.ignoredProjectConfigs],
        }
      }

      const approvedConfigs = new Map<string, string>()
      const approvedExts = new Map<string, string>()
      const pluginHashes: Record<string, string> = {}
      const extHashes: Record<string, string> = {}
      for (const file of summary.configFiles) {
        approvedConfigs.set(file.name, file.hash)
        pluginHashes[file.relPath] = file.hash
        if (answer === 'yes') {
          this.saveSnapshot(file.hash, file.content)
        }
      }
      for (const file of summary.extFiles) {
        approvedExts.set(file.absPath, file.hash)
        extHashes[file.relPath] = file.hash
        if (answer === 'yes') {
          this.saveSnapshot(file.hash, file.content)
        }
      }

      this.trustState = answer === 'yes' ? 'trusted' : 'session'
      this.approvedProjectConfigs = approvedConfigs
      this.approvedProjectExts = approvedExts
      this.ignoredProjectConfigs = []

      if (answer === 'yes') {
        trustData.projects[key] = {
          trustedAt: Date.now(),
          pluginHashes,
          extHashes,
        }
        this.writeTrustFile(trustData)
      }

      return {
        hasProjectPlugsh: true,
        state: this.trustState,
        approvedFiles: [
          ...summary.configFiles.map((f) => f.relPath),
          ...summary.extFiles.map((f) => f.relPath),
        ],
        ignoredFiles: [],
      }
    }

    // Case 2: Workspace is trusted — verify every `.plugsh/plugins/*.json` AND `.plugsh/ext/*.ts` hash (D-26, D-57, D-60)
    this.trustState = 'trusted'
    const approvedConfigs = new Map<string, string>()
    const approvedExts = new Map<string, string>()
    const approvedFiles: string[] = []
    const ignoredFiles: string[] = []
    let trustDirty = false
    if (!existing.extHashes) existing.extHashes = {}

    for (const file of summary.configFiles) {
      const knownHash = existing.pluginHashes[file.relPath]
      if (knownHash === file.hash) {
        approvedConfigs.set(file.name, file.hash)
        approvedFiles.push(file.relPath)
        continue
      }

      const isNew = knownHash === undefined
      if (!opts.interactive || !opts.prompts) {
        ignoredFiles.push(file.relPath)
        warn(
          t(this.ctx, isNew ? 'config.file_new_ignored' : 'config.file_changed_ignored', { path: file.relPath }),
        )
        continue
      }

      const prevContent = knownHash ? this.loadSnapshot(knownHash) : ''
      const patch = isNew
        ? createTwoFilesPatch('/dev/null', file.relPath, '', file.content)
        : createTwoFilesPatch(
              `${file.relPath} (${t(this.ctx, 'config.diff.approved')})`,
              `${file.relPath} (${t(this.ctx, 'config.diff.new')})`,
              prevContent,
              file.content,
            )

      const allowed = await opts.prompts.askFileChange({
        relPath: file.relPath,
        isNew,
        diff: patch,
      })

      if (allowed) {
        approvedConfigs.set(file.name, file.hash)
        approvedFiles.push(file.relPath)
        existing.pluginHashes[file.relPath] = file.hash
        this.saveSnapshot(file.hash, file.content)
        trustDirty = true
      } else {
        ignoredFiles.push(file.relPath)
      }
    }

    for (const file of summary.extFiles) {
      const knownHash = existing.extHashes[file.relPath]
      if (knownHash === file.hash) {
        approvedExts.set(file.absPath, file.hash)
        approvedFiles.push(file.relPath)
        continue
      }

      const isNew = knownHash === undefined
      if (!opts.interactive || !opts.prompts) {
        ignoredFiles.push(file.relPath)
        warn(
          t(this.ctx, isNew ? 'config.file_new_ignored' : 'config.file_changed_ignored', { path: file.relPath }),
        )
        continue
      }

      const prevContent = knownHash ? this.loadSnapshot(knownHash) : ''
      const patch = isNew
        ? createTwoFilesPatch('/dev/null', file.relPath, '', file.content)
        : createTwoFilesPatch(
              `${file.relPath} (${t(this.ctx, 'config.diff.approved')})`,
              `${file.relPath} (${t(this.ctx, 'config.diff.new')})`,
              prevContent,
              file.content,
            )

      const allowed = await opts.prompts.askFileChange({
        relPath: file.relPath,
        isNew,
        diff: patch,
      })

      if (allowed) {
        approvedExts.set(file.absPath, file.hash)
        approvedFiles.push(file.relPath)
        existing.extHashes[file.relPath] = file.hash
        this.saveSnapshot(file.hash, file.content)
        trustDirty = true
      } else {
        ignoredFiles.push(file.relPath)
      }
    }

    if (trustDirty) {
      this.writeTrustFile(trustData)
    }

    this.approvedProjectConfigs = approvedConfigs
    this.approvedProjectExts = approvedExts
    this.ignoredProjectConfigs = ignoredFiles

    return {
      hasProjectPlugsh: true,
      state: 'trusted',
      approvedFiles,
      ignoredFiles,
    }
  }

  getTrustStatus(): {
    workspace: string
    state: ProjectTrustState
    persisted: boolean
    approvedFiles: string[]
    ignoredFiles: string[]
  } {
    const key = normalizeWorkspaceKey(this.workspaceDir)
    const trustData = this.readTrustFile()
    const entry = trustData.projects[key]
    return {
      workspace: this.workspaceDir,
      state: this.trustState,
      persisted: Boolean(entry),
      approvedFiles: entry ? Object.keys(entry.pluginHashes).sort() : [],
      ignoredFiles: [...this.ignoredProjectConfigs],
    }
  }

  revokeProjectTrust(): boolean {
    const key = normalizeWorkspaceKey(this.workspaceDir)
    const trustData = this.readTrustFile()
    const existed = Boolean(trustData.projects[key])
    if (existed) {
      delete trustData.projects[key]
      this.writeTrustFile(trustData)
    }
    this.trustState = 'denied'
    this.approvedProjectConfigs.clear()
    return existed
  }

  private pluginConfigPath(name: string, scope: 'global' | 'project'): string {
    const base = scope === 'global' ? this.globalDir : this.projectPlugshDir
    return path.join(base, 'plugins', `${name}.json`)
  }

  private readJsonFile(filePath: string, expectedHash?: string): { exists: boolean; data?: unknown } {
    if (!fs.existsSync(filePath)) {
      return { exists: false }
    }
    try {
      const raw = fs.readFileSync(filePath, 'utf8')
      if (expectedHash && sha256(raw) !== expectedHash) {
        this.onWarn(t(this.ctx, 'config.project_changed', { path: filePath }))
        return { exists: false }
      }
      return { exists: true, data: JSON.parse(raw) as unknown }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      this.onWarn(t(this.ctx, 'config.unreadable', { path: filePath, error: msg }))
      return { exists: true, data: undefined }
    }
  }

  load<T extends object>(name: string, defaults: T, opts?: ConfigLoadOptions): T {
    const globalPath = this.pluginConfigPath(name, 'global')
    const globalRes = this.readJsonFile(globalPath)

    const hash = this.approvedProjectConfigs.get(name)
    const projectPath = this.pluginConfigPath(name, 'project')
    const projectRes = opts?.scope !== 'global' && this.projectTrusted && hash
      ? this.readJsonFile(projectPath, hash)
      : { exists: false, data: undefined }

    // First run: neither global nor (when eligible) project file exists -> write defaults to global
    if (!globalRes.exists && !projectRes.exists) {
      this.writeJsonFile(globalPath, defaults)
      this.onInfo(t(this.ctx, 'config.default_created', { path: globalPath }))
      return cloneValue(defaults)
    }

    let merged = cloneValue(defaults)
    if (globalRes.data !== undefined) {
      if (isPlainObject(globalRes.data)) {
        merged = deepMerge(merged, globalRes.data)
      } else {
        this.onWarn(t(this.ctx, 'config.not_object_global', { path: globalPath }))
      }
    }
    if (projectRes.data !== undefined) {
      if (isPlainObject(projectRes.data)) {
        merged = deepMerge(merged, projectRes.data)
      } else {
        this.onWarn(t(this.ctx, 'config.not_object_project', { path: projectPath }))
      }
    }
    return merged
  }

  save<T>(name: string, value: T, scope: 'global' | 'project' = 'global'): void {
    if (scope === 'project' && !this.projectTrusted) {
      throw new Error(t(this.ctx, 'config.save_untrusted'))
    }
    const targetPath = this.pluginConfigPath(name, scope)
    this.writeJsonFile(targetPath, value)
  }

  private writeJsonFile(filePath: string, value: unknown): void {
    fs.mkdirSync(path.dirname(filePath), { recursive: true })
    fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  }
}

export interface SessionFsOptions {
  sessionId?: string
  deferCreate?: boolean
}

function readSessionHeader(logPath: string): Extract<LogEntry, { t: 'session' }> | undefined {
  function parseHeader(line: string) {
    if (!line) return undefined
    const header = JSON.parse(line) as LogEntry
    return header.t === 'session' ? header : undefined
  }
  const fd = fs.openSync(logPath, 'r')
  const chunks: Buffer[] = []
  try {
    const buffer = Buffer.alloc(4096)
    for (;;) {
      const length = fs.readSync(fd, buffer, 0, buffer.length, null)
      if (!length) break
      let offset = 0
      while (offset < length) {
        const data = buffer.subarray(offset, length)
        const newline = data.indexOf(10)
        chunks.push(Buffer.from(newline < 0 ? data : data.subarray(0, newline)))
        if (newline < 0) break
        const line = Buffer.concat(chunks).toString('utf8').trim()
        if (line) return parseHeader(line)
        chunks.length = 0
        offset += newline + 1
      }
    }
    return parseHeader(Buffer.concat(chunks).toString('utf8'))
  } finally {
    fs.closeSync(fd)
  }
}

export class SessionFsService extends SessionLog {
  static inject = ['config', 'secrets']

  private readonly ownCtx: Context
  private readonly sessionsRoot: string
  private _id: string
  private _logPath: string
  private seq = 0
  private writeQueue: Promise<unknown> = Promise.resolve()

  constructor(ctx: Context, options: SessionFsOptions = {}) {
    super(ctx)
    this.ownCtx = ctx
    const sessionCfg = ctx.config.load('session', DEFAULT_SESSION_CONFIG)
    this.sessionsRoot = path.join(ctx.config.paths.global, 'sessions')
    fs.mkdirSync(this.sessionsRoot, { recursive: true })

    this.cleanupOldSessions(sessionCfg, ctx.config.load('session', DEFAULT_SESSION_CONFIG, { scope: 'global' }))

    this._id = options.sessionId ?? this.generateSessionId(ctx.config.paths.workspace)
    const sessionDir = path.join(this.sessionsRoot, this._id)
    if (!options.deferCreate) {
      fs.mkdirSync(path.join(sessionDir, 'tmp'), { recursive: true })
    }
    this._logPath = path.join(sessionDir, 'log.jsonl')
  }

  get id(): string {
    return this._id
  }

  get logPath(): string {
    return this._logPath
  }

  private generateSessionId(workspace: string): string {
    const project = sanitizeSegment(path.basename(workspace))
    const now = new Date()
    const date = [
      now.getFullYear(),
      String(now.getMonth() + 1).padStart(2, '0'),
      String(now.getDate()).padStart(2, '0'),
    ].join('')
    const shortId = crypto.randomBytes(4).toString('hex')
    return `${project}-${date}-${shortId}`
  }

  private cleanupOldSessions(projectCfg: SessionConfig, globalCfg: SessionConfig): void {
    const now = Date.now()
    const projectOverride = projectCfg.tmpKeepDays !== globalCfg.tmpKeepDays || projectCfg.logKeepDays !== globalCfg.logKeepDays
    const workspace = normalizeWorkspaceKey(this.ownCtx.config.paths.workspace)

    let entries: string[]
    try {
      entries = fs.readdirSync(this.sessionsRoot)
    } catch {
      return
    }

    for (const dirName of entries) {
      const sessionDir = path.join(this.sessionsRoot, dirName)
      try {
        const stat = fs.lstatSync(sessionDir)
        if (!stat.isDirectory()) continue
        const logFile = path.join(sessionDir, 'log.jsonl')
        const refMtime = fs.existsSync(logFile) ? fs.statSync(logFile).mtimeMs : stat.mtimeMs

        let cfg = globalCfg
        if (projectOverride && fs.existsSync(logFile)) {
          const header = readSessionHeader(logFile)
          if (header && normalizeWorkspaceKey(header.workspace) === workspace) cfg = projectCfg
        }
        const logCutoff = now - cfg.logKeepDays * 86400000
        const tmpCutoff = now - cfg.tmpKeepDays * 86400000
        if (refMtime < logCutoff) {
          fs.rmSync(sessionDir, { recursive: true, force: true })
          continue
        }

        const tmpDir = path.join(sessionDir, 'tmp')
        if (fs.existsSync(tmpDir) && refMtime < tmpCutoff) {
          fs.rmSync(tmpDir, { recursive: true, force: true })
        }
      } catch {
        // Ignore cleanup failures for individual directories
      }
    }
  }

  private sanitizeEntry(entry: LogEntry): LogEntry {
    if (entry.t === 'tool-start') {
      return { ...entry, args: this.ownCtx.secrets.maskArguments(entry.args) }
    }
    if (entry.t === 'message') {
      return { ...entry, msg: stripImageData(this.ownCtx.secrets.maskMessage(entry.msg)) }
    }
    if (entry.t === 'tool-end') {
      return { ...entry, result: stripImageData(this.ownCtx.secrets.maskMessage(entry.result)) }
    }
    return entry
  }

  private maskLine(line: string): string {
    return this.ownCtx.secrets.mask(line)
  }

  append(entry: LogEntryInput, opts?: { sync?: boolean }): Promise<LogEntry> {
    const task = this.writeQueue.then(() => {
      this.seq += 1
      const full: LogEntry = this.sanitizeEntry({
        ...entry,
        ts: entry.ts ?? Date.now(),
        seq: this.seq,
      } as LogEntry)

      const serialized = this.maskLine(JSON.stringify(full)) + '\n'
      fs.mkdirSync(path.dirname(this._logPath), { recursive: true })
      const fd = fs.openSync(this._logPath, 'a')
      try {
        fs.writeSync(fd, serialized, undefined, 'utf8')
        if (opts?.sync) {
          fs.fsyncSync(fd)
        }
      } finally {
        fs.closeSync(fd)
      }
      return full
    })

    // Keep queue alive even if a single write fails
    this.writeQueue = task.catch(() => {})
    return task
  }

  private logPathFor(id?: string): string {
    if (!id || id === this._id) return this._logPath
    return path.join(this.sessionsRoot, id, 'log.jsonl')
  }

  async *read(id?: string): AsyncIterable<LogEntry> {
    const targetPath = this.logPathFor(id)
    if (!fs.existsSync(targetPath)) return
    const raw = fs.readFileSync(targetPath, 'utf8')
    const lines = raw.split('\n')
    for (const line of lines) {
      const trimmed = line.trim()
      if (!trimmed) continue
      try {
        const parsed = JSON.parse(trimmed) as LogEntry
        if (typeof parsed === 'object' && parsed !== null && typeof parsed.t === 'string') {
          yield parsed
        }
      } catch {
        // Skip malformed or truncated trailing line (D-47)
      }
    }
  }

  async reopen(id: string): Promise<ReopenResult> {
    const targetPath = this.logPathFor(id)
    if (!fs.existsSync(targetPath)) {
      throw new Error(t(this.ctx, 'config.session_log_missing', { id }))
    }

    const buf = fs.readFileSync(targetPath)
    let offset = 0
    let lastValidEnd = 0
    let lastSeq = 0

    while (offset < buf.length) {
      const nlIdx = buf.indexOf(0x0a, offset)
      const lineEnd = nlIdx === -1 ? buf.length : nlIdx
      const lineStr = buf.subarray(offset, lineEnd).toString('utf8').trim()

      if (lineStr.length === 0) {
        offset = nlIdx === -1 ? buf.length : nlIdx + 1
        if (nlIdx !== -1) lastValidEnd = offset
        continue
      }

      try {
        const parsed = JSON.parse(lineStr) as LogEntry
        if (typeof parsed === 'object' && parsed !== null && typeof parsed.t === 'string') {
          if (typeof parsed.seq === 'number' && parsed.seq > lastSeq) {
            lastSeq = parsed.seq
          }
          if (nlIdx === -1) {
            // Valid JSON without trailing newline: normalize by adding newline
            fs.appendFileSync(targetPath, '\n', 'utf8')
            lastValidEnd = buf.length + 1
            offset = buf.length
          } else {
            lastValidEnd = nlIdx + 1
            offset = nlIdx + 1
          }
          continue
        }
      } catch {
        // Reached corrupt/truncated tail
      }
      break
    }

    let repairedBytes = 0
    if (lastValidEnd < buf.length) {
      const badTail = buf.subarray(lastValidEnd)
      repairedBytes = badTail.length
      const badPath = path.join(path.dirname(targetPath), `log.tail-${Date.now()}.bad`)
      fs.writeFileSync(badPath, badTail)
      fs.truncateSync(targetPath, lastValidEnd)
    }

    this._id = id
    this._logPath = targetPath
    this.seq = lastSeq
    fs.mkdirSync(path.join(path.dirname(targetPath), 'tmp'), { recursive: true })
    return { lastSeq, repairedBytes }
  }

  list(filter?: { workspace?: string }): SessionInfo[] {
    if (!fs.existsSync(this.sessionsRoot)) return []
    const filterKey = filter?.workspace ? normalizeWorkspaceKey(filter.workspace) : undefined
    const infos: SessionInfo[] = []

    for (const dirName of fs.readdirSync(this.sessionsRoot)) {
      const logFile = path.join(this.sessionsRoot, dirName, 'log.jsonl')
      if (!fs.existsSync(logFile)) continue
      try {
        const stat = fs.statSync(logFile)
        const header = readSessionHeader(logFile)
        if (!header) continue
        if (filterKey && normalizeWorkspaceKey(header.workspace) !== filterKey) continue
        infos.push({
          id: dirName,
          workspace: header.workspace,
          profile: header.profile,
          startedAt: header.ts,
          updatedAt: stat.mtimeMs,
          logPath: logFile,
        })
      } catch {
        // Ignore unreadable sessions
      }
    }

    infos.sort((a, b) => b.updatedAt - a.updatedAt)
    return infos
  }
}

function resolveRealOrNearestAncestor(inputPath: string): string {
  const abs = path.resolve(inputPath)
  try {
    return fs.realpathSync(abs)
  } catch {
    // Walk up until we find an existing ancestor, resolve its realpath, then re-join tail
    const tail: string[] = []
    let current = abs
    while (true) {
      const parent = path.dirname(current)
      if (parent === current) {
        return abs
      }
      tail.unshift(path.basename(current))
      current = parent
      try {
        const realAncestor = fs.realpathSync(current)
        return path.join(realAncestor, ...tail)
      } catch {
        // Keep walking up
      }
    }
  }
}

export class TmpFsService extends TmpService {
  static inject = ['config', 'session', 'secrets']

  private readonly ownCtx: Context

  constructor(ctx: Context) {
    super(ctx)
    this.ownCtx = ctx
    fs.mkdirSync(this.root, { recursive: true })
  }

  get root(): string {
    return path.join(
      this.ownCtx.config.paths.global,
      'sessions',
      this.ownCtx.session.id,
      'tmp',
    )
  }

  dir(sub?: string): string {
    // Caller plugin name comes from Cordis's caller-bound `this.ctx.fiber.name`
    const pluginName = sanitizeSegment(this.ctx.fiber.name || 'misc')
    const target = sub
      ? path.join(this.root, pluginName, sub)
      : path.join(this.root, pluginName)
    fs.mkdirSync(target, { recursive: true })
    return target
  }

  async write(
    name: string,
    content: string | Uint8Array,
    sub?: string,
  ): Promise<string> {
    const targetDir = this.dir(sub)
    const safeName = path.basename(name)
    const targetPath = path.join(targetDir, safeName)
    if (typeof content === 'string') {
      const masked = this.ownCtx.secrets.mask(content)
      fs.writeFileSync(targetPath, masked, 'utf8')
    } else {
      fs.writeFileSync(targetPath, content)
    }
    return targetPath
  }

  /**
   * Security boundary check used by permissions autoApproveTmpWrites (D-41, plugin-api.md).
   * Resolves symlinks via realpath/nearest-ancestor and guards against traversal & drive mismatch.
   */
  contains(p: string): boolean {
    if (!p) return false
    fs.mkdirSync(this.root, { recursive: true })
    const realRoot = resolveRealOrNearestAncestor(this.root)
    const realTarget = resolveRealOrNearestAncestor(p)

    if (process.platform === 'win32') {
      const rootDrive = path.parse(realRoot).root.toLowerCase()
      const targetDrive = path.parse(realTarget).root.toLowerCase()
      if (rootDrive !== targetDrive) return false
      const rel = path.relative(realRoot.toLowerCase(), realTarget.toLowerCase())
      return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
    }

    const rel = path.relative(realRoot, realTarget)
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
  }
}
