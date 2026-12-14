import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import { bootstrap, parseArgs } from '../src/index.ts'
import type { BootstrapResult } from '../src/index.ts'

function writeJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
}

describe('UI plugins: themes, Tab autocomplete, and persistent masked history (D-64)', () => {
  let tmpRoot: string
  let globalDir: string
  let workspaceDir: string

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ui-plugins-'))
    globalDir = path.join(tmpRoot, 'dsh-home')
    workspaceDir = path.join(tmpRoot, 'workspace')
    fs.mkdirSync(path.join(workspaceDir, 'src', 'plugins'), { recursive: true })
    fs.writeFileSync(path.join(workspaceDir, 'src', 'index.ts'), 'export {}\n')
    fs.writeFileSync(path.join(workspaceDir, 'src', 'plugins', 'demo.ts'), 'export {}\n')

    writeJson(path.join(globalDir, 'plugins', 'harness.json'), {
      defaultProfile: 'default',
      defaultMode: 'build',
      profiles: {
        default: {
          plugins: [
            'context-manager',
            'router',
            'permissions',
            'tools-base',
            'agent-loop',
            'skills',
            'watch',
            'ui-themes',
            'ui-completer',
            'repl',
          ],
        },
      },
      ext: { enabled: false },
      discoveryTimeoutMs: 500,
    })
  })

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  })

  async function boot(): Promise<BootstrapResult> {
    const parsed = parseArgs([`--cwd=${workspaceDir}`, '--yes'])
    if (!parsed.ok) throw new Error(parsed.error)
    return await bootstrap({
      args: parsed.args,
      globalDir,
      stderr: () => {},
      uiOptions: {
        interactive: false,
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        stdin: new PassThrough(),
      },
    })
  }

  test('ui-themes registers palettes, switches & persists via /theme --save, and hot-unloads cleanly back to default', async () => {
    const { ctx } = await boot()

    const themes = ctx.ui.listThemes()
    expect(themes).toContain('default')
    expect(themes).toContain('tokyo-night')
    expect(themes).toContain('nord')
    expect(themes).toContain('dracula')
    expect(themes).toContain('gruvbox')
    expect(themes).toContain('high-contrast')
    expect(themes).toContain('mono')

    // Switch and save to ui.json
    await ctx.commands.execute('/theme nord --save', { cwd: workspaceDir })
    expect(ctx.ui.activeTheme).toBe('nord')
    const savedUi = JSON.parse(
      fs.readFileSync(path.join(globalDir, 'plugins', 'ui.json'), 'utf8'),
    ) as { theme: string }
    expect(savedUi.theme).toBe('nord')

    // Disabling ui-themes removes plugin themes and reverts activeTheme to 'default'
    await ctx.plugins.disable('ui-themes')
    expect(ctx.ui.listThemes()).toEqual(['default'])
    expect(ctx.ui.activeTheme).toBe('default')

    // Next session auto-activates saved 'nord' theme as soon as ui-themes loads!
    const next = await boot()
    expect(next.ctx.ui.activeTheme).toBe('nord')
  })

  test('ui-completer completes slash commands, subcommand args, watchers, themes, and workspace paths; hot-unloads cleanly', async () => {
    const { ctx } = await boot()

    // Register a watcher so `/watch pause <Tab>` has a live candidate
    ctx.watch.register({
      id: 'grafana-watch',
      description: 'test',
      intervalMs: 10_000,
      async run() {},
    })

    // 1. Slash command names
    const [slashItems, slashRep] = ctx.ui.complete('/mo')
    expect(slashRep).toBe('/mo')
    expect(slashItems).toContain('/mode')
    expect(slashItems).toContain('/model')

    // 2. /mode candidates
    const [modeItems] = ctx.ui.complete('/mode p')
    expect(modeItems).toEqual(['plan'])

    // 3. /theme candidates (contributed by ui-themes plugin!)
    const [themeItems] = ctx.ui.complete('/theme to')
    expect(themeItems).toEqual(['tokyo-night'])

    // 4. /watch candidates (contributed by watch plugin!)
    const [watchSub] = ctx.ui.complete('/watch p')
    expect(watchSub).toEqual(['pause'])
    const [watchId] = ctx.ui.complete('/watch pause gr')
    expect(watchId).toEqual(['grafana-watch'])

    // 5. /plugins off only suggests active non-required plugins
    const [plugOff] = ctx.ui.complete('/plugins off ui-')
    expect(plugOff).toContain('ui-themes')
    expect(plugOff).toContain('ui-completer')
    const [plugAllOff] = ctx.ui.complete('/plugins off ')
    expect(plugAllOff).not.toContain('permissions')

    // 6. Workspace file & directory paths
    const [pathItems, pathRep] = ctx.ui.complete('incele src/pl')
    expect(pathRep).toBe('src/pl')
    expect(pathItems).toEqual(['src/plugins/'])

    const [atPathItems, atRep] = ctx.ui.complete('oku @src/plugins/d')
    expect(atRep).toBe('@src/plugins/d')
    expect(atPathItems).toEqual(['@src/plugins/demo.ts'])

    // 7. Disabling ui-completer removes its completions cleanly (`ctx.effect`)
    await ctx.plugins.disable('ui-completer')
    const [afterDisable] = ctx.ui.complete('/mo')
    expect(afterDisable).toEqual([])
    // While ui-themes' own completer remains active!
    const [stillTheme] = ctx.ui.complete('/theme n')
    expect(stillTheme).toEqual(['nord'])
  })

  test('persistent ~/.dev-shell-harness/history masks secrets before writing to disk', async () => {
    const { ctx } = await boot()
    ctx.secrets.register('CORP_TOKEN', 'my-secret-token-777')

    ctx.ui.recordHistory('normal komut')
    ctx.ui.recordHistory('tokenim my-secret-token-777 burada')

    const histPath = path.join(globalDir, 'history')
    expect(fs.existsSync(histPath)).toBe(true)
    const content = fs.readFileSync(histPath, 'utf8')
    expect(content).toContain('normal komut')
    expect(content).not.toContain('my-secret-token-777')
    expect(content).toContain('[gizli: CORP_TOKEN]')
  })

  test('interactive themes emit distinct ANSI codes, /clear clears terminal screen + history, and every slash command runs cleanly', async () => {
    const prevTerm = process.env.TERM
    const prevNoColor = process.env.NO_COLOR
    process.env.TERM = 'xterm-256color'
    delete process.env.NO_COLOR

    try {
      const stderrChunks: string[] = []
      const stderrStream = new PassThrough()
      stderrStream.on('data', (b: Buffer) => stderrChunks.push(b.toString('utf8')))

      const parsed = parseArgs([`--cwd=${workspaceDir}`, '--yes'])
      if (!parsed.ok) throw new Error(parsed.error)
      const { ctx } = await bootstrap({
        args: parsed.args,
        globalDir,
        stderr: () => {},
        uiOptions: {
          interactive: true,
          stdout: new PassThrough(),
          stderr: stderrStream,
          stdin: new PassThrough(),
        },
      })

      // Distinct ANSI codes across themes (and mono emits zero escape sequences)
      const defaultBadge = ctx.ui.badge(' BUILD ', 'buildBadge')
      await ctx.commands.execute('/theme dracula save', { cwd: workspaceDir })
      const draculaBadge = ctx.ui.badge(' BUILD ', 'buildBadge')
      await ctx.commands.execute('/theme gruvbox', { cwd: workspaceDir })
      const gruvboxBadge = ctx.ui.badge(' BUILD ', 'buildBadge')
      await ctx.commands.execute('/theme mono', { cwd: workspaceDir })
      const monoBadge = ctx.ui.badge(' BUILD ', 'buildBadge')

      expect(defaultBadge).toContain('\x1b[')
      expect(draculaBadge).toContain('\x1b[')
      expect(gruvboxBadge).toContain('\x1b[')
      expect(draculaBadge).not.toBe(defaultBadge)
      expect(gruvboxBadge).not.toBe(draculaBadge)
      expect(monoBadge).not.toContain('\x1b[')

      // /clear screen preserves history and emits ANSI clear sequence
      ctx.context.append({ role: 'user', content: 'keep me' })
      stderrChunks.length = 0
      await ctx.commands.execute('/clear screen', { cwd: workspaceDir })
      expect(stderrChunks.join('')).toContain('\x1b[2J\x1b[3J\x1b[H')
      expect(ctx.context.history).toHaveLength(1)

      // /clear (and alias /cls) clears BOTH screen and history
      stderrChunks.length = 0
      await ctx.commands.execute('/clear', { cwd: workspaceDir })
      expect(stderrChunks.join('')).toContain('\x1b[2J\x1b[3J\x1b[H')
      expect(ctx.context.history).toHaveLength(0)

      // Exercise every built-in slash command to verify none throw
      const commandsToVerify = [
        '/help',
        '/mode',
        '/mode plan',
        '/mode build',
        '/model',
        '/tools',
        '/plugins',
        '/context',
        '/context pipeline',
        '/context dump',
        '/compact',
        '/compact undo',
        '/sessions',
        '/tmp',
        '/trust',
        '/watch',
        '/theme',
        '/theme preview',
        '/skills',
        '/skills reload',
        '/cls',
      ]
      for (const cmd of commandsToVerify) {
        await ctx.commands.execute(cmd, { cwd: workspaceDir })
      }
      const exitRes = await ctx.commands.execute('/exit', { cwd: workspaceDir })
      expect(exitRes?.exit).toBe(true)
    } finally {
      if (prevTerm === undefined) delete process.env.TERM
      else process.env.TERM = prevTerm
      if (prevNoColor !== undefined) process.env.NO_COLOR = prevNoColor
    }
  })

  test('streamed markdown keeps blank lines inside a code fence and keeps flushing after the fence closes', async () => {
    const out: string[] = []
    const stdout = new Writable({
      write(chunk, _enc, cb) {
        out.push(chunk.toString())
        cb()
      },
    })
    const parsed = parseArgs([`--cwd=${workspaceDir}`, '--yes'])
    if (!parsed.ok) throw new Error(parsed.error)
    const { ctx } = await bootstrap({
      args: parsed.args,
      globalDir,
      stderr: () => {},
      uiOptions: { interactive: true, stdout, stderr: new PassThrough(), stdin: new PassThrough() },
    })
    const settle = () => new Promise((r) => setImmediate(r))
    const written = () => out.join('')

    const w = ctx.ui.stream()
    w.push('Giriş paragrafı.\n\n')
    await settle()
    expect(written()).toContain('Giriş paragrafı.')

    // A blank line inside the fence must not split or release the code block.
    const beforeFence = written().length
    w.push('```ts\nconst a = 1\n\n')
    w.push('const b = 2\n')
    await settle()
    expect(written().length).toBe(beforeFence)

    // Text after the closing fence streams before end() is called.
    w.push('```\n\nSonraki paragraf.\n\n')
    await settle()
    expect(written().length).toBeGreaterThan(beforeFence)
    expect(written()).toContain('Sonraki paragraf.')

    // A shorter or different marker inside a fence does not close it.
    const beforeTilde = written().length
    w.push('~~~\nx\n\n```\n\n')
    await settle()
    expect(written().length).toBe(beforeTilde)
    w.push('~~~\n\nSon paragraf.\n\n')
    await settle()
    expect(written()).toContain('Son paragraf.')
    w.end()
  })

  test('/skills command: new, show, add (dir/md/collection), remove, reload, Tab completion, and cleanup', async () => {
    const outChunks: string[] = []
    const errChunks: string[] = []
    const out = new PassThrough()
    const err = new PassThrough()
    out.on('data', (c) => outChunks.push(c.toString('utf8')))
    err.on('data', (c) => errChunks.push(c.toString('utf8')))

    const parsed = parseArgs([`--cwd=${workspaceDir}`, '--yes'])
    if (!parsed.ok) throw new Error(parsed.error)
    const { ctx } = await bootstrap({
      args: parsed.args,
      globalDir,
      stderr: () => {},
      uiOptions: {
        interactive: false,
        stdout: out,
        stderr: err,
        stdin: new PassThrough(),
      },
    })

    // 1. `/skills` command is registered even when 0 skills exist yet
    expect(ctx.commands.list().some((c) => c.name === 'skills')).toBe(true)
    expect(ctx.tools.get('skill')).toBeUndefined()

    // 2. `/skills new` creates SKILL.md and immediately registers `skill` tool + prompt section
    await ctx.commands.execute(
      '/skills new openshift-deploy --desc "OpenShift AI deploy adımları"',
      { cwd: workspaceDir },
    )
    const createdFile = path.join(globalDir, 'skills', 'openshift-deploy', 'SKILL.md')
    expect(fs.existsSync(createdFile)).toBe(true)
    expect(ctx.tools.get('skill')).toBeDefined()

    const loaded = await ctx.tools.invoke(
      {
        id: 'c1',
        type: 'function',
        function: { name: 'skill', arguments: JSON.stringify({ name: 'openshift-deploy' }) },
      },
      { signal: new AbortController().signal, cwd: workspaceDir, agent: 'build', callId: 'c1' },
    )
    expect(loaded.isError).toBeFalsy()
    expect(loaded.content).toContain('# Skill: openshift-deploy')

    // 3. Tab completion lists subcommands and loaded skill names
    const [subHits] = ctx.ui.complete('/skills ')
    expect(subHits).toContain('new')
    expect(subHits).toContain('add')
    expect(subHits).toContain('show')
    expect(subHits).toContain('remove')
    expect(subHits).toContain('reload')

    const [showHits] = ctx.ui.complete('/skills show open')
    expect(showHits).toEqual(['openshift-deploy'])

    // 4. `/skills show` displays the skill body
    outChunks.length = 0
    errChunks.length = 0
    await ctx.commands.execute('/skills show openshift-deploy', { cwd: workspaceDir })
    expect(errChunks.join('')).toContain('Skill: openshift-deploy')
    expect(outChunks.join('')).toContain('openshift-deploy')

    // 5. `/skills add <single-skill-dir>` copies folder including helper assets
    const externalSingle = path.join(tmpRoot, 'ext-single')
    fs.mkdirSync(externalSingle, { recursive: true })
    fs.writeFileSync(
      path.join(externalSingle, 'SKILL.md'),
      '---\nname: db-audit\ndescription: Read-only DB audit\n---\nAudit steps.\n',
    )
    fs.writeFileSync(path.join(externalSingle, 'checklist.txt'), 'item-1\n')
    await ctx.commands.execute(`/skills add ${externalSingle}`, { cwd: workspaceDir })
    expect(fs.existsSync(path.join(globalDir, 'skills', 'db-audit', 'checklist.txt'))).toBe(true)

    // 6. `/skills add <plain.md>` imports single markdown file and adds frontmatter
    const plainMd = path.join(tmpRoot, 'k8s-debug.md')
    fs.writeFileSync(plainMd, '# K8s Debug\nCheck pod logs first.\n')
    await ctx.commands.execute(`/skills add ${plainMd}`, { cwd: workspaceDir })
    const k8sResult = await ctx.tools.invoke(
      {
        id: 'c2',
        type: 'function',
        function: { name: 'skill', arguments: JSON.stringify({ name: 'k8s-debug' }) },
      },
      { signal: new AbortController().signal, cwd: workspaceDir, agent: 'build', callId: 'c2' },
    )
    expect(k8sResult.isError).toBeFalsy()
    expect(k8sResult.content).toContain('Check pod logs first.')

    // 7. `/skills add <collection-dir>` adds folder to extraDirs without copying
    const collectionDir = path.join(tmpRoot, 'team-skills')
    fs.mkdirSync(path.join(collectionDir, 'ci-helper'), { recursive: true })
    fs.writeFileSync(
      path.join(collectionDir, 'ci-helper', 'SKILL.md'),
      '---\nname: ci-helper\ndescription: CI pipeline helper\n---\nRun lint first.\n',
    )
    await ctx.commands.execute(`/skills add ${collectionDir}`, { cwd: workspaceDir })
    expect(ctx.ui.complete('/skills show ci')[0]).toEqual(['ci-helper'])

    // Refuses deleting extraDirs skill directly; removes cleanly via `--dir`
    await ctx.commands.execute('/skills remove ci-helper', { cwd: workspaceDir })
    expect(fs.existsSync(path.join(collectionDir, 'ci-helper', 'SKILL.md'))).toBe(true)
    await ctx.commands.execute(`/skills remove --dir ${collectionDir}`, { cwd: workspaceDir })
    expect(ctx.ui.complete('/skills show ci')[0]).toEqual([])

    // 8. `/skills remove <name>` removes managed global skill and updates live registrations
    await ctx.commands.execute('/skills remove openshift-deploy', { cwd: workspaceDir })
    expect(fs.existsSync(createdFile)).toBe(false)
    expect(ctx.ui.complete('/skills show open')[0]).toEqual([])

    // 9. Disabling `skills` plugin cleans up command and tool
    await ctx.plugins.disable('skills')
    expect(ctx.commands.list().some((c) => c.name === 'skills')).toBe(false)
    expect(ctx.tools.get('skill')).toBeUndefined()
  })
})
