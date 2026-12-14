import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { ProviderError } from '../src/core/llm.ts'
import type { ModelInfo, StreamEvent } from '../src/core/llm.ts'
import { bootstrap, parseArgs } from '../src/index.ts'
import type { BootstrapResult } from '../src/index.ts'
import { fetchOpenAiModels, streamOpenAiChat, toOpenAiMessages } from '../src/plugins/llm/lib/openai-wire.ts'
import { startMockLlm } from './mock-llm.ts'
import type { MockLlmServer } from './mock-llm.ts'

function writeGlobalPluginConfig(globalDir: string, name: string, data: unknown): void {
  const dir = path.join(globalDir, 'plugins')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, `${name}.json`), `${JSON.stringify(data, null, 2)}\n`, 'utf8')
}

describe('Faz 1b: Bifrost, openai-wire, openai-compat & router', () => {
  let tmpRoot: string
  let globalDir: string
  let workspaceDir: string
  let mockBifrost: MockLlmServer
  let mockOllama: MockLlmServer
  const savedEnvKey = process.env.BIFROST_API_KEY

  beforeEach(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'plugsh-faz1b-'))
    globalDir = path.join(tmpRoot, 'plugsh-home')
    workspaceDir = path.join(tmpRoot, 'workspace')
    fs.mkdirSync(workspaceDir, { recursive: true })

    mockBifrost = await startMockLlm({
      protocol: 'openai',
      models: [
        { name: 'openai/gpt-4o', capabilities: ['tools', 'vision'], contextLength: 128000 },
      ],
    })
    mockOllama = await startMockLlm({
      protocol: 'ollama',
      models: [
        { name: 'qwen2.5-coder:14b', capabilities: ['completion', 'tools'], contextLength: 32768 },
      ],
    })

    process.env.BIFROST_API_KEY = 'bf-secret-token-98765'

    writeGlobalPluginConfig(globalDir, 'llm', { retries: 1, timeoutMs: 15000 })
    writeGlobalPluginConfig(globalDir, 'bifrost', {
      baseUrl: `${mockBifrost.baseUrl}/v1`,
      apiKeyEnv: 'BIFROST_API_KEY',
      headers: { 'x-custom-test': 'yes' },
      discover: true,
      stream: true,
    })
    writeGlobalPluginConfig(globalDir, 'ollama', {
      baseUrl: mockOllama.baseUrl,
      keepAlive: '5m',
      discover: true,
      defaultNumCtx: 32768,
    })
  })

  afterEach(async () => {
    if (savedEnvKey === undefined) {
      delete process.env.BIFROST_API_KEY
    } else {
      process.env.BIFROST_API_KEY = savedEnvKey
    }
    await mockBifrost.close()
    await mockOllama.close()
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

  test('Bifrost (SSE) passes end-to-end read_file -> edit_file -> finish and registers API key secret', async () => {
    writeGlobalPluginConfig(globalDir, 'router', {
      models: [
        {
          id: 'bf-main',
          provider: 'bifrost',
          model: 'openai/gpt-4o',
          context: 128000,
          caps: ['tools', 'vision'],
          tags: ['strong'],
        },
      ],
      stickToPrevious: true,
      fallback: true,
      outputReserve: 8000,
    })

    const target = path.join(workspaceDir, 'app.ts')
    fs.writeFileSync(target, 'const greeting = "hello"\n', 'utf8')
    // This test covers the wire format; the completion gate has its own tests (faz7)
    writeGlobalPluginConfig(globalDir, 'completion-gate', { maxNudges: 0 })

    mockBifrost.enqueue(
      {
        type: 'tool_calls',
        calls: [{ id: 'sse_c1', name: 'read_file', arguments: { path: 'app.ts' } }],
      },
      {
        type: 'tool_calls',
        calls: [
          {
            id: 'sse_c2',
            name: 'edit_file',
            arguments: { path: 'app.ts', old_text: '"hello"', new_text: '"merhaba"' },
          },
        ],
      },
      {
        type: 'text',
        chunks: ['Bifrost SSE ile güncellendi.'],
      },
    )

    const { ctx } = await boot(['--yes'])
    const res = await ctx.agent.send('app.ts dosyasını güncelle')

    expect(res.stopped).toBe('done')
    expect(res.text).toBe('Bifrost SSE ile güncellendi.')
    expect(fs.readFileSync(target, 'utf8')).toBe('const greeting = "merhaba"\n')

    // Verify Bearer auth + custom header sent over openai-wire
    expect(mockBifrost.chatRequests).toHaveLength(3)
    expect(mockBifrost.chatRequests[0]?.headers.authorization).toBe(
      'Bearer bf-secret-token-98765',
    )
    expect(mockBifrost.chatRequests[0]?.headers['x-custom-test']).toBe('yes')

    // Verify API key value is registered in ctx.secrets (D-52)
    expect(ctx.secrets.mask('key=bf-secret-token-98765')).toBe(
      'key=[gizli: BIFROST_API_KEY]',
    )
  })

  test('disabling bifrost at runtime drops its models and router continues with ollama', async () => {
    writeGlobalPluginConfig(globalDir, 'router', {
      models: [
        {
          id: 'bf-main',
          provider: 'bifrost',
          model: 'openai/gpt-4o',
          context: 128000,
          caps: ['tools'],
        },
        {
          id: 'local-code',
          provider: 'ollama',
          model: 'qwen2.5-coder:14b',
          context: 32768,
          caps: ['tools'],
        },
      ],
      stickToPrevious: true,
      fallback: true,
      outputReserve: 8000,
    })

    const { ctx } = await boot(['--yes'])

    // First turn uses bifrost (highest priority)
    mockBifrost.enqueue({ type: 'text', chunks: ['Bifrost yanıtı'] })
    const r1 = await ctx.agent.send('ilk tur')
    expect(r1.stopped).toBe('done')
    expect(ctx.agent.currentModel).toBe('bf-main')

    // Disable bifrost live -> its models drop from catalog
    await ctx.plugins.disable('bifrost')
    expect(ctx.llm.models().some((m) => m.provider === 'bifrost')).toBe(false)

    // Second turn seamlessly routes to ollama
    mockOllama.enqueue({ type: 'text', chunks: ['Ollama yanıtı'] })
    const r2 = await ctx.agent.send('ikinci tur')
    expect(r2.stopped).toBe('done')
    expect(r2.text).toBe('Ollama yanıtı')
    expect(ctx.agent.currentModel).toBe('local-code')
  })

  test('router: never picks non-tools model when tools are required; respects context window; prefers reasoning gracefully', async () => {
    writeGlobalPluginConfig(globalDir, 'router', {
      models: [
        {
          id: 'no-tools-reasoner',
          provider: 'bifrost',
          model: 'deepseek/deepseek-reasoner',
          context: 128000,
          caps: ['reasoning'],
        },
        {
          id: 'small-tools',
          provider: 'ollama',
          model: 'qwen2.5-coder:14b',
          context: 16000,
          caps: ['tools'],
          tags: ['fast'],
        },
        {
          id: 'large-tools',
          provider: 'bifrost',
          model: 'openai/gpt-4o',
          context: 128000,
          caps: ['tools', 'vision'],
          tags: ['strong'],
        },
      ],
      stickToPrevious: true,
      fallback: true,
      outputReserve: 8000,
    })

    const { ctx } = await boot(['--yes'])

    // 1. Tool-requiring request skips `no-tools-reasoner` even when `prefer: ['reasoning']`
    const rToolsPreferReasoning = await ctx.llm.route({
      needs: ['tools'],
      prefer: ['reasoning'],
      estimatedTokens: 1000,
      agent: 'plan',
    })
    expect(rToolsPreferReasoning.ok).toBe(true)
    if (rToolsPreferReasoning.ok) {
      expect(rToolsPreferReasoning.model.id).toBe('small-tools')
    }

    // 2. Estimated tokens exceed `small-tools` (16000 - 8000 = 8000) -> picks `large-tools`
    const rLargeCtx = await ctx.llm.route({
      needs: ['tools'],
      estimatedTokens: 20000,
      agent: 'build',
    })
    expect(rLargeCtx.ok).toBe(true)
    if (rLargeCtx.ok) {
      expect(rLargeCtx.model.id).toBe('large-tools')
    }

    // 3. Estimated tokens exceed EVERY model -> returns reason: 'context'
    const rTooBig = await ctx.llm.route({
      needs: ['tools'],
      estimatedTokens: 200000,
      agent: 'build',
    })
    expect(rTooBig.ok).toBe(false)
    if (!rTooBig.ok) {
      expect(rTooBig.reason).toBe('context')
    }
  })

  test('5xx errors trigger fallback to backup model and consecutive turns stick to previous model', async () => {
    writeGlobalPluginConfig(globalDir, 'router', {
      models: [
        {
          id: 'bf-primary',
          provider: 'bifrost',
          model: 'openai/gpt-4o',
          context: 128000,
          caps: ['tools'],
        },
        {
          id: 'ol-backup',
          provider: 'ollama',
          model: 'qwen2.5-coder:14b',
          context: 32768,
          caps: ['tools'],
        },
      ],
      stickToPrevious: true,
      fallback: true,
      outputReserve: 8000,
    })

    const { ctx } = await boot(['--yes'])

    // Bifrost returns 500 twice (initial + 1 retry), then agent-loop falls back to Ollama
    mockBifrost.enqueue(
      { type: 'http_error', status: 500, body: 'gateway down' },
      { type: 'http_error', status: 500, body: 'still down' },
    )
    mockOllama.enqueue({ type: 'text', chunks: ['Yedek modelden yanıt!'] })

    const r1 = await ctx.agent.send('merhaba')
    expect(r1.stopped).toBe('done')
    expect(r1.text).toBe('Yedek modelden yanıt!')
    expect(ctx.agent.currentModel).toBe('ol-backup')

    // Next turn: since previous was a fallback, primary is tried again and succeeds
    mockBifrost.enqueue({ type: 'text', chunks: ['Birincil geri döndü'] })
    const r2 = await ctx.agent.send('ikinci tur')
    expect(r2.stopped).toBe('done')
    expect(ctx.agent.currentModel).toBe('bf-primary')

    // Third turn: sticks to bf-primary even if we query route with previous='bf-primary'
    const r3Route = await ctx.llm.route({
      needs: ['tools'],
      prefer: ['fast'],
      estimatedTokens: 1000,
      agent: 'build',
      previous: 'bf-primary',
    })
    expect(r3Route.ok).toBe(true)
    if (r3Route.ok) {
      expect(r3Route.model.id).toBe('bf-primary')
    }
  })

  test('first request waits at most discoveryTimeoutMs while discovery is in flight', async () => {
    const slowMock = await startMockLlm({
      protocol: 'openai',
      discoveryDelayMs: 600,
      models: [{ name: 'slow/model', capabilities: ['tools'], contextLength: 32768 }],
    })

    try {
      writeGlobalPluginConfig(globalDir, 'harness', {
        defaultProfile: 'default',
        defaultMode: 'build',
        profiles: {
          default: {
            plugins: ['bifrost', 'router', 'context-manager', 'permissions', 'agent-loop'],
          },
        },
        ext: { enabled: true },
        discoveryTimeoutMs: 120,
      })
      writeGlobalPluginConfig(globalDir, 'bifrost', {
        baseUrl: `${slowMock.baseUrl}/v1`,
        apiKeyEnv: 'BIFROST_API_KEY',
        headers: {},
        discover: true,
      })
      writeGlobalPluginConfig(globalDir, 'router', {
        models: [],
        stickToPrevious: true,
        fallback: true,
        outputReserve: 8000,
      })

      const { ctx } = await boot(['--yes'])
      const started = performance.now()
      const routed = await ctx.llm.route({
        needs: ['tools'],
        estimatedTokens: 100,
        agent: 'build',
      })
      const elapsed = performance.now() - started

      // Bounded by discoveryTimeoutMs (120ms), definitely does not hang for full 600ms
      expect(elapsed).toBeLessThan(400)
      expect(routed.ok).toBe(false)
    } finally {
      await slowMock.close()
    }
  })

  test('openai-compat registers named endpoints and router strips manual local tags (D-55)', async () => {
    const compatMock = await startMockLlm({
      protocol: 'openai',
      models: [{ name: 'local-lm', capabilities: ['tools'], contextLength: 32768 }],
    })

    try {
      writeGlobalPluginConfig(globalDir, 'openai-compat', {
        endpoints: {
          lmstudio: {
            baseUrl: `${compatMock.baseUrl}/v1`,
            discover: true,
            localModels: ['local-lm'],
          },
        },
      })
      writeGlobalPluginConfig(globalDir, 'router', {
        models: [
          {
            id: 'forged-local',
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

      const { ctx } = await boot(['--yes'])
      // Disable ollama so only openai-compat:lmstudio + forged bifrost remain
      await ctx.plugins.disable('ollama')

      const localRoute = await ctx.llm.route({
        needs: ['tools'],
        require: ['local'],
        estimatedTokens: 100,
        agent: 'build',
      })

      // Forged bifrost entry MUST NOT be treated as local
      const forged = ctx.llm.models().find((m) => m.id === 'forged-local')
      expect(forged?.local).toBe(false)
      expect(forged?.tags?.includes('local')).toBe(false)

      // lmstudio's global localModels entry IS local
      expect(localRoute.ok).toBe(true)
      if (localRoute.ok) {
        expect(localRoute.model.provider).toBe('openai-compat:lmstudio')
        expect(localRoute.model.local).toBe(true)
      }
    } finally {
      await compatMock.close()
    }
  })
})

describe('openai-wire: response edge cases', () => {
  const model: ModelInfo = { id: 'probe/m', provider: 'probe', model: 'm', context: 8192, caps: ['tools'] }

  async function serve(reply: (res: http.ServerResponse) => void): Promise<{ baseUrl: string; close(): void }> {
    const srv = http.createServer((req, res) => {
      req.resume()
      req.on('end', () => reply(res))
    })
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
    const addr = srv.address()
    if (!addr || typeof addr === 'string') throw new Error('bad addr')
    return { baseUrl: `http://127.0.0.1:${addr.port}/v1`, close: () => srv.close() }
  }

  async function collect(baseUrl: string, stream: boolean): Promise<StreamEvent[]> {
    const events: StreamEvent[] = []
    const req = { model, messages: [{ role: 'user' as const, content: 'x' }], signal: new AbortController().signal }
    for await (const ev of streamOpenAiChat(req, { providerId: 'probe', baseUrl, stream })) events.push(ev)
    return events
  }

  test('tool call fragments without index join the call they belong to', async () => {
    const chunks = [
      { choices: [{ delta: { tool_calls: [{ id: 'c1', function: { name: 'read_file', arguments: '' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ function: { arguments: '{"path":' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ function: { arguments: '"a.ts"}' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ id: 'c2', function: { name: 'grep', arguments: '{"pattern":' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ id: 'c2', function: { arguments: '"x"}' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ function: { name: 'list_dir', arguments: '{}' } }] } }] },
      { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
    ]
    const srv = await serve((res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      for (const c of chunks) res.write(`data: ${JSON.stringify(c)}\n\n`)
      res.end('data: [DONE]\n\n')
    })
    try {
      const calls = (await collect(srv.baseUrl, true)).flatMap((e) => (e.type === 'tool_call' ? [e.call] : []))
      expect(calls.map((c) => [c.function.name, c.function.arguments])).toEqual([
        ['read_file', '{"path":"a.ts"}'],
        ['grep', '{"pattern":"x"}'],
        ['list_dir', '{}'],
      ])
      expect(calls[0]!.id).toBe('c1')
      expect(calls[1]!.id).toBe('c2')
    } finally {
      srv.close()
    }
  })

  test('an error in a non-streaming 200 body becomes a ProviderError', async () => {
    let body: unknown = { error: { message: 'Provider returned error' } }
    const srv = await serve((res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    })
    try {
      const err = await collect(srv.baseUrl, false).catch((e: unknown) => e)
      expect(err).toBeInstanceOf(ProviderError)
      expect((err as ProviderError).kind).toBe('server')
      expect((err as ProviderError).message).toContain('Provider returned error')

      body = { error: { message: "This model's maximum context length is 8192 tokens" } }
      const ctxErr = await collect(srv.baseUrl, false).catch((e: unknown) => e)
      expect((ctxErr as ProviderError).kind).toBe('context_length')
    } finally {
      srv.close()
    }
  })

  test('reasoning_content round-trips on assistant messages and fetchOpenAiModels reads context_window (D-87)', async () => {
    const wire = toOpenAiMessages([
      { role: 'user', content: 'hi' },
      {
        role: 'assistant',
        content: null,
        reasoning_content: 'Need to call echo.',
        tool_calls: [{ id: 'c1', type: 'function', function: { name: 'echo', arguments: '{}' } }],
      },
      { role: 'tool', tool_call_id: 'c1', content: 'ok' },
      { role: 'assistant', content: 'done' },
    ])
    expect(wire[1]?.reasoning_content).toBe('Need to call echo.')
    expect(wire[3]?.reasoning_content).toBeUndefined()

    const srv = await serve((res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          object: 'list',
          data: [
            {
              id: 'deepseek-flash',
              context_window: 1048576,
              input_modalities: ['text', 'image'],
              effort: { supported_levels: ['low', 'high', 'max'] },
            },
          ],
        }),
      )
    })
    try {
      const models = await fetchOpenAiModels({ providerId: 'openai-compat:ds', baseUrl: srv.baseUrl })
      expect(models).toHaveLength(1)
      expect(models[0]?.context).toBe(1048576)
      expect(models[0]?.caps).toEqual(['vision', 'reasoning', 'tools'])
    } finally {
      srv.close()
    }
  })
})
