import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { bootstrap, parseArgs } from '../src/index.ts'

function writeJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
}

describe('Built-in plugin: dashboard web control plane (D-65)', () => {
  let tmpRoot: string
  let globalDir: string
  let workspaceDir: string

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'plugsh-dashboard-'))
    globalDir = path.join(tmpRoot, 'plugsh-home')
    workspaceDir = path.join(tmpRoot, 'workspace')
    fs.mkdirSync(workspaceDir, { recursive: true })

    // Install my-tasks as an external plugin to test sibling web app auto-discovery
    const extDir = path.join(globalDir, 'ext')
    fs.mkdirSync(extDir, { recursive: true })
    fs.copyFileSync(path.resolve('examples/my-tasks.ts'), path.join(extDir, 'my-tasks.ts'))

    // Write a fake identity.json to verify it can NEVER be accessed via dashboard
    writeJson(path.join(globalDir, 'identity.json'), {
      email: 'dev@example.com',
      db_pass: { secret: 'SUPER_SECRET_PASSWORD_999' },
    })

    writeJson(path.join(globalDir, 'plugins', 'harness.json'), {
      defaultProfile: 'default',
      defaultMode: 'build',
      profiles: {
        default: {
          plugins: [
            'context-manager',
            'instructions',
            'router',
            'permissions',
            'tools-base',
            'agent-loop',
            'skills',
            'md-agents',
            'md-commands',
            'store',
            'web',
            'dashboard',
            'ui-themes',
            'ui-completer',
            'ext',
            'repl',
          ],
        },
      },
      ext: { enabled: true },
      discoveryTimeoutMs: 500,
    })

    writeJson(path.join(globalDir, 'plugins', 'web.json'), { port: 0 })
  })

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  })

  async function boot() {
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

  test('serves valid HTML/JS, discovers sibling web apps, toggles plugins, edits configs/skills/commands/agents safely, and blocks identity/traversal', async () => {
    const { ctx } = await boot()
    try {
      await ctx.web.ready()
      const port = ctx.web.port
      const token = ctx.web.authToken
      const base = `http://127.0.0.1:${port}/dashboard`
      const originHeaders = {
        'content-type': 'application/json',
        origin: `http://127.0.0.1:${port}`,
      }

      // 1. Auth enforced
      expect((await fetch(`${base}/`)).status).toBe(401)

      // 2. HTML renders and embedded browser JS parses with zero syntax errors
      const htmlRes = await fetch(`${base}/?t=${token}`)
      expect(htmlRes.status).toBe(200)
      const html = await htmlRes.text()
      expect(html).toContain('plugsh · Kontrol Paneli')
      const scriptMatch = html.match(/<script nonce="([^"]+)">([\s\S]*?)<\/script>/)
      expect(scriptMatch).toBeTruthy()
      expect(() => new Function(scriptMatch![2]!)).not.toThrow()
      // The page script runs under the CSP nonce; inline handlers would be blocked (D-74).
      expect(htmlRes.headers.get('content-security-policy')).toContain(`'nonce-${scriptMatch![1]}'`)
      expect(html).not.toMatch(/\son[a-z]+\s*=\s*["']/i)

      // A managed alias is rejected even when its target is an ordinary file in the same directory.
      const globalPlugins = path.join(globalDir, 'plugins')
      const alias = path.join(globalPlugins, 'config-alias.json')
      if (process.platform !== 'win32') {
        fs.symlinkSync('web.json', alias)
        const api = `${base}/api/file?t=${token}`
        const query = '&scope=global&category=config&name=config-alias'
        expect((await fetch(api + query)).status).toBe(403)
        expect((await fetch(api, {
          method: 'PUT', headers: originHeaders,
          body: JSON.stringify({ scope: 'global', category: 'config', name: 'config-alias', content: '{}' }),
        })).status).toBe(403)
        expect((await fetch(api + query, { method: 'DELETE', headers: originHeaders })).status).toBe(403)
        expect(fs.lstatSync(alias).isSymbolicLink()).toBe(true)
        expect(JSON.parse(fs.readFileSync(path.join(globalPlugins, 'web.json'), 'utf8')).port).toBe(0)
      }

      // 3. Overview lists plugins, tools, commands, themes, and auto-discovered `my-tasks` page
      const ovRes = await fetch(`${base}/api/overview?t=${token}`)
      expect(ovRes.status).toBe(200)
      const ov = (await ovRes.json()) as {
        activeMode: string
        activeTheme: string
        plugins: { name: string; state: string }[]
        tools: { name: string }[]
        pages: { plugin: string; url: string }[]
      }
      expect(ov.activeMode).toBe('build')
      expect(ov.plugins.some((p) => p.name === 'dashboard' && p.state === 'active')).toBe(true)
      expect(ov.tools.some((t) => t.name === 'read_file')).toBe(true)
      expect(ov.pages.some((p) => p.plugin === 'my-tasks')).toBe(true)
      expect(ov.pages.some((p) => p.plugin === 'dashboard')).toBe(false)

      // 4. Mode & Theme switches work live
      const modeRes = await fetch(`${base}/api/mode?t=${token}`, {
        method: 'POST',
        headers: originHeaders,
        body: JSON.stringify({ mode: 'plan' }),
      })
      expect(modeRes.status).toBe(200)
      expect(ctx.agents.active).toBe('plan')

      const themeRes = await fetch(`${base}/api/theme?t=${token}`, {
        method: 'POST',
        headers: originHeaders,
        body: JSON.stringify({ theme: 'dracula', save: true }),
      })
      expect(themeRes.status).toBe(200)
      expect(ctx.ui.activeTheme).toBe('dracula')

      // 5. Plugin toggle works for optional plugins, rejects disabling required plugins
      const offRes = await fetch(`${base}/api/plugins/toggle?t=${token}`, {
        method: 'POST',
        headers: originHeaders,
        body: JSON.stringify({ name: 'ui-completer', enable: false }),
      })
      expect(offRes.status).toBe(200)
      expect(ctx.plugins.list().find((p) => p.name === 'ui-completer')?.state).toBe('disabled')

      const onRes = await fetch(`${base}/api/plugins/toggle?t=${token}`, {
        method: 'POST',
        headers: originHeaders,
        body: JSON.stringify({ name: 'ui-completer', enable: true }),
      })
      expect(onRes.status).toBe(200)
      expect(ctx.plugins.list().find((p) => p.name === 'ui-completer')?.state).toBe('active')

      const reqOffRes = await fetch(`${base}/api/plugins/toggle?t=${token}`, {
        method: 'POST',
        headers: originHeaders,
        body: JSON.stringify({ name: 'permissions', enable: false }),
      })
      expect(reqOffRes.status).toBe(400)

      // 6. Security: blocks identity.json, trust.json, and path traversal
      const idRead = await fetch(`${base}/api/file?scope=global&category=config&name=identity&t=${token}`)
      expect(idRead.status).toBe(403)
      const travRead = await fetch(`${base}/api/file?scope=global&category=config&name=../identity&t=${token}`)
      expect(travRead.status).toBe(400)
      const untrustedProj = await fetch(`${base}/api/file?scope=project&category=config&name=ollama&t=${token}`)
      expect(untrustedProj.status).toBe(403)

      // 7. Config JSON validation rejects malformed JSON and atomically saves valid JSON
      const badJsonRes = await fetch(`${base}/api/file?t=${token}`, {
        method: 'PUT',
        headers: originHeaders,
        body: JSON.stringify({ scope: 'global', category: 'config', name: 'demo-cfg', content: '{ bad json' }),
      })
      expect(badJsonRes.status).toBe(400)

      const goodJsonRes = await fetch(`${base}/api/file?t=${token}`, {
        method: 'PUT',
        headers: originHeaders,
        body: JSON.stringify({ scope: 'global', category: 'config', name: 'demo-cfg', content: '{"hello":true}' }),
      })
      expect(goodJsonRes.status).toBe(200)
      expect(JSON.parse(fs.readFileSync(path.join(globalDir, 'plugins', 'demo-cfg.json'), 'utf8'))).toEqual({
        hello: true,
      })

      // 8. Saving a skill via Dashboard auto-triggers `/skills reload` so `skill` tool activates live!
      const saveSkillRes = await fetch(`${base}/api/file?t=${token}`, {
        method: 'PUT',
        headers: originHeaders,
        body: JSON.stringify({
          scope: 'global',
          category: 'skill',
          name: 'k8s-ops',
          content: '---\nname: k8s-ops\ndescription: Cluster ops\n---\nCheck pods first.\n',
        }),
      })
      expect(saveSkillRes.status).toBe(200)
      expect(ctx.tools.get('skill')).toBeDefined()
      const skillInvoke = await ctx.tools.invoke(
        {
          id: 'sk-1',
          type: 'function',
          function: { name: 'skill', arguments: JSON.stringify({ name: 'k8s-ops' }) },
        },
        { signal: new AbortController().signal, cwd: workspaceDir, agent: 'build', callId: 'sk-1' },
      )
      expect(skillInvoke.isError).toBeFalsy()
      expect(skillInvoke.content).toContain('Check pods first.')

      // 9. Creating command & agent markdown files via Dashboard
      const saveCmdRes = await fetch(`${base}/api/file?t=${token}`, {
        method: 'PUT',
        headers: originHeaders,
        body: JSON.stringify({
          scope: 'global',
          category: 'command',
          name: 'quick-check',
          content: '---\ndescription: Quick check\n---\nCheck $ARGUMENTS\n',
        }),
      })
      expect(saveCmdRes.status).toBe(200)
      expect(fs.existsSync(path.join(globalDir, 'commands', 'quick-check.md'))).toBe(true)

      // 10. Deleting skill via Dashboard removes directory and live reloads
      const delSkillRes = await fetch(
        `${base}/api/file?scope=global&category=skill&name=k8s-ops&t=${token}`,
        { method: 'DELETE', headers: { origin: `http://127.0.0.1:${port}` } },
      )
      expect(delSkillRes.status).toBe(200)
      expect(fs.existsSync(path.join(globalDir, 'skills', 'k8s-ops'))).toBe(false)
      expect(ctx.tools.get('skill')).toBeUndefined()

      // 11. Global & Project AGENTS.md via Dashboard (D-66) reflect live in system prompt
      const badInstr = await fetch(`${base}/api/instructions?t=${token}`, {
        method: 'PUT',
        headers: originHeaders,
        body: JSON.stringify({ target: 'evil', content: 'nope' }),
      })
      expect(badInstr.status).toBe(400)

      const saveGlobalInstr = await fetch(`${base}/api/instructions?t=${token}`, {
        method: 'PUT',
        headers: originHeaders,
        body: JSON.stringify({ target: 'global', content: 'GLOBAL_PLUGSH_RULE_ALPHA' }),
      })
      expect(saveGlobalInstr.status).toBe(200)

      const saveProjInstr = await fetch(`${base}/api/instructions?t=${token}`, {
        method: 'PUT',
        headers: originHeaders,
        body: JSON.stringify({ target: 'project', content: 'PROJECT_RULE_BETA' }),
      })
      expect(saveProjInstr.status).toBe(200)

      const instrGet = (await (await fetch(`${base}/api/instructions?t=${token}`)).json()) as {
        global: { exists: boolean; content: string }
        project: { exists: boolean; content: string }
      }
      expect(instrGet.global.exists).toBe(true)
      expect(instrGet.global.content).toContain('GLOBAL_PLUGSH_RULE_ALPHA')
      expect(instrGet.project.exists).toBe(true)
      expect(instrGet.project.content).toContain('PROJECT_RULE_BETA')

      const sysPrompt = await ctx.context.buildStaticSystemPrompt('build')
      const idxGlobal = sysPrompt.indexOf('GLOBAL_PLUGSH_RULE_ALPHA')
      const idxProject = sysPrompt.indexOf('PROJECT_RULE_BETA')
      expect(idxGlobal).toBeGreaterThan(-1)
      expect(idxProject).toBeGreaterThan(idxGlobal)

      // 12. `/dashboard` CLI command & Tab completion
      await ctx.commands.execute('/dashboard', { cwd: workspaceDir })
      const [hits] = ctx.ui.complete('/dashboard ')
      expect(hits).toContain('open')
      expect(hits).toContain('url')

      // 12. Hot-unload removes `/dashboard` command & route
      await ctx.plugins.disable('dashboard')
      expect(ctx.commands.list().some((c) => c.name === 'dashboard')).toBe(false)
      expect((await fetch(`${base}/?t=${token}`)).status).toBe(404)
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
