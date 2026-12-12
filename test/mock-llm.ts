import http from 'node:http'

export interface MockToolCallSpec {
  id?: string
  name: string
  /** May be an object (Ollama native) or raw JSON string (OpenAI SSE or malformed test). */
  arguments: Record<string, unknown> | string
}

export type MockTurnScenario =
  | {
      type: 'text'
      chunks: string[]
      reasoningChunks?: string[]
      delayMs?: number
      finishReason?: string
      usage?: { prompt: number; completion: number }
    }
  | {
      type: 'tool_calls'
      text?: string
      calls: MockToolCallSpec[]
      delayMs?: number
      usage?: { prompt: number; completion: number }
    }
  | {
      type: 'http_error'
      status: number
      body?: string
      retryAfter?: string
    }
  | {
      type: 'mid_stream_disconnect'
      chunks: string[]
      toolCallsBeforeDrop?: MockToolCallSpec[]
    }

export interface MockModelSpec {
  name: string
  capabilities?: string[]
  supportedParameters?: string[]
  contextLength?: number
  topProviderContextLength?: number
  inputModalities?: string[]
  pricingPrompt?: string
  showDelayMs?: number
  remoteHost?: string
}

export interface RecordedRequest {
  method: string
  path: string
  headers: http.IncomingHttpHeaders
  body: Record<string, unknown>
}

export interface MockLlmServer {
  readonly baseUrl: string
  readonly requests: RecordedRequest[]
  readonly chatRequests: RecordedRequest[]
  enqueue(...scenarios: MockTurnScenario[]): void
  reset(): void
  close(): Promise<void>
}

export interface MockLlmOptions {
  protocol?: 'ollama' | 'openai'
  models?: MockModelSpec[]
  discoveryDelayMs?: number
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function writeOllamaChunk(res: http.ServerResponse, payload: Record<string, unknown>): void {
  res.write(`${JSON.stringify(payload)}\n`)
}

function writeSseData(res: http.ServerResponse, payload: Record<string, unknown> | '[DONE]'): void {
  if (payload === '[DONE]') {
    res.write('data: [DONE]\n\n')
    return
  }
  res.write(`data: ${JSON.stringify(payload)}\n\n`)
}

function argsToString(raw: Record<string, unknown> | string): string {
  return typeof raw === 'string' ? raw : JSON.stringify(raw)
}

/**
 * Scripted mock LLM HTTP server supporting both Ollama NDJSON (Faz 1a)
 * and OpenAI-compatible SSE (Faz 1b / 1c).
 */
export async function startMockLlm(options: MockLlmOptions = {}): Promise<MockLlmServer> {
  const protocol = options.protocol ?? 'ollama'
  const models: MockModelSpec[] = options.models ?? [
    {
      name: protocol === 'openai' ? 'openai/gpt-4o-mini' : 'mock-coder:7b',
      capabilities: ['completion', 'tools'],
      contextLength: 32768,
    },
  ]
  const queue: MockTurnScenario[] = []
  const requests: RecordedRequest[] = []
  const chatRequests: RecordedRequest[] = []

  const server = http.createServer(async (req, res) => {
    const urlPath = (req.url ?? '/').split('?')[0] ?? '/'
    const chunks: Buffer[] = []
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    }
    const rawBody = Buffer.concat(chunks).toString('utf8')
    let parsedBody: Record<string, unknown> = {}
    if (rawBody.trim()) {
      try {
        parsedBody = JSON.parse(rawBody) as Record<string, unknown>
      } catch {
        parsedBody = {}
      }
    }

    const recorded: RecordedRequest = {
      method: req.method ?? 'GET',
      path: urlPath,
      headers: req.headers,
      body: parsedBody,
    }
    requests.push(recorded)

    // --- Ollama protocol ---
    if (req.method === 'GET' && urlPath === '/api/tags') {
      if (options.discoveryDelayMs) {
        await delay(options.discoveryDelayMs)
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          models: models.map((m) => ({
            name: m.name,
            model: m.name,
            ...(m.capabilities ? { capabilities: m.capabilities } : {}),
            ...(m.contextLength ? { details: { context_length: m.contextLength } } : {}),
            ...(m.remoteHost ? { remote_host: m.remoteHost } : {}),
          })),
        }),
      )
      return
    }

    if (req.method === 'POST' && urlPath === '/api/show') {
      const target = models.find((m) => m.name === parsedBody.model)
      if (!target) {
        res.writeHead(404, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: 'model not found' }))
        return
      }
      if (target.showDelayMs) await delay(target.showDelayMs)
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          capabilities: target.capabilities ?? ['completion', 'tools'],
          model_info: {
            'general.context_length': target.contextLength ?? 32768,
          },
          ...(target.remoteHost ? { remote_host: target.remoteHost } : {}),
        }),
      )
      return
    }

    if (req.method === 'POST' && urlPath === '/api/chat') {
      chatRequests.push(recorded)
      const scenario = queue.shift()
      if (!scenario) {
        res.writeHead(500, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: 'mock-llm: senaryo kuyruğu boş' }))
        return
      }

      if (scenario.type === 'http_error') {
        const headers: Record<string, string> = { 'content-type': 'application/json' }
        if (scenario.retryAfter) headers['retry-after'] = scenario.retryAfter
        res.writeHead(scenario.status, headers)
        res.end(scenario.body ?? JSON.stringify({ error: `HTTP ${scenario.status}` }))
        return
      }

      res.writeHead(200, { 'content-type': 'application/x-ndjson' })

      if (scenario.type === 'mid_stream_disconnect') {
        for (const textChunk of scenario.chunks) {
          writeOllamaChunk(res, {
            message: { role: 'assistant', content: textChunk },
            done: false,
          })
        }
        if (scenario.toolCallsBeforeDrop && scenario.toolCallsBeforeDrop.length > 0) {
          writeOllamaChunk(res, {
            message: {
              role: 'assistant',
              content: '',
              tool_calls: scenario.toolCallsBeforeDrop.map((tc) => ({
                id: tc.id,
                function: { name: tc.name, arguments: tc.arguments },
              })),
            },
            done: false,
          })
        }
        res.end()
        return
      }

      if (scenario.type === 'text') {
        for (const textChunk of scenario.chunks) {
          if (scenario.delayMs) {
            await delay(scenario.delayMs)
            if (res.writableEnded || res.destroyed) return
          }
          writeOllamaChunk(res, {
            message: { role: 'assistant', content: textChunk },
            done: false,
          })
        }
        writeOllamaChunk(res, {
          message: { role: 'assistant', content: '' },
          done: true,
          done_reason: scenario.finishReason ?? 'stop',
          prompt_eval_count: scenario.usage?.prompt ?? 50,
          eval_count: scenario.usage?.completion ?? 20,
        })
        res.end()
        return
      }

      if (scenario.type === 'tool_calls') {
        if (scenario.delayMs) {
          await delay(scenario.delayMs)
          if (res.writableEnded || res.destroyed) return
        }
        if (scenario.text) {
          writeOllamaChunk(res, {
            message: { role: 'assistant', content: scenario.text },
            done: false,
          })
        }
        writeOllamaChunk(res, {
          message: {
            role: 'assistant',
            content: '',
            tool_calls: scenario.calls.map((tc) => ({
              id: tc.id,
              function: { name: tc.name, arguments: tc.arguments },
            })),
          },
          done: false,
        })
        writeOllamaChunk(res, {
          message: { role: 'assistant', content: '' },
          done: true,
          done_reason: 'tool_calls',
          prompt_eval_count: scenario.usage?.prompt ?? 60,
          eval_count: scenario.usage?.completion ?? 25,
        })
        res.end()
        return
      }
    }

    // --- OpenAI-compatible SSE protocol (/v1/models, /v1/chat/completions) ---
    if (req.method === 'GET' && (urlPath === '/v1/models' || urlPath === '/models')) {
      if (options.discoveryDelayMs) {
        await delay(options.discoveryDelayMs)
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          object: 'list',
          data: models.map((m) => ({
            id: m.name,
            object: 'model',
            ...(m.contextLength ? { context_length: m.contextLength } : {}),
            ...(m.topProviderContextLength
              ? { top_provider: { context_length: m.topProviderContextLength } }
              : {}),
            ...(m.capabilities ? { capabilities: m.capabilities } : {}),
            ...(m.supportedParameters ? { supported_parameters: m.supportedParameters } : {}),
            ...(m.inputModalities
              ? { architecture: { input_modalities: m.inputModalities } }
              : {}),
            ...(m.pricingPrompt ? { pricing: { prompt: m.pricingPrompt } } : {}),
          })),
        }),
      )
      return
    }

    if (
      req.method === 'POST' &&
      (urlPath === '/v1/chat/completions' || urlPath === '/chat/completions')
    ) {
      chatRequests.push(recorded)
      const scenario = queue.shift()
      if (!scenario) {
        res.writeHead(500, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'mock-llm: senaryo kuyruğu boş' } }))
        return
      }

      if (scenario.type === 'http_error') {
        const headers: Record<string, string> = { 'content-type': 'application/json' }
        if (scenario.retryAfter) headers['retry-after'] = scenario.retryAfter
        res.writeHead(scenario.status, headers)
        res.end(
          scenario.body ??
            JSON.stringify({ error: { message: `HTTP ${scenario.status}` } }),
        )
        return
      }

      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
      })

      if (scenario.type === 'mid_stream_disconnect') {
        for (const textChunk of scenario.chunks) {
          writeSseData(res, {
            choices: [{ delta: { content: textChunk }, finish_reason: null }],
          })
        }
        res.end()
        return
      }

      if (scenario.type === 'text') {
        for (const rChunk of scenario.reasoningChunks ?? []) {
          writeSseData(res, {
            choices: [{ delta: { reasoning_content: rChunk }, finish_reason: null }],
          })
        }
        for (const textChunk of scenario.chunks) {
          if (scenario.delayMs) {
            await delay(scenario.delayMs)
            if (res.writableEnded || res.destroyed) return
          }
          writeSseData(res, {
            choices: [{ delta: { content: textChunk }, finish_reason: null }],
          })
        }
        writeSseData(res, {
          choices: [{ delta: {}, finish_reason: scenario.finishReason ?? 'stop' }],
          usage: {
            prompt_tokens: scenario.usage?.prompt ?? 50,
            completion_tokens: scenario.usage?.completion ?? 20,
            total_tokens: (scenario.usage?.prompt ?? 50) + (scenario.usage?.completion ?? 20),
          },
        })
        writeSseData(res, '[DONE]')
        res.end()
        return
      }

      if (scenario.type === 'tool_calls') {
        if (scenario.delayMs) {
          await delay(scenario.delayMs)
          if (res.writableEnded || res.destroyed) return
        }
        if (scenario.text) {
          writeSseData(res, {
            choices: [{ delta: { content: scenario.text }, finish_reason: null }],
          })
        }
        // Stream each tool call in 2 fragments to verify SSE index assembly
        scenario.calls.forEach((tc, idx) => {
          const serialized = argsToString(tc.arguments)
          const mid = Math.max(1, Math.floor(serialized.length / 2))
          writeSseData(res, {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: idx,
                      id: tc.id ?? `call_sse_${idx}`,
                      type: 'function',
                      function: {
                        name: tc.name,
                        arguments: serialized.slice(0, mid),
                      },
                    },
                  ],
                },
                finish_reason: null,
              },
            ],
          })
          if (mid < serialized.length) {
            writeSseData(res, {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: idx,
                        function: {
                          arguments: serialized.slice(mid),
                        },
                      },
                    ],
                  },
                  finish_reason: null,
                },
              ],
            })
          }
        })
        writeSseData(res, {
          choices: [{ delta: {}, finish_reason: 'tool_calls' }],
          usage: {
            prompt_tokens: scenario.usage?.prompt ?? 60,
            completion_tokens: scenario.usage?.completion ?? 25,
            total_tokens: (scenario.usage?.prompt ?? 60) + (scenario.usage?.completion ?? 25),
          },
        })
        writeSseData(res, '[DONE]')
        res.end()
        return
      }
    }

    res.writeHead(404)
    res.end('Not found')
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })

  const addr = server.address()
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind mock LLM server')
  }

  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    requests,
    chatRequests,
    enqueue(...scenarios: MockTurnScenario[]) {
      queue.push(...scenarios)
    },
    reset() {
      queue.length = 0
      requests.length = 0
      chatRequests.length = 0
    },
    close() {
      return new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections?.()
      })
    },
  }
}
