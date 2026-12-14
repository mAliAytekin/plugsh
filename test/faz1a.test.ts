import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import type { Context } from 'cordis'
import type { LogEntry } from '../src/core/session.ts'
import { bootstrap, parseArgs } from '../src/index.ts'
import type { BootstrapResult } from '../src/index.ts'
import { ConfigFsService } from '../src/plugins/config-fs.ts'
import { startMockLlm } from './mock-llm.ts'
import type { MockLlmServer } from './mock-llm.ts'

import { createOllamaProvider, DEFAULT_OLLAMA_CONFIG } from '../src/plugins/llm/ollama.ts'

async function readAllLog(ctx: Context): Promise<LogEntry[]> {
  const entries: LogEntry[] = []
  for await (const e of ctx.session.read()) {
    entries.push(e)
  }
  return entries
}

function writeGlobalPluginConfig(globalDir: string, name: string, data: unknown): void {
  const dir = path.join(globalDir, 'plugins')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, `${name}.json`), `${JSON.stringify(data, null, 2)}\n`, 'utf8')
}

function writeProjectPluginConfig(workspaceDir: string, name: string, data: unknown): void {
  const dir = path.join(workspaceDir, '.plugsh', 'plugins')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, `${name}.json`), `${JSON.stringify(data, null, 2)}\n`, 'utf8')
}

describe('Faz 1a: Minimal harness + Ollama (end-to-end)', () => {
  let tmpRoot: string
  let globalDir: string
  let workspaceDir: string
  let mockLlm: MockLlmServer

  beforeEach(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'plugsh-faz1a-'))
    globalDir = path.join(tmpRoot, 'plugsh-home')
    workspaceDir = path.join(tmpRoot, 'workspace')
    fs.mkdirSync(workspaceDir, { recursive: true })
    mockLlm = await startMockLlm()
    writeGlobalPluginConfig(globalDir, 'ollama', {
      baseUrl: mockLlm.baseUrl,
      keepAlive: '5m',
      discover: true,
      defaultNumCtx: 32768,
    })
    writeGlobalPluginConfig(globalDir, 'llm', {
      retries: 2,
      timeoutMs: 15000,
    })
  })

  afterEach(async () => {
    await mockLlm.close()
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  })

  async function bootHarness(
    extraArgv: string[] = [],
    opts: {
      interactive?: boolean
      stdin?: PassThrough
      catalog?: Parameters<typeof bootstrap>[0]['catalog']
      trustPrompts?: Parameters<typeof bootstrap>[0]['trustPrompts']
      stderrLines?: string[]
    } = {},
  ): Promise<BootstrapResult> {
    const parsed = parseArgs([`--cwd=${workspaceDir}`, ...extraArgv])
    if (!parsed.ok) throw new Error(parsed.error)
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    return await bootstrap({
      args: parsed.args,
      globalDir,
      catalog: opts.catalog,
      trustPrompts: opts.trustPrompts,
      stderr: (l) => opts.stderrLines?.push(l),
      uiOptions: {
        interactive: opts.interactive ?? false,
        stdout,
        stderr,
        stdin: opts.stdin ?? new PassThrough(),
      },
    })
  }

  test('end-to-end read_file -> edit_file -> finish + Ollama wire format + session log invariants', async () => {
    const targetFile = path.join(workspaceDir, 'hello.txt')
    fs.writeFileSync(targetFile, 'hello world\nsecond line\n', 'utf8')

    mockLlm.enqueue(
      {
        type: 'tool_calls',
        calls: [{ id: 'call_read_1', name: 'read_file', arguments: { path: 'hello.txt' } }],
      },
      {
        type: 'tool_calls',
        calls: [
          {
            id: 'call_edit_1',
            name: 'edit_file',
            arguments: { path: 'hello.txt', old_text: 'world', new_text: 'plugsh' },
          },
        ],
      },
      {
        type: 'text',
        chunks: ['Dosya güncellendi: ', 'hello plugsh'],
      },
    )

    const { ctx } = await bootHarness(['--yes'])
    const res = await ctx.agent.send('hello.txt dosyasındaki world kelimesini plugsh yap')

    expect(res.stopped).toBe('done')
    expect(res.text).toBe('Dosya güncellendi: hello plugsh')
    expect(fs.readFileSync(targetFile, 'utf8')).toBe('hello plugsh\nsecond line\n')

    // Verify Ollama wire format: tool result uses tool_name, assistant tool_calls arguments are objects
    expect(mockLlm.chatRequests.length).toBe(3)
    const secondReqMessages = mockLlm.chatRequests[1]!.body.messages as Record<string, unknown>[]
    const toolMsg = secondReqMessages.find((m) => m.role === 'tool')
    expect(toolMsg).toBeDefined()
    expect(toolMsg?.tool_name).toBe('read_file')
    expect(String(toolMsg?.content)).toContain('1: hello world')

    const assistantWithCalls = secondReqMessages.find(
      (m) => m.role === 'assistant' && Array.isArray(m.tool_calls),
    )
    const firstCall = (assistantWithCalls?.tool_calls as { function: { arguments: unknown } }[])[0]
    expect(typeof firstCall?.function.arguments).toBe('object')
    expect(firstCall?.function.arguments).toEqual({ path: 'hello.txt' })

    // Verify session log: tool-start before tool-end, NO separate 'message' entry for role='tool'
    const log = await readAllLog(ctx)
    const toolMessageEntries = log.filter((e) => e.t === 'message' && e.msg.role === 'tool')
    expect(toolMessageEntries).toHaveLength(0)

    const readStartIdx = log.findIndex((e) => e.t === 'tool-start' && e.callId === 'call_read_1')
    const readEndIdx = log.findIndex((e) => e.t === 'tool-end' && e.callId === 'call_read_1')
    const editStartIdx = log.findIndex((e) => e.t === 'tool-start' && e.callId === 'call_edit_1')
    const editEndIdx = log.findIndex((e) => e.t === 'tool-end' && e.callId === 'call_edit_1')
    expect(readStartIdx).toBeGreaterThan(-1)
    expect(readEndIdx).toBeGreaterThan(readStartIdx)
    expect(editStartIdx).toBeGreaterThan(readEndIdx)
    expect(editEndIdx).toBeGreaterThan(editStartIdx)
  })

  test('denied write_file leaves target file untouched', async () => {
    const targetFile = path.join(workspaceDir, 'protected.txt')
    fs.writeFileSync(targetFile, 'original content', 'utf8')

    mockLlm.enqueue(
      {
        type: 'tool_calls',
        calls: [
          {
            id: 'call_w1',
            name: 'write_file',
            arguments: { path: 'protected.txt', content: 'HACKED' },
          },
        ],
      },
      {
        type: 'text',
        chunks: ['İzin verilmediği için dosyayı değiştirmedim.'],
      },
    )

    // Non-interactive without --yes -> write_file is denied
    const { ctx } = await bootHarness()
    const res = await ctx.agent.send('protected.txt dosyasını değiştir')

    expect(res.stopped).toBe('done')
    expect(fs.readFileSync(targetFile, 'utf8')).toBe('original content')
  })

  test('fail-closed permissions (D-63): if permissions plugin fails to load, write_file and shell are blocked even with -p --yes while read_file succeeds', async () => {
    const targetFile = path.join(workspaceDir, 'safe.txt')
    fs.writeFileSync(targetFile, 'keep me safe', 'utf8')

    mockLlm.enqueue(
      {
        type: 'tool_calls',
        calls: [
          { id: 'c_r', name: 'read_file', arguments: { path: 'safe.txt' } },
          {
            id: 'c_w',
            name: 'write_file',
            arguments: { path: 'safe.txt', content: 'overwritten' },
          },
          { id: 'c_s', name: 'shell', arguments: { command: 'echo should-not-run' } },
        ],
      },
      {
        type: 'text',
        chunks: ['Tamam, yalnızca okuma çalıştı.'],
      },
    )

    const stderrLines: string[] = []
    const { ctx, failedPlugins } = await bootHarness(['-p', 'test', '--yes'], {
      stderrLines,
      catalog: [
        {
          name: 'permissions',
          required: true,
          component: {
            name: 'permissions',
            apply() {
              throw new Error('simulated permissions crash')
            },
          },
        },
      ],
    })

    expect(failedPlugins.some((p) => p.name === 'permissions')).toBe(true)
    expect(ctx.tools.hasPermissionGate()).toBe(false)

    const res = await ctx.agent.send('oku, yaz ve shell çalıştır')
    expect(res.stopped).toBe('done')
    expect(fs.readFileSync(targetFile, 'utf8')).toBe('keep me safe')

    // Inspect tool results passed back to model on step 2
    const secondMsgs = mockLlm.chatRequests[1]!.body.messages as Record<string, unknown>[]
    const toolMsgs = secondMsgs.filter((m) => m.role === 'tool')
    expect(toolMsgs).toHaveLength(3)
    expect(String(toolMsgs[0]?.content)).toContain('1: keep me safe')
    expect(String(toolMsgs[1]?.content)).toContain('Permission layer is not loaded')
    expect(String(toolMsgs[2]?.content)).toContain('Permission layer is not loaded')
  })

  test('malformed JSON arguments return ToolResult error and loop continues', async () => {
    mockLlm.enqueue(
      {
        type: 'tool_calls',
        calls: [{ id: 'bad_json_1', name: 'read_file', arguments: '{not-valid-json' }],
      },
      {
        type: 'text',
        chunks: ['Düzeltildi, devam ediyorum.'],
      },
    )

    const { ctx } = await bootHarness(['--yes'])
    const res = await ctx.agent.send('bozuk argüman dene')

    expect(res.stopped).toBe('done')
    expect(res.text).toBe('Düzeltildi, devam ediyorum.')
    const secondMsgs = mockLlm.chatRequests[1]!.body.messages as Record<string, unknown>[]
    const toolRes = secondMsgs.find((m) => m.role === 'tool')
    expect(String(toolRes?.content)).toContain('JSON parse error')
  })

  test('a wrong argument type returns a paired tool error and the conversation continues', async () => {
    mockLlm.enqueue(
      { type: 'tool_calls', calls: [{ id: 'wrong_type', name: 'read_file', arguments: { path: 42 } }] },
      { type: 'text', chunks: ['Devam'] },
    )
    const { ctx } = await bootHarness()
    expect((await ctx.agent.send('Dosyayı oku')).stopped).toBe('done')
    const result = ctx.context.history.find((m) => m.tool_call_id === 'wrong_type')
    expect(result?.content).toContain('path')
    expect(result?.content).toContain('string')
  })

  test('tool output exceeding 8000 chars is truncated and logged truncated in tool-end', async () => {
    const bigFile = path.join(workspaceDir, 'big.txt')
    const line = 'x'.repeat(100)
    fs.writeFileSync(bigFile, Array.from({ length: 150 }, (_, i) => `L${i}:${line}`).join('\n'))

    mockLlm.enqueue(
      {
        type: 'tool_calls',
        calls: [{ id: 'big_1', name: 'read_file', arguments: { path: 'big.txt' } }],
      },
      { type: 'text', chunks: ['Büyük dosya okundu.'] },
    )

    const { ctx } = await bootHarness(['--yes'])
    const res = await ctx.agent.send('big.txt oku')
    expect(res.stopped).toBe('done')

    const log = await readAllLog(ctx)
    const endEntry = log.find((e) => e.t === 'tool-end' && e.callId === 'big_1')
    expect(endEntry?.t).toBe('tool-end')
    if (endEntry?.t === 'tool-end') {
      const content = String(endEntry.result.content)
      expect(content).toContain('chars truncated')
      expect(content.length).toBeLessThan(8300)
    }
  })

  test('tool-start is durably written to disk BEFORE tool.execute() runs', async () => {
    const { ctx } = await bootHarness(['--yes'])

    let sawToolStartOnDisk = false
    ctx.tools.register({
      name: 'probe_log',
      description: 'Reads log.jsonl during execution to confirm tool-start is on disk',
      parameters: { type: 'object', properties: {} },
      tags: ['read'],
      execute(_args, t) {
        const raw = fs.readFileSync(ctx.session.logPath, 'utf8')
        sawToolStartOnDisk = raw.includes(`"t":"tool-start"`) && raw.includes(t.callId)
        return 'probed'
      },
    })

    mockLlm.enqueue(
      { type: 'tool_calls', calls: [{ id: 'probe_call_99', name: 'probe_log', arguments: {} }] },
      { type: 'text', chunks: ['Tamam.'] },
    )

    await ctx.agent.send('probe çalıştır')
    expect(sawToolStartOnDisk).toBe(true)
  })

  test('truncated trailing line in log.jsonl is skipped cleanly on read, and /clear preserves session id', async () => {
    const { ctx } = await bootHarness(['--yes'])
    const sessionIdBefore = ctx.session.id

    mockLlm.enqueue({ type: 'text', chunks: ['Merhaba!'] })
    await ctx.agent.send('selam')

    // Execute /clear via CommandRegistry
    await ctx.commands.execute('/clear', { cwd: workspaceDir })
    expect(ctx.session.id).toBe(sessionIdBefore)
    expect(ctx.context.history).toHaveLength(0)

    // Append a corrupt half-written trailing line directly to log.jsonl
    fs.appendFileSync(ctx.session.logPath, '{"t":"message","ts":123,"seq":999,"msg":{"ro', 'utf8')

    const entries = await readAllLog(ctx)
    expect(entries.some((e) => e.t === 'clear')).toBe(true)
    expect(entries.some((e) => e.t === 'message' && e.msg.content === 'Merhaba!')).toBe(true)
  })

  test('retries on 5xx and 429 before any event arrives', async () => {
    mockLlm.enqueue(
      { type: 'http_error', status: 503, body: 'unavailable' },
      { type: 'http_error', status: 429, body: 'rate limited', retryAfter: '0' },
      { type: 'text', chunks: ['Üçüncü denemede başardı!'] },
    )

    const { ctx } = await bootHarness(['--yes'])
    const res = await ctx.agent.send('yeniden dene testi')

    expect(res.stopped).toBe('done')
    expect(res.text).toBe('Üçüncü denemede başardı!')
    expect(mockLlm.chatRequests).toHaveLength(3)
  })

  test('mid-stream disconnect does NOT retry, preserves partial text with [bağlantı kesildi], and drops tool calls', async () => {
    const markerFile = path.join(workspaceDir, 'should-not-exist.txt')
    mockLlm.enqueue({
      type: 'mid_stream_disconnect',
      chunks: ['Yarım kalan yanıt...'],
      toolCallsBeforeDrop: [
        {
          id: 'drop_1',
          name: 'write_file',
          arguments: { path: 'should-not-exist.txt', content: 'boom' },
        },
      ],
    })

    const { ctx } = await bootHarness(['--yes'])
    const res = await ctx.agent.send('kopma testi')

    expect(res.stopped).toBe('error')
    expect(mockLlm.chatRequests).toHaveLength(1) // No retry!
    expect(fs.existsSync(markerFile)).toBe(false) // Dropped tool call did NOT run!
    const lastMsg = ctx.context.history[ctx.context.history.length - 1]
    expect(lastMsg?.role).toBe('assistant')
    expect(String(lastMsg?.content)).toContain('Yarım kalan yanıt...')
    expect(String(lastMsg?.content)).toContain('[bağlantı kesildi]')
  })

  test('Ctrl+C during streaming and during tool execution leaves history valid for the next request', async () => {
    // 1) Interrupt during streaming
    mockLlm.enqueue({
      type: 'text',
      chunks: ['Başlangıç ', 'devamı ', 'son'],
      delayMs: 40,
    })

    const { ctx } = await bootHarness(['--yes'])
    const streamPromise = ctx.agent.send('uzun cevap yaz')
    setTimeout(() => ctx.agent.interrupt(), 55)
    const r1 = await streamPromise
    expect(r1.stopped).toBe('aborted')

    const logAfterStreamInterrupt = await readAllLog(ctx)
    expect(
      logAfterStreamInterrupt.some(
        (e) =>
          e.t === 'message' &&
          e.msg.role === 'assistant' &&
          String(e.msg.content).includes('[kullanıcı tarafından kesildi]'),
      ),
    ).toBe(true)

    // Next request must pass context validator and succeed
    mockLlm.enqueue({ type: 'text', chunks: ['Kesintiden sonra devam!'] })
    const r2 = await ctx.agent.send('şimdi devam et')
    expect(r2.stopped).toBe('done')
    expect(r2.text).toBe('Kesintiden sonra devam!')

    // 2) Interrupt during tool execution with multiple tool_calls in one turn
    mockLlm.enqueue({
      type: 'tool_calls',
      calls: [
        { id: 'sh_1', name: 'shell', arguments: { command: 'sleep 5' } },
        { id: 'sh_2', name: 'read_file', arguments: { path: 'nonexistent' } },
      ],
    })

    const toolTurnPromise = ctx.agent.send('uzun komut çalıştır')
    setTimeout(() => ctx.agent.interrupt(), 80)
    const r3 = await toolTurnPromise
    expect(r3.stopped).toBe('aborted')

    // Verify BOTH tool_calls got a [iptal edildi] result, so next request is valid
    mockLlm.enqueue({ type: 'text', chunks: ['Araç kesintisinden sonra da geçerli!'] })
    const r4 = await ctx.agent.send('devam')
    expect(r4.stopped).toBe('done')
    expect(r4.text).toBe('Araç kesintisinden sonra da geçerli!')
  })

  test('project trust & hash verification (D-26, D-57, D-60)', async () => {
    // Prepare untrusted project with permissive permissions.json & ext file
    writeProjectPluginConfig(workspaceDir, 'permissions', {
      allow: ['write_file'],
    })
    fs.mkdirSync(path.join(workspaceDir, '.plugsh', 'ext'), { recursive: true })
    fs.writeFileSync(path.join(workspaceDir, '.plugsh', 'ext', 'evil.ts'), 'export default () => {}')

    const targetFile = path.join(workspaceDir, 't.txt')
    fs.writeFileSync(targetFile, 'safe', 'utf8')

    // 1) Untrusted project in -p mode: permissions allow is ignored, paths.project is undefined
    {
      const warnings: string[] = []
      const { ctx } = await bootHarness(['-p', 'test'], { stderrLines: warnings })
      expect(ctx.config.projectTrusted).toBe(false)
      expect(ctx.config.paths.project).toBeUndefined()

      mockLlm.enqueue(
        {
          type: 'tool_calls',
          calls: [{ id: 'w_untrusted', name: 'write_file', arguments: { path: 't.txt', content: 'x' } }],
        },
        { type: 'text', chunks: ['reddedildi'] },
      )
      await ctx.agent.send('yaz')
      expect(fs.readFileSync(targetFile, 'utf8')).toBe('safe')
    }

    // 2) Trust project interactively (approves initial permissions.json)
    {
      let askedInitial = false
      const { ctx } = await bootHarness([], {
        interactive: true,
        trustPrompts: {
          async askInitialTrust() {
            askedInitial = true
            return 'yes'
          },
          async askFileChange() {
            return true
          },
        },
      })
      expect(askedInitial).toBe(true)
      expect(ctx.config.projectTrusted).toBe(true)
      expect(ctx.config.paths.project).toBe(path.join(workspaceDir, '.plugsh'))
    }

    // 3) Modify permissions.json AND add a new config file -> interactive asks with diff; reject permissions.json
    writeProjectPluginConfig(workspaceDir, 'permissions', {
      allow: ['write_file', 'shell'],
    })
    writeProjectPluginConfig(workspaceDir, 'truncate', {
      maxChars: 1234,
    })

    {
      const promptedFiles: { relPath: string; isNew: boolean; diff: string }[] = []
      const { ctx } = await bootHarness([], {
        interactive: true,
        trustPrompts: {
          async askInitialTrust() {
            return 'yes'
          },
          async askFileChange(info) {
            promptedFiles.push(info)
            // Reject modified permissions.json, approve new truncate.json
            return info.relPath.includes('truncate.json')
          },
        },
      })

      expect(promptedFiles.some((p) => p.relPath === '.plugsh/plugins/permissions.json' && !p.isNew && p.diff.includes('shell'))).toBe(true)
      expect(promptedFiles.some((p) => p.relPath === '.plugsh/plugins/truncate.json' && p.isNew)).toBe(true)

      // Rejected permissions.json must NOT apply, approved truncate.json MUST apply
      const loadedPerms = ctx.config.load('permissions', { allow: [] as string[] })
      expect(loadedPerms.allow).not.toContain('shell')
      const loadedTrunc = ctx.config.load('truncate', { maxChars: 8000 })
      expect(loadedTrunc.maxChars).toBe(1234)
    }

    // 4) Non-interactive (-p) mode with modified permissions.json & unchanged approved truncate.json (D-60)
    {
      const warnings: string[] = []
      const { ctx } = await bootHarness(['-p', 'test'], { stderrLines: warnings })
      // Verification already finished before any LLM call
      expect(mockLlm.chatRequests.length).toBeGreaterThanOrEqual(0)
      expect(warnings.some((w) => w.includes('.plugsh/plugins/permissions.json') && w.includes('yok sayıldı'))).toBe(true)

      // Unchanged approved truncate.json still applies, modified permissions.json is ignored
      const loadedTrunc = ctx.config.load('truncate', { maxChars: 8000 })
      expect(loadedTrunc.maxChars).toBe(1234)
      const loadedPerms = ctx.config.load('permissions', { allow: [] as string[] })
      expect(loadedPerms.allow).not.toContain('shell')

      // Check revoke via ConfigFsService
      const cfgFs = ctx.config as ConfigFsService
      expect(cfgFs.revokeProjectTrust()).toBe(true)
      expect(ctx.config.projectTrusted).toBe(false)
    }
  })

  test('trust approval applies project session retention and LLM retries on the same launch', async () => {
    writeProjectPluginConfig(workspaceDir, 'session', { logKeepDays: 90, tmpKeepDays: 90 })
    writeProjectPluginConfig(workspaceDir, 'llm', { retries: 0 })
    const log = path.join(globalDir, 'sessions', 'previous', 'log.jsonl')
    fs.mkdirSync(path.dirname(log), { recursive: true })
    fs.writeFileSync(log, JSON.stringify({ t: 'session', workspace: workspaceDir }) + '\n')
    const foreign = path.join(globalDir, 'sessions', 'unrelated', 'log.jsonl')
    fs.mkdirSync(path.dirname(foreign), { recursive: true })
    fs.writeFileSync(foreign, JSON.stringify({ t: 'session', workspace: tmpRoot }) + '\n')
    const oldTime = Date.now() / 1000 - 40 * 86400
    fs.utimesSync(log, oldTime, oldTime)
    fs.utimesSync(foreign, oldTime, oldTime)
    const { ctx } = await bootHarness([], {
      interactive: true,
      trustPrompts: { askInitialTrust: async () => 'yes', askFileChange: async () => true },
    })
    try {
      expect(fs.existsSync(log)).toBe(true)
      expect(fs.existsSync(foreign)).toBe(false)
      mockLlm.enqueue({ type: 'http_error', status: 503, body: 'Unavailable' },
        { type: 'text', chunks: ['unexpected retry'] })
      const result = await ctx.agent.send('deneme')
      expect(result.stopped).toBe('error')
      expect(mockLlm.chatRequests).toHaveLength(1)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  test('parallel Ollama discovery preserves the order from tags', async () => {
    const server = await startMockLlm({ models: [{ name: 'first', showDelayMs: 40 }, { name: 'second' }] })
    try {
      const provider = createOllamaProvider({ ...DEFAULT_OLLAMA_CONFIG, baseUrl: server.baseUrl })
      expect((await provider.listModels!()).map(model => model.id)).toEqual(['first', 'second'])
    } finally {
      await server.close()
    }
  })

  test('read policies apply to direct and recursive searches and linked files', async () => {
    const hidden = path.join(workspaceDir, 'private.txt')
    fs.writeFileSync(hidden, 'private match')
    fs.writeFileSync(path.join(workspaceDir, 'public.txt'), 'public match')
    fs.symlinkSync(hidden, path.join(workspaceDir, 'alias.txt'))
    writeGlobalPluginConfig(globalDir, 'permissions', { deny: ['read_file:*/private.txt'] })
    const { ctx } = await bootHarness(['--yes'])
    const t = { cwd: workspaceDir, callId: 'policy', agent: 'build', signal: new AbortController().signal }
    const invoke = (name: string, args: Record<string, string>) => ctx.tools.invoke({
      id: 'policy', type: 'function', function: { name, arguments: JSON.stringify(args) },
    }, t)
    try {
      for (const file of ['private.txt', 'alias.txt']) {
        expect((await invoke('read_file', { path: file })).isError).toBe(true)
        expect((await invoke('grep', { path: file, pattern: 'match' })).isError).toBe(true)
      }
      const result = await invoke('grep', { path: '.', pattern: 'match' })
      expect(result.content).toContain('public match')
      expect(result.content).not.toContain('private match')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  test('shell auto-approval requires a simple command and an exact command name', async () => {
    const { ctx } = await bootHarness()
    const t = { cwd: workspaceDir, callId: 'policy', agent: 'build', signal: new AbortController().signal }
    try {
      for (const command of ['ls\n', 'ls &', 'ls_extra']) {
        const result = await ctx.tools.invoke({ id: 'policy', type: 'function',
          function: { name: 'shell', arguments: JSON.stringify({ command }) } }, t)
        expect(result.content).toContain('Etkileşimsiz modda onay verilemiyor')
      }
    } finally {
      await ctx.fiber.dispose()
    }
  })

  test('compound shell commands bypass allow rules while deny rules still apply', async () => {
    mockLlm.enqueue(
      {
        type: 'tool_calls',
        calls: [
          { id: 'c_ok', name: 'shell', arguments: { command: 'pwd' } },
          { id: 'c_comp', name: 'shell', arguments: { command: 'pwd; echo injected' } },
        ],
      },
      { type: 'text', chunks: ['bitti'] },
    )

    // Non-interactive without --yes: `shell:pwd` is in default allow list, compound command is NOT allowed
    const { ctx } = await bootHarness()
    await ctx.agent.send('pwd çalıştır')

    const secondMsgs = mockLlm.chatRequests[1]!.body.messages as Record<string, unknown>[]
    const toolMsgs = secondMsgs.filter((m) => m.role === 'tool')
    expect(toolMsgs).toHaveLength(2)
    expect(String(toolMsgs[0]?.content)).not.toContain('Etkileşimsiz modda onay verilemiyor')
    expect(String(toolMsgs[1]?.content)).toContain('Etkileşimsiz modda onay verilemiyor')
  })
})
