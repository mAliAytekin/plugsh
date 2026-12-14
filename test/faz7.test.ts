import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import type { Context } from 'cordis'
import type { LogEntry } from '../src/core/session.ts'
import type { ChatMessage, ToolCall, TurnState, TurnToolRecord } from '../src/core/types.ts'
import { bootstrap, parseArgs } from '../src/index.ts'
import type { BootstrapResult } from '../src/index.ts'
import { groupToolCalls } from '../src/plugins/agent-loop.ts'
import { checksSinceLastChange, detectTestCommand, looksLikeCheck } from '../src/plugins/agent/checks.ts'
import { argsKeyOf, diffSnapshots, snapshotWorkspace } from '../src/plugins/agent/turn-ledger.ts'
import { identicalCalls } from '../src/plugins/agent/loop-guard.ts'
import { DEFAULT_TASK_STATE_CONFIG, renderTaskState, shouldInjectTaskState } from '../src/plugins/context/task-state.ts'
import { editMismatchHint, notFoundHints } from '../src/plugins/tools-base.ts'
import { startMockLlm } from './mock-llm.ts'
import type { MockLlmServer } from './mock-llm.ts'

async function readAllLog(ctx: Context): Promise<LogEntry[]> {
  const entries: LogEntry[] = []
  for await (const e of ctx.session.read()) entries.push(e)
  return entries
}

function writeGlobalPluginConfig(globalDir: string, name: string, data: unknown): void {
  const dir = path.join(globalDir, 'plugins')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, `${name}.json`), `${JSON.stringify(data, null, 2)}\n`, 'utf8')
}

function toolMessages(ctx: Context): ChatMessage[] {
  return ctx.context.history.filter((m) => m.role === 'tool')
}

function toolContent(ctx: Context, callId: string): string {
  return String(toolMessages(ctx).find((m) => m.tool_call_id === callId)?.content ?? '')
}

function requestMessages(mock: MockLlmServer, index: number): Record<string, unknown>[] {
  return mock.chatRequests[index]!.body.messages as Record<string, unknown>[]
}

function call(id: string, name: string): ToolCall {
  return { id, type: 'function', function: { name, arguments: '{}' } }
}

function fakeTurn(records: Partial<TurnToolRecord>[], extra: Partial<TurnState> = {}): TurnState {
  const full = records.map((r, i): TurnToolRecord => ({
    step: i + 1,
    callId: `c${i}`,
    tool: 'shell',
    tags: ['exec'],
    argsKey: '{}',
    subject: '',
    resultKey: `k${i}`,
    isError: false,
    skipped: false,
    changed: [],
    epochBefore: 0,
    epochAfter: 0,
    excerpt: '',
    truncated: false,
    ...r,
  }))
  const changedFiles = new Map<string, number>()
  for (const r of full) for (const f of r.changed) changedFiles.set(f, r.step)
  return {
    agent: 'build',
    input: 'task',
    isMainSession: true,
    step: full.length + 1,
    maxSteps: 40,
    workspace: '/w',
    toolNames: [],
    records: full,
    changedFiles,
    epoch: 0,
    compactions: 0,
    stuck: 0,
    notes: [],
    signal: new AbortController().signal,
    note() {},
    requestFinalAnswer() {},
    ...extra,
  }
}

describe('Faz 7: agent loop efficiency (unit)', () => {
  let tmp: string

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'plugsh-faz7-unit-'))
  })
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true })
  })

  test('groupToolCalls makes parallel groups of read-only calls and of task calls (D-80)', () => {
    const kinds: Record<string, 'read' | 'task' | undefined> = { read_file: 'read', grep: 'read', task: 'task' }
    const batches = groupToolCalls(
      [call('1', 'read_file'), call('2', 'grep'), call('3', 'edit_file'), call('4', 'task'), call('5', 'task'), call('6', 'read_file')],
      (c) => kinds[c.function.name],
    )
    expect(batches.map((b) => [b.parallel, b.calls.map((c) => c.id).join('')])).toEqual([
      [true, '12'],
      [false, '3'],
      [true, '45'],
      [true, '6'],
    ])
    // Default grouping keeps the D-30 behaviour
    expect(groupToolCalls([call('1', 'read_file'), call('2', 'read_file')]).map((b) => b.calls.length)).toEqual([1, 1])
  })

  test('argument keys ignore key order and the workspace fingerprint sees size and mtime changes', () => {
    expect(argsKeyOf('{"b":1,"a":{"y":2,"x":1}}')).toBe(argsKeyOf('{ "a": {"x":1,"y":2}, "b": 1 }'))
    expect(argsKeyOf('not json')).toBe('not json')

    fs.writeFileSync(path.join(tmp, 'a.py'), 'x = 1\n')
    fs.mkdirSync(path.join(tmp, 'node_modules'))
    fs.writeFileSync(path.join(tmp, 'node_modules', 'dep.js'), '1')
    const before = snapshotWorkspace(tmp)!
    expect(Array.from(before.keys())).toEqual(['a.py'])
    fs.writeFileSync(path.join(tmp, 'a.py'), 'x = 22\n')
    fs.writeFileSync(path.join(tmp, 'b.py'), '')
    fs.writeFileSync(path.join(tmp, 'node_modules', 'dep.js'), '22')
    expect(diffSnapshots(before, snapshotWorkspace(tmp)!)).toEqual(['a.py', 'b.py'])
    expect(snapshotWorkspace(tmp, 1)).toBeUndefined()
  })

  test('not-found hints suggest the path without the repeated directory and same-named files', () => {
    const repo = path.join(tmp, 'repo')
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true })
    fs.writeFileSync(path.join(repo, 'feed.py'), '')
    fs.writeFileSync(path.join(repo, 'src', 'client.py'), '')
    const hints = notFoundHints(path.join(repo, 'repo', 'feed.py'), repo).join('\n')
    expect(hints).toContain(`Workspace root: ${repo}`)
    expect(hints).toContain('Did you mean "feed.py"? That path exists.')
    expect(hints).toContain('Files named feed.py in the workspace: feed.py')
    expect(hints).toContain('Nearest existing directory . contains: src/, feed.py')
    expect(notFoundHints(path.join(repo, 'client.py'), repo).join('\n')).toContain('client.py in the workspace: src/client.py')
  })

  test('edit mismatch hints show whitespace differences and the closest lines with numbers', () => {
    const file = 'def add(a, b):\n    return a - b\n\n\ndef sub(a, b):\n    return a - b\n'
    expect(editMismatchHint(file, 'def add(a, b):\n  return a - b')).toContain(
      'The text exists at lines 1-2 but whitespace or indentation differs',
    )
    const closest = editMismatchHint(file, 'def sub(a, c):')
    expect(closest).toContain('best match at line 5')
    expect(closest).toContain('5: def sub(a, b):')
    expect(editMismatchHint(file, 'zzzz qqqq')).toContain('No similar lines found')
  })

  test('test command detection reads the project manifests (D-78)', () => {
    const dir = (name: string) => {
      const d = path.join(tmp, name)
      fs.mkdirSync(d, { recursive: true })
      return d
    }
    const npm = dir('npm')
    fs.writeFileSync(path.join(npm, 'package.json'), JSON.stringify({ scripts: { test: 'vitest' } }))
    expect(detectTestCommand(npm)).toBe('npm test')
    const bun = dir('bun')
    fs.writeFileSync(path.join(bun, 'package.json'), JSON.stringify({ scripts: { typecheck: 'tsc' } }))
    fs.writeFileSync(path.join(bun, 'bun.lock'), '')
    expect(detectTestCommand(bun)).toBe('bun run typecheck')
    const noTest = dir('notest')
    fs.writeFileSync(path.join(noTest, 'package.json'), JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1' } }))
    expect(detectTestCommand(noTest)).toBeUndefined()
    const py = dir('py')
    fs.mkdirSync(path.join(py, 'tests'))
    fs.writeFileSync(path.join(py, 'tests', 'test_a.py'), 'import unittest\n')
    expect(detectTestCommand(py, 'linux')).toBe('python3 -m unittest discover -s tests')
    fs.writeFileSync(path.join(py, 'tests', 'test_b.py'), 'import pytest\n')
    expect(detectTestCommand(py, 'win32')).toBe('python -m pytest -q')
    const go = dir('go')
    fs.writeFileSync(path.join(go, 'go.mod'), 'module x\n')
    expect(detectTestCommand(go)).toBe('go test ./...')
    expect(detectTestCommand(dir('empty'))).toBeUndefined()
  })

  test('check detection and task-state summary', () => {
    expect(looksLikeCheck('python3 -m pytest -q')).toBe(true)
    expect(looksLikeCheck('cd src && /usr/bin/python3 check.py')).toBe(true)
    expect(looksLikeCheck('cat feed.py')).toBe(false)
    expect(looksLikeCheck('ls -la')).toBe(false)

    const turn = fakeTurn([
      { tool: 'edit_file', tags: ['write'], subject: '/w/app.py', changed: ['app.py'] },
      { tool: 'shell', tags: ['exec'], subject: 'cat app.py' },
      {
        tool: 'read_file', tags: ['read'], subject: '/w/x.py', argsKey: '{"path":"x.py"}', isError: true,
        excerpt: 'File not found: /w/x.py\nWorkspace root: /w',
      },
      {
        tool: 'read_file', tags: ['read'], subject: '/w/x.py', argsKey: '{"path":"x.py"}', isError: true,
        excerpt: 'File not found: /w/x.py\nWorkspace root: /w',
      },
    ])
    expect(checksSinceLastChange(turn).checks).toHaveLength(0)
    const block = renderTaskState(turn, 'npm test')!
    expect(block).toContain('step 5 of 40')
    expect(block).toContain('changed files: app.py')
    expect(block).toContain('checks since the last source change: none yet (test command: npm test)')
    expect(block).toContain('read_file /w/x.py x2: File not found: /w/x.py')

    const failed = fakeTurn([
      { tool: 'edit_file', tags: ['write'], subject: '/w/app.py', changed: ['app.py'] },
      { tool: 'shell', tags: ['exec'], subject: 'npm test', isError: true, excerpt: '[exit code: 1]\nFAIL x\nAssertionError: 1 != 2' },
    ])
    expect(renderTaskState(failed)).toContain('last check, step 2: `npm test` failed (exit 1: AssertionError: 1 != 2)')
    expect(renderTaskState(fakeTurn([]))).toBeUndefined()
  })

  test('shouldInjectTaskState gates injection to preserve KV cache on healthy turns (D-85, D-89)', () => {
    const healthyEarly = fakeTurn([{ tool: 'read_file', tags: ['read'], subject: '/w/a.py' }], {
      step: 2,
      stuck: 0,
      compactions: 0,
    })
    expect(shouldInjectTaskState(healthyEarly, DEFAULT_TASK_STATE_CONFIG)).toBe(false)
    expect(shouldInjectTaskState({ ...healthyEarly, step: 20 }, DEFAULT_TASK_STATE_CONFIG)).toBe(false)
    expect(shouldInjectTaskState(healthyEarly, { mode: 'always', minStep: 0 })).toBe(true)
    expect(shouldInjectTaskState(healthyEarly, { mode: 'off', minStep: 0 })).toBe(false)

    // Trigger conditions in default 'stuck' mode (and optional minStep > 0)
    expect(shouldInjectTaskState({ ...healthyEarly, stuck: 1 }, DEFAULT_TASK_STATE_CONFIG)).toBe(true)
    expect(shouldInjectTaskState({ ...healthyEarly, compactions: 1 }, DEFAULT_TASK_STATE_CONFIG)).toBe(true)
    expect(shouldInjectTaskState({ ...healthyEarly, step: 12 }, { mode: 'stuck', minStep: 12 })).toBe(true)
    expect(shouldInjectTaskState({ ...healthyEarly, stuck: 2, compactions: 1, step: 20 }, { mode: 'off', minStep: 12 })).toBe(false)
  })

  test('identicalCalls still matches repeated exec calls when workspace fingerprinting is disabled (D-85)', () => {
    // When fingerprinting is disabled (>5000 files), every exec bumps epoch (changed = [])
    const turn = fakeTurn([
      { tool: 'shell', tags: ['exec'], argsKey: '{"command":"pytest"}', resultKey: 'fail1', epochBefore: 0, epochAfter: 1, changed: [] },
      { tool: 'shell', tags: ['exec'], argsKey: '{"command":"pytest"}', resultKey: 'fail1', epochBefore: 1, epochAfter: 2, changed: [] },
    ], { epoch: 2 })
    expect(identicalCalls(turn, 'shell', '{"command":"pytest"}').map((r) => r.step)).toEqual([1, 2])

    // A different exec bumping the epoch in between resets matching
    const withOtherExec = fakeTurn([
      { tool: 'shell', tags: ['exec'], argsKey: '{"command":"pytest"}', resultKey: 'fail1', epochBefore: 0, epochAfter: 1, changed: [] },
      { tool: 'shell', tags: ['exec'], argsKey: '{"command":"touch a.py"}', resultKey: 'ok', epochBefore: 1, epochAfter: 2, changed: [] },
      { tool: 'shell', tags: ['exec'], argsKey: '{"command":"pytest"}', resultKey: 'fail1', epochBefore: 2, epochAfter: 3, changed: [] },
    ], { epoch: 3 })
    expect(identicalCalls(withOtherExec, 'shell', '{"command":"pytest"}').map((r) => r.step)).toEqual([3])

    // An actual file change also resets matching
    const withWrite = fakeTurn([
      { tool: 'shell', tags: ['exec'], argsKey: '{"command":"pytest"}', resultKey: 'fail1', epochBefore: 0, epochAfter: 0, changed: [] },
      { tool: 'edit_file', tags: ['write'], argsKey: '{"path":"a.py"}', resultKey: 'ok', epochBefore: 0, epochAfter: 1, changed: ['a.py'] },
      { tool: 'shell', tags: ['exec'], argsKey: '{"command":"pytest"}', resultKey: 'fail1', epochBefore: 1, epochAfter: 1, changed: [] },
    ], { epoch: 1 })
    expect(identicalCalls(withWrite, 'shell', '{"command":"pytest"}').map((r) => r.step)).toEqual([3])
  })
})

describe('Faz 7: agent loop efficiency (end-to-end)', () => {
  let tmpRoot: string
  let globalDir: string
  let workspaceDir: string
  let mockLlm: MockLlmServer

  async function startMock(models?: Parameters<typeof startMockLlm>[0]): Promise<void> {
    mockLlm = await startMockLlm(models)
    writeGlobalPluginConfig(globalDir, 'ollama', {
      baseUrl: mockLlm.baseUrl,
      keepAlive: '5m',
      discover: true,
      defaultNumCtx: 32768,
    })
  }

  beforeEach(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'plugsh-faz7-'))
    globalDir = path.join(tmpRoot, 'plugsh-home')
    workspaceDir = path.join(tmpRoot, 'repo')
    fs.mkdirSync(workspaceDir, { recursive: true })
    writeGlobalPluginConfig(globalDir, 'llm', { retries: 1, timeoutMs: 15000 })
  })

  afterEach(async () => {
    await mockLlm.close()
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  })

  async function boot(extraArgv: string[] = ['--yes']): Promise<BootstrapResult> {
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

  test('a repeated wrong path gets a corrected-path hint, a repeat note, and the third identical call does not run (D-75, D-77)', async () => {
    await startMock()
    fs.writeFileSync(path.join(workspaceDir, 'feed.py'), 'def page():\n    return []\n')
    const wrong = { path: 'repo/feed.py' }
    mockLlm.enqueue(
      { type: 'tool_calls', calls: [{ id: 'r1', name: 'read_file', arguments: wrong }] },
      { type: 'tool_calls', calls: [{ id: 'r2', name: 'read_file', arguments: wrong }] },
      { type: 'tool_calls', calls: [{ id: 'r3', name: 'read_file', arguments: wrong }] },
      { type: 'text', chunks: ['Dosyayı bulamadım.'] },
    )
    const { ctx } = await boot()
    const res = await ctx.agent.send('feed.py dosyasını oku')
    expect(res.stopped).toBe('done')

    const first = toolContent(ctx, 'r1')
    expect(first).toContain(`File not found: ${path.join(ctx.config.paths.workspace, 'repo', 'feed.py')}`)
    expect(first).toContain('Did you mean "feed.py"? That path exists.')
    expect(toolContent(ctx, 'r2')).toContain('[Note: the same call failed the same way at step 1')
    const third = toolContent(ctx, 'r3')
    expect(third).toContain('[Not run: this exact read_file call already ran at steps 1, 2')
    expect(third).toContain('File not found')

    const log = await readAllLog(ctx)
    const starts = log.filter((e) => e.t === 'tool-start').map((e) => (e as { callId: string }).callId)
    expect(starts).toEqual(['r1', 'r2'])
    expect(log.some((e) => e.t === 'tool-end' && e.callId === 'r3')).toBe(true)
    const notes = log.filter((e) => e.t === 'note').map((e) => (e as { kind: string }).kind)
    expect(notes).toEqual(['repeat', 'skip'])

    // The task-state block attaches to the trailing tool message (never a synthetic user message, D-89)
    const req3 = requestMessages(mockLlm, 3)
    const last = req3.at(-1)!
    expect(last.role).toBe('tool')
    expect(req3.filter((m) => m.role === 'user')).toHaveLength(1)
    expect(String(last.content)).toContain('<task-state>')
    expect(String(last.content)).toContain('read_file')
    expect(String(last.content)).toContain('x3')
  })

  test('the same command runs again after a file change; unchanged re-reads point to the earlier result (D-77)', async () => {
    await startMock()
    fs.writeFileSync(path.join(workspaceDir, 'a.txt'), 'alpha\n')
    const cat = { command: 'cat a.txt' }
    mockLlm.enqueue(
      { type: 'tool_calls', calls: [{ id: 's1', name: 'shell', arguments: cat }] },
      { type: 'tool_calls', calls: [{ id: 's2', name: 'shell', arguments: cat }] },
      { type: 'tool_calls', calls: [{ id: 'w1', name: 'write_file', arguments: { path: 'b.txt', content: 'beta\n' } }] },
      { type: 'tool_calls', calls: [{ id: 's3', name: 'shell', arguments: cat }] },
      { type: 'tool_calls', calls: [{ id: 'f1', name: 'read_file', arguments: { path: 'a.txt' } }] },
      { type: 'tool_calls', calls: [{ id: 'f2', name: 'read_file', arguments: { path: 'a.txt' } }] },
      { type: 'text', chunks: ['tamam'] },
    )
    const { ctx } = await boot()
    const res = await ctx.agent.send('a.txt içeriğine bak')
    expect(res.stopped).toBe('done')

    expect(toolContent(ctx, 's1')).toBe('alpha')
    expect(toolContent(ctx, 's2')).toContain('[Note: same call and same result as step 1')
    expect(toolContent(ctx, 'w1')).toContain('Created ')
    expect(toolContent(ctx, 's3')).toBe('alpha')
    expect(toolContent(ctx, 'f1')).toContain('1: alpha')
    expect(toolContent(ctx, 'f2')).toBe(
      '[Same result as the read_file call at step 5; nothing has changed since. Refer to that result instead of reading it again.]',
    )
    const log = await readAllLog(ctx)
    expect(log.filter((e) => e.t === 'tool-start').length).toBe(6)
    const kinds = log.filter((e) => e.t === 'note').map((e) => (e as { kind: string }).kind)
    expect(kinds).toEqual(['repeat', 'read-dedup'])
  })

  test('finishing after a source change without a check gets one harness nudge; a .txt change gets none (D-76, D-78, D-79)', async () => {
    await startMock()
    fs.writeFileSync(path.join(workspaceDir, 'app.py'), 'def add(a, b):\n    return a - b\n')
    mockLlm.enqueue(
      {
        type: 'tool_calls',
        calls: [{ id: 'e1', name: 'edit_file', arguments: { path: 'app.py', old_text: 'a - b', new_text: 'a + b' } }],
      },
      { type: 'text', chunks: ['Düzelttim.'] },
      { type: 'tool_calls', calls: [{ id: 'x1', name: 'shell', arguments: { command: 'test -f app.py' } }] },
      { type: 'text', chunks: ['Kontrol edildi.'] },
    )
    const { ctx } = await boot()
    ctx.context.registerPromptSection({ id: 'probe', kind: 'dynamic', provide: () => 'probe=1' })

    const res = await ctx.agent.send('add fonksiyonunu düzelt')
    expect(res.stopped).toBe('done')
    expect(res.text).toBe('Kontrol edildi.')
    expect(mockLlm.chatRequests.length).toBe(4)

    // Step 2 request: healthy early step omits <task-state> under default mode: 'stuck' (D-85)
    const step2 = requestMessages(mockLlm, 1)
    expect(step2.some((m) => String(m.content ?? '').includes('<task-state>'))).toBe(false)

    // Step 3 request: the nudge follows the assistant answer; <state> stays on the real user message
    const step3 = requestMessages(mockLlm, 2)
    const users = step3.filter((m) => m.role === 'user').map((m) => String(m.content))
    expect(users[0]).toContain('add fonksiyonunu düzelt')
    expect(users[0]).toContain('<state>\nprobe=1\n</state>')
    expect(users.slice(1).join('\n')).toContain('[harness] You changed app.py but have not run anything')
    expect(users.slice(1).join('\n')).not.toContain('<state>')

    const nudge = ctx.context.history.find((m) => m.origin === 'harness')
    expect(String(nudge?.content)).toContain('[harness] You changed app.py')
    expect(ctx.context.history.some((m) => String(m.content).includes('<task-state>'))).toBe(false)

    const log = await readAllLog(ctx)
    const logged = log.find((e) => e.t === 'message' && e.msg.origin === 'harness')
    expect(logged).toBeDefined()
    expect(log.filter((e) => e.t === 'note').map((e) => (e as { kind: string }).kind)).toEqual(['verification-missing'])
    expect(JSON.stringify(log)).not.toContain('<task-state>')

    // A non-source change finishes without a nudge
    mockLlm.enqueue(
      { type: 'tool_calls', calls: [{ id: 'n1', name: 'write_file', arguments: { path: 'notes.txt', content: 'x' } }] },
      { type: 'text', chunks: ['Not yazıldı.'] },
    )
    const res2 = await ctx.agent.send('not yaz')
    expect(res2.text).toBe('Not yazıldı.')
    expect(mockLlm.chatRequests.length).toBe(6)

    // task-state.json with mode: 'always' restores per-step <task-state> injection in the view (D-85)
    writeGlobalPluginConfig(globalDir, 'task-state', { mode: 'always', minStep: 12 })
    const alwaysBoot = await boot()
    const beforeAlways = mockLlm.chatRequests.length
    mockLlm.enqueue(
      {
        type: 'tool_calls',
        calls: [{ id: 'ea1', name: 'edit_file', arguments: { path: 'app.py', old_text: 'a + b', new_text: 'a * b' } }],
      },
      { type: 'tool_calls', calls: [{ id: 'xa1', name: 'shell', arguments: { command: 'test -f app.py' } }] },
      { type: 'text', chunks: ['Tamam.'] },
    )
    const resAlways = await alwaysBoot.ctx.agent.send('app.py dosyasını çarpma yap')
    expect(resAlways.stopped).toBe('done')
    const alwaysStep2 = requestMessages(mockLlm, beforeAlways + 1)
    const alwaysTail = String(alwaysStep2.at(-1)!.content)
    expect(alwaysTail).toContain('<task-state>')
    expect(alwaysTail).toContain('changed files: app.py')
    expect(alwaysTail).toContain('checks since the last source change: none yet')
  })

  test('finishing after a failed check gets a nudge with the failure; the gate respects maxNudges', async () => {
    await startMock()
    fs.writeFileSync(path.join(workspaceDir, 'app.py'), 'x = 1\n')
    mockLlm.enqueue(
      {
        type: 'tool_calls',
        calls: [{ id: 'e1', name: 'edit_file', arguments: { path: 'app.py', old_text: 'x = 1', new_text: 'x = 2' } }],
      },
      { type: 'tool_calls', calls: [{ id: 'x1', name: 'shell', arguments: { command: 'test -f missing.py' } }] },
      { type: 'text', chunks: ['Bitti.'] },
      { type: 'text', chunks: ['Testi geçiremedim; missing.py yok.'] },
    )
    const { ctx } = await boot()
    const res = await ctx.agent.send('x değerini 2 yap')
    expect(res.text).toBe('Testi geçiremedim; missing.py yok.')
    const nudge = ctx.context.history.find((m) => m.origin === 'harness')
    expect(String(nudge?.content)).toContain('[harness] The last check failed (step 2): `test -f missing.py`')
    expect(String(nudge?.content)).toContain('[exit code: 1]')
    const log = await readAllLog(ctx)
    expect(log.filter((e) => e.t === 'note').map((e) => (e as { kind: string }).kind)).toEqual(['test-failure'])

    // maxNudges: 0 turns the gate off
    writeGlobalPluginConfig(globalDir, 'completion-gate', { maxNudges: 0 })
    mockLlm.enqueue(
      {
        type: 'tool_calls',
        calls: [{ id: 'e2', name: 'edit_file', arguments: { path: 'app.py', old_text: 'x = 2', new_text: 'x = 3' } }],
      },
      { type: 'text', chunks: ['Tamam.'] },
    )
    const second = await boot()
    const before = mockLlm.chatRequests.length
    const res2 = await second.ctx.agent.send('x değerini 3 yap')
    expect(res2.text).toBe('Tamam.')
    expect(mockLlm.chatRequests.length - before).toBe(2)
  })

  test('optional review runs the reviewer subagent once after passing checks and forwards real issues (D-78, D-82)', async () => {
    await startMock()
    writeGlobalPluginConfig(globalDir, 'completion-gate', { review: { enabled: true, minChangedFiles: 1 } })
    fs.writeFileSync(path.join(workspaceDir, 'app.py'), 'x = 1\n')
    const editAndCheck = (id: string, from: string, to: string) => [
      { type: 'tool_calls' as const, calls: [{ id: `e${id}`, name: 'edit_file', arguments: { path: 'app.py', old_text: from, new_text: to } }] },
      { type: 'tool_calls' as const, calls: [{ id: `c${id}`, name: 'shell', arguments: { command: 'test -f app.py' } }] },
      { type: 'text' as const, chunks: ['Bitti.'] },
    ]
    mockLlm.enqueue(
      ...editAndCheck('1', 'x = 1', 'x = 2'),
      { type: 'text', chunks: ['app.py:1: x should be 3; set it to 3'] },
      { type: 'text', chunks: ['İncelemeye göre baktım.'] },
    )
    const { ctx } = await boot()
    const res = await ctx.agent.send('x değerini güncelle')
    expect(res.text).toBe('İncelemeye göre baktım.')
    const reviewRequest = requestMessages(mockLlm, 3)
    expect(String(reviewRequest[0]!.content)).toContain('You are reviewer')
    expect(String(reviewRequest.find((m) => m.role === 'user')!.content)).toContain('Changed files: app.py')
    const nudge = ctx.context.history.find((m) => m.origin === 'harness')
    expect(String(nudge?.content)).toContain('An independent review of your changes reported:\napp.py:1: x should be 3')

    // A clean review ends the turn
    mockLlm.enqueue(...editAndCheck('2', 'x = 2', 'x = 3'), { type: 'text', chunks: ['NO ISSUES'] })
    const before = mockLlm.chatRequests.length
    const res2 = await ctx.agent.send('tekrar')
    expect(res2.text).toBe('Bitti.')
    expect(mockLlm.chatRequests.length - before).toBe(4)
    const notes = (await readAllLog(ctx)).filter((e) => e.t === 'note' && !e.agent).map((e) => (e as { detail?: string }).detail)
    expect(notes.filter((d) => d === 'issues' || d === 'no issues')).toEqual(['issues', 'no issues'])
  })

  test('read-only calls in one step run in parallel and their results keep the call order (D-80)', async () => {
    await startMock()
    mockLlm.enqueue(
      {
        type: 'tool_calls',
        calls: [
          { id: 'p1', name: 'slow_probe', arguments: { name: 'A', ms: 80 } },
          { id: 'p2', name: 'slow_probe', arguments: { name: 'B', ms: 5 } },
        ],
      },
      { type: 'text', chunks: ['ok'] },
    )
    const { ctx } = await boot()
    const events: string[] = []
    ctx.tools.register({
      name: 'slow_probe',
      description: 'Test probe',
      parameters: { type: 'object', properties: { name: { type: 'string' }, ms: { type: 'number' } } },
      tags: ['read'],
      async execute(args: { name: string; ms: number }) {
        events.push(`start:${args.name}`)
        await new Promise((resolve) => setTimeout(resolve, args.ms))
        events.push(`end:${args.name}`)
        return `result ${args.name}`
      },
    })
    const res = await ctx.agent.send('iki probe')
    expect(res.stopped).toBe('done')
    // Both start before either ends; the faster one ends first
    expect(events.slice(0, 2).sort()).toEqual(['start:A', 'start:B'])
    expect(events.slice(2)).toEqual(['end:B', 'end:A'])
    expect(toolMessages(ctx).map((m) => m.tool_call_id)).toEqual(['p1', 'p2'])
    const log = await readAllLog(ctx)
    const ends = log.filter((e) => e.t === 'tool-end').map((e) => (e as { callId: string }).callId)
    expect(ends).toEqual(['p1', 'p2'])
  })

  test('pruned old output names a tmp file that holds the full text (D-81)', async () => {
    await startMock()
    writeGlobalPluginConfig(globalDir, 'prune', { keepRecentTurns: 1, minChars: 200 })
    const big = Array.from({ length: 40 }, (_, i) => `row ${i} ${'z'.repeat(20)}`).join('\n')
    fs.writeFileSync(path.join(workspaceDir, 'big.txt'), big)
    mockLlm.enqueue(
      { type: 'tool_calls', calls: [{ id: 'b1', name: 'read_file', arguments: { path: 'big.txt' } }] },
      { type: 'text', chunks: ['okudum'] },
      { type: 'text', chunks: ['ikinci'] },
    )
    const { ctx } = await boot()
    await ctx.agent.send('big oku')
    await ctx.agent.send('devam')
    const pruned = requestMessages(mockLlm, 2).find((m) => m.role === 'tool')
    const text = String(pruned?.content)
    expect(text).toContain('[old output pruned: read_file big.txt, 40 lines; first line: "1: row 0 ')
    const saved = /full output: ([^\]]+)\]/.exec(text)?.[1]
    expect(saved).toBeDefined()
    expect(fs.readFileSync(saved!, 'utf8')).toContain('40: row 39')
    expect(saved!.startsWith(ctx.tmp.root)).toBe(true)
  })

  test('escalation switches to another model once when the turn is stuck; it is off by default (D-83)', async () => {
    await startMock({
      models: [
        { name: 'small:1b', capabilities: ['completion', 'tools'], contextLength: 32768 },
        { name: 'big:8b', capabilities: ['completion', 'tools', 'thinking'], contextLength: 32768 },
      ],
    })
    const stuckScenario = () =>
      mockLlm.enqueue(
        { type: 'tool_calls', calls: [{ id: 'm1', name: 'read_file', arguments: { path: 'missing.txt' } }] },
        { type: 'tool_calls', calls: [{ id: 'm2', name: 'read_file', arguments: { path: 'missing.txt' } }] },
        { type: 'text', chunks: ['yok'] },
      )

    // Off by default: every request goes to the first model
    stuckScenario()
    const off = await boot()
    await off.ctx.agent.send('missing.txt oku')
    expect(mockLlm.chatRequests.map((r) => r.body.model)).toEqual(['small:1b', 'small:1b', 'small:1b'])

    writeGlobalPluginConfig(globalDir, 'agent', { escalation: { enabled: true, afterStuck: 1 } })
    mockLlm.reset()
    stuckScenario()
    const on = await boot()
    const res = await on.ctx.agent.send('missing.txt oku')
    expect(res.stopped).toBe('done')
    expect(mockLlm.chatRequests.map((r) => r.body.model)).toEqual(['small:1b', 'small:1b', 'big:8b'])
    const handover = on.ctx.context.history.find((m) => m.origin === 'harness')
    expect(String(handover?.content)).toContain('A different model continues this task')
    const log = await readAllLog(on.ctx)
    const notes = log.filter((e) => e.t === 'note').map((e) => `${(e as { kind: string }).kind}`)
    expect(notes).toEqual(['repeat', 'escalation'])

    // A pinned model is never escalated
    mockLlm.reset()
    stuckScenario()
    const pinned = await boot(['--yes', '--model=small:1b'])
    await pinned.ctx.agent.send('missing.txt oku')
    expect(mockLlm.chatRequests.map((r) => r.body.model)).toEqual(['small:1b', 'small:1b', 'small:1b'])
  })

  test('built-in narrow subagents are registered and a user agent with the same name wins (D-82)', async () => {
    await startMock()
    const agentsDir = path.join(globalDir, 'agents')
    fs.mkdirSync(agentsDir, { recursive: true })
    fs.writeFileSync(
      path.join(agentsDir, 'reviewer.md'),
      '---\ndescription: My own reviewer\nmode: subagent\n---\nReview my way.\n',
    )
    const { ctx } = await boot()
    expect(ctx.agents.get('explorer')?.tools).toEqual({ tags: ['read'] })
    expect(ctx.agents.get('test-investigator')?.tools).toEqual({ tags: ['read', 'exec'] })
    expect(ctx.agents.get('reviewer')?.description).toBe('My own reviewer')
    const taskTool = ctx.tools.get('task')!
    expect(taskTool.description).toContain('- explorer:')
  })

  test('output truncated at finishReason=length nudges with harness message up to twice and recovers (D-86)', async () => {
    await startMock()
    mockLlm.enqueue(
      { type: 'text', chunks: ['Let me fix both files:'], finishReason: 'length' },
      { type: 'text', chunks: ['Tamam, düzeltildi.'], finishReason: 'stop' },
    )
    const { ctx } = await boot()
    const res = await ctx.agent.send('dosyaları düzelt')
    expect(res.stopped).toBe('done')
    expect(res.text).toBe('Tamam, düzeltildi.')
    expect(mockLlm.chatRequests.length).toBe(2)

    const nudge = ctx.context.history.find((m) => m.origin === 'harness')
    expect(String(nudge?.content)).toContain('cut off at the output token limit')
    const log = await readAllLog(ctx)
    expect(log.filter((e) => e.t === 'note').map((e) => (e as { kind: string }).kind)).toEqual(['output-truncated'])

    // Caps at 2 nudges per turn so repeated truncation cannot loop endlessly
    mockLlm.reset()
    mockLlm.enqueue(
      { type: 'text', chunks: ['part 1'], finishReason: 'length' },
      { type: 'text', chunks: ['part 2'], finishReason: 'length' },
      { type: 'text', chunks: ['part 3'], finishReason: 'length' },
    )
    const res2 = await ctx.agent.send('uzun yanıt')
    expect(res2.stopped).toBe('done')
    expect(res2.text).toBe('part 3')
    expect(mockLlm.chatRequests.length).toBe(3)
  })

  test('write_file permission error guides the model to workspace root and session tmp directory (D-86)', async () => {
    await startMock()
    const lockedDir = path.join(workspaceDir, 'locked')
    fs.mkdirSync(lockedDir, { recursive: true })
    fs.chmodSync(lockedDir, 0o555)
    try {
      mockLlm.enqueue(
        {
          type: 'tool_calls',
          calls: [{ id: 'w_perm', name: 'write_file', arguments: { path: 'locked/out.py', content: 'x = 1\n' } }],
        },
        { type: 'text', chunks: ['İzin hatası alındı.'] },
      )
      const { ctx } = await boot()
      const res = await ctx.agent.send('locked/out.py yaz')
      expect(res.stopped).toBe('done')
      const content = toolContent(ctx, 'w_perm')
      expect(content).toContain('permission denied')
      expect(content).toContain(ctx.config.paths.workspace)
      expect(content).toContain(ctx.tmp.root)
    } finally {
      fs.chmodSync(lockedDir, 0o755)
    }
  })

  test('loop-guard skips repeated commands even when millisecond timing varies, and circuit-breaks consecutive skips (D-88)', async () => {
    await startMock()
    // Command whose stdout varies slightly each run (like unittest 0.008s vs 0.007s) without modifying workspace
    const noisyCmd = { command: 'python3 -c "import time; print(\'OK\', time.time_ns())"' }
    mockLlm.enqueue(
      { type: 'tool_calls', calls: [{ id: 'n1', name: 'shell', arguments: noisyCmd }] },
      { type: 'tool_calls', calls: [{ id: 'n2', name: 'shell', arguments: noisyCmd }] },
      { type: 'tool_calls', calls: [{ id: 'n3', name: 'shell', arguments: noisyCmd }] },
      // 4th call (skip #1), 5th call (skip #2), 6th call (skip #3 -> triggers loop-break!)
      { type: 'tool_calls', calls: [{ id: 'n4', name: 'shell', arguments: noisyCmd }] },
      { type: 'tool_calls', calls: [{ id: 'n5', name: 'shell', arguments: noisyCmd }] },
      { type: 'tool_calls', calls: [{ id: 'n6', name: 'shell', arguments: noisyCmd }] },
      { type: 'text', chunks: ['Testler zaten geçmişti, işlem tamam.'] },
    )

    const { ctx } = await boot()
    const res = await ctx.agent.send('testleri çalıştır')
    expect(res.stopped).toBe('done')
    expect(res.text).toBe('Testler zaten geçmişti, işlem tamam.')

    // Calls 1..3 actually ran; calls 4..6 were skipped without spawning shell
    const log = await readAllLog(ctx)
    const starts = log.filter((e) => e.t === 'tool-start').map((e) => (e as { callId: string }).callId)
    expect(starts).toEqual(['n1', 'n2', 'n3'])
    expect(toolContent(ctx, 'n4')).toContain('[Not run: this exact shell call already ran at steps 1, 2, 3')
    expect(toolContent(ctx, 'n6')).toContain('[Not run: this exact shell call already ran at steps 1, 2, 3')

    // Circuit breaker logged `loop-break`, appended a harness message, and omitted `tools` on the final LLM request
    const notes = log.filter((e) => e.t === 'note').map((e) => (e as { kind: string }).kind)
    expect(notes).toContain('loop-break')
    const harnessMsg = ctx.context.history.find(
      (m) => m.origin === 'harness' && String(m.content).includes('Tools are disabled for the next step'),
    )
    expect(harnessMsg).toBeDefined()
    const finalReq = mockLlm.chatRequests.at(-1)!
    expect(finalReq.body.tools).toBeUndefined()
  })
})
