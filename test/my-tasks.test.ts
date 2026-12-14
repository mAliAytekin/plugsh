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

describe('External plugin: my-tasks (web app + JSON store + CLI + tools)', () => {
  let tmpRoot: string
  let globalDir: string
  let workspaceDir: string

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'plugsh-my-tasks-'))
    globalDir = path.join(tmpRoot, 'plugsh-home')
    workspaceDir = path.join(tmpRoot, 'workspace')
    fs.mkdirSync(workspaceDir, { recursive: true })

    // Install examples/my-tasks.ts into isolated PLUGSH_HOME/ext/
    const extDir = path.join(globalDir, 'ext')
    fs.mkdirSync(extDir, { recursive: true })
    fs.copyFileSync(
      path.resolve('examples/my-tasks.ts'),
      path.join(extDir, 'my-tasks.ts'),
    )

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
            'store',
            'web',
            'ui-completer',
            'ext',
            'repl',
          ],
        },
      },
      ext: { enabled: true },
      discoveryTimeoutMs: 500,
    })

    // Ephemeral port 0 so parallel runs never collide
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

  test('loads via ext loader, serves web app + CRUD REST API, persists JSON, exposes CLI & AI tools, and hot-unloads', async () => {
    const { ctx } = await boot()
    try {
      const pluginEntry = ctx.plugins.list().find((p) => p.name === 'my-tasks')
      expect(pluginEntry?.state).toBe('active')
      expect(pluginEntry?.source).toBe('ext')

      await ctx.web.ready()
      const basePort = ctx.web.port
      const token = ctx.web.authToken
      expect(basePort).toBeGreaterThan(0)

      // 1. Unauthorized without token
      const unauth = await fetch(`http://127.0.0.1:${basePort}/my-tasks/`)
      expect(unauth.status).toBe(401)

      // 2. Web App HTML page with token
      const htmlRes = await fetch(`http://127.0.0.1:${basePort}/my-tasks/?t=${token}`)
      expect(htmlRes.status).toBe(200)
      const html = await htmlRes.text()
      expect(html).toContain('My Tasks')
      expect(html).toContain('/my-tasks/api/tasks')
      expect(html).toContain('/my-tasks/events')
      // The page script carries the CSP nonce and the page uses no inline handlers (D-74).
      const nonce = html.match(/<script nonce="([^"]+)">/)?.[1]
      expect(nonce).toBeTruthy()
      expect(htmlRes.headers.get('content-security-policy')).toContain(`'nonce-${nonce}'`)
      expect(html).not.toMatch(/\son[a-z]+\s*=\s*["']/i)

      // 3. Create task via REST API
      const createRes = await fetch(`http://127.0.0.1:${basePort}/my-tasks/api/tasks?t=${token}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: `http://127.0.0.1:${basePort}`,
        },
        body: JSON.stringify({
          title: 'OpenShift cluster testi',
          description: 'Binary deploy edilip doğrulanacak',
          priority: 'high',
          tags: ['openshift', 'deploy'],
          dueDate: '2026-12-20',
        }),
      })
      expect(createRes.status).toBe(201)
      const created = (await createRes.json()) as { task: { id: string; title: string; status: string } }
      expect(created.task.id).toBe('T-1')
      expect(created.task.status).toBe('todo')

      // Verify JSON file written atomically under globalDir/data/my-tasks/tasks.json
      const jsonFile = path.join(globalDir, 'data', 'my-tasks', 'tasks.json')
      expect(fs.existsSync(jsonFile)).toBe(true)
      const storedOnDisk = JSON.parse(fs.readFileSync(jsonFile, 'utf8')) as {
        tasks: { id: string; title: string }[]
      }
      expect(storedOnDisk.tasks).toHaveLength(1)
      expect(storedOnDisk.tasks[0]?.title).toBe('OpenShift cluster testi')

      // 4. Update task via REST API
      const updRes = await fetch(`http://127.0.0.1:${basePort}/my-tasks/api/tasks?t=${token}`, {
        method: 'PUT',
        headers: {
          'content-type': 'application/json',
          origin: `http://127.0.0.1:${basePort}`,
        },
        body: JSON.stringify({ id: 'T-1', status: 'in_progress' }),
      })
      expect(updRes.status).toBe(200)
      const updated = (await updRes.json()) as { task: { status: string } }
      expect(updated.task.status).toBe('in_progress')

      // 5. CLI `/tasks` command + Tab completion
      await ctx.commands.execute('/tasks add Dokümanları güncelle --low --tags docs', {
        cwd: workspaceDir,
      })
      await ctx.commands.execute('/tasks done T-2', { cwd: workspaceDir })
      await ctx.commands.execute('/tasks', { cwd: workspaceDir })

      const [subHits] = ctx.ui.complete('/tasks ')
      expect(subHits).toContain('open')
      expect(subHits).toContain('add')
      const [idHits] = ctx.ui.complete('/tasks done T')
      expect(idHits).toContain('T-1')
      expect(idHits).toContain('T-2')

      // 6. AI agent tools (`tasks_add`, `tasks_list`, `tasks_update`, `tasks_delete`)
      const addToolRes = await ctx.tools.invoke(
        {
          id: 'tc-1',
          type: 'function',
          function: {
            name: 'tasks_add',
            arguments: JSON.stringify({ title: 'AI tarafından eklenen görev', priority: 'high' }),
          },
        },
        { signal: new AbortController().signal, cwd: workspaceDir, agent: 'build', callId: 'tc-1' },
      )
      expect(addToolRes.isError).toBeFalsy()
      expect(addToolRes.content).toContain('T-3')

      const listToolRes = await ctx.tools.invoke(
        {
          id: 'tc-2',
          type: 'function',
          function: { name: 'tasks_list', arguments: JSON.stringify({ status: 'todo' }) },
        },
        { signal: new AbortController().signal, cwd: workspaceDir, agent: 'build', callId: 'tc-2' },
      )
      expect(listToolRes.content).toContain('T-3')
      expect(listToolRes.content).not.toContain('T-2')

      // 7. Delete via REST API
      const delRes = await fetch(
        `http://127.0.0.1:${basePort}/my-tasks/api/tasks?id=T-1&t=${token}`,
        {
          method: 'DELETE',
          headers: { origin: `http://127.0.0.1:${basePort}` },
        },
      )
      expect(delRes.status).toBe(200)

      // 8. Hot-unload cleanly removes command, tools, and routes
      await ctx.plugins.disable('my-tasks')
      expect(ctx.commands.list().some((c) => c.name === 'tasks')).toBe(false)
      expect(ctx.tools.get('tasks_list')).toBeUndefined()
    } finally {
      await ctx.fiber.dispose()
    }

    // 9. Rebooting restores remaining tasks (T-2, T-3) from tasks.json and continues seq at T-4
    const boot2 = await boot()
    try {
      const listAfter = await boot2.ctx.tools.invoke(
        {
          id: 'tc-3',
          type: 'function',
          function: { name: 'tasks_list', arguments: '{}' },
        },
        { signal: new AbortController().signal, cwd: workspaceDir, agent: 'build', callId: 'tc-3' },
      )
      expect(listAfter.content).toContain('T-2')
      expect(listAfter.content).toContain('T-3')
      expect(listAfter.content).not.toContain('T-1')

      const addAfter = await boot2.ctx.tools.invoke(
        {
          id: 'tc-4',
          type: 'function',
          function: { name: 'tasks_add', arguments: JSON.stringify({ title: 'Restart sonrası' }) },
        },
        { signal: new AbortController().signal, cwd: workspaceDir, agent: 'build', callId: 'tc-4' },
      )
      expect(addAfter.content).toContain('T-4')
    } finally {
      await boot2.ctx.fiber.dispose()
    }
  })
})
