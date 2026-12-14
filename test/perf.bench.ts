/**
 * Deterministic, LLM-free harness performance benchmark (cold start, workspace
 * fingerprinting, session replay + prune, secret masking throughput, and D-80
 * parallel read-only tool batching). Uses isolated temp directories (PLUGSH_HOME).
 *
 * Usage:
 *   npm run bench:perf -- [path/to/plugsh-binary]
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { Context } from 'cordis'
import { SecretRegistry } from '../src/core/secrets.ts'
import type { ChatMessage } from '../src/core/types.ts'
import { bootstrap, parseArgs } from '../src/index.ts'
import { diffSnapshots, snapshotWorkspace } from '../src/plugins/agent/turn-ledger.ts'
import { startMockLlm } from './mock-llm.ts'

interface Row {
  metric: string
  value: string
  budget: string
  ok: boolean
}

const rows: Row[] = []

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
}

function p95(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const idx = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)
  return sorted[idx]!
}

function record(metric: string, value: string, budget: string, ok: boolean): void {
  rows.push({ metric, value, budget, ok })
}

function writeGlobalPluginConfig(globalDir: string, name: string, data: unknown): void {
  const dir = path.join(globalDir, 'plugins')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, `${name}.json`), `${JSON.stringify(data, null, 2)}\n`, 'utf8')
}

function populateFiles(dir: string, count: number): void {
  const subdirs = 20
  for (let d = 0; d < subdirs; d++) {
    fs.mkdirSync(path.join(dir, `pkg_${d}`), { recursive: true })
  }
  for (let i = 0; i < count; i++) {
    const sub = path.join(dir, `pkg_${i % subdirs}`)
    fs.writeFileSync(path.join(sub, `f_${i}.ts`), `export const v${i} = ${i}\n`)
  }
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plugsh-perf-'))

try {
  // -------------------------------------------------------------------------
  // 1. Compiled binary cold start (--help and end-to-end -p against mock LLM)
  // -------------------------------------------------------------------------
  const defaultBin = path.resolve('dist/plugsh-darwin-arm64')
  const binPath = process.argv[2] ? path.resolve(process.argv[2]) : defaultBin
  if (fs.existsSync(binPath)) {
    const helpTimes: number[] = []
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now()
      const proc = Bun.spawn([binPath, '--help'], { stdout: 'pipe', stderr: 'pipe' })
      const code = await proc.exited
      assert.equal(code, 0)
      helpTimes.push(performance.now() - t0)
    }
    const helpMed = median(helpTimes)
    const helpP95 = p95(helpTimes)
    record(
      'binary --help (median / p95)',
      `${helpMed.toFixed(1)} ms / ${helpP95.toFixed(1)} ms`,
      '< 300 ms',
      helpMed < 300,
    )

    const mock = await startMockLlm()
    try {
      const globalDir = path.join(root, 'cold-home')
      const ws = path.join(root, 'cold-ws')
      fs.mkdirSync(ws, { recursive: true })
      writeGlobalPluginConfig(globalDir, 'ollama', { baseUrl: mock.baseUrl, discover: true })
      writeGlobalPluginConfig(globalDir, 'harness', {
        defaultProfile: 'default',
        defaultMode: 'build',
        profiles: {
          default: {
            plugins: ['context-manager', 'ollama', 'router', 'env-info', 'permissions', 'tools-base', 'agent-loop'],
          },
        },
      })

      const e2eTimes: number[] = []
      for (let i = 0; i < 3; i++) {
        mock.enqueue({ type: 'text', chunks: ['pong'] })
        const t0 = performance.now()
        const proc = Bun.spawn([binPath, '--cwd', ws, '--yes', '-p', 'ping'], {
          env: { ...process.env, PLUGSH_HOME: globalDir },
          stdout: 'pipe',
          stderr: 'pipe',
          timeout: 15_000,
        })
        const [code, stdout, stderr] = await Promise.all([
          proc.exited,
          new Response(proc.stdout).text(),
          new Response(proc.stderr).text(),
        ])
        assert.equal(code, 0, stderr)
        assert.match(stdout, /pong/)
        e2eTimes.push(performance.now() - t0)
      }
      const e2eMed = median(e2eTimes)
      record(
        'binary -p cold start to mock LLM (median)',
        `${e2eMed.toFixed(1)} ms`,
        '< 500 ms',
        e2eMed < 500,
      )
    } finally {
      await mock.close()
    }
  } else {
    record('binary cold start', `skipped (${path.basename(binPath)} not built)`, '-', true)
  }

  // -------------------------------------------------------------------------
  // 2. Workspace fingerprinting (snapshotWorkspace + diffSnapshots)
  // -------------------------------------------------------------------------
  for (const count of [500, 2000, 4900, 5100]) {
    const dir = path.join(root, `ws-${count}`)
    fs.mkdirSync(dir, { recursive: true })
    populateFiles(dir, count)

    const times: number[] = []
    let snap: ReturnType<typeof snapshotWorkspace>
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now()
      snap = snapshotWorkspace(dir)
      times.push(performance.now() - t0)
    }
    const med = median(times)
    if (count > 5000) {
      assert.equal(snap, undefined, 'should bail out above 5000 file cap')
      record(
        `snapshotWorkspace (${count} files, over cap bail-out)`,
        `${med.toFixed(1)} ms (undefined)`,
        '< 400 ms',
        med < 400,
      )
    } else {
      assert.equal(snap!.size, count)
      const tDiff = performance.now()
      const diff = diffSnapshots(snap!, snap!)
      const diffMs = performance.now() - tDiff
      assert.equal(diff.length, 0)
      record(
        `snapshotWorkspace + diff (${count} files)`,
        `${med.toFixed(1)} ms + ${diffMs.toFixed(2)} ms`,
        count <= 2000 ? '< 200 ms' : '< 500 ms',
        med < (count <= 2000 ? 200 : 500),
      )
    }
  }

  // -------------------------------------------------------------------------
  // 3. Session log --resume replay (3,000 entries) + prune prepare pass
  // -------------------------------------------------------------------------
  {
    const globalDir = path.join(root, 'replay-home')
    const ws = path.join(root, 'replay-ws')
    fs.mkdirSync(ws, { recursive: true })
    const sessionId = 'replay-ws-20261212-perf01'
    const sessionDir = path.join(globalDir, 'sessions', sessionId)
    fs.mkdirSync(path.join(sessionDir, 'tmp'), { recursive: true })

    const bigOutput = Array.from({ length: 60 }, (_, i) => `line ${i}: ${'x'.repeat(60)}`).join('\n')
    const lines: string[] = [
      JSON.stringify({ t: 'session', ts: 1, seq: 1, v: 1, workspace: ws, profile: 'default', mode: 'build' }),
    ]
    let seq = 2
    // 600 turns * 5 log entries = 3,001 lines (user, assistant+tool_call, tool-start, tool-end, assistant)
    for (let turn = 0; turn < 600; turn++) {
      const callId = `c_${turn}`
      lines.push(JSON.stringify({ t: 'message', ts: seq, seq: seq++, msg: { role: 'user', content: `turn ${turn} task` } }))
      lines.push(
        JSON.stringify({
          t: 'message',
          ts: seq,
          seq: seq++,
          msg: {
            role: 'assistant',
            content: null,
            tool_calls: [{ id: callId, type: 'function', function: { name: 'read_file', arguments: '{"path":"a.ts"}' } }],
          },
        }),
      )
      lines.push(JSON.stringify({ t: 'tool-start', ts: seq, seq: seq++, callId, tool: 'read_file', args: '{"path":"a.ts"}' }))
      lines.push(
        JSON.stringify({
          t: 'tool-end',
          ts: seq,
          seq: seq++,
          callId,
          result: { role: 'tool', tool_call_id: callId, name: 'read_file', content: turn % 4 === 0 ? bigOutput : 'ok' },
        }),
      )
      lines.push(JSON.stringify({ t: 'message', ts: seq, seq: seq++, msg: { role: 'assistant', content: `done ${turn}` } }))
    }
    const logPath = path.join(sessionDir, 'log.jsonl')
    fs.writeFileSync(logPath, `${lines.join('\n')}\n`, 'utf8')
    const logKb = fs.statSync(logPath).size / 1024

    writeGlobalPluginConfig(globalDir, 'harness', {
      defaultProfile: 'default',
      defaultMode: 'build',
      profiles: { default: { plugins: ['context-manager', 'prune', 'state-injector'] } },
    })

    const rssBefore = process.memoryUsage.rss()
    const parsed = parseArgs([`--cwd=${ws}`, '--resume', sessionId, '--yes'])
    if (!parsed.ok) throw new Error(parsed.error)
    const tReplay = performance.now()
    const booted = await bootstrap({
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
    const replayMs = performance.now() - tReplay
    assert.equal(booted.resumeReport?.turns, 600)

    const tPrune = performance.now()
    const built = await booted.ctx.context.buildRequest('build', booted.ctx.context.history)
    const pruneMs = performance.now() - tPrune
    assert.ok(built.messages.length === booted.ctx.context.history.length)
    const rssAfter = process.memoryUsage.rss()
    const rssDeltaMb = (rssAfter - rssBefore) / (1024 * 1024)

    record(
      `--resume replay (3,001 lines / ${logKb.toFixed(0)} KB)`,
      `${replayMs.toFixed(1)} ms (+${rssDeltaMb.toFixed(1)} MB RSS)`,
      '< 500 ms',
      replayMs < 500,
    )
    record(
      'prune prepare pass (600 turns, 150 large outputs)',
      `${pruneMs.toFixed(1)} ms`,
      '< 500 ms',
      pruneMs < 500,
    )
  }

  // -------------------------------------------------------------------------
  // 4. SecretRegistry.mask() throughput (1 MB payload, 20 secrets)
  // -------------------------------------------------------------------------
  {
    const ctx = new Context()
    const secrets = new SecretRegistry(ctx)
    for (let i = 0; i < 20; i++) {
      secrets.register(`KEY_${i}`, `sk-secret-token-${String(i).padStart(2, '0')}-abcdef1234567890`)
    }
    const chunk = 'normal log line with token=sk-secret-token-07-abcdef1234567890 and more text here\n'
    const payload = chunk.repeat(Math.ceil((1024 * 1024) / chunk.length))
    const sizeMb = Buffer.byteLength(payload, 'utf8') / (1024 * 1024)

    const t0 = performance.now()
    const masked = secrets.mask(payload)
    const maskMs = performance.now() - t0
    assert.ok(!masked.includes('sk-secret-token-07-abcdef1234567890'))
    assert.ok(masked.includes('[gizli: KEY_7]'))
    const mbPerSec = sizeMb / (maskMs / 1000)

    const sampleMsg: ChatMessage = {
      role: 'assistant',
      content: 'Using key sk-secret-token-03-abcdef1234567890',
      reasoning_content: 'Thought about sk-secret-token-19-abcdef1234567890',
      tool_calls: [
        { id: 't1', type: 'function', function: { name: 'shell', arguments: '{"command":"echo sk-secret-token-11-abcdef1234567890"}' } },
      ],
    }
    const tMsg = performance.now()
    for (let i = 0; i < 1000; i++) {
      const out = secrets.maskMessage(sampleMsg)
      if (i === 0) assert.ok(!String(out.reasoning_content).includes('abcdef1234567890'))
    }
    const msgMs = performance.now() - tMsg

    record(
      `SecretRegistry.mask (${sizeMb.toFixed(2)} MB, 20 secrets)`,
      `${maskMs.toFixed(1)} ms (${mbPerSec.toFixed(0)} MB/s)`,
      '< 100 ms',
      maskMs < 100,
    )
    record(
      'SecretRegistry.maskMessage (1,000 messages)',
      `${msgMs.toFixed(1)} ms`,
      '< 150 ms',
      msgMs < 150,
    )
  }

  // -------------------------------------------------------------------------
  // 5. Parallel read-only tool batching (D-80): 5 x 40ms reads
  // -------------------------------------------------------------------------
  {
    const mock = await startMockLlm()
    try {
      const globalDir = path.join(root, 'par-home')
      const ws = path.join(root, 'par-ws')
      fs.mkdirSync(ws, { recursive: true })
      writeGlobalPluginConfig(globalDir, 'ollama', { baseUrl: mock.baseUrl, discover: true })
      writeGlobalPluginConfig(globalDir, 'harness', {
        defaultProfile: 'default',
        defaultMode: 'build',
        profiles: { default: { plugins: ['context-manager', 'ollama', 'router', 'permissions', 'agent-loop'] } },
      })

      const parsed = parseArgs([`--cwd=${ws}`, '--yes'])
      if (!parsed.ok) throw new Error(parsed.error)
      const { ctx } = await bootstrap({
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
      ctx.tools.register({
        name: 'slow_read',
        description: 'Delayed read-only probe',
        parameters: { type: 'object', properties: { id: { type: 'number' } }, required: ['id'] },
        tags: ['read'],
        async execute(args: { id: number }) {
          await new Promise((r) => setTimeout(r, 40))
          return `res-${args.id}`
        },
      })

      mock.enqueue(
        {
          type: 'tool_calls',
          calls: [1, 2, 3, 4, 5].map((id) => ({ id: `p${id}`, name: 'slow_read', arguments: { id } })),
        },
        { type: 'text', chunks: ['ok'] },
      )
      const t0 = performance.now()
      const res = await ctx.agent.send('5 paralel okuma')
      const parMs = performance.now() - t0
      assert.equal(res.stopped, 'done')
      const toolResults = ctx.context.history.filter((m) => m.role === 'tool').map((m) => String(m.content))
      assert.deepEqual(toolResults, ['res-1', 'res-2', 'res-3', 'res-4', 'res-5'])
      const speedup = 200 / parMs
      record(
        'D-80 parallel read batch (5 x 40ms)',
        `${parMs.toFixed(1)} ms (${speedup.toFixed(1)}x vs 200ms seq)`,
        '< 130 ms',
        parMs < 130,
      )
    } finally {
      await mock.close()
    }
  }

  // Print summary table
  const col1 = Math.max(...rows.map((r) => r.metric.length), 10)
  const col2 = Math.max(...rows.map((r) => r.value.length), 10)
  const col3 = Math.max(...rows.map((r) => r.budget.length), 6)
  console.log(`\n${'Metric'.padEnd(col1)}  ${'Result'.padEnd(col2)}  ${'Budget'.padEnd(col3)}  Status`)
  console.log(`${'-'.repeat(col1)}  ${'-'.repeat(col2)}  ${'-'.repeat(col3)}  ------`)
  for (const r of rows) {
    console.log(`${r.metric.padEnd(col1)}  ${r.value.padEnd(col2)}  ${r.budget.padEnd(col3)}  ${r.ok ? 'PASS' : 'FAIL'}`)
  }
  const failed = rows.filter((r) => !r.ok)
  if (failed.length > 0) {
    process.exitCode = 1
  }
} finally {
  fs.rmSync(root, { recursive: true, force: true })
}
