import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { bootstrap, parseArgs, runCli, UnknownProfileError } from '../src/index.ts'

describe('CLI & Bootstrap (Faz 0)', () => {
  let tmpRoot: string
  let globalDir: string
  let workspaceDir: string

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'plugsh-boot-test-'))
    globalDir = path.join(tmpRoot, 'plugsh-home')
    workspaceDir = path.join(tmpRoot, 'repo')
    fs.mkdirSync(workspaceDir, { recursive: true })
  })

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  })

  test('plugsh --help prints usage and exits with 0', async () => {
    const out: string[] = []
    const err: string[] = []
    const code = await runCli(['--help'], {
      stdout: (l) => out.push(l),
      stderr: (l) => err.push(l),
    })

    expect(code).toBe(0)
    expect(err).toHaveLength(0)
    const text = out.join('\n')
    expect(text).toContain('Kullanım:')
    expect(text).toContain('--profile')
    expect(text).toContain('--resume')
  })

  test('unknown profile reports error and lists available profiles', async () => {
    const parsed = parseArgs(['--profile=olmayan', `--cwd=${workspaceDir}`])
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return

    let caught: unknown
    try {
      await bootstrap({
        args: parsed.args,
        globalDir,
        stderr: () => {},
      })
    } catch (err) {
      caught = err
    }

    expect(caught).toBeInstanceOf(UnknownProfileError)
    const err = caught as UnknownProfileError
    expect(err.available).toContain('default')
    expect(err.available).toContain('review')
    expect(err.message).toContain('default')
    expect(err.message).toContain('review')
  })

  test('failing plugin is reported but does not halt startup for healthy plugins', async () => {
    // Prepare harness.json with a failing plugin followed by a healthy plugin
    const pluginsDir = path.join(globalDir, 'plugins')
    fs.mkdirSync(pluginsDir, { recursive: true })
    fs.writeFileSync(
      path.join(pluginsDir, 'harness.json'),
      JSON.stringify({
        defaultProfile: 'default',
        defaultMode: 'build',
        profiles: {
          default: { plugins: ['bad-plugin', 'good-plugin'] },
        },
        ext: { enabled: true },
        discoveryTimeoutMs: 3000,
      }),
    )

    const stderrLines: string[] = []
    let goodLoaded = false

    const parsed = parseArgs([`--cwd=${workspaceDir}`])
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return

    const result = await bootstrap({
      args: parsed.args,
      globalDir,
      stderr: (l) => stderrLines.push(l),
      catalog: [
        {
          name: 'bad-plugin',
          component: {
            name: 'bad-plugin',
            apply() {
              throw new Error('patladı')
            },
          },
        },
        {
          name: 'good-plugin',
          component: {
            name: 'good-plugin',
            apply() {
              goodLoaded = true
            },
          },
        },
      ],
    })

    expect(goodLoaded).toBe(true)
    expect(result.failedPlugins).toHaveLength(1)
    expect(result.failedPlugins[0]?.name).toBe('bad-plugin')
    expect(result.failedPlugins[0]?.error).toContain('patladı')
    expect(stderrLines.some((l) => l.includes('bad-plugin') && l.includes('patladı'))).toBe(true)

    const statuses = result.ctx.plugins.list()
    expect(statuses.find((s) => s.name === 'bad-plugin')?.state).toBe('failed')
    expect(statuses.find((s) => s.name === 'good-plugin')?.state).toBe('active')
  })

  test('CLI subprocess runs with isolated PLUGSH_HOME', () => {
    const proc = Bun.spawnSync(
      [process.execPath, path.resolve('src/index.ts'), '--help'],
      {
        env: { ...process.env, PLUGSH_HOME: globalDir },
        stdout: 'pipe',
        stderr: 'pipe',
      },
    )
    expect(proc.exitCode).toBe(0)
    expect(proc.stdout.toString()).toContain('plugsh v')
  })
})
