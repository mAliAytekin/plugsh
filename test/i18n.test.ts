import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Writable } from 'node:stream'
import { Context } from 'cordis'
import { I18nService, t, tBuiltin } from '../src/core/i18n.ts'
import { BUILTIN_MESSAGES } from '../src/core/locales/index.ts'
import { bootstrap, formatHelp, parseArgs } from '../src/index.ts'

describe('Plugin-based i18n layer (D-91)', () => {
  let tmpRoot: string
  let globalDir: string
  let workspaceDir: string

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'plugsh-i18n-test-'))
    globalDir = path.join(tmpRoot, 'global')
    workspaceDir = path.join(tmpRoot, 'workspace')
    fs.mkdirSync(globalDir, { recursive: true })
    fs.mkdirSync(workspaceDir, { recursive: true })
  })

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  })

  test('pure core I18nService supports registerLocale, interpolation, fallback, and hot-unload cleanup', async () => {
    const ctx = new Context()
    await ctx.use(I18nService)

    const trPlugin = {
      name: 'pack-tr',
      inject: ['i18n'] as const,
      apply(c: Context) {
        c.i18n.registerLocale('tr', { greet: 'Merhaba {name}!', onlyTr: 'Sadece TR' }, { label: 'Türkçe' })
      },
    }
    const dePlugin = {
      name: 'pack-de',
      inject: ['i18n'] as const,
      apply(c: Context) {
        c.i18n.registerLocale('de', { greet: 'Hallo {name}!' }, { label: 'Deutsch' })
      },
    }

    await ctx.use(trPlugin)
    const deFiber = ctx.use(dePlugin)
    await deFiber

    expect(ctx.i18n.locale).toBe('tr')
    expect(ctx.i18n.t('greet', { name: 'Ali' })).toBe('Merhaba Ali!')

    expect(ctx.i18n.setLocale('de')).toBe(true)
    expect(ctx.i18n.t('greet', { name: 'Ali' })).toBe('Hallo Ali!')
    // Falls back to default locale for missing key
    expect(ctx.i18n.t('onlyTr')).toBe('Sadece TR')

    // Hot-unload dePlugin -> dictionary removed, active locale automatically reverts to default
    await deFiber.dispose()
    expect(ctx.i18n.hasLocale('de')).toBe(false)
    expect(ctx.i18n.locale).toBe('tr')
    expect(ctx.i18n.t('greet', { name: 'Ali' })).toBe('Merhaba Ali!')

    await ctx.fiber.dispose()
  })

  test('CLI --lang flag and formatHelp support English and Turkish', () => {
    const parsed = parseArgs(['--lang=en', '--help'])
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.args.lang).toBe('en')
    const helpEn = formatHelp(parsed.args.lang)
    expect(helpEn).toContain('plugin-based CLI coding agent')
    expect(helpEn).toContain('PLUGSH_LANG')

    const helpTr = formatHelp('tr')
    expect(helpTr).toContain('eklenti tabanlı CLI kodlama ajanı')
  })

  test('/lang switches language live, persists with --save, completes codes, and supports external locale plugins', async () => {
    // Drop an external German locale pack into global ext/
    const extDir = path.join(globalDir, 'ext')
    fs.mkdirSync(extDir, { recursive: true })
    fs.writeFileSync(
      path.join(extDir, 'i18n-de.ts'),
      `export default {
  name: 'i18n-de',
  inject: ['i18n'],
  apply(ctx: any) {
    ctx.i18n.registerLocale('de', {
      'i18n.switched': 'Sprache gewechselt: {locale}',
      'repl.mode.switched': 'Modus gewechselt: {mode}',
    }, { label: 'Deutsch' })
  },
}\n`,
    )

    const out: string[] = []
    const stdoutStream = new Writable({
      write(chunk, _enc, cb) {
        out.push(String(chunk))
        cb()
      },
    })
    const res = await bootstrap({
      args: { yes: false, help: false, version: false, cwd: workspaceDir },
      globalDir,
      uiOptions: { interactive: false, stdout: stdoutStream, stderr: stdoutStream },
    })
    const { ctx } = res

    try {
      // Built-in tr + en + external de all registered
      const codes = ctx.i18n.listLocales().map((l) => l.code)
      expect(codes).toContain('tr')
      expect(codes).toContain('en')
      expect(codes).toContain('de')

      // Tab completion for /lang
      const [hits] = ctx.ui.complete('/lang e')
      expect(hits).toContain('en')

      // Switch to English and save
      await ctx.commands.execute('/lang en --save')
      expect(ctx.i18n.locale).toBe('en')
      expect(out.some((l) => l.includes('Interface language saved (en)'))).toBe(true)

      const saved = JSON.parse(
        fs.readFileSync(path.join(globalDir, 'plugins', 'i18n.json'), 'utf8'),
      ) as { locale: string }
      expect(saved.locale).toBe('en')

      // REPL /mode now responds in English
      out.length = 0
      await ctx.commands.execute('/mode plan')
      expect(out.some((l) => l.includes('Mode switched to: plan'))).toBe(true)

      // External German plugin works live and falls back cleanly on hot-unload
      out.length = 0
      await ctx.commands.execute('/lang de')
      expect(ctx.i18n.locale).toBe('de')
      expect(out.some((l) => l.includes('Sprache gewechselt: de'))).toBe(true)

      await ctx.plugins.disable('i18n-de')
      expect(ctx.i18n.hasLocale('de')).toBe(false)
      expect(ctx.i18n.locale).toBe('tr')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  test('built-in dictionaries: every key has tr and en with the same {placeholders} (D-94)', () => {
    const vars = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',')
    const mismatched: string[] = []
    for (const [key, pair] of Object.entries(BUILTIN_MESSAGES)) {
      const [tr, en] = pair
      if (!tr || !en || vars(tr) !== vars(en)) mismatched.push(key)
    }
    expect(mismatched).toEqual([])
  })

  test('t() without the i18n service falls back to built-in Turkish; tBuiltin serves pre-context text', () => {
    expect(t(undefined, 'repl.help.title')).toBe('Komutlar')
    expect(t(new Context(), 'repl.help.title')).toBe('Komutlar')
    expect(tBuiltin('en', 'repl.help.title')).toBe('Commands')
    expect(tBuiltin('xx', 'repl.help.title')).toBe('Komutlar')
  })

  test('no Turkish user-facing literals outside src/core/locales (D-94)', () => {
    // Intentional model-facing markers kept for history/format compatibility (roadmap "Sonra").
    const allowed: Record<string, RegExp[]> = {
      'plugins/agent-loop.ts': [/kullanıcı tarafından kesildi/, /bağlantı kesildi/],
      // Legacy-format regexes so older session logs still parse.
      'plugins/context-manager.ts': [/dosya artık mevcut değil\|file no longer exists/],
      'plugins/context/truncate.ts': [/karakter kırpıldı; tamamı/],
      'plugins/llm/ollama.ts': [/\[araç görseli/],
      'plugins/llm/lib/openai-wire.ts': [/\[araç görseli/],
      'plugins/llm/vision.ts': [/\[görsel/],
    }
    const srcDir = path.join(import.meta.dir, '..', 'src')
    const offenders: string[] = []
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        const rel = path.relative(srcDir, full).split(path.sep).join('/')
        if (entry.isDirectory()) {
          if (rel !== 'core/locales') walk(full)
          continue
        }
        if (!entry.name.endsWith('.ts')) continue
        const lines = fs.readFileSync(full, 'utf8').split('\n')
        lines.forEach((line, i) => {
          const code = line.replace(/^\s*(\/\/|\*|\/\*).*$/, '').replace(/\s\/\/\s.*$/, '')
          if (!/[çğıöşüÇĞİÖŞÜ]/.test(code)) return
          if ((allowed[rel] ?? []).some((re) => re.test(code))) return
          offenders.push(`${rel}:${i + 1}: ${line.trim()}`)
        })
      }
    }
    walk(srcDir)
    expect(offenders).toEqual([])
  })

  test('/lang en switches /help descriptions and titles to English', async () => {
    const out: string[] = []
    const stdoutStream = new Writable({
      write(chunk, _enc, cb) {
        out.push(String(chunk))
        cb()
      },
    })
    const res = await bootstrap({
      args: { yes: false, help: false, version: false, cwd: workspaceDir },
      globalDir,
      uiOptions: { interactive: false, stdout: stdoutStream, stderr: stdoutStream },
    })
    const { ctx } = res
    try {
      await ctx.commands.execute('/help')
      expect(out.join('')).toContain('Kullanılabilir slash komutlarını listeler')

      await ctx.commands.execute('/lang en')
      out.length = 0
      await ctx.commands.execute('/help')
      const text = out.join('')
      expect(text).toContain('Commands')
      expect(text).toContain('List available slash commands')
      expect(text).not.toContain('Kullanılabilir slash komutlarını listeler')
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
