import { describe, expect, test } from 'bun:test'
import { Context } from 'cordis'
import { AgentRegistry } from '../src/core/agents.ts'
import { CommandRegistry } from '../src/core/commands.ts'
import { PluginManager } from '../src/core/plugins.ts'
import { ToolRegistry } from '../src/core/registry.ts'
import type { ToolCall, ToolContext } from '../src/core/types.ts'

function makeToolContext(): ToolContext {
  return {
    signal: new AbortController().signal,
    cwd: '/tmp',
    agent: 'build',
    callId: 'call_1',
  }
}

describe('Core registries & hot-unload', () => {
  test('disabling a plugin removes its tools, commands (with aliases), and agents', async () => {
    const ctx = new Context()
    await ctx.use(PluginManager)
    await ctx.use(ToolRegistry)
    await ctx.use(CommandRegistry)
    await ctx.use(AgentRegistry)

    ctx.plugins.register({
      name: 'sample-plugin',
      component: {
        name: 'sample-plugin',
        inject: ['tools', 'commands', 'agents'],
        apply(c: Context) {
          c.tools.register({
            name: 'sample_read',
            description: 'Read sample data',
            parameters: { type: 'object', properties: {} },
            tags: ['read'],
            execute: () => 'ok',
          })
          c.commands.register({
            name: 'sample',
            aliases: ['smp'],
            description: 'Sample command',
            run: () => ({ prompt: 'ran sample' }),
          })
          c.agents.register({
            name: 'sample-agent',
            description: 'Sample subagent',
            mode: 'subagent',
            prompt: 'You are a sample agent.',
          })
        },
      },
    })

    await ctx.plugins.enable('sample-plugin')
    expect(ctx.tools.get('sample_read')).toBeDefined()
    expect(ctx.commands.get('sample')).toBeDefined()
    expect(ctx.commands.get('smp')).toBeDefined()
    expect(ctx.agents.get('sample-agent')).toBeDefined()

    const cmdResult = await ctx.commands.execute('/smp arg1')
    expect(cmdResult).toEqual({ prompt: 'ran sample' })

    // Hot-unload: every registration created via ctx.effect must disappear
    await ctx.plugins.disable('sample-plugin')
    expect(ctx.tools.get('sample_read')).toBeUndefined()
    expect(ctx.tools.list()).toHaveLength(0)
    expect(ctx.commands.get('sample')).toBeUndefined()
    expect(ctx.commands.get('smp')).toBeUndefined()
    expect(ctx.commands.list()).toHaveLength(0)
    expect(ctx.agents.get('sample-agent')).toBeUndefined()
    expect(ctx.agents.list()).toHaveLength(0)
  })

  test('ToolRegistry enforces profile policy, fail-closed gate, and returns errors to model', async () => {
    const ctx = new Context()
    await ctx.use(ToolRegistry)

    ctx.tools.register({
      name: 'read_item',
      description: 'Read item',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' } },
        required: ['path'],
      },
      tags: ['read'],
      execute: (args: { path: string }) => `read:${args.path}`,
    })
    ctx.tools.register({
      name: 'write_item',
      description: 'Write item',
      parameters: { type: 'object', properties: {} },
      tags: ['read', 'write'],
      execute: () => 'written',
    })

    // Without permission gate: read-only succeeds, write fails closed (D-63)
    const readCall: ToolCall = {
      id: 'c1',
      type: 'function',
      function: { name: 'read_item', arguments: JSON.stringify({ path: 'a.txt' }) },
    }
    const readRes = await ctx.tools.invoke(readCall, makeToolContext())
    expect(readRes).toEqual({ content: 'read:a.txt' })
    const emptyScope = await ctx.tools.invoke(readCall, { ...makeToolContext(), allowedTools: [] })
    expect(emptyScope.isError).toBe(true)

    const writeCall: ToolCall = {
      id: 'c2',
      type: 'function',
      function: { name: 'write_item', arguments: '{}' },
    }
    const writeDenied = await ctx.tools.invoke(writeCall, makeToolContext())
    expect(writeDenied.isError).toBe(true)
    expect(writeDenied.content).toContain('Permission layer is not loaded')

    // Malformed JSON returns error ToolResult instead of throwing
    const badJsonCall: ToolCall = {
      id: 'c3',
      type: 'function',
      function: { name: 'read_item', arguments: '{broken' },
    }
    const badJsonRes = await ctx.tools.invoke(badJsonCall, makeToolContext())
    expect(badJsonRes.isError).toBe(true)

    // Missing required field returns error ToolResult
    const missingArgCall: ToolCall = {
      id: 'c4',
      type: 'function',
      function: { name: 'read_item', arguments: '{}' },
    }
    const missingArgRes = await ctx.tools.invoke(missingArgCall, makeToolContext())
    expect(missingArgRes.isError).toBe(true)
    expect(missingArgRes.content).toContain('path')

    // Profile policy tags: ['read'] hides [read, write] tool from list and blocks invoke (D-31)
    ctx.tools.setProfilePolicy({ tags: ['read'] })
    expect(ctx.tools.list().map((t) => t.name)).toEqual(['read_item'])
    const blockedRes = await ctx.tools.invoke(writeCall, makeToolContext())
    expect(blockedRes.isError).toBe(true)
    expect(blockedRes.content).toContain('Unknown tool')
  })

  test('PluginManager rejects disabling a required plugin', async () => {
    const ctx = new Context()
    await ctx.use(PluginManager)

    ctx.plugins.register({
      name: 'core-guard',
      required: true,
      component: { name: 'core-guard', apply() {} },
    })
    await ctx.plugins.enable('core-guard')
    expect(ctx.plugins.disable('core-guard')).rejects.toThrow('Zorunlu eklenti kapatılamaz')
  })
})
