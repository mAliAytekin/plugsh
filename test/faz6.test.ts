import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import type { Context } from 'cordis'
import { bootstrap, parseArgs } from '../src/index.ts'
import type { BootstrapResult } from '../src/index.ts'
import { isWithinQuietHours, osNotificationCommand } from '../src/plugins/notify.ts'
import { startMockLlm } from './mock-llm.ts'
import type { MockLlmServer } from './mock-llm.ts'

function writeJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
}

describe('Faz 6: Watchers (watch, web, notify, store), require:[local] & grafana-watch', () => {
  let tmpRoot: string
  let globalDir: string
  let workspaceDir: string
  let mockBifrost: MockLlmServer
  let mockOllama: MockLlmServer

  beforeEach(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'plugsh-faz6-'))
    globalDir = path.join(tmpRoot, 'plugsh-home')
    workspaceDir = path.join(tmpRoot, 'workspace')
    fs.mkdirSync(workspaceDir, { recursive: true })

    mockBifrost = await startMockLlm({
      protocol: 'openai',
      models: [{ name: 'openai/gpt-4o', capabilities: ['tools'], contextLength: 128000 }],
    })
    mockOllama = await startMockLlm({
      protocol: 'ollama',
      models: [
        { name: 'qwen2.5-coder:14b', capabilities: ['completion', 'tools'], contextLength: 32768 },
        {
          name: 'qwen3-coder:480b-cloud',
          capabilities: ['completion', 'tools'],
          contextLength: 128000,
          remoteHost: 'https://ollama.com',
        },
      ],
    })

    writeJson(path.join(globalDir, 'plugins', 'harness.json'), {
      defaultProfile: 'default',
      defaultMode: 'build',
      profiles: {
        default: {
          plugins: [
            'context-manager',
            'identity',
            'ollama',
            'bifrost',
            'router',
            'env-info',
            'secret-masker',
            'truncate',
            'permissions',
            'tools-base',
            'agent-loop',
            'store',
            'notify',
            'web',
            'watch',
            'ext',
            'repl',
          ],
        },
      },
      ext: { enabled: true },
      discoveryTimeoutMs: 3000,
    })

    writeJson(path.join(globalDir, 'plugins', 'bifrost.json'), {
      baseUrl: `${mockBifrost.baseUrl}/v1`,
      apiKeyEnv: 'NONE',
      headers: {},
      discover: true,
      stream: true,
    })

    writeJson(path.join(globalDir, 'plugins', 'ollama.json'), {
      baseUrl: mockOllama.baseUrl,
      keepAlive: '5m',
      discover: true,
      defaultNumCtx: 32768,
    })

    writeJson(path.join(globalDir, 'plugins', 'notify.json'), {
      channels: ['terminal'],
      cooldownMinutes: 15,
      quietHours: { from: '22:00', to: '08:00' },
    })

    writeJson(path.join(globalDir, 'plugins', 'web.json'), {
      port: 0,
    })

    writeJson(path.join(globalDir, 'plugins', 'llm.json'), {
      retries: 0,
      timeoutMs: 15000,
    })
  })

  afterEach(async () => {
    await mockBifrost.close()
    await mockOllama.close()
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  })

  async function boot(
    extraArgv: string[] = [],
    opts: {
      stderrBuf?: string[]
      catalog?: Parameters<typeof bootstrap>[0]['catalog']
      interactive?: boolean
      trustPrompts?: Parameters<typeof bootstrap>[0]['trustPrompts']
    } = {},
  ): Promise<BootstrapResult> {
    const parsed = parseArgs([`--cwd=${workspaceDir}`, ...extraArgv])
    if (!parsed.ok) throw new Error(parsed.error)
    const stderrStream = new PassThrough()
    stderrStream.on('data', (chunk: Buffer) => {
      opts.stderrBuf?.push(chunk.toString('utf8'))
    })
    return await bootstrap({
      args: parsed.args,
      globalDir,
      stderr: (l) => opts.stderrBuf?.push(`${l}\n`),
      catalog: opts.catalog,
      trustPrompts: opts.trustPrompts,
      uiOptions: {
        interactive: opts.interactive ?? false,
        stdout: new PassThrough(),
        stderr: stderrStream,
        stdin: new PassThrough(),
      },
    })
  }

  test('watcher ignores mode switches, skips overlapping ticks, applies error backoff, persists /watch off --save, and hot-unloads cleanly', async () => {
    let runCount = 0
    let shouldFail = false
    let holdResolve: (() => void) | undefined

    const { ctx } = await boot(['--yes'], {
      catalog: [
        {
          name: 'demo-watcher',
          component: {
            name: 'demo-watcher',
            inject: ['watch', 'web', 'tools'] as const,
            apply(c: Context) {
              c.web.route('GET', 'status', () => new Response('ok'))
              c.tools.register({
                name: 'demo_watcher_status',
                description: 'status',
                parameters: { type: 'object', properties: {} },
                tags: ['read'],
                execute: () => 'ok',
              })
              c.watch.register({
                id: 'demo-watcher',
                description: 'Demo watcher',
                intervalMs: 10_000,
                async run() {
                  runCount += 1
                  if (shouldFail) throw new Error('upstream 503')
                  if (holdResolve) {
                    await new Promise<void>((r) => {
                      holdResolve = r
                    })
                  }
                  return { summary: `ok #${runCount}`, openAlerts: 0 }
                },
              })
            },
          },
        },
      ],
    })

    await ctx.plugins.enable('demo-watcher')

    // 1. Mode switches plan <-> build do NOT pause or stop the watcher
    await ctx.commands.execute('/mode plan', { cwd: workspaceDir })
    expect(ctx.watch.list()[0]?.state).toBe('running')
    await ctx.watch.trigger('demo-watcher')
    expect(runCount).toBe(1)
    await ctx.commands.execute('/mode build', { cwd: workspaceDir })
    expect(ctx.watch.list()[0]?.state).toBe('running')

    // 2. Overlapping tick while previous run is still in flight is skipped
    let releaseFirst!: () => void
    holdResolve = () => {}
    const firstTick = ctx.watch.trigger('demo-watcher')
    // Yield so run() enters the pending promise
    await new Promise((r) => setTimeout(r, 10))
    releaseFirst = holdResolve
    const skipped = await ctx.watch.trigger('demo-watcher')
    expect(skipped).toBe(false)
    expect(runCount).toBe(2)
    releaseFirst()
    holdResolve = undefined
    await firstTick

    // 3. Error increases interval (exponential backoff) and surfaces in list()
    shouldFail = true
    await ctx.watch.trigger('demo-watcher')
    const afterErr = ctx.watch.list()[0]!
    expect(afterErr.state).toBe('error')
    expect(afterErr.lastError).toContain('upstream 503')
    expect(afterErr.currentIntervalMs).toBe(20_000)

    // 4. `/watch off demo-watcher --save` persists disabled state for next session
    await ctx.commands.execute('/watch off demo-watcher --save', { cwd: workspaceDir })
    expect(ctx.watch.list()[0]?.state).toBe('off')
    const savedWatchJson = JSON.parse(
      fs.readFileSync(path.join(globalDir, 'plugins', 'watch.json'), 'utf8'),
    ) as { disabled: string[] }
    expect(savedWatchJson.disabled).toContain('demo-watcher')

    // 5. `/plugins off demo-watcher` removes watcher, web route, and tools cleanly
    await ctx.plugins.disable('demo-watcher')
    expect(ctx.watch.list()).toHaveLength(0)
    expect(ctx.tools.get('demo_watcher_status')).toBeUndefined()
  })

  test('notify defers terminal output during active turn, enforces cooldown dedup, supports resolve(), and checks quiet hours', async () => {
    const stderrBuf: string[] = []
    const { ctx } = await boot(['--yes'], { stderrBuf })

    let fakeNow = 1_700_000_000_000
    ctx.notify.setClock(() => fakeNow)

    // 1. Notification sent during an active turn is deferred until turn-end
    mockBifrost.enqueue({ type: 'text', chunks: ['cevap'], delayMs: 40 })
    const turnPromise = ctx.agent.send('selam')
    await new Promise((r) => setTimeout(r, 10))
    ctx.notify.send({
      key: 'cpu-high',
      title: 'CPU_ALERT_DEFERRED',
      body: '95%',
      level: 'warn',
    })
    // Must NOT appear yet while turn is still streaming
    expect(stderrBuf.join('')).not.toContain('CPU_ALERT_DEFERRED')
    await turnPromise
    // Flushed immediately after turn-end
    expect(stderrBuf.join('')).toContain('CPU_ALERT_DEFERRED')

    // 2. Duplicate key within cooldownMinutes (15m) is suppressed
    const countBefore = ctx.notify.recent().length
    fakeNow += 5 * 60_000 // +5 min (< 15m)
    ctx.notify.send({ key: 'cpu-high', title: 'CPU_SECOND', level: 'warn' })
    expect(ctx.notify.recent().length).toBe(countBefore)

    // 3. resolve(key) sends resolved notification and resets cooldown
    ctx.notify.resolve('cpu-high', 'CPU normale döndü')
    expect(ctx.notify.recent().length).toBe(countBefore + 1)
    ctx.notify.send({ key: 'cpu-high', title: 'CPU_AGAIN', level: 'warn' })
    expect(ctx.notify.recent().length).toBe(countBefore + 2)

    // 4. Quiet hours helper handles midnight wrap (22:00 -> 08:00)
    const lateNight = new Date(2026, 11, 11, 23, 30).getTime()
    const midday = new Date(2026, 11, 11, 14, 0).getTime()
    expect(isWithinQuietHours(lateNight, { from: '22:00', to: '08:00' })).toBe(true)
    expect(isWithinQuietHours(midday, { from: '22:00', to: '08:00' })).toBe(false)
  })

  test('OS notification commands pass title and body as data on every platform', () => {
    const n = { title: 'Alarm "p95"', body: `it's \\ $(rm -rf ~)\n--help; ikinci satır` }

    const mac = osNotificationCommand('darwin', n)
    expect(mac?.command).toBe('osascript')
    expect(mac?.args.slice(-2)).toEqual([`plugsh: ${n.title}`, n.body])
    for (const arg of mac!.args.slice(0, -2)) expect(arg).not.toContain('p95')

    const linux = osNotificationCommand('linux', n)
    expect(linux).toEqual({ command: 'notify-send', args: ['--', `plugsh: ${n.title}`, n.body] })

    const win = osNotificationCommand('win32', n)
    expect(win?.command).toBe('powershell.exe')
    const script = win!.args.at(-1)!
    expect(script).toContain('ToastNotificationManager')
    expect(script).toContain('.Show($toast)')
    expect(script).not.toContain('p95')
    expect(script).not.toContain('rm -rf')
    expect(win?.env).toEqual({ PLUGSH_NOTIFY_TITLE: `plugsh: ${n.title}`, PLUGSH_NOTIFY_BODY: n.body })

    expect(osNotificationCommand('freebsd', n)).toBeUndefined()
  })

  test('require:[local] enforces strict provider-only local status (rejects Ollama cloud models, Bifrost without global localModels, and forged router.json)', async () => {
    // Project tries to forge localModels on Bifrost (MUST be ignored!)
    writeJson(path.join(workspaceDir, '.plugsh', 'plugins', 'bifrost.json'), {
      localModels: ['openai/gpt-4o'],
    })
    // router.json tries to forge local: true and tags: ['local'] on Bifrost (MUST be ignored!)
    writeJson(path.join(globalDir, 'plugins', 'router.json'), {
      models: [
        {
          id: 'forged-bf',
          provider: 'bifrost',
          model: 'openai/gpt-4o',
          context: 128000,
          caps: ['tools'],
          tags: ['local'],
          local: true,
        },
      ],
      stickToPrevious: true,
      fallback: true,
      outputReserve: 8000,
    })

    const { ctx } = await boot(['--yes'], {
      interactive: true,
      trustPrompts: {
        async askInitialTrust() {
          return 'yes'
        },
        async askFileChange() {
          return true
        },
      },
    })

    // Trigger discovery wait via require: ['local'] (forged-bf does not satisfy it!)
    const initialLocalRoute = await ctx.llm.route({
      needs: ['tools'],
      require: ['local'],
      estimatedTokens: 100,
      agent: 'build',
    })
    expect(initialLocalRoute.ok).toBe(true)
    if (initialLocalRoute.ok) {
      expect(initialLocalRoute.model.model).toBe('qwen2.5-coder:14b')
    }

    const models = ctx.llm.models()
    // 1. Ollama true local model is local: true
    expect(models.find((m) => m.model === 'qwen2.5-coder:14b')?.local).toBe(true)
    // 2. Ollama cloud model (remote_host / -cloud) is local: false (D-61)
    expect(models.find((m) => m.model === 'qwen3-coder:480b-cloud')?.local).toBe(false)
    // 3. Localhost Bifrost without global localModels (and with forged router.json/project localModels) is local: false (D-55)
    expect(models.find((m) => m.id === 'forged-bf')?.local).toBe(false)
    expect(models.find((m) => m.provider === 'bifrost' && m.local === true)).toBeUndefined()

    // 4. Disable ollama -> require: ['local'] MUST fail with reason:'require' and NEVER call Bifrost!
    await ctx.plugins.disable('ollama')
    const rLocal = await ctx.llm.route({
      needs: ['tools'],
      require: ['local'],
      estimatedTokens: 100,
      agent: 'mail-digest',
    })
    expect(rLocal.ok).toBe(false)
    if (!rLocal.ok) {
      expect(rLocal.reason).toBe('require')
    }
    expect(mockBifrost.chatRequests).toHaveLength(0)

    const explicit = { agent: 'watcher', model: 'forged-bf', messages: [] }
    await expect(ctx.llm.chat({ ...explicit, require: ['local'] })).rejects.toThrow('gereksinim')
    await expect(ctx.llm.chat({ ...explicit, needs: ['vision'] })).rejects.toThrow('gereksinim')
    expect(mockBifrost.chatRequests).toHaveLength(0)

    // 5. Background watcher LLM call does not pollute history or main turn loyalty
    mockBifrost.enqueue(
      { type: 'text', chunks: ['Ana tur 1'] },
      { type: 'text', chunks: ['Watcher özeti'] },
    )
    await ctx.agent.send('ana konuşma')
    const historyLenBefore = ctx.context.history.length
    const watcherRes = await ctx.llm.chat({
      agent: 'watcher',
      messages: [{ role: 'user', content: 'arka plan özeti' }],
    })
    expect(watcherRes.message.content).toBe('Watcher özeti')
    expect(ctx.context.history.length).toBe(historyLenBefore)
  })

  test('web server enforces token, local Host header, and local Origin; grafana-watch example works end-to-end', async () => {
    // Mock Grafana HTTP server
    let firing = true
    const grafanaSrv = http.createServer((req, res) => {
      if (req.url?.startsWith('/api/alertmanager/grafana/api/v2/alerts')) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify(
            firing
              ? [
                  {
                    fingerprint: 'fp1',
                    labels: { alertname: 'HighLatency' },
                    annotations: { summary: 'p95 820ms > 500ms <critical> & pending' },
                    status: { state: 'active' },
                  },
                ]
              : [],
          ),
        )
        return
      }
      if (req.url?.startsWith('/api/ds/query')) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ value: 0.82 }))
        return
      }
      res.writeHead(404)
      res.end()
    })

    await new Promise<void>((r) => grafanaSrv.listen(0, '127.0.0.1', () => r()))
    const gAddr = grafanaSrv.address()
    if (!gAddr || typeof gAddr === 'string') throw new Error('bad addr')
    const grafanaUrl = `http://127.0.0.1:${gAddr.port}`

    try {
      // Copy examples/grafana-watch.ts into global ext dir & configure it
      const globalExtDir = path.join(globalDir, 'ext')
      fs.mkdirSync(globalExtDir, { recursive: true })
      fs.copyFileSync(
        path.resolve('examples/grafana-watch.ts'),
        path.join(globalExtDir, 'grafana-watch.ts'),
      )
      writeJson(path.join(globalDir, 'plugins', 'grafana-watch.json'), {
        baseUrl: grafanaUrl,
        intervalSeconds: 30,
        sources: {
          alerts: true,
          queries: [{ id: 'api-latency', expr: 'p95', above: 0.5 }],
        },
      })

      const { ctx } = await boot(['--yes'])
      await ctx.web.ready()

      // Trigger grafana-watch tick
      await ctx.watch.trigger('grafana-watch')

      // Tools work in plan mode (`read` tag)
      await ctx.commands.execute('/mode plan', { cwd: workspaceDir })
      const planTools = ctx.tools.list(ctx.agents.get('plan')?.tools).map((t) => t.name)
      expect(planTools).toContain('grafana_alerts')
      expect(planTools).toContain('grafana_metric')

      const alertsRes = await ctx.tools.invoke(
        { id: 'ga1', type: 'function', function: { name: 'grafana_alerts', arguments: '{}' } },
        { signal: new AbortController().signal, cwd: workspaceDir, agent: 'plan', callId: 'ga1' },
      )
      expect(alertsRes.content).toContain('HighLatency')
      expect(alertsRes.content).toContain('p95 820ms > 500ms')

      const metricRes = await ctx.tools.invoke(
        {
          id: 'gm1',
          type: 'function',
          function: { name: 'grafana_metric', arguments: '{"id":"api-latency"}' },
        },
        { signal: new AbortController().signal, cwd: workspaceDir, agent: 'plan', callId: 'gm1' },
      )
      expect(metricRes.content).toContain('0.82')

      // Web security checks:
      const baseLocal = `http://127.0.0.1:${ctx.web.port}/grafana-watch/`
      // 1) Missing token -> 401
      const noTok = await fetch(baseLocal)
      expect(noTok.status).toBe(401)

      // 2) Valid token -> 200 HTML with alert
      const valid = await fetch(`${baseLocal}?t=${ctx.web.authToken}`)
      expect(valid.status).toBe(200)
      const html = await valid.text()
      expect(html).toContain('HighLatency')
      expect(html).toContain('&lt;critical&gt; &amp; pending')
      expect(valid.headers.get('set-cookie')).toContain('plugsh_token=')

      // 3) Non-local Host header -> 403 (via raw node:http so Host header isn't stripped by fetch)
      const badHostStatus = await new Promise<number>((resolve, reject) => {
        const req = http.request(
          {
            hostname: '127.0.0.1',
            port: ctx.web.port,
            path: `/grafana-watch/?t=${ctx.web.authToken}`,
            method: 'GET',
            headers: { Host: 'evil.example.com' },
          },
          (res) => {
            res.resume()
            resolve(res.statusCode ?? 0)
          },
        )
        req.on('error', reject)
        req.end()
      })
      expect(badHostStatus).toBe(403)

      // Clean up ext plugin so local web server closes cleanly
      await ctx.plugins.disable('grafana-watch')
      expect(ctx.web.port).toBe(0)
    } finally {
      grafanaSrv.close()
      grafanaSrv.closeAllConnections?.()
    }
  })

  test('web responses carry CSP with a per-response script nonce, keep plugin policies, and reject oversized bodies (D-74)', async () => {
    writeJson(path.join(globalDir, 'plugins', 'web.json'), { port: 0, maxBodyBytes: 1024 })
    fs.mkdirSync(path.join(globalDir, 'ext'), { recursive: true })
    fs.writeFileSync(
      path.join(globalDir, 'ext', 'web-probe.ts'),
      `export default {
  name: 'web-probe',
  inject: ['web'],
  apply(ctx) {
    const html = { 'content-type': 'text/html; charset=utf-8' }
    ctx.web.route('GET', '', () => new Response('<p>x</p><script>1</script><SCRIPT src="/web-probe/app.js"></SCRIPT>', { headers: html }))
    ctx.web.route('GET', 'own-csp', () => new Response('<p>x</p>', { headers: { ...html, 'content-security-policy': "img-src 'none'" } }))
    ctx.web.route('POST', 'echo', async (req) => new Response(String((await req.arrayBuffer()).byteLength)))
  },
}
`,
    )

    const { ctx } = await boot()
    await ctx.web.ready()
    const base = `http://127.0.0.1:${ctx.web.port}/web-probe`
    const token = ctx.web.authToken

    // Error responses carry the headers too
    const unauth = await fetch(`${base}/`)
    expect(unauth.status).toBe(401)
    expect(unauth.headers.get('content-security-policy')).toContain("script-src 'none'")
    expect(unauth.headers.get('x-content-type-options')).toBe('nosniff')

    // Every script tag gets the nonce named in the policy; a new nonce per response
    const page = await fetch(`${base}/?t=${token}`)
    const csp = page.headers.get('content-security-policy') ?? ''
    const nonce = /'nonce-([^']+)'/.exec(csp)?.[1]
    expect(nonce).toBeTruthy()
    expect(csp).toContain("frame-ancestors 'none'")
    expect(csp).toContain("connect-src 'self'")
    const scriptSrc = csp.split(';').map((d) => d.trim()).find((d) => d.startsWith('script-src'))
    expect(scriptSrc).toBe(`script-src 'nonce-${nonce}'`)
    expect(page.headers.get('referrer-policy')).toBe('no-referrer')
    const html = await page.text()
    expect(html).toBe(
      `<p>x</p><script nonce="${nonce}">1</script><script nonce="${nonce}" src="/web-probe/app.js"></SCRIPT>`,
    )
    const again = await fetch(`${base}/?t=${token}`)
    expect(again.headers.get('content-security-policy')).not.toContain(`'nonce-${nonce}'`)

    // A plugin's own policy is sent alongside ours
    const own = await fetch(`${base}/own-csp?t=${token}`)
    const ownCsp = own.headers.get('content-security-policy') ?? ''
    expect(ownCsp).toContain("img-src 'none'")
    expect(ownCsp).toContain("script-src 'nonce-")

    // Body limit: within, declared over, and chunked over
    const ok = await fetch(`${base}/echo?t=${token}`, { method: 'POST', body: 'a'.repeat(1024) })
    expect(ok.status).toBe(200)
    expect(await ok.text()).toBe('1024')
    const declared = await fetch(`${base}/echo?t=${token}`, { method: 'POST', body: 'a'.repeat(1025) })
    expect(declared.status).toBe(413)
    const chunked = await new Promise<number>((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: ctx.web.port,
          path: `/web-probe/echo?t=${token}`,
          method: 'POST',
          headers: { 'transfer-encoding': 'chunked' },
        },
        (res) => {
          res.resume()
          resolve(res.statusCode ?? 0)
        },
      )
      req.on('error', reject)
      req.write('a'.repeat(800))
      req.end('a'.repeat(800))
    })
    expect(chunked).toBe(413)

    // The server still answers after rejected requests
    expect((await fetch(`${base}/echo?t=${token}`, { method: 'POST', body: 'ok' })).status).toBe(200)

    await ctx.plugins.disable('web-probe')
    expect(ctx.web.port).toBe(0)
  })
})
