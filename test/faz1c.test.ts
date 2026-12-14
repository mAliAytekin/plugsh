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

describe('Faz 1c: OpenRouter provider & model discovery', () => {
  let tmpRoot: string
  let globalDir: string
  let workspaceDir: string
  let mockOpenRouter: MockLlmServer
  const savedOrKey = process.env.OPENROUTER_API_KEY

  beforeEach(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'plugsh-faz1c-'))
    globalDir = path.join(tmpRoot, 'plugsh-home')
    workspaceDir = path.join(tmpRoot, 'workspace')
    fs.mkdirSync(workspaceDir, { recursive: true })

    mockOpenRouter = await startMockLlm({
      protocol: 'openai',
      models: [
        {
          name: 'anthropic/claude-sonnet-4',
          contextLength: 200000,
          topProviderContextLength: 200000,
          supportedParameters: ['tools', 'reasoning', 'temperature'],
          inputModalities: ['text', 'image'],
          pricingPrompt: '0.000003',
        },
        {
          name: 'qwen/qwen3-coder',
          contextLength: 262144,
          topProviderContextLength: 131072,
          supportedParameters: ['tools'],
          inputModalities: ['text'],
          pricingPrompt: '0.0000004',
        },
        {
          name: 'meta-llama/llama-3-8b',
          contextLength: 8192,
          supportedParameters: ['temperature'],
          inputModalities: ['text'],
          pricingPrompt: '0.0000001',
        },
      ],
    })

    process.env.OPENROUTER_API_KEY = 'sk-or-v1-secret-test-key'

    writeGlobalPluginConfig(globalDir, 'harness', {
      defaultProfile: 'default',
      defaultMode: 'build',
      profiles: {
        default: {
          plugins: [
            'openrouter',
            'router',
            'context-manager',
            'env-info',
            'truncate',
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

    writeGlobalPluginConfig(globalDir, 'openrouter', {
      baseUrl: `${mockOpenRouter.baseUrl}/v1`,
      apiKeyEnv: 'OPENROUTER_API_KEY',
      appTitle: 'plugsh-test',
      referer: 'https://plugsh.local',
      discover: true,
      include: ['anthropic/*', 'qwen/*'],
      provider: { order: ['Anthropic'], allow_fallbacks: true },
      reasoning: { effort: 'medium' },
      stream: true,
    })

    writeGlobalPluginConfig(globalDir, 'router', {
      models: [],
      stickToPrevious: true,
      fallback: true,
      outputReserve: 8000,
    })
  })

  afterEach(async () => {
    if (savedOrKey === undefined) {
      delete process.env.OPENROUTER_API_KEY
    } else {
      process.env.OPENROUTER_API_KEY = savedOrKey
    }
    await mockOpenRouter.close()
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

  test('discovers capabilities, context_length, cheap tag, and filters by include patterns', async () => {
    const { ctx } = await boot(['--yes'])

    // Trigger route so discovery settles
    const routed = await ctx.llm.route({
      needs: ['tools', 'vision', 'reasoning'],
      estimatedTokens: 1000,
      agent: 'build',
    })
    expect(routed.ok).toBe(true)

    const catalog = ctx.llm.models()
    // meta-llama/* must be excluded by include: ['anthropic/*', 'qwen/*']
    expect(catalog.map((m) => m.model)).toEqual([
      'anthropic/claude-sonnet-4',
      'qwen/qwen3-coder',
    ])

    const claude = catalog.find((m) => m.model === 'anthropic/claude-sonnet-4')!
    expect(claude.context).toBe(200000)
    expect(claude.caps).toEqual(['tools', 'reasoning', 'vision'])
    expect(claude.local).toBe(false)
    expect(claude.tags).toBeUndefined()

    const qwen = catalog.find((m) => m.model === 'qwen/qwen3-coder')!
    // top_provider.context_length (131072) < context_length (262144) -> uses smaller safe window
    expect(qwen.context).toBe(131072)
    expect(qwen.caps).toEqual(['tools'])
    expect(qwen.tags).toContain('cheap')
    expect(qwen.local).toBe(false)

    // Never satisfies require: ['local']
    const localCheck = await ctx.llm.route({
      needs: ['tools'],
      require: ['local'],
      estimatedTokens: 100,
      agent: 'build',
    })
    expect(localCheck.ok).toBe(false)
    if (!localCheck.ok) {
      expect(localCheck.reason).toBe('require')
    }
  })

  test('sends HTTP-Referer, X-Title, provider preference, reasoning param, and masks API key', async () => {
    mockOpenRouter.enqueue({
      type: 'text',
      chunks: ['OpenRouter yanıtı tamam.'],
    })

    const { ctx } = await boot(['--yes'])
    const res = await ctx.agent.send('merhaba openrouter')

    expect(res.stopped).toBe('done')
    expect(res.text).toBe('OpenRouter yanıtı tamam.')
    expect(mockOpenRouter.chatRequests).toHaveLength(1)

    const req = mockOpenRouter.chatRequests[0]!
    expect(req.headers.authorization).toBe('Bearer sk-or-v1-secret-test-key')
    expect(req.headers['http-referer']).toBe('https://plugsh.local')
    expect(req.headers['x-title']).toBe('plugsh-test')
    expect(req.body.provider).toEqual({ order: ['Anthropic'], allow_fallbacks: true })
    expect(req.body.reasoning).toEqual({ effort: 'medium' })

    // Secret masking (D-52)
    expect(ctx.secrets.mask('token=sk-or-v1-secret-test-key')).toBe(
      'token=[gizli: OPENROUTER_API_KEY]',
    )

    // Hot-unload drops OpenRouter models
    await ctx.plugins.disable('openrouter')
    expect(ctx.llm.models()).toHaveLength(0)
  })
})
