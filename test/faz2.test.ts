import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import type { Context } from 'cordis'
import type { LogEntry } from '../src/core/session.ts'
import { bootstrap, parseArgs } from '../src/index.ts'
import type { BootstrapResult } from '../src/index.ts'
import { estimateMessageTokens, validateMessages } from '../src/plugins/context-manager.ts'
import { startMockLlm } from './mock-llm.ts'
import type { MockLlmServer } from './mock-llm.ts'

function writeGlobalPluginConfig(globalDir: string, name: string, data: unknown): void {
  const dir = path.join(globalDir, 'plugins')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, `${name}.json`), `${JSON.stringify(data, null, 2)}\n`, 'utf8')
}

async function buildOverhead(ctx: Context): Promise<number> {
  const specs = ctx.tools.list().filter(t => t.name !== 'task').map(({ name, description, parameters }) =>
    ({ name, description, parameters }))
  return estimateMessageTokens([], await ctx.context.buildStaticSystemPrompt('build'), specs)
}

async function readAllLog(ctx: Context): Promise<LogEntry[]> {
  const out: LogEntry[] = []
  for await (const e of ctx.session.read()) {
    out.push(e)
  }
  return out
}

describe('Faz 2: Context engineering, tmp, secret-masker, compaction & --resume', () => {
  let tmpRoot: string
  let globalDir: string
  let workspaceDir: string
  let mockBifrost: MockLlmServer
  const savedBfKey = process.env.BIFROST_API_KEY

  beforeEach(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'plugsh-faz2-'))
    globalDir = path.join(tmpRoot, 'plugsh-home')
    workspaceDir = path.join(tmpRoot, 'workspace')
    fs.mkdirSync(workspaceDir, { recursive: true })

    mockBifrost = await startMockLlm({
      protocol: 'openai',
      models: [{ name: 'openai/gpt-4o', capabilities: ['tools'], contextLength: 64000 }],
    })

    process.env.BIFROST_API_KEY = 'bf-super-secret-value-42'

    writeGlobalPluginConfig(globalDir, 'harness', {
      defaultProfile: 'default',
      defaultMode: 'build',
      profiles: {
        default: {
          plugins: [
            'bifrost',
            'router',
            'context-manager',
            'env-info',
            'instructions',
            'secret-masker',
            'truncate',
            'prune',
            'state-injector',
            'compact-summary',
            'permissions',
            'tools-base',
            'agent-loop',
            'repl',
          ],
        },
      },
      ext: { enabled: true },
      discoveryTimeoutMs: 3000,
    })

    writeGlobalPluginConfig(globalDir, 'bifrost', {
      baseUrl: `${mockBifrost.baseUrl}/v1`,
      apiKeyEnv: 'BIFROST_API_KEY',
      headers: {},
      discover: false,
      stream: true,
    })

    writeGlobalPluginConfig(globalDir, 'router', {
      models: [
        {
          id: 'bf-main',
          provider: 'bifrost',
          model: 'openai/gpt-4o',
          context: 64000,
          caps: ['tools'],
          tags: ['fast', 'cheap'],
        },
      ],
      stickToPrevious: true,
      fallback: true,
      outputReserve: 4000,
    })

    writeGlobalPluginConfig(globalDir, 'llm', { retries: 0, timeoutMs: 15000 })
    writeGlobalPluginConfig(globalDir, 'compact-summary', { keepRecentTurns: 2 })
    writeGlobalPluginConfig(globalDir, 'prune', { keepRecentTurns: 2, minChars: 200 })
  })

  afterEach(async () => {
    if (savedBfKey === undefined) {
      delete process.env.BIFROST_API_KEY
    } else {
      process.env.BIFROST_API_KEY = savedBfKey
    }
    await mockBifrost.close()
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

  test('state-injector stays only on initiating user message, stays constant across steps, and system prompt stays identical (caching)', async () => {
    const { ctx } = await boot(['--yes'])

    let tick = 0
    ctx.context.registerPromptSection({
      id: 'live-clock',
      kind: 'dynamic',
      order: 10,
      provide: () => `tick=${++tick}`,
    })

    fs.writeFileSync(path.join(workspaceDir, 'a.txt'), 'alpha\n', 'utf8')

    // Turn 1: 2 steps (tool call -> final text)
    mockBifrost.enqueue(
      {
        type: 'tool_calls',
        calls: [{ id: 't1_c1', name: 'read_file', arguments: { path: 'a.txt' } }],
      },
      { type: 'text', chunks: ['Tur 1 bitti.'] },
      // Turn 2: single step
      { type: 'text', chunks: ['Tur 2 bitti.'] },
    )

    await ctx.agent.send('tur 1 mesajı')
    await ctx.agent.send('tur 2 mesajı')

    expect(mockBifrost.chatRequests).toHaveLength(3)
    const req1Msgs = mockBifrost.chatRequests[0]!.body.messages as Record<string, unknown>[]
    const req2Msgs = mockBifrost.chatRequests[1]!.body.messages as Record<string, unknown>[]
    const req3Msgs = mockBifrost.chatRequests[2]!.body.messages as Record<string, unknown>[]

    // System prompt is IDENTICAL across all 3 requests (prompt caching!) and has NO dynamic state
    expect(req1Msgs[0]?.content).toBe(req2Msgs[0]?.content)
    expect(req2Msgs[0]?.content).toBe(req3Msgs[0]?.content)
    expect(String(req1Msgs[0]?.content)).not.toContain('<state>')

    // Step 1 and Step 2 of Turn 1 carry the EXACT same tick=1 on Turn 1's user message, never on tool message
    const req1User = req1Msgs.find((m) => m.role === 'user')
    const req2User = req2Msgs.find((m) => m.role === 'user')
    const req2Tool = req2Msgs.find((m) => m.role === 'tool')
    expect(String(req1User?.content)).toContain('<state>\ntick=1\n</state>')
    expect(String(req2User?.content)).toContain('<state>\ntick=1\n</state>')
    expect(String(req2Tool?.content)).not.toContain('<state>')

    // Turn 2 puts tick=2 ONLY on Turn 2's user message, NOT on Turn 1's user message
    const req3Users = req3Msgs.filter((m) => m.role === 'user')
    expect(req3Users).toHaveLength(2)
    expect(String(req3Users[0]?.content)).not.toContain('<state>')
    expect(String(req3Users[1]?.content)).toContain('<state>\ntick=2\n</state>')

    // Persistent history NEVER contains <state>
    expect(ctx.context.history.some((m) => String(m.content).includes('<state>'))).toBe(false)
  })

  test('prune shrinks old tool outputs in view only; disabling prune restores them while state-injector keeps working', async () => {
    const { ctx } = await boot(['--yes'])
    ctx.context.registerPromptSection({
      id: 'dyn',
      kind: 'dynamic',
      provide: () => 'branch=main',
    })

    const longContent = Array.from({ length: 20 }, (_, i) => `line-${i}-${'a'.repeat(20)}`).join('\n')
    fs.writeFileSync(path.join(workspaceDir, 'doc.txt'), longContent, 'utf8')

    // Turn 1: reads doc.txt (> 200 chars), then Turn 2, Turn 3 -> Turn 1 is older than keepRecentTurns=2
    mockBifrost.enqueue(
      { type: 'tool_calls', calls: [{ id: 'p1', name: 'read_file', arguments: { path: 'doc.txt' } }] },
      { type: 'text', chunks: ['ok1'] },
      { type: 'text', chunks: ['ok2'] },
      { type: 'text', chunks: ['ok3'] },
      { type: 'text', chunks: ['ok4'] },
    )

    await ctx.agent.send('tur 1')
    await ctx.agent.send('tur 2')
    await ctx.agent.send('tur 3')

    // In Turn 3 request view, Turn 1's tool result must be pruned
    const reqTurn3 = mockBifrost.chatRequests[3]!.body.messages as Record<string, unknown>[]
    const prunedTool = reqTurn3.find((m) => m.role === 'tool')
    expect(String(prunedTool?.content)).toContain('[old output pruned: read_file')

    // Disable prune plugin -> Turn 4 request view shows FULL original output while state-injector still works!
    await ctx.plugins.disable('prune')
    await ctx.agent.send('tur 4')

    const reqTurn4 = mockBifrost.chatRequests[4]!.body.messages as Record<string, unknown>[]
    const restoredTool = reqTurn4.find((m) => m.role === 'tool')
    expect(String(restoredTool?.content)).toContain('1: line-0-')
    expect(String(restoredTool?.content)).not.toContain('[old output pruned:')

    const lastUser = [...reqTurn4].reverse().find((m) => m.role === 'user')
    expect(String(lastUser?.content)).toContain('<state>\nbranch=main\n</state>')
  })

  test('validator reports the exact offending prepare step name', async () => {
    const { ctx } = await boot(['--yes'])

    ctx.context.use('prepare', {
      id: 'corrupt-step',
      order: 60,
      run(messages) {
        // Inject an orphan tool message without a matching tool_call
        return [...messages, { role: 'tool', tool_call_id: 'orphan', content: 'oops' }]
      },
    })

    await expect(
      ctx.context.buildRequest('build', [{ role: 'user', content: 'hi' }]),
    ).rejects.toThrow('corrupt-step')
  })

  test('truncate writes full output to ctx.tmp, secret-masker masks API keys everywhere, and tmp writes auto-approve without --yes', async () => {
    const { ctx } = await boot() // Note: NO --yes, non-interactive!

    // 1. write_file into session tmp succeeds WITHOUT --yes; write_file into project workspace is DENIED!
    const tmpTarget = path.join(ctx.tmp.root, 'scratch.txt')
    const workspaceTarget = path.join(workspaceDir, 'blocked.txt')

    mockBifrost.enqueue(
      {
        type: 'tool_calls',
        calls: [
          { id: 'tmp_w', name: 'write_file', arguments: { path: tmpTarget, content: 'ok tmp' } },
          {
            id: 'ws_w',
            name: 'write_file',
            arguments: { path: workspaceTarget, content: 'blocked' },
          },
        ],
      },
      { type: 'text', chunks: ['yazma testi bitti'] },
    )

    await ctx.agent.send('tmp ve workspace yaz')
    expect(fs.existsSync(tmpTarget)).toBe(true)
    expect(fs.readFileSync(tmpTarget, 'utf8')).toBe('ok tmp')
    expect(fs.existsSync(workspaceTarget)).toBe(false)

    // 2. Large multi-line file containing Bifrost API key -> secret-masker masks BEFORE truncate writes to tmp!
    const secretBig = path.join(workspaceDir, 'secret-big.txt')
    const middleLines = Array.from({ length: 120 }, (_, i) => `L${i}:${'z'.repeat(80)}`).join('\n')
    const payload = `KEY=bf-super-secret-value-42\n${middleLines}\nTAIL=bf-super-secret-value-42`
    fs.writeFileSync(secretBig, payload, 'utf8')

    mockBifrost.enqueue(
      {
        type: 'tool_calls',
        calls: [{ id: 'sec_read', name: 'read_file', arguments: { path: 'secret-big.txt' } }],
      },
      { type: 'text', chunks: ['okundu'] },
    )

    await ctx.agent.send('secret-big oku')

    const toolMsg = ctx.context.history.find(
      (m) => m.role === 'tool' && m.tool_call_id === 'sec_read',
    )
    const toolContent = String(toolMsg?.content ?? '')
    expect(toolContent).not.toContain('bf-super-secret-value-42')
    expect(toolContent).toContain('[gizli: BIFROST_API_KEY]')

    const pathMatch = toolContent.match(/full output: ([^\]]+)\]/)
    expect(pathMatch).not.toBeNull()
    const savedFile = pathMatch![1]!
    expect(fs.existsSync(savedFile)).toBe(true)
    const savedFull = fs.readFileSync(savedFile, 'utf8')
    expect(savedFull.length).toBeGreaterThan(9000)
    expect(savedFull).not.toContain('bf-super-secret-value-42')
    expect(savedFull).toContain('[gizli: BIFROST_API_KEY]')

    // Session log must also never contain the raw secret
    const rawLog = fs.readFileSync(ctx.session.logPath, 'utf8')
    expect(rawLog).not.toContain('bf-super-secret-value-42')
  })

  test('startup cleans up tmp/ older than tmpKeepDays and sessions older than logKeepDays', async () => {
    const sessionsRoot = path.join(globalDir, 'sessions')
    const veryOldDir = path.join(sessionsRoot, 'proj-20250101-oldlog')
    const midOldDir = path.join(sessionsRoot, 'proj-20261125-oldtmp')
    const freshDir = path.join(sessionsRoot, 'proj-20261211-fresh')

    for (const d of [veryOldDir, midOldDir, freshDir]) {
      fs.mkdirSync(path.join(d, 'tmp'), { recursive: true })
      fs.writeFileSync(path.join(d, 'log.jsonl'), '{"t":"session","ts":1,"seq":1,"v":1,"workspace":"/w","profile":"default","mode":"build"}\n')
      fs.writeFileSync(path.join(d, 'tmp', 'x.txt'), 'data')
    }

    const nowSec = Date.now() / 1000
    const oldLogTime = nowSec - 40 * 86400 // > 30 days
    const oldTmpTime = nowSec - 10 * 86400 // > 7 days, < 30 days
    fs.utimesSync(path.join(veryOldDir, 'log.jsonl'), oldLogTime, oldLogTime)
    fs.utimesSync(path.join(midOldDir, 'log.jsonl'), oldTmpTime, oldTmpTime)

    await boot(['--yes'])

    expect(fs.existsSync(veryOldDir)).toBe(false)
    expect(fs.existsSync(midOldDir)).toBe(true)
    expect(fs.existsSync(path.join(midOldDir, 'tmp'))).toBe(false)
    expect(fs.existsSync(path.join(freshDir, 'tmp'))).toBe(true)
  })

  test('compaction preserves tool_call validity, /compact undo restores original messages, and --resume honors undo', async () => {
    fs.writeFileSync(path.join(workspaceDir, 'f.txt'), 'content\n', 'utf8')
    const { ctx } = await boot(['--yes'])
    const sessionId = ctx.session.id

    // Turn 1 (with tool call), Turn 2, Turn 3 -> keepRecentTurns=2 leaves Turn 1 to compact
    mockBifrost.enqueue(
      { type: 'tool_calls', calls: [{ id: 'tc_1', name: 'read_file', arguments: { path: 'f.txt' } }] },
      { type: 'text', chunks: ['Tur 1 yanıtı'] },
      { type: 'text', chunks: ['Tur 2 yanıtı'] },
      { type: 'text', chunks: ['Tur 3 yanıtı'] },
      // Compaction summary LLM response
      { type: 'text', chunks: ['## Hedef\nf.txt incelendi.'] },
    )

    await ctx.agent.send('tur 1: f.txt oku')
    await ctx.agent.send('tur 2')
    await ctx.agent.send('tur 3')

    const originalHistorySnapshot = JSON.parse(JSON.stringify(ctx.context.history))
    const logLinesBeforeCompact = fs
      .readFileSync(ctx.session.logPath, 'utf8')
      .trim()
      .split('\n')

    const didCompact = await ctx.context.compact({ force: true })
    expect(didCompact).toBe(true)
    expect(validateMessages(ctx.context.history)).toBeNull()
    expect(String(ctx.context.history[0]?.content)).toContain('[Summary of the earlier conversation]')
    expect(String(ctx.context.history[0]?.content)).toContain('f.txt incelendi.')

    // Undo compaction -> restores exact original messages and appends compact-undo without mutating prior lines
    const didUndo = await ctx.context.undoCompact()
    expect(didUndo).toBe(true)
    expect(ctx.context.history).toEqual(originalHistorySnapshot)

    const logLinesAfterUndo = fs.readFileSync(ctx.session.logPath, 'utf8').trim().split('\n')
    expect(logLinesAfterUndo.slice(0, logLinesBeforeCompact.length)).toEqual(logLinesBeforeCompact)
    const entries = await readAllLog(ctx)
    expect(entries.some((e) => e.t === 'compact')).toBe(true)
    expect(entries.some((e) => e.t === 'compact-undo')).toBe(true)

    // Resuming the session must NOT apply the undone compaction
    const resumed = await boot(['--yes', '--resume', sessionId])
    expect(resumed.ctx.context.history).toEqual(originalHistorySnapshot)
  })

  test('second compaction treats prior summary as harness message, avoiding empty re-summarization and turn over-counting (D-85)', async () => {
    const { ctx } = await boot(['--yes'])
    const sessionId = ctx.session.id

    // keepRecentTurns default is 2: after 3 turns, Turn 1 compacts into a summary
    mockBifrost.enqueue(
      { type: 'text', chunks: ['Yanıt 1'] },
      { type: 'text', chunks: ['Yanıt 2'] },
      { type: 'text', chunks: ['Yanıt 3'] },
      { type: 'text', chunks: ['## Hedef\nTur 1 özeti.'] },
    )
    await ctx.agent.send('tur 1')
    await ctx.agent.send('tur 2')
    await ctx.agent.send('tur 3')

    const firstCompact = await ctx.context.compact({ force: true })
    expect(firstCompact).toBe(true)
    expect(ctx.context.history[0]?.origin).toBe('harness')
    expect(String(ctx.context.history[0]?.content)).toContain('Tur 1 özeti.')

    // Immediately compacting again with only [Summary, Turn 2, Turn 3] must be a no-op (not re-summarize Summary alone)
    const noopCompact = await ctx.context.compact({ force: true })
    expect(noopCompact).toBe(false)

    // Resuming must report 2 real user turns (excluding the harness summary) and preserve origin: 'harness'
    const resumedAfterFirst = await boot(['--yes', '--resume', sessionId])
    expect(resumedAfterFirst.resumeReport?.turns).toBe(2)
    expect(resumedAfterFirst.ctx.context.history[0]?.origin).toBe('harness')

    // Adding Turn 4 allows a second compaction that folds [Summary, Turn 2] and keeps [Turn 3, Turn 4]
    mockBifrost.enqueue(
      { type: 'text', chunks: ['Yanıt 4'] },
      { type: 'text', chunks: ['## Hedef\nTur 1 ve 2 birleşik özeti.'] },
    )
    await resumedAfterFirst.ctx.agent.send('tur 4')
    const secondCompact = await resumedAfterFirst.ctx.context.compact({ force: true })
    expect(secondCompact).toBe(true)
    expect(resumedAfterFirst.ctx.context.history[0]?.origin).toBe('harness')
    expect(String(resumedAfterFirst.ctx.context.history[0]?.content)).toContain('Tur 1 ve 2 birleşik özeti.')
    expect(resumedAfterFirst.ctx.context.history.map((m) => String(m.content))).toEqual([
      '[Summary of the earlier conversation]\n## Hedef\nTur 1 ve 2 birleşik özeti.',
      'tur 3',
      'Yanıt 3',
      'tur 4',
      'Yanıt 4',
    ])

    const resumedAfterSecond = await boot(['--yes', '--resume', sessionId])
    expect(resumedAfterSecond.resumeReport?.turns).toBe(2)
    expect(resumedAfterSecond.ctx.context.history[0]?.origin).toBe('harness')
  })

  test('--resume: interrupted tool_call, tail repair (.bad), interrupted assistant message, /clear after compaction, and deleted tmp file', async () => {
    // --- Scenario A: interrupted edit_file (tool-start without tool-end) + corrupt trailing line ---
    const { ctx: ctx1 } = await boot(['--yes'])
    const sid1 = ctx1.session.id

    await ctx1.session.append({ t: 'message', msg: { role: 'user', content: 'dosyayı düzenle' } })
    await ctx1.session.append({
      t: 'message',
      msg: {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'killed_edit_1',
            type: 'function',
            function: { name: 'edit_file', arguments: '{"path":"x.ts"}' },
          },
        ],
      },
    })
    await ctx1.session.append(
      { t: 'tool-start', callId: 'killed_edit_1', tool: 'edit_file', args: '{"path":"x.ts"}' },
      { sync: true },
    )
    // Simulate crash leaving a half-written JSON line at the tail
    fs.appendFileSync(ctx1.session.logPath, '{"t":"tool-end","seq":999,"broken', 'utf8')

    const resumed1 = await boot(['--yes', '--resume', sid1])
    expect(resumed1.resumeReport?.repairedBytes).toBeGreaterThan(0)
    expect(resumed1.resumeReport?.interruptedTools).toHaveLength(1)
    expect(resumed1.resumeReport?.interruptedTools[0]?.tool).toBe('edit_file')

    // Verify .bad backup file created and new writes append cleanly with continuing seq
    const sessionDir1 = path.dirname(ctx1.session.logPath)
    expect(fs.readdirSync(sessionDir1).some((f) => f.startsWith('log.tail-') && f.endsWith('.bad'))).toBe(true)

    const syntheticTool = resumed1.ctx.context.history.find(
      (m) => m.role === 'tool' && m.tool_call_id === 'killed_edit_1',
    )
    expect(String(syntheticTool?.content)).toContain('result is unknown')

    // First LLM request after --resume must succeed!
    mockBifrost.enqueue({ type: 'text', chunks: ['Kesintiden sonra kontrol ettim.'] })
    const afterResume = await resumed1.ctx.agent.send('durumu kontrol et')
    expect(afterResume.stopped).toBe('done')

    // --- Scenario B: message A -> compaction -> /clear -> message B -> --resume (D-59) ---
    const { ctx: ctx2 } = await boot(['--yes'])
    const sid2 = ctx2.session.id
    mockBifrost.enqueue(
      { type: 'text', chunks: ['A1'] },
      { type: 'text', chunks: ['A2'] },
      { type: 'text', chunks: ['A3'] },
      { type: 'text', chunks: ['## Hedef\nA özeti'] },
      { type: 'text', chunks: ['B yanıtı'] },
    )
    await ctx2.agent.send('mesaj A1')
    await ctx2.agent.send('mesaj A2')
    await ctx2.agent.send('mesaj A3')
    await ctx2.context.compact({ force: true })
    ctx2.context.clear()
    await ctx2.agent.send('mesaj B')

    const resumed2 = await boot(['--yes', '--resume', sid2])
    expect(resumed2.ctx.context.history.map((m) => m.content)).toEqual(['mesaj B', 'B yanıtı'])

    // --- Scenario C: deleted tmp file noted on --resume + interrupted assistant reply preserved ---
    const { ctx: ctx3 } = await boot(['--yes'])
    const sid3 = ctx3.session.id
    const bigF = path.join(workspaceDir, 'big3.txt')
    fs.writeFileSync(
      bigF,
      Array.from({ length: 120 }, (_, i) => `row-${i}-${'q'.repeat(80)}`).join('\n'),
      'utf8',
    )
    mockBifrost.enqueue(
      { type: 'tool_calls', calls: [{ id: 'tr_3', name: 'read_file', arguments: { path: 'big3.txt' } }] },
      { type: 'text', chunks: ['yarım\n[kullanıcı tarafından kesildi]'] },
    )
    await ctx3.agent.send('big3 oku')
    // Delete the session tmp folder before resuming
    fs.rmSync(ctx3.tmp.root, { recursive: true, force: true })

    const resumed3 = await boot(['--yes', '--resume', sid3])
    const trMsg = resumed3.ctx.context.history.find((m) => m.role === 'tool' && m.tool_call_id === 'tr_3')
    expect(String(trMsg?.content)).toContain('file no longer exists')
    const lastAst = resumed3.ctx.context.history[resumed3.ctx.context.history.length - 1]
    expect(String(lastAst?.content)).toContain('[kullanıcı tarafından kesildi]')
    expect(validateMessages(resumed3.ctx.context.history)).toBeNull()
  })

  test('overflow compaction triggers on model window threshold, reason: context, and provider context_length error', async () => {
    // Include the build prompt and tool definitions in the window.
    writeGlobalPluginConfig(globalDir, 'router', {
      models: [
        {
          id: 'tiny-model',
          provider: 'bifrost',
          model: 'openai/gpt-4o',
          context: 4000,
          maxOutput: 100,
          caps: ['tools'],
          tags: ['fast', 'cheap'],
        },
      ],
      stickToPrevious: true,
      fallback: true,
      outputReserve: 100,
    })
    writeGlobalPluginConfig(globalDir, 'compact-summary', { keepRecentTurns: 1 })

    const { ctx } = await boot(['--yes'])

    // Exceed the 3900-token input allowance on turn three.
    const halfHistoryChars = (3950 - await buildOverhead(ctx)) * 2
    mockBifrost.enqueue(
      { type: 'text', chunks: ['a'.repeat(halfHistoryChars)] },
      { type: 'text', chunks: ['b'.repeat(halfHistoryChars)] },
      // Turn 3 hits reason: 'context' -> compaction summary call -> then Turn 3 chat response
      { type: 'text', chunks: ['## Hedef\nKısa özet.'] },
      { type: 'text', chunks: ['Compaction sonrası cevap!'] },
      // Turn 4: server returns HTTP 400 context_length_exceeded -> compact -> retry succeeds!
      {
        type: 'http_error',
        status: 400,
        body: JSON.stringify({ error: { message: 'maximum context length exceeded' } }),
      },
      { type: 'text', chunks: ['## Hedef\nİkinci kısa özet.'] },
      { type: 'text', chunks: ['context_length sonrası kurtarıldı!'] },
    )

    await ctx.agent.send('tur 1')
    await ctx.agent.send('tur 2')
    const r3 = await ctx.agent.send('tur 3')
    expect(r3.stopped).toBe('done')
    expect(r3.text).toBe('Compaction sonrası cevap!')
    expect(String(ctx.context.history[0]?.content)).toContain('[Summary of the earlier conversation]')

    const r4 = await ctx.agent.send('tur 4')
    expect(r4.stopped).toBe('done')
    expect(r4.text).toBe('context_length sonrası kurtarıldı!')
  })

  test('oversized transcript is summarized in pieces before the next user turn', async () => {
    writeGlobalPluginConfig(globalDir, 'router', {
      models: [{ id: 'limited', provider: 'bifrost', model: 'test', context: 2500,
        maxOutput: 200, caps: ['tools'] }],
    })
    writeGlobalPluginConfig(globalDir, 'compact-summary', { keepRecentTurns: 1 })
    const { ctx } = await boot(['--yes'])
    try {
      ctx.context.append({ role: 'user', content: 'old' })
      ctx.context.append({ role: 'assistant', content: 'A'.repeat(5200) + 'B'.repeat(5200) })
      ctx.context.append({ role: 'user', content: 'recent' })
      mockBifrost.enqueue(...['first summary', 'second summary', 'combined summary', 'continued'].map(text =>
        ({ type: 'text' as const, chunks: [text] })))
      expect(await ctx.context.compact({ force: true })).toBe(true)
      expect(ctx.context.history[0]?.content).toContain('combined summary')
      expect((await ctx.agent.send('continue')).text).toBe('continued')
      const calls = mockBifrost.chatRequests.slice(0, 3).map(request => JSON.stringify(request.body.messages))
      expect(calls[0]).toContain('AAAA')
      expect(calls[1]).toContain('BBBB')
      expect(calls[2]).toContain('first summary')
      expect(calls[2]).toContain('second summary')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  test('overflow threshold scales with the selected model window (two models with different windows)', async () => {
    writeGlobalPluginConfig(globalDir, 'router', {
      models: [
        {
          id: 'small-win',
          provider: 'bifrost',
          model: 'openai/gpt-4o',
          context: 4000,
          maxOutput: 100,
          caps: ['tools'],
          tags: ['fast', 'cheap'],
        },
        {
          id: 'huge-win',
          provider: 'bifrost',
          model: 'openai/gpt-4o',
          context: 100000,
          maxOutput: 4000,
          caps: ['tools'],
          tags: ['strong'],
        },
      ],
      stickToPrevious: false,
      fallback: true,
      outputReserve: 100,
    })
    writeGlobalPluginConfig(globalDir, 'compact-summary', { keepRecentTurns: 1 })

    const { ctx } = await boot(['--yes'])

    // Exercise 3200 input tokens, above the small threshold but within its window.
    const halfHistoryChars = (3200 - await buildOverhead(ctx)) * 2
    ctx.llm.pin('huge-win')
    mockBifrost.enqueue(
      { type: 'text', chunks: ['x'.repeat(halfHistoryChars)] },
      { type: 'text', chunks: ['y'.repeat(halfHistoryChars)] },
      { type: 'text', chunks: ['huge-win compaction yapmadı'] },
    )
    await ctx.agent.send('m1')
    await ctx.agent.send('m2')
    await ctx.agent.send('m3')
    expect(ctx.context.history.some((m) => String(m.content).includes('[Summary of the earlier conversation]'))).toBe(false)

    // Switch pin to small-win (threshold 3000 tokens) -> next turn MUST compact!
    ctx.llm.pin('small-win')
    mockBifrost.enqueue(
      { type: 'text', chunks: ['## Hedef\nKüçük pencere özeti'] },
      { type: 'text', chunks: ['small-win compaction yaptı'] },
    )
    const r4 = await ctx.agent.send('m4')
    expect(r4.stopped).toBe('done')
    expect(String(ctx.context.history[0]?.content)).toContain('[Summary of the earlier conversation]')
  })
})
