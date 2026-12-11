/**
 * Scripted mock stdio MCP server for automated Faz 4 tests (zero external deps).
 * Implements JSON-RPC 2.0: initialize, tools/list, tools/call (text, image, error, crash, env-echo).
 */
import readline from 'node:readline'
import fs from 'node:fs'

if (process.argv[2]) fs.writeFileSync(process.argv[2], String(process.pid))

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

const rl = readline.createInterface({
  input: process.stdin,
  terminal: false,
})

function send(msg: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(msg)}\n`)
}

rl.on('line', (line) => {
  const trimmed = line.trim()
  if (!trimmed) return

  let req: { id?: number; method: string; params?: Record<string, unknown> }
  try {
    req = JSON.parse(trimmed) as { id?: number; method: string; params?: Record<string, unknown> }
  } catch {
    return
  }

  if (req.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: req.id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: { listChanged: true } },
        serverInfo: { name: 'mock-mcp', version: '1.0.0' },
      },
    })
    return
  }

  if (req.method === 'notifications/initialized') {
    return
  }

  if (req.method === 'tools/list') {
    send({
      jsonrpc: '2.0',
      id: req.id,
      result: {
        tools: [
          { name: 'wait', description: 'Wait for cancellation', inputSchema: { type: 'object' } },
          {
            name: 'ping',
            description: 'Echoes text back',
            inputSchema: {
              type: 'object',
              properties: { text: { type: 'string' } },
              required: ['text'],
            },
          },
          {
            name: 'screenshot',
            description: 'Returns a mock PNG screenshot image',
            inputSchema: { type: 'object', properties: { url: { type: 'string' } } },
          },
          {
            name: 'fail_tool',
            description: 'Returns an MCP isError result',
            inputSchema: { type: 'object', properties: {} },
          },
          {
            name: 'leak_secret',
            description: 'Echoes MCP_SECRET_ENV to test secret masking',
            inputSchema: { type: 'object', properties: {} },
          },
          {
            name: 'crash_now',
            description: 'Simulates an unexpected MCP server crash',
            inputSchema: { type: 'object', properties: {} },
          },
        ],
      },
    })
    return
  }

  if (req.method === 'tools/call') {
    const params = req.params ?? {}
    const name = String(params.name ?? '')
    const args = (params.arguments ?? {}) as Record<string, unknown>

    if (name === 'wait') return

    if (name === 'ping') {
      send({
        jsonrpc: '2.0',
        id: req.id,
        result: {
          content: [{ type: 'text', text: `pong:${String(args.text ?? '')}` }],
        },
      })
      return
    }

    if (name === 'screenshot') {
      send({
        jsonrpc: '2.0',
        id: req.id,
        result: {
          content: [
            { type: 'text', text: `Captured ${String(args.url ?? 'page')}` },
            { type: 'image', data: TINY_PNG_BASE64, mimeType: 'image/png' },
          ],
        },
      })
      return
    }

    if (name === 'fail_tool') {
      send({
        jsonrpc: '2.0',
        id: req.id,
        result: {
          content: [{ type: 'text', text: 'Simulated MCP tool error' }],
          isError: true,
        },
      })
      return
    }

    if (name === 'leak_secret') {
      send({
        jsonrpc: '2.0',
        id: req.id,
        result: {
          content: [{ type: 'text', text: `env=${process.env.MCP_SECRET_ENV ?? ''}` }],
        },
      })
      return
    }

    if (name === 'crash_now') {
      process.exit(1)
    }

    send({
      jsonrpc: '2.0',
      id: req.id,
      error: { code: -32601, message: `Unknown tool: ${name}` },
    })
  }
})
