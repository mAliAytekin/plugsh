import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { bootstrap, parseArgs } from '../src/index.ts'
import type { BootstrapResult } from '../src/index.ts'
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
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-faz1b-'))
    globalDir = path.join(tmpRoot, 'dsh-home')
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
