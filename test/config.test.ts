import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Context } from 'cordis'
import { ConfigFsService } from '../src/plugins/config-fs.ts'

describe('ConfigFsService', () => {
  let tmpRoot: string
  let globalDir: string
  let workspaceDir: string

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'plugsh-config-test-'))
    globalDir = path.join(tmpRoot, 'global-plugsh')
    workspaceDir = path.join(tmpRoot, 'workspace')
    fs.mkdirSync(workspaceDir, { recursive: true })
  })

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  })

  test('writes defaults to global config file when neither global nor project exists', async () => {
    const infos: string[] = []
    const ctx = new Context()
    await ctx.use(ConfigFsService, {
      globalDir,
      workspace: workspaceDir,
      onInfo: (m) => infos.push(m),
    })

    const defaults = { maxSteps: 40, nested: { a: 1, b: 2 }, tags: ['read'] }
    const loaded = ctx.config.load('sample', defaults)

    expect(loaded).toEqual(defaults)
    const writtenPath = path.join(globalDir, 'plugins', 'sample.json')
    expect(fs.existsSync(writtenPath)).toBe(true)
    expect(JSON.parse(fs.readFileSync(writtenPath, 'utf8'))).toEqual(defaults)
    expect(infos.length).toBe(1)
    expect(infos[0]).toContain(writtenPath)
  })

  test('merges defaults <- global <- project (deep objects, replaced arrays) when project is trusted', async () => {
    const globalPluginDir = path.join(globalDir, 'plugins')
    const projectPluginDir = path.join(workspaceDir, '.plugsh', 'plugins')
    fs.mkdirSync(globalPluginDir, { recursive: true })
    fs.mkdirSync(projectPluginDir, { recursive: true })

    fs.writeFileSync(
      path.join(globalPluginDir, 'demo.json'),
      JSON.stringify({
        nested: { a: 10, c: 30 },
        list: ['global-1', 'global-2'],
        onlyGlobal: true,
      }),
    )
    fs.writeFileSync(
      path.join(projectPluginDir, 'demo.json'),
      JSON.stringify({
        nested: { b: 20, c: 300 },
        list: ['project-only'],
      }),
    )

    const ctx = new Context()
    await ctx.use(ConfigFsService, { globalDir, workspace: workspaceDir })

    // Untrusted project: project file must be ignored
    expect(ctx.config.projectTrusted).toBe(false)
    expect(ctx.config.paths.project).toBeUndefined()
    const untrusted = ctx.config.load('demo', {
      nested: { a: 1, b: 2, c: 3 },
      list: ['default'],
      onlyGlobal: false,
      keepDefault: 'yes',
    })
    expect(untrusted).toEqual({
      nested: { a: 10, b: 2, c: 30 },
      list: ['global-1', 'global-2'],
      onlyGlobal: true,
      keepDefault: 'yes',
    })

    // Trusted project: project overrides global, arrays are replaced not concatenated
    ctx.config.setProjectTrust('trusted')
    expect(ctx.config.projectTrusted).toBe(true)
    expect(ctx.config.paths.project).toBe(path.join(workspaceDir, '.plugsh'))
    const trusted = ctx.config.load('demo', {
      nested: { a: 1, b: 2, c: 3 },
      list: ['default'],
      onlyGlobal: false,
      keepDefault: 'yes',
    })
    expect(trusted).toEqual({
      nested: { a: 10, b: 20, c: 300 },
      list: ['project-only'],
      onlyGlobal: true,
      keepDefault: 'yes',
    })

    fs.writeFileSync(path.join(projectPluginDir, 'demo.json'), JSON.stringify({ onlyGlobal: false }))
    expect(ctx.config.load('demo', { onlyGlobal: false }).onlyGlobal).toBe(true)

    // scope: 'global' ignores project file even when trusted
    const globalOnly = ctx.config.load(
      'demo',
      {
        nested: { a: 1, b: 2, c: 3 },
        list: ['default'],
        onlyGlobal: false,
        keepDefault: 'yes',
      },
      { scope: 'global' },
    )
    expect(globalOnly.nested.c).toBe(30)
    expect(globalOnly.list).toEqual(['global-1', 'global-2'])
  })

  test('falls back to defaults and warns on malformed JSON', async () => {
    const globalPluginDir = path.join(globalDir, 'plugins')
    fs.mkdirSync(globalPluginDir, { recursive: true })
    fs.writeFileSync(path.join(globalPluginDir, 'broken.json'), '{ not valid json')

    const warnings: string[] = []
    const ctx = new Context()
    await ctx.use(ConfigFsService, {
      globalDir,
      workspace: workspaceDir,
      onWarn: (w) => warnings.push(w),
    })

    const loaded = ctx.config.load('broken', { retries: 2 })
    expect(loaded).toEqual({ retries: 2 })
    expect(warnings.length).toBe(1)
    expect(warnings[0]).toContain('broken.json')
  })

  test('resolvePath resolves relative paths against workspace root', async () => {
    const ctx = new Context()
    await ctx.use(ConfigFsService, { globalDir, workspace: workspaceDir })

    expect(ctx.config.resolvePath('src/index.ts')).toBe(
      path.resolve(workspaceDir, 'src/index.ts'),
    )
    expect(ctx.config.resolvePath('/abs/file.txt')).toBe(path.normalize('/abs/file.txt'))
  })
})
