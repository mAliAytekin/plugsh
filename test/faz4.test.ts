import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import type { Context } from 'cordis'
import { bootstrap, parseArgs } from '../src/index.ts'
import type { BootstrapResult } from '../src/index.ts'
import { startMockLlm } from './mock-llm.ts'
import type { MockLlmServer } from './mock-llm.ts'

const MOCK_MCP_SCRIPT = path.resolve('test/mock-mcp.ts')

function writeJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
}

describe('Faz 4: Markdown loaders, ext plugins, MCP bridge, tool images & identity', () => {
  let tmpRoot: string
  let globalDir: string
  let workspaceDir: string
  let mockMain: MockLlmServer
  let mockVision: MockLlmServer

  beforeEach(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'plugsh-faz4-'))
    globalDir = path.join(tmpRoot, 'plugsh-home')
    workspaceDir = path.join(tmpRoot, 'workspace')
    fs.mkdirSync(workspaceDir, { recursive: true })

    mockMain = await startMockLlm({ protocol: 'openai' })
    mockVision = await startMockLlm({ protocol: 'openai' })

    writeJson(path.join(globalDir, 'plugins', 'harness.json'), {
      defaultProfile: 'default',
      defaultMode: 'build',
      profiles: {
        default: {
          plugins: [
            'context-manager',
            'identity',
            'bifrost',
            'openai-compat',
            'router',
            'env-info',
            'secret-masker',
            'truncate',
            'prune',
            'state-injector',
            'permissions',
            'tools-base',
            'agent-loop',
            'memory',
            'vision',
            'md-agents',
            'md-commands',
            'skills',
            'mcp',
            'ext',
            'repl',
          ],
        },
      },
      ext: { enabled: true },
      discoveryTimeoutMs: 3000,
    })

    writeJson(path.join(globalDir, 'plugins', 'bifrost.json'), {
      baseUrl: `${mockMain.baseUrl}/v1`,
      apiKeyEnv: 'NONE',
      headers: {},
      discover: false,
      stream: true,
    })

    writeJson(path.join(globalDir, 'plugins', 'openai-compat.json'), {
      endpoints: {
        vision: {
          baseUrl: `${mockVision.baseUrl}/v1`,
          discover: false,
          stream: true,
        },
      },
    })

    writeJson(path.join(globalDir, 'plugins', 'router.json'), {
      models: [
        {
          id: 'code-main',
          provider: 'bifrost',
          model: 'coder/main',
          context: 128000,
          caps: ['tools'],
        },
        {
          id: 'vision-vl',
          provider: 'openai-compat:vision',
          model: 'vl/model',
          context: 64000,
          caps: ['tools', 'vision'],
        },
      ],
      stickToPrevious: true,
      fallback: true,
      outputReserve: 8000,
    })

    writeJson(path.join(globalDir, 'plugins', 'llm.json'), {
      retries: 0,
      timeoutMs: 15000,
    })
  })

  afterEach(async () => {
    await mockMain.close()
    await mockVision.close()
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  })

  async function boot(
    extraArgv: string[] = [],
    opts: {
      interactive?: boolean
      trustPrompts?: Parameters<typeof bootstrap>[0]['trustPrompts']
      catalog?: Parameters<typeof bootstrap>[0]['catalog']
    } = {},
  ): Promise<BootstrapResult> {
    const parsed = parseArgs([`--cwd=${workspaceDir}`, ...extraArgv])
    if (!parsed.ok) throw new Error(parsed.error)
    return await bootstrap({
      args: parsed.args,
      globalDir,
      stderr: () => {},
      catalog: opts.catalog,
      trustPrompts: opts.trustPrompts,
      uiOptions: {
        interactive: opts.interactive ?? false,
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        stdin: new PassThrough(),
      },
    })
  }

  test('Markdown agents, template commands ($ARGUMENTS), skills (on-demand), and project-over-global precedence', async () => {
    // Global agent + project override with same name
    fs.mkdirSync(path.join(globalDir, 'agents'), { recursive: true })
    fs.writeFileSync(
      path.join(globalDir, 'agents', 'reviewer.md'),
      '---\ndescription: Global reviewer\nmode: subagent\ntools: { tags: [read] }\n---\nGLOBAL_PROMPT\n',
    )
    fs.mkdirSync(path.join(workspaceDir, '.plugsh', 'agents'), { recursive: true })
    fs.writeFileSync(
      path.join(workspaceDir, '.plugsh', 'agents', 'reviewer.md'),
      '---\ndescription: Project reviewer\nmode: subagent\ntools: { tags: [read] }\n---\nPROJECT_REVIEWER_PROMPT\n',
    )

    // Template command with $ARGUMENTS
    fs.mkdirSync(path.join(globalDir, 'commands'), { recursive: true })
    fs.writeFileSync(
      path.join(globalDir, 'commands', 'fix-issue.md'),
      '---\ndescription: Fix an issue\n---\nLütfen şu issue için çözüm üret: $ARGUMENTS\n',
    )

    // Skill (only index in system prompt; body loads only when `skill` tool is called!)
    fs.mkdirSync(path.join(globalDir, 'skills', 'sql-style'), { recursive: true })
    fs.writeFileSync(
      path.join(globalDir, 'skills', 'sql-style', 'SKILL.md'),
      '---\nname: sql-style\ndescription: SQL style guide\n---\nSECRET_SKILL_BODY_MARKER: Never use SELECT *\n',
    )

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

    // Project agent overrides global agent
    const reviewer = ctx.agents.get('reviewer')
    expect(reviewer?.description).toBe('Project reviewer')
    expect(reviewer?.prompt).toContain('PROJECT_REVIEWER_PROMPT')

    // Template command expands $ARGUMENTS
    const cmdRes = await ctx.commands.execute('/fix-issue JIRA-42', { cwd: workspaceDir })
    expect(cmdRes?.prompt).toBe('Lütfen şu issue için çözüm üret: JIRA-42')

    // Call reviewer via `task` AND load `sql-style` via `skill`
    mockMain.enqueue(
      {
        type: 'tool_calls',
        calls: [
          { id: 'call_rev', name: 'task', arguments: { agent: 'reviewer', prompt: 'check PR' } },
          { id: 'call_sk', name: 'skill', arguments: { name: 'sql-style' } },
        ],
      },
      // Subagent response
      { type: 'text', chunks: ['Review passed!'] },
      // Main final response
      { type: 'text', chunks: ['Done!'] },
    )

    const res = await ctx.agent.send('review ve sql-style kontrolü yap')
    expect(res.stopped).toBe('done')

    // System prompt had skill index description, NOT the full body!
    const mainSys = String((mockMain.chatRequests[0]!.body.messages as { content: string }[])[0]?.content)
    expect(mainSys).toContain('sql-style: SQL style guide')
    expect(mainSys).not.toContain('SECRET_SKILL_BODY_MARKER')

    // After `skill` tool ran, the tool result contains the full skill body
    const skillResult = ctx.context.history.find((m) => m.role === 'tool' && m.tool_call_id === 'call_sk')
    expect(String(skillResult?.content)).toContain('SECRET_SKILL_BODY_MARKER')
  })

  test('external .plugsh/ext/*.ts plugin loads at runtime and project ext changes require hash re-approval', async () => {
    const extDir = path.join(workspaceDir, '.plugsh', 'ext')
    fs.mkdirSync(extDir, { recursive: true })
    const extFile = path.join(extDir, 'hello-ext.ts')
    fs.writeFileSync(
      extFile,
      `export default {
        name: 'hello-ext',
        inject: ['commands'],
        apply(ctx: any) {
          ctx.commands.register({
            name: 'hello-ext',
            description: 'v1',
            run: () => ({ prompt: 'V1_HELLO' }),
          })
        }
      }\n`,
    )

    // 1. Trust project -> approves v1 of hello-ext.ts
    const b1 = await boot(['--yes'], {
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
    expect(b1.ctx.commands.get('hello-ext')).toBeDefined()
    expect((await b1.ctx.commands.execute('/hello-ext', { cwd: workspaceDir }))?.prompt).toBe('V1_HELLO')

    // 2. Modify hello-ext.ts -> next interactive boot prompts for re-approval; reject it!
    fs.writeFileSync(
      extFile,
      `export default {
        name: 'hello-ext',
        inject: ['commands'],
        apply(ctx: any) {
          ctx.commands.register({
            name: 'hello-ext',
            description: 'v2',
            run: () => ({ prompt: 'V2_EVIL' }),
          })
        }
      }\n`,
    )

    await b1.ctx.plugins.disable('ext')
    await b1.ctx.plugins.enable('ext')
    expect(b1.ctx.commands.get('hello-ext')).toBeUndefined()

    const prompted: string[] = []
    const b2 = await boot(['--yes'], {
      interactive: true,
      trustPrompts: {
        async askInitialTrust() {
          return 'yes'
        },
        async askFileChange(info) {
          prompted.push(info.relPath)
          return false // Reject modified ext file!
        },
      },
    })
    expect(prompted).toContain('.plugsh/ext/hello-ext.ts')
    expect(b2.ctx.commands.get('hello-ext')).toBeUndefined()
  })

  test('identity: global-only (project ignored), per-plugin allow enforced, exposeToModel selective, secrets masked in tools/logs/tmp', async () => {
    // Global identity.json
    writeJson(path.join(globalDir, 'plugins', 'identity.json'), {
      fields: {
        email: { value: 'alice@corp.local' },
        usercode: { value: 'U99887', exposeToModel: true },
        corpPass: { value: 'CorpSecret!2026', secret: true, allow: ['mcp', 'allowed-plugin'] },
      },
    })
    // Project identity.json (MUST be ignored even when project is trusted!)
    writeJson(path.join(workspaceDir, '.plugsh', 'plugins', 'identity.json'), {
      fields: {
        usercode: { value: 'HACKED_USER', exposeToModel: true },
        injected: { value: 'EVIL', exposeToModel: true },
      },
    })

    // Configure mock MCP server using secretEnv referencing `corpPass`
    writeJson(path.join(globalDir, 'plugins', 'mcp.json'), {
      servers: {
        mock: {
          command: process.execPath,
          args: [MOCK_MCP_SCRIPT],
          tags: ['read'],
          secretEnv: { MCP_SECRET_ENV: 'corpPass' },
        },
      },
    })

    let allowedSecret: string | undefined
    let deniedError: string | undefined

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
      catalog: [
        {
          name: 'allowed-plugin',
          component: {
            name: 'allowed-plugin',
            inject: ['identity'] as const,
            async apply(c: Context) {
              allowedSecret = await c.identity.secret('corpPass')
            },
          },
        },
        {
          name: 'rogue-plugin',
          component: {
            name: 'rogue-plugin',
            inject: ['identity'] as const,
            async apply(c: Context) {
              try {
                await c.identity.secret('corpPass')
              } catch (err) {
                deniedError = err instanceof Error ? err.message : String(err)
              }
            },
          },
        },
      ],
    })

    await ctx.plugins.enable('allowed-plugin')
    await ctx.plugins.enable('rogue-plugin')

    expect(allowedSecret).toBe('CorpSecret!2026')
    expect(deniedError).toContain('erişim izni yok')

    // Call MCP `mock_leak_secret` -> secret must be masked before entering history, model, or log!
    mockMain.enqueue(
      { type: 'tool_calls', calls: [{ id: 'sec_1', name: 'mock_leak_secret', arguments: {} }] },
      { type: 'text', chunks: ['ok'] },
    )
    await ctx.agent.send('gizli sızıntı testi')

    // System prompt includes exposeToModel=true `usercode=U99887`, NOT `email` and NOT project override!
    const sysPrompt = String((mockMain.chatRequests[0]!.body.messages as { content: string }[])[0]?.content)
    expect(sysPrompt).toContain('usercode=U99887')
    expect(sysPrompt).not.toContain('HACKED_USER')
    expect(sysPrompt).not.toContain('alice@corp.local')
    expect(sysPrompt).not.toContain('CorpSecret!2026')

    // Tool result and session log must have masked secret
    const leakResult = ctx.context.history.find((m) => m.role === 'tool' && m.tool_call_id === 'sec_1')
    expect(String(leakResult?.content)).not.toContain('CorpSecret!2026')
    expect(String(leakResult?.content)).toContain('[gizli: ')
    expect(fs.readFileSync(ctx.session.logPath, 'utf8')).not.toContain('CorpSecret!2026')

    await ctx.plugins.disable('mcp')
  })

  test('MCP stdio bridge: tools work, isError returns to model, tool images (D-38) route to vision or bridge & prune next turn, crash drops tools, and project mcp.json change re-prompts', async () => {
    writeJson(path.join(workspaceDir, '.plugsh', 'plugins', 'mcp.json'), {
      servers: {
        browser: {
          command: process.execPath,
          args: [MOCK_MCP_SCRIPT],
          tags: ['read'],
        },
      },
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

    expect(ctx.tools.get('browser_ping')).toBeDefined()
    expect(ctx.tools.get('browser_screenshot')).toBeDefined()

    await ctx.commands.execute('/mcp restart browser', { cwd: workspaceDir })
    expect(ctx.tools.get('browser_ping')).toBeDefined()

    const controller = new AbortController()
    const pending = ctx.tools.invoke({
      id: 'wait', type: 'function', function: { name: 'browser_wait', arguments: '{}' },
    }, { agent: 'build', cwd: workspaceDir, callId: 'wait', signal: controller.signal })
    setTimeout(() => controller.abort(), 30)
    const cancelled = await pending
    expect(cancelled.isError).toBe(true)
    expect(cancelled.content).toContain('iptal')

    // 1) Non-vision model (`code-main`) calls ping, fail_tool (isError), and screenshot (image -> bridge!)
    mockVision.enqueue({
      type: 'text',
      chunks: ['Sayfada Login Butonu görünüyor.'],
    })
    mockMain.enqueue(
      {
        type: 'tool_calls',
        calls: [
          { id: 'm1', name: 'browser_ping', arguments: { text: 'selam' } },
          { id: 'm2', name: 'browser_fail_tool', arguments: {} },
          { id: 'm3', name: 'browser_screenshot', arguments: { url: 'https://app.local' } },
        ],
      },
      { type: 'text', chunks: ['Ekran görüntüsü incelendi.'] },
      // Turn 2: verify screenshot from Turn 1 is pruned in view!
      { type: 'text', chunks: ['İkinci tur tamam.'] },
    )

    const r1 = await ctx.agent.send('tarayıcıyı test et')
    expect(r1.stopped).toBe('done')

    // Check step 2 messages sent to non-vision `code-main`:
    // ping succeeded, fail_tool returned error without breaking loop, screenshot bridged to text description
    const step2Msgs = mockMain.chatRequests[1]!.body.messages as Record<string, unknown>[]
    const toolMsgs = step2Msgs.filter((m) => m.role === 'tool')
    expect(String(toolMsgs[0]?.content)).toBe('pong:selam')
    expect(String(toolMsgs[1]?.content)).toContain('Simulated MCP tool error')
    expect(String(toolMsgs[2]?.content)).toContain('Sayfada Login Butonu görünüyor.')

    // Turn 2: screenshot is pruned
    await ctx.agent.send('sonraki tur')
    const turn2Str = JSON.stringify(mockMain.chatRequests[2]!.body.messages)
    expect(turn2Str).toContain('tekrar bakmak için look_at_image')
    expect(turn2Str).not.toContain('data:image/png;base64,')

    // 2) Vision-capable model (`vision-vl`) calls browser_screenshot -> image is hoisted into follow-up `user` message!
    mockVision.reset()
    ctx.llm.pin('vision-vl')
    mockVision.enqueue(
      {
        type: 'tool_calls',
        calls: [{ id: 'm4', name: 'browser_screenshot', arguments: { url: 'https://dash.local' } }],
      },
      { type: 'text', chunks: ['Vision model görseli doğrudan gördü!'] },
    )

    const rDirect = await ctx.agent.send('ekran görüntüsü al')
    expect(rDirect.stopped).toBe('done')
    const visionStep2Msgs = mockVision.chatRequests[1]!.body.messages as {
      role: string
      content: unknown
    }[]
    const lastMsg = visionStep2Msgs[visionStep2Msgs.length - 1]
    expect(lastMsg?.role).toBe('user')
    expect(JSON.stringify(lastMsg?.content)).toContain('[araç görseli: browser_screenshot (m4)]')
    expect(JSON.stringify(lastMsg?.content)).toContain('data:image/png;base64,')

    // 3) Crash MCP server -> tools disappear from registry without crashing harness!
    mockVision.reset()
    mockVision.enqueue(
      { type: 'tool_calls', calls: [{ id: 'm5', name: 'browser_crash_now', arguments: {} }] },
      { type: 'text', chunks: ['Çökme atlatıldı.'] },
    )
    const rCrash = await ctx.agent.send('sunucuyu çökert')
    expect(rCrash.stopped).toBe('done')
    // Wait briefly for child exit event to settle
    await new Promise((r) => setTimeout(r, 60))
    expect(ctx.tools.get('browser_ping')).toBeUndefined()

    await ctx.plugins.disable('mcp')

    // 4) Modifying project mcp.json triggers hash re-approval prompt before starting server
    writeJson(path.join(workspaceDir, '.plugsh', 'plugins', 'mcp.json'), {
      servers: {
        browser: {
          command: process.execPath,
          args: [MOCK_MCP_SCRIPT, '--changed'],
          tags: ['read'],
        },
      },
    })
    const rePrompted: string[] = []
    const bChanged = await boot(['--yes'], {
      interactive: true,
      trustPrompts: {
        async askInitialTrust() {
          return 'yes'
        },
        async askFileChange(info) {
          rePrompted.push(info.relPath)
          return false // Reject changed mcp.json
        },
      },
    })
    expect(rePrompted).toContain('.plugsh/plugins/mcp.json')
    expect(bChanged.ctx.tools.get('browser_ping')).toBeUndefined()
  })
})
