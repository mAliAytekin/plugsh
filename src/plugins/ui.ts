import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { Chalk } from 'chalk'
import type { ChalkInstance } from 'chalk'
import { Context, Service } from 'cordis'
import type { Disposable } from 'cordis'
import { Marked } from 'marked'
import { markedTerminal } from 'marked-terminal'
import { t } from '../core/i18n.ts'
import type { ToolEvent, ToolResult } from '../core/types.ts'

export const INTERRUPT = Symbol('ui:interrupt')
export const CYCLE_MODE = Symbol('ui:cycle-mode')

export interface UiThemePalette {
  accent: string
  border: string
  prompt: string
  muted: string
  info: string
  success: string
  warn: string
  error: string
  diffAdd: string
  diffDel: string
  diffHunk: string
  planBadge: string
  buildBadge: string
  badgeFg: string
  barFill: string
  barEmpty: string
}

export type UiColorRole = keyof UiThemePalette

export const DEFAULT_THEME_PALETTE: UiThemePalette = {
  accent: '#0284c7',
  border: '#64748b',
  prompt: '#16a34a',
  muted: '#64748b',
  info: '#0284c7',
  success: '#16a34a',
  warn: '#ca8a04',
  error: '#dc2626',
  diffAdd: '#16a34a',
  diffDel: '#dc2626',
  diffHunk: '#0891b2',
  planBadge: '#ca8a04',
  buildBadge: '#0284c7',
  badgeFg: '#ffffff',
  barFill: '#0284c7',
  barEmpty: '#94a3b8',
}

export interface UiConfig {
  showReasoning: boolean
  markdown: 'block' | 'plain'
  maxWidth: number
  theme: string
  colors: Partial<UiThemePalette>
  historySize: number
}

export const DEFAULT_UI_CONFIG: UiConfig = {
  showReasoning: false,
  markdown: 'block',
  maxWidth: 100,
  theme: 'default',
  colors: {},
  historySize: 500,
}

export interface HeaderWidget {
  id: string
  order?: number
  render(): string | undefined
}

export interface ToolRenderer {
  call?(e: ToolEvent): string | void
  result?(e: ToolEvent, r: ToolResult): string | void
}

export interface ChoiceOption<K extends string> {
  key: K
  label: string
  /** Key the user types; defaults to `key`. Lets the letter follow the UI language (D-94). */
  hotkey?: string
}

export interface CompletionMatch {
  items: string[]
  replace: string
}

export type CompleterFn = (line: string) => CompletionMatch | undefined

export interface UiOptions {
  interactive?: boolean
  stdout?: NodeJS.WritableStream
  stderr?: NodeJS.WritableStream
  stdin?: NodeJS.ReadableStream
}

export interface StreamWriter {
  push(delta: string): void
  end(): void
}

export interface SpinnerHandle {
  update(text: string): void
  stop(): void
}

function createMarkdownRenderer(maxWidth: number): Marked {
  const instance = new Marked()
  // marked-terminal types target older marked; cast once at this boundary.
  const ext = markedTerminal({
    reflowText: true,
    width: maxWidth,
    showSectionPrefix: false,
    tab: 2,
  } as Record<string, unknown>)
  instance.use(ext as Parameters<Marked['use']>[0])
  return instance
}

function isColorDisabled(): boolean {
  return process.env.NO_COLOR !== undefined || process.env.TERM === 'dumb'
}

function detectColorLevel(interactive: boolean): 0 | 1 | 2 | 3 {
  if (!interactive || isColorDisabled()) return 0
  const colorterm = (process.env.COLORTERM ?? '').toLowerCase()
  if (colorterm === 'truecolor' || colorterm === '24bit') return 3
  const term = (process.env.TERM ?? '').toLowerCase()
  if (term.includes('256color') || term.includes('xterm') || process.platform === 'darwin' || process.platform === 'win32') {
    return 2
  }
  return 1
}

export class TerminalUI extends Service {
  static inject = ['config', 'secrets']

  readonly c: ChalkInstance
  readonly interactive: boolean
  readonly cfg: UiConfig

  private readonly ownCtx: Context
  private readonly stdout: NodeJS.WritableStream
  private readonly stderr: NodeJS.WritableStream
  private readonly stdin: NodeJS.ReadableStream
  private readonly widgets = new Map<string, HeaderWidget>()
  private readonly toolRenderers = new Map<string, ToolRenderer>()
  private readonly themes = new Map<string, UiThemePalette>()
  private readonly completers = new Set<CompleterFn>()
  private readonly marked: Marked
  private _activeTheme = 'default'
  private desiredTheme: string
  private readonly historyPath: string
  private inputHistory: string[] = []
  private promptQueue: Promise<unknown> = Promise.resolve()
  private lastIdleInterruptAt = 0
  private sigintInstalled = false

  constructor(ctx: Context, opts: UiOptions = {}) {
    super(ctx, 'ui')
    this.ownCtx = ctx
    // ui.json is always loaded from global scope (config.md)
    this.cfg = ctx.config.load('ui', DEFAULT_UI_CONFIG, { scope: 'global' })
    this.stdout = opts.stdout ?? process.stdout
    this.stderr = opts.stderr ?? process.stderr
    this.stdin = opts.stdin ?? process.stdin
    this.interactive =
      opts.interactive ??
      Boolean(
        (this.stdin as NodeJS.ReadStream).isTTY &&
          (this.stdout as NodeJS.WriteStream).isTTY,
      )
    this.c = new Chalk({ level: detectColorLevel(this.interactive) })
    this.marked = createMarkdownRenderer(this.cfg.maxWidth)

    this.themes.set('default', DEFAULT_THEME_PALETTE)
    this.desiredTheme = this.cfg.theme || 'default'
    this._activeTheme = 'default'

    this.historyPath = path.join(ctx.config.paths.global, 'history')
    this.loadHistory()
    this.installSigintHandler()
  }

  private loadHistory(): void {
    if (this.cfg.historySize <= 0) return
    if (!fs.existsSync(this.historyPath)) return
    try {
      const raw = fs.readFileSync(this.historyPath, 'utf8')
      this.inputHistory = raw
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l.length > 0)
        .slice(-this.cfg.historySize)
    } catch {
      this.inputHistory = []
    }
  }

  recordHistory(line: string): void {
    if (this.cfg.historySize <= 0) return
    const trimmed = line.trim()
    if (!trimmed) return
    // Mask known secrets before persisting to ~/.plugsh/history (D-52, D-64)
    const safe = this.ownCtx.secrets.mask(trimmed)
    if (this.inputHistory[this.inputHistory.length - 1] === safe) return
    this.inputHistory.push(safe)
    if (this.inputHistory.length > this.cfg.historySize) {
      this.inputHistory = this.inputHistory.slice(-this.cfg.historySize)
    }
    try {
      fs.mkdirSync(path.dirname(this.historyPath), { recursive: true })
      fs.writeFileSync(this.historyPath, `${this.inputHistory.join('\n')}\n`, 'utf8')
    } catch {
      // History persistence must never break interactive sessions (e.g. read-only FS)
    }
  }

  get activeTheme(): string {
    return this._activeTheme
  }

  private effectivePalette(): UiThemePalette {
    const base = this.themes.get(this._activeTheme) ?? DEFAULT_THEME_PALETTE
    if (!this.cfg.colors || Object.keys(this.cfg.colors).length === 0) {
      return base
    }
    return { ...base, ...this.cfg.colors }
  }

  colorize(role: UiColorRole, text: string): string {
    if (this.c.level === 0 || isColorDisabled()) return text
    const color = this.effectivePalette()[role]
    if (!color || color === 'none') return text
    if (color.startsWith('#')) {
      return this.c.hex(color)(text)
    }
    return text
  }

  /** Renders a high-contrast colored pill badge (visible on both light and dark terminal backgrounds). */
  badge(text: string, bgRole: UiColorRole, fgRole: UiColorRole = 'badgeFg'): string {
    if (this.c.level === 0 || isColorDisabled()) return `[${text.trim()}]`
    const pal = this.effectivePalette()
    const bg = pal[bgRole]
    const fg = pal[fgRole]
    if (!bg || bg === 'none') return `[${text.trim()}]`
    let styled = this.c.bgHex(bg).bold(text)
    if (fg && fg !== 'none' && fg.startsWith('#')) {
      styled = this.c.bgHex(bg).hex(fg).bold(text)
    }
    return styled
  }

  /** Clears the terminal screen and scrollback buffer when interactive. */
  clearScreen(): void {
    if (!this.interactive) return
    this.stderr.write('\x1b[2J\x1b[3J\x1b[H')
  }

  registerTheme(name: string, palette: Partial<UiThemePalette>): Disposable {
    const merged: UiThemePalette = { ...DEFAULT_THEME_PALETTE, ...palette }
    return this.ctx.effect(() => {
      this.themes.set(name, merged)
      // Automatically activate if user configured this theme in ui.json before plugin loaded
      if (this.desiredTheme === name) {
        this._activeTheme = name
      }
      return () => {
        if (this.themes.get(name) === merged) {
          this.themes.delete(name)
          if (this._activeTheme === name) {
            this._activeTheme = 'default'
          }
        }
      }
    }, `ui.theme(${name})`)
  }

  setTheme(name: string, opts?: { save?: boolean }): void {
    if (!this.themes.has(name)) {
      throw new Error(t(this.ownCtx, 'ui.theme.unknown', { name, available: this.listThemes().join(', ') }))
    }
    this._activeTheme = name
    this.desiredTheme = name
    this.cfg.theme = name
    if (opts?.save) {
      this.ownCtx.config.save('ui', { ...this.cfg, theme: name }, 'global')
    }
  }

  listThemes(): string[] {
    return Array.from(this.themes.keys()).sort()
  }

  registerCompleter(fn: CompleterFn): Disposable {
    return this.ctx.effect(() => {
      this.completers.add(fn)
      return () => {
        this.completers.delete(fn)
      }
    }, 'ui.completer')
  }

  /**
   * Resolves Tab completion candidates from all registered completer plugins.
   * Exposed publicly so tests can verify completion deterministically without a TTY.
   */
  complete(line: string): [string[], string] {
    const items = new Set<string>()
    let replace = line
    let matchedAny = false

    for (const fn of this.completers) {
      try {
        const match = fn(line)
        if (!match || match.items.length === 0) continue
        if (!matchedAny) {
          replace = match.replace
          matchedAny = true
        }
        if (match.replace === replace) {
          for (const item of match.items) {
            items.add(item)
          }
        }
      } catch {
        // Completer errors must never crash readline
      }
    }

    return [Array.from(items).sort(), replace]
  }

  progressBar(ratio: number, width = 8): string {
    const clamped = Math.max(0, Math.min(1, ratio))
    const filled = Math.round(clamped * width)
    const empty = Math.max(0, width - filled)
    const fillRole: UiColorRole =
      clamped >= 0.75 ? 'error' : clamped >= 0.6 ? 'warn' : 'barFill'
    return `${this.colorize(fillRole, '█'.repeat(filled))}${this.colorize('barEmpty', '░'.repeat(empty))}`
  }

  banner(title: string, meta: string[]): void {
    const titleBadge = this.badge(` ${title} `, 'accent', 'badgeFg')
    const top = `${this.colorize('border', '╭─')} ${titleBadge} ${this.colorize('border', '───────────────────────────────')}`
    const body = meta
      .map((line) => `${this.colorize('border', '│')} ${this.colorize('muted', line)}`)
      .join('\n')
    const bottom = this.colorize('border', '╰────────────────────────────────────────────────')
    this.stderr.write(`${top}\n${body}\n${bottom}\n`)
  }

  private installSigintHandler(): void {
    if (this.sigintInstalled || this.stdin !== process.stdin) return
    this.sigintInstalled = true
    const onSigint = async () => {
      const handled = this.ctx.bail('ui:interrupt')
      if (handled) return
      const now = Date.now()
      if (now - this.lastIdleInterruptAt <= 1500) {
        this.stderr.write('\n')
        await this.ownCtx[Context.root].fiber.dispose()
        process.exit(130)
      }
      this.lastIdleInterruptAt = now
      this.warn(t(this.ownCtx, 'ui.ctrl_c_again'))
    }
    this.ctx.effect(() => {
      process.on('SIGINT', onSigint)
      return () => {
        process.off('SIGINT', onSigint)
        this.sigintInstalled = false
      }
    }, 'ui.sigint')
  }

  private renderMarkdown(md: string): string {
    if (!this.interactive || this.cfg.markdown === 'plain') {
      return md
    }
    try {
      const rendered = this.marked.parse(md)
      return typeof rendered === 'string' ? rendered : md
    } catch {
      return md
    }
  }

  writeRaw(text: string): void {
    this.stdout.write(text)
  }

  print(markdown: string): void {
    const out = this.renderMarkdown(markdown)
    this.stdout.write(out.endsWith('\n') ? out : `${out}\n`)
  }

  stream(): StreamWriter {
    if (!this.interactive || this.cfg.markdown === 'plain') {
      let wroteAny = false
      let endedWithNewline = false
      return {
        push: (delta: string) => {
          if (!delta) return
          wroteAny = true
          endedWithNewline = delta.endsWith('\n')
          this.stdout.write(delta)
        },
        end: () => {
          if (wroteAny && !endedWithNewline) {
            this.stdout.write('\n')
          }
        },
      }
    }

    // Unflushed text, how far its complete lines were scanned, and the open fence at that point.
    let buffer = ''
    let scanned = 0
    let fence: { char: string; len: number } | undefined

    const flushBlock = (block: string) => {
      if (!block.trim()) return
      const rendered = this.renderMarkdown(block)
      this.stdout.write(rendered)
    }

    return {
      push: (delta: string) => {
        if (!delta) return
        buffer += delta

        // A blank line outside a code fence ends a block; blank lines inside a fence do not.
        let nl = buffer.indexOf('\n', scanned)
        while (nl !== -1) {
          const line = buffer.slice(scanned, nl).trim()
          scanned = nl + 1
          const marker = /^(`{3,}|~{3,})/.exec(line)?.[1]
          if (fence) {
            if (marker && marker[0] === fence.char && marker.length >= fence.len && line === marker) {
              fence = undefined
            }
          } else if (marker) {
            fence = { char: marker[0]!, len: marker.length }
          } else if (line === '') {
            flushBlock(buffer.slice(0, scanned))
            buffer = buffer.slice(scanned)
            scanned = 0
          }
          nl = buffer.indexOf('\n', scanned)
        }
      },
      end: () => {
        if (buffer.trim().length > 0) {
          flushBlock(buffer)
        }
        buffer = ''
        scanned = 0
        fence = undefined
      },
    }
  }

  info(text: string): void {
    this.stderr.write(`${this.colorize('info', 'ℹ')} ${text}\n`)
  }

  warn(text: string): void {
    this.stderr.write(`${this.colorize('warn', '⚠')} ${this.colorize('warn', text)}\n`)
  }

  error(text: string): void {
    this.stderr.write(`${this.colorize('error', '✗')} ${this.colorize('error', text)}\n`)
  }

  success(text: string): void {
    this.stderr.write(`${this.colorize('success', '✓')} ${text}\n`)
  }

  panel(title: string, body: string, opts?: { color?: string }): void {
    const role: UiColorRole =
      opts?.color === 'yellow'
        ? 'warn'
        : opts?.color === 'red'
          ? 'error'
          : opts?.color === 'green'
            ? 'success'
            : 'border'

    const header =
      this.colorize(role, '╭─ ') + this.colorize('accent', this.c.bold(title)) + this.colorize(role, ' ─')
    const footer = this.colorize(role, '╰────────────────────────────────────────')
    const lines = body
      .split('\n')
      .map((line) => `${this.colorize(role, '│')} ${line}`)
      .join('\n')
    this.stderr.write(`${header}\n${lines}\n${footer}\n`)
  }

  diff(unifiedDiff: string): string {
    return unifiedDiff
      .split('\n')
      .map((line) => {
        if (line.startsWith('+++') || line.startsWith('---')) return this.colorize('muted', line)
        if (line.startsWith('@@')) return this.colorize('diffHunk', line)
        if (line.startsWith('+')) return this.colorize('diffAdd', line)
        if (line.startsWith('-')) return this.colorize('diffDel', line)
        return line
      })
      .join('\n')
  }

  spinner(text: string): SpinnerHandle {
    if (!this.interactive) {
      return {
        update: () => {},
        stop: () => {},
      }
    }
    const frames = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']
    let idx = 0
    let label = text
    let stopped = false

    const render = () => {
      if (stopped) return
      const frame = frames[idx % frames.length]!
      idx += 1
      this.stderr.write(
        `\r\x1b[2K${this.colorize('accent', frame)} ${this.colorize('muted', label)}`,
      )
    }

    render()
    const timer = setInterval(render, 80)

    return {
      update(nextText: string) {
        label = nextText
      },
      stop: () => {
        if (stopped) return
        stopped = true
        clearInterval(timer)
        this.stderr.write('\r\x1b[2K')
      },
    }
  }

  registerHeaderWidget(widget: HeaderWidget): Disposable {
    return this.ctx.effect(() => {
      this.widgets.set(widget.id, widget)
      return () => {
        if (this.widgets.get(widget.id) === widget) {
          this.widgets.delete(widget.id)
        }
      }
    }, `ui.headerWidget(${widget.id})`)
  }

  renderHeader(): string {
    const sorted = Array.from(this.widgets.values()).sort(
      (a, b) => (a.order ?? 50) - (b.order ?? 50),
    )
    const parts: string[] = []
    for (const w of sorted) {
      try {
        const value = w.render()
        if (value) parts.push(value)
      } catch {
        // Widget errors must not break the prompt
      }
    }
    return parts.join(this.colorize('muted', ' · '))
  }

  printHeader(): void {
    const line = this.renderHeader()
    if (line) {
      this.stderr.write(`${this.colorize('border', '─')} ${line}\n`)
    }
  }

  registerToolRenderer(tool: string, renderer: ToolRenderer): Disposable {
    return this.ctx.effect(() => {
      this.toolRenderers.set(tool, renderer)
      return () => {
        if (this.toolRenderers.get(tool) === renderer) {
          this.toolRenderers.delete(tool)
        }
      }
    }, `ui.toolRenderer(${tool})`)
  }

  getToolRenderer(tool: string): ToolRenderer | undefined {
    return this.toolRenderers.get(tool)
  }

  private enqueuePrompt<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.promptQueue.then(fn, fn)
    this.promptQueue = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  readLine(prompt: string): Promise<string | null | typeof INTERRUPT | typeof CYCLE_MODE> {
    return this.enqueuePrompt(
      () =>
        new Promise<string | null | typeof INTERRUPT | typeof CYCLE_MODE>((resolve) => {
          const rl = readline.createInterface({
            input: this.stdin,
            output: this.stderr,
            terminal: this.interactive,
            completer: (line: string) => this.complete(line),
            history: [...this.inputHistory].reverse(),
            historySize: Math.max(0, this.cfg.historySize),
          })

          let settled = false
          const onKeypress = (
            _str: string,
            key?: { name?: string; shift?: boolean; sequence?: string },
          ) => {
            if ((key?.name === 'tab' && key?.shift) || key?.sequence === '\x1b[Z') {
              this.stderr.write('\n')
              finish(CYCLE_MODE)
            }
          }

          const finish = (
            val: string | null | typeof INTERRUPT | typeof CYCLE_MODE,
          ) => {
            if (settled) return
            settled = true
            this.stdin.off('keypress', onKeypress)
            rl.close()
            resolve(val)
          }

          if (this.interactive) {
            readline.emitKeypressEvents(this.stdin, rl)
            this.stdin.on('keypress', onKeypress)
          }

          rl.on('SIGINT', () => {
            const handled = this.ctx.bail('ui:interrupt')
            if (handled) {
              finish(INTERRUPT)
              return
            }
            const currentLine = rl.line ?? ''
            if (currentLine.length > 0) {
              this.stderr.write('\n')
              finish(INTERRUPT)
              return
            }
            const now = Date.now()
            if (now - this.lastIdleInterruptAt <= 1500) {
              this.stderr.write('\n')
              finish(null)
              return
            }
            this.lastIdleInterruptAt = now
            this.stderr.write('\n')
            this.warn(t(this.ownCtx, 'ui.ctrl_c_again'))
            finish(INTERRUPT)
          })

          rl.on('close', () => {
            finish(null)
          })

          rl.question(prompt, (answer) => {
            if (answer.trim().length > 0) {
              this.recordHistory(answer)
            }
            finish(answer)
          })
        }),
    )
  }

  choose<K extends string>(
    question: string,
    choices: ChoiceOption<K>[],
    def?: K,
  ): Promise<K | null> {
    if (!this.interactive) {
      return Promise.resolve(null)
    }

    return this.enqueuePrompt(
      () =>
        new Promise<K | null>((resolve) => {
          const hints = choices
            .map((ch) => {
              const hotkey = ch.hotkey ?? ch.key
              const keyLabel = ch.key === def ? hotkey.toUpperCase() : hotkey.toLowerCase()
              return `[${keyLabel}] ${ch.label}`
            })
            .join(' / ')

          const rl = readline.createInterface({
            input: this.stdin,
            output: this.stderr,
            terminal: this.interactive,
          })

          let settled = false
          const finish = (val: K | null) => {
            if (settled) return
            settled = true
            rl.close()
            resolve(val)
          }

          rl.on('SIGINT', () => {
            this.stderr.write('\n')
            finish(null)
          })
          rl.on('close', () => {
            finish(null)
          })

          const ask = () => {
            rl.question(`${question} (${hints}): `, (raw) => {
              const ans = raw.trim().toLowerCase()
              if (ans === '' && def !== undefined) {
                finish(def)
                return
              }
              const matched = choices.find(
                (ch) =>
                  (ch.hotkey ?? ch.key).toLowerCase() === ans || ch.label.toLowerCase() === ans,
              )
              if (matched) {
                finish(matched.key)
                return
              }
              this.stderr.write(this.colorize('warn', `${t(this.ownCtx, 'ui.invalid_choice')}\n`))
              ask()
            })
          }

          ask()
        }),
    )
  }

  async confirm(question: string, def = false): Promise<boolean | null> {
    const choice = await this.choose<'e' | 'h'>(
      question,
      yesNoChoices(this.ownCtx),
      def ? 'e' : 'h',
    )
    if (choice === null) return null
    return choice === 'e'
  }
}

/** Localized yes/no options with stable keys 'e'/'h' (D-94). */
export function yesNoChoices(ctx: Context): ChoiceOption<'e' | 'h'>[] {
  return [
    { key: 'e', label: t(ctx, 'common.yes'), hotkey: t(ctx, 'common.yes.key') },
    { key: 'h', label: t(ctx, 'common.no'), hotkey: t(ctx, 'common.no.key') },
  ]
}

declare module 'cordis' {
  interface Context {
    ui: TerminalUI
  }
}
