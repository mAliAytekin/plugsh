import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { pathToFileURL } from 'node:url'
import { bootstrap, parseArgs } from '../src/index.ts'
import type { BootstrapResult } from '../src/index.ts'
import { parseImagePathsFromText } from '../src/plugins/llm/vision.ts'
import { startMockLlm } from './mock-llm.ts'
import type { MockLlmServer } from './mock-llm.ts'

// Minimal valid 1x1 PNG buffer
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)

function writeGlobalPluginConfig(globalDir: string, name: string, data: unknown): void {
  const dir = path.join(globalDir, 'plugins')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, `${name}.json`), `${JSON.stringify(data, null, 2)}\n`, 'utf8')
}

describe('Faz 3: Modes, subagents, memory & vision', () => {
  let tmpRoot: string
  let globalDir: string
  let workspaceDir: string
  let mockMain: MockLlmServer
  let mockVision: MockLlmServer

  beforeEach(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'plugsh-faz3-'))
    globalDir = path.join(tmpRoot, 'plugsh-home')
    workspaceDir = path.join(tmpRoot, 'workspace')
    fs.mkdirSync(workspaceDir, { recursive: true })

    mockMain = await startMockLlm({ protocol: 'openai' })
    mockVision = await startMockLlm({ protocol: 'openai' })

    writeGlobalPluginConfig(globalDir, 'harness', {
      defaultProfile: 'default',
      defaultMode: 'build',
      profiles: {
        default: {
          plugins: [
            'bifrost',
            'openai-compat',
            'router',
            'context-manager',
            'env-info',
            'secret-masker',
            'truncate',
            'prune',
            'state-injector',
            'compact-summary',
            'permissions',
            'tools-base',
            'agent-loop',
            'memory',
            'vision',
            'repl',
          ],
        },
      },
      ext: { enabled: true },
      discoveryTimeoutMs: 3000,
    })

    writeGlobalPluginConfig(globalDir, 'bifrost', {
      baseUrl: `${mockMain.baseUrl}/v1`,
      apiKeyEnv: 'TEST_MAIN_KEY',
      headers: {},
      discover: false,
      stream: true,
    })

    writeGlobalPluginConfig(globalDir, 'openai-compat', {
      endpoints: {
        vision: {
          baseUrl: `${mockVision.baseUrl}/v1`,
          discover: false,
          stream: true,
        },
      },
    })

    writeGlobalPluginConfig(globalDir, 'router', {
      models: [
        {
          id: 'code-main',
          provider: 'bifrost',
          model: 'coder/main',
          context: 128000,
          caps: ['tools'],
          tags: ['fast'],
        },
        {
          id: 'vision-vl',
          provider: 'openai-compat:vision',
          model: 'vl/model',
          context: 64000,
          caps: ['tools', 'vision'],
          tags: ['vl'],
        },
      ],
      stickToPrevious: true,
      fallback: true,
      outputReserve: 8000,
    })

    writeGlobalPluginConfig(globalDir, 'llm', { retries: 0, timeoutMs: 15000 })
  })

  afterEach(async () => {
    await mockMain.close()
    await mockVision.close()
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  })

  async function boot(extraArgv: string[] = []): Promise<BootstrapResult> {
    const parsed = parseArgs([`--cwd=${workspaceDir}`, ...extraArgv])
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

  test('configured initial mode and model selection survive session replay', async () => {
    const configPath = path.join(globalDir, 'plugins', 'harness.json')
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'))
    writeGlobalPluginConfig(globalDir, 'harness', { ...config, defaultMode: 'plan' })
    const { ctx } = await boot(['--model', 'code-main'])
    expect(ctx.agents.active).toBe('plan')
    const id = ctx.session.id
    expect(ctx.llm.pinned).toBe('code-main')
    await ctx.commands.execute('/model vision-vl', { cwd: workspaceDir })
    expect(ctx.llm.pinned).toBe('vision-vl')
    await ctx.commands.execute('/model auto', { cwd: workspaceDir })
    expect(ctx.llm.pinned).toBeUndefined()
    await ctx.session.append({ t: 'end', reason: 'exit' })
    await ctx.fiber.dispose()

    const resumed = await boot(['--resume', id, '--mode', 'build'])
    expect(resumed.ctx.llm.pinned).toBeUndefined()
    expect(resumed.ctx.agents.active).toBe('build')
    await resumed.ctx.fiber.dispose()
    const again = await boot(['--resume', id])
    expect(again.ctx.agents.active).toBe('build')
    await again.ctx.fiber.dispose()
  })

  test('delegation retains the active mode and the calling tool set', async () => {
    const { ctx } = await boot(['--mode', 'plan'])
    ctx.agents.register({ name: 'reader', mode: 'subagent', description: 'Reader', prompt: 'Read.' })
    mockMain.enqueue({ type: 'text', chunks: ['Ok'] }, { type: 'text', chunks: ['Ok'] })
    const signal = new AbortController().signal
    await ctx.agent.runSubAgent('reader', 'inspect', { signal })
    const tools = mockMain.chatRequests[0]!.body.tools as { function: { name: string } }[]
    expect(tools.map((t) => t.function.name)).toContain('read_file')
    expect(tools.map((t) => t.function.name)).not.toContain('edit_file')
    await ctx.agent.runSubAgent('reader', 'describe', { signal, allowedTools: [] })
    expect(mockMain.chatRequests[1]!.body.tools).toBeUndefined()
    await ctx.fiber.dispose()
  })

  test('plan mode hides write/exec tools from model and switching modes preserves history', async () => {
    const { ctx } = await boot(['--yes'])

    // Turn 1 in build mode
    mockMain.enqueue({ type: 'text', chunks: ['build yanıtı'] })
    await ctx.agent.send('merhaba build')
    const buildTools = (mockMain.chatRequests[0]!.body.tools as { function: { name: string } }[]).map(
      (t) => t.function.name,
    )
    expect(buildTools).toContain('write_file')
    expect(buildTools).toContain('edit_file')
    expect(buildTools).toContain('shell')

    // Switch to plan mode via /mode command
    await ctx.commands.execute('/mode plan', { cwd: workspaceDir })
    expect(ctx.agents.active).toBe('plan')
    expect(ctx.context.history).toHaveLength(2) // History preserved!

    // Turn 2 in plan mode: NO write_file / edit_file / shell sent to model
    mockMain.enqueue({ type: 'text', chunks: ['plan önerisi'] })
    await ctx.agent.send('plan yap')
    const planTools = (mockMain.chatRequests[1]!.body.tools as { function: { name: string } }[]).map(
      (t) => t.function.name,
    )
    expect(planTools).toContain('read_file')
    expect(planTools).not.toContain('write_file')
    expect(planTools).not.toContain('edit_file')
    expect(planTools).not.toContain('shell')
    expect(ctx.context.history).toHaveLength(4)
  })

  test('provider timeout retries before receiving output', async () => {
    writeGlobalPluginConfig(globalDir, 'llm', { retries: 1, timeoutMs: 120 })
    const { ctx } = await boot()
    mockMain.enqueue(
      { type: 'text', delayMs: 400, chunks: ['geç'] },
      { type: 'text', chunks: ['tamam'] },
    )
    const result = await ctx.agent.send('merhaba')
    expect(result.stopped).toBe('done')
    expect(result.text).toBe('tamam')
    expect(mockMain.chatRequests).toHaveLength(2)
    expect(mockVision.chatRequests).toHaveLength(0)
    await ctx.fiber.dispose()
  })

  test('registered text is masked in main history and on direct provider calls', async () => {
    const { ctx } = await boot()
    const marker = 'fixture-token-7654'
    ctx.secrets.register('fixture', marker)
    mockMain.enqueue({ type: 'text', chunks: ['tamam'] }, { type: 'text', chunks: ['tamam'] })
    await ctx.agent.send(`örnek ${marker}`)
    expect(ctx.context.history[0]?.content).toBe('örnek [gizli: fixture]')
    await ctx.llm.chat({
      model: 'code-main', agent: 'fixture',
      messages: [{ role: 'user', content: [{ type: 'text', text: marker }] }],
    })
    for (const req of mockMain.chatRequests) {
      expect(JSON.stringify(req.body.messages)).not.toContain(marker)
      expect(JSON.stringify(req.body.messages)).toContain('[gizli: fixture]')
    }
    await ctx.fiber.dispose()
  })

  test('subagents run in isolated context, [read_file, task, task, edit_file] runs seq -> parallel -> seq in original order, and expose:tool works', async () => {
    const { ctx } = await boot(['--yes'])

    const events: string[] = []
    fs.writeFileSync(path.join(workspaceDir, 'doc.txt'), 'before\n', 'utf8')

    // Register two subagents + one expose:'tool' subagent
    ctx.agents.register({
      name: 'alpha',
      description: 'Alpha inspector',
      mode: 'subagent',
      prompt: 'You are alpha.',
      tools: { tags: ['read'] },
    })
    ctx.agents.register({
      name: 'beta',
      description: 'Beta inspector',
      mode: 'subagent',
      prompt: 'You are beta.',
      tools: { tags: ['read'] },
    })
    ctx.agents.register({
      name: 'quick_audit',
      description: 'Structured audit tool agent',
      mode: 'subagent',
      expose: 'tool',
      prompt: 'You are quick_audit.',
      parameters: {
        type: 'object',
        properties: { target: { type: 'string' } },
        required: ['target'],
      },
      tools: { tags: ['read'] },
    })

    // Wrap tool:before / tool:after to observe ordering & parallelism
    ctx.on('tool:before', (e) => {
      const tag = e.tool.name === 'task' ? `task:${String(e.args.agent)}` : e.tool.name
      events.push(`start:${tag}`)
    })
    ctx.on('tool:after', (e) => {
      const tag = e.tool.name === 'task' ? `task:${String(e.args.agent)}` : e.tool.name
      events.push(`end:${tag}`)
    })

    // Main turn step 1: emits [read_file, task(alpha), task(beta), edit_file]
    // Alpha takes 70ms, Beta takes 10ms -> both start BEFORE either finishes (parallel!),
    // edit_file starts ONLY after both tasks finish, and results appear in [read_file, alpha, beta, edit_file] order!
    mockMain.enqueue(
      {
        type: 'tool_calls',
        calls: [
          { id: 'c1', name: 'read_file', arguments: { path: 'doc.txt' } },
          { id: 'c2', name: 'task', arguments: { agent: 'alpha', prompt: 'inspect A' } },
          { id: 'c3', name: 'task', arguments: { agent: 'beta', prompt: 'inspect B' } },
          {
            id: 'c4',
            name: 'edit_file',
            arguments: { path: 'doc.txt', old_text: 'before', new_text: 'after' },
          },
        ],
      },
      // Subagent responses (alpha gets first request -> slow, beta gets second -> fast)
      { type: 'text', chunks: ['ALPHA_REPORT'], delayMs: 70 },
      { type: 'text', chunks: ['BETA_REPORT'], delayMs: 10 },
      // Main turn step 2: calls expose:'tool' agent `quick_audit`
      {
        type: 'tool_calls',
        calls: [{ id: 'c5', name: 'quick_audit', arguments: { target: 'doc.txt' } }],
      },
      // quick_audit subagent response
      { type: 'text', chunks: ['AUDIT_OK'] },
      // Main turn final response
      { type: 'text', chunks: ['Hepsi tamam!'] },
    )

    const res = await ctx.agent.send('sıralı ve paralel çalıştır')
    expect(res.stopped).toBe('done')
    expect(res.text).toBe('Hepsi tamam!')
    expect(fs.readFileSync(path.join(workspaceDir, 'doc.txt'), 'utf8')).toBe('after\n')

    // Verify seq -> parallel -> seq ordering!
    expect(events[0]).toBe('start:read_file')
    expect(events[1]).toBe('end:read_file')
    const alphaStart = events.indexOf('start:task:alpha')
    const betaStart = events.indexOf('start:task:beta')
    const alphaEnd = events.indexOf('end:task:alpha')
    const betaEnd = events.indexOf('end:task:beta')
    const editStart = events.indexOf('start:edit_file')
    expect(alphaStart).toBeGreaterThan(1)
    expect(betaStart).toBeGreaterThan(1)
    // Both started before the slower one finished (true parallelism)
    expect(betaStart).toBeLessThan(alphaEnd)
    // edit_file started strictly AFTER both tasks completed
    expect(editStart).toBeGreaterThan(alphaEnd)
    expect(editStart).toBeGreaterThan(betaEnd)

    // Verify original tool_call order in main history (c1, c2, c3, c4)
    const toolMsgs = ctx.context.history.filter((m) => m.role === 'tool')
    expect(toolMsgs.slice(0, 4).map((m) => m.tool_call_id)).toEqual(['c1', 'c2', 'c3', 'c4'])
    expect(toolMsgs[1]?.content).toBe('ALPHA_REPORT')
    expect(toolMsgs[2]?.content).toBe('BETA_REPORT')
    expect(toolMsgs[4]?.tool_call_id).toBe('c5')
    expect(toolMsgs[4]?.content).toBe('AUDIT_OK')

    // Subagent's internal prompt ('inspect A') MUST NOT appear in main history!
    expect(
      ctx.context.history.some((m) => m.role === 'user' && m.content === 'inspect A'),
    ).toBe(false)

    // Subagent requests MUST NOT receive `task` or `memory_*` tools!
    const alphaReq = mockMain.chatRequests[1]!
    const alphaToolNames = ((alphaReq.body.tools as { function: { name: string } }[]) ?? []).map(
      (t) => t.function.name,
    )
    expect(alphaToolNames).not.toContain('task')
    expect(alphaToolNames).not.toContain('memory_save')
    expect(alphaToolNames).not.toContain('memory_read')
    expect(alphaToolNames).not.toContain('memory_forget')
    const alphaSystem = String((alphaReq.body.messages as { content: string }[])[0]?.content)
    expect(alphaSystem).not.toContain('## Persistent Memory')
  })

  test('Ctrl+C interrupts running subagent cleanly', async () => {
    const { ctx } = await boot(['--yes'])
    ctx.agents.register({
      name: 'slow_worker',
      description: 'Slow subagent',
      mode: 'subagent',
      prompt: 'Take your time.',
      tools: { tags: ['read'] },
    })

    mockMain.enqueue(
      {
        type: 'tool_calls',
        calls: [{ id: 't_slow', name: 'task', arguments: { agent: 'slow_worker', prompt: 'work' } }],
      },
      { type: 'text', chunks: ['a', 'b', 'c', 'd'], delayMs: 80 },
    )

    const turnPromise = ctx.agent.send('yavaş alt ajan çalıştır')
    setTimeout(() => ctx.agent.interrupt(), 100)
    const res = await turnPromise
    expect(res.stopped).toBe('aborted')
  })

  test('memory: saved note appears in NEXT session system prompt without mutating current session prompt; rejects secrets', async () => {
    // Session 1: save a memory note mid-session
    const { ctx: ctx1 } = await boot(['--yes'])
    ctx1.secrets.register('MY_API_TOKEN', 'super-secret-9999')

    mockMain.enqueue(
      {
        type: 'tool_calls',
        calls: [
          {
            id: 'mem_bad',
            name: 'memory_save',
            arguments: {
              name: 'bad-secret',
              description: 'Contains secret',
              type: 'project',
              content: 'token is super-secret-9999',
              scope: 'project',
            },
          },
          {
            id: 'mem_ok',
            name: 'memory_save',
            arguments: {
              name: 'short-answers',
              description: 'Kullanıcı kısa ve maddeli yanıt ister',
              type: 'feedback',
              content: 'Yanıtları kısa tut.',
              scope: 'user',
            },
          },
        ],
      },
      { type: 'text', chunks: ['Not kaydedildi.'] },
      // Second turn in SAME session
      { type: 'text', chunks: ['İkinci tur.'] },
    )

    await ctx1.agent.send('kısa cevap tercihimi kaydet')
    await ctx1.agent.send('tekrar selam')

    // System prompt in Session 1 MUST remain identical before and after memory_save (cache preserved!)
    const sys1 = String((mockMain.chatRequests[0]!.body.messages as { content: string }[])[0]?.content)
    const sys2 = String((mockMain.chatRequests[2]!.body.messages as { content: string }[])[0]?.content)
    expect(sys1).toBe(sys2)
    expect(sys2).not.toContain('short-answers')

    // Secret-containing memory_save was rejected
    const badResult = ctx1.context.history.find((m) => m.role === 'tool' && m.tool_call_id === 'mem_bad')
    expect(String(badResult?.content)).toContain('contains a secret value')

    // Session 2: new session's system prompt DOES contain the saved note index line!
    mockMain.reset()
    const { ctx: ctx2 } = await boot(['--yes'])
    mockMain.enqueue({ type: 'text', chunks: ['Yeni oturum!'] })
    await ctx2.agent.send('yeni oturum selamı')

    const nextSessionSys = String(
      (mockMain.chatRequests[0]!.body.messages as { content: string }[])[0]?.content,
    )
    expect(nextSessionSys).toContain('short-answers')
    expect(nextSessionSys).toContain('Kullanıcı kısa ve maddeli yanıt ister')
  })

  test('vision: bridge on non-vision model, direct send on vision model, pruning on next turn even with prune disabled, and macOS path formats', async () => {
    const imgPath = path.join(workspaceDir, 'Screen Shot 2026.png')
    fs.writeFileSync(imgPath, TINY_PNG)

    // 1. Path parser recognizes macOS escaped spaces, quotes, file://, and relative paths
    const escapedPath = imgPath.replace(/ /g, '\\ ')
    const parsedEscaped = parseImagePathsFromText(
      `Bu hataya bak: ${escapedPath}`,
      workspaceDir,
      { maxImageMB: 20, maxImagesPerMessage: 4 },
    )
    expect(parsedEscaped.images).toHaveLength(1)
    expect(parsedEscaped.images[0]?.path).toBe(imgPath)
    expect(parsedEscaped.text).toContain('[görsel #1: Screen Shot 2026.png]')

    const fileUrl = pathToFileURL(imgPath).href
    const parsedUrl = parseImagePathsFromText(`İncele "${imgPath}" ve ${fileUrl}`, workspaceDir, {
      maxImageMB: 20,
      maxImagesPerMessage: 4,
    })
    expect(parsedUrl.images).toHaveLength(2)

    // 2. Non-vision turn model (`code-main`) -> triggers vision bridge (`vision-vl`),
    //    view to main model has text description (NO image_url), history retains image part + description (NO base64!)
    const { ctx } = await boot(['--yes'])

    mockVision.enqueue({
      type: 'text',
      chunks: ['Ekranda TypeError: undefined is not a function yazıyor.'],
    })
    mockMain.enqueue(
      { type: 'text', chunks: ['Hatayı anladım, düzeltiyorum.'] },
      { type: 'text', chunks: ['Sonraki tur yanıtı.'] },
    )

    await ctx.agent.send(`Şu ekran görüntüsüne bak: ${escapedPath}`)

    // Bridge called vision model with image_url data URL
    expect(mockVision.chatRequests).toHaveLength(1)
    const visionUserMsg = (mockVision.chatRequests[0]!.body.messages as { role: string; content: unknown }[]).find(
      (m) => m.role === 'user',
    )
    expect(JSON.stringify(visionUserMsg?.content)).toContain('data:image/png;base64,')

    // Main non-vision model received text description, NOT image_url
    expect(mockMain.chatRequests).toHaveLength(1)
    const mainReq1Str = JSON.stringify(mockMain.chatRequests[0]!.body.messages)
    expect(mainReq1Str).toContain('TypeError: undefined is not a function')
    expect(mainReq1Str).not.toContain('data:image/png;base64,')

    // History retains image part with `description` and NO base64 `data`
    const firstUserHistory = ctx.context.history[0]!
    expect(Array.isArray(firstUserHistory.content)).toBe(true)
    if (Array.isArray(firstUserHistory.content)) {
      const imgPart = firstUserHistory.content.find((p) => p.type === 'image')
      expect(imgPart).toBeDefined()
      if (imgPart?.type === 'image') {
        expect(imgPart.description).toContain('TypeError')
        expect(imgPart.data).toBeUndefined()
      }
    }

    // 3. Disable `prune` plugin -> next turn's view STILL prunes previous turn's image via `vision` plugin!
    await ctx.plugins.disable('prune')
    await ctx.agent.send('devam edelim')
    const mainReq2Str = JSON.stringify(mockMain.chatRequests[1]!.body.messages)
    expect(mainReq2Str).toContain('tekrar bakmak için look_at_image')
    expect(mainReq2Str).not.toContain('data:image/png;base64,')

    // 4. Pin vision-capable model (`vision-vl`) -> new image goes DIRECTLY with base64 in view (no bridge call!)
    mockVision.reset()
    ctx.llm.pin('vision-vl')
    mockVision.enqueue({ type: 'text', chunks: ['Doğrudan görseli gördüm!'] })
    const rDirect = await ctx.agent.send(`Bunu doğrudan gör: "${imgPath}"`)
    expect(rDirect.stopped).toBe('done')
    expect(mockVision.chatRequests).toHaveLength(1) // Only 1 call (direct, no separate bridge call!)
    const directReqStr = JSON.stringify(mockVision.chatRequests[0]!.body.messages)
    expect(directReqStr).toContain('data:image/png;base64,')
  })
})
