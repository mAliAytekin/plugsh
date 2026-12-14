import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { startMockLlm } from './mock-llm.ts'

const target = process.argv[2]
if (!target) throw new Error('Kullanım: npm run smoke:binary -- <binary yolu>')
const executable = path.resolve(target)
const mock = await startMockLlm()
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plugsh-binary-'))
try {
  const workspace = path.join(root, 'workspace')
  const globalDir = path.join(root, 'global')
  const configs = path.join(globalDir, 'plugins')
  const ext = path.join(workspace, '.plugsh', 'ext')
  fs.mkdirSync(configs, { recursive: true })
  fs.mkdirSync(ext, { recursive: true })
  fs.writeFileSync(path.join(workspace, 'check.txt'), 'Paket doğrulandı.')
  fs.writeFileSync(path.join(configs, 'ollama.json'), JSON.stringify({ baseUrl: mock.baseUrl }))
  fs.writeFileSync(path.join(configs, 'harness.json'), JSON.stringify({
    profiles: { review: { plugins: ['context-manager', 'ollama', 'permissions', 'tools-base', 'agent-loop', 'identity', 'mcp', 'ext'] } },
  }))

  const pidFile = path.join(root, 'mcp.pid')
  fs.writeFileSync(path.join(configs, 'mcp.json'), JSON.stringify({
    servers: { sample: {
      command: process.execPath, args: [path.resolve('test/mock-mcp.ts'), pidFile], tags: ['read'],
    } },
  }))

  const plugin = `import { basename } from 'node:path'
export default {
  name: 'package-check', inject: ['tools'],
  apply(ctx: { tools: { register(tool: object): void } }) {
    ctx.tools.register({ name: 'package_check', description: 'Check the module directory',
      parameters: { type: 'object' }, tags: ['read'], execute: () => basename(import.meta.dir) })
  }
}`
  fs.writeFileSync(path.join(ext, 'package-check.ts'), plugin)
  const workspaceKey = fs.realpathSync(workspace).split(path.sep).join('/')
  fs.writeFileSync(path.join(globalDir, 'trust.json'), JSON.stringify({
    projects: { [workspaceKey]: { trustedAt: Date.now(), pluginHashes: {},
      extHashes: { '.plugsh/ext/package-check.ts': crypto.createHash('sha256').update(plugin).digest('hex') } } },
  }))

  mock.enqueue(
    { type: 'tool_calls', calls: [
      { id: 'read', name: 'read_file', arguments: { path: 'check.txt' } },
      { id: 'ext', name: 'package_check', arguments: {} },
    ] },
    { type: 'text', chunks: ['Tamam.'] },
  )
  const child = Bun.spawn([executable, '--cwd', workspace, '--profile=review', '-p', 'check.txt oku'], {
    env: { ...process.env, PLUGSH_HOME: globalDir }, stdout: 'pipe', stderr: 'pipe', timeout: 30_000,
  })
  const [code, stdout, stderr] = await Promise.all([
    child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
  ])
  assert.equal(code, 0, stderr)
  const mcpPid = Number(fs.readFileSync(pidFile, 'utf8'))
  assert.ok(Number.isInteger(mcpPid) && mcpPid > 0)
  assert.throws(() => process.kill(mcpPid, 0), { code: 'ESRCH' })
  assert.match(stdout, /Tamam/)
  assert.equal(mock.chatRequests.length, 2)
  const tools = mock.chatRequests[0]!.body.tools as { function: { name: string } }[]
  assert.ok(tools.some((tool) => tool.function.name === 'package_check'))
  assert.ok(!tools.some((tool) => tool.function.name === 'write_file'))
  const messages = mock.chatRequests[1]!.body.messages as { role: string; content: string }[]
  const results = messages.filter((msg) => msg.role === 'tool')
  assert.match(results[0]!.content, /Paket doğrulandı/)
  assert.equal(results[1]!.content, 'ext')
  console.log(`Paket doğrulandı: ${path.basename(executable)}`)
} finally {
  await mock.close()
  fs.rmSync(root, { recursive: true, force: true })
}
