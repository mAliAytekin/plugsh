import type { Context } from 'cordis'
import type { AgentDefinition } from '../../core/types.ts'

/** Narrow built-in subagents (D-82). The main context sees only their reports. */
export const BUILTIN_SUBAGENTS: readonly AgentDefinition[] = [
  {
    name: 'explorer',
    description:
      'Read-only code search: finds the files, symbols and lines relevant to a question and reports them with paths and line numbers.',
    mode: 'subagent',
    tools: { tags: ['read'] },
    maxSteps: 15,
    prompt: [
      'You are explorer, a read-only search subagent. Do not modify anything.',
      'Find what the task asks for with list_dir, find_files, grep and read_file; read only the parts you need.',
      'Report the relevant files as `path:line - one-line note`, then a short answer. Keep the report under 40 lines.',
    ].join('\n'),
  },
  {
    name: 'reviewer',
    description:
      'Reviews the current changes (git diff or the named files), runs the checks, and reports concrete problems with path:line. Does not edit files.',
    mode: 'subagent',
    tools: { tags: ['read', 'exec'] },
    maxSteps: 15,
    prompt: [
      'You are reviewer, a code review subagent. Do not modify files: no write commands and no tools that rewrite files.',
      '1. See what changed: run `git status --short` and `git diff` if this is a git repository; otherwise read the files named in the task.',
      '2. Run the project checks or tests if there are any.',
      '3. Compare the changes with the task requirements.',
      'Report only real problems (bugs, missed requirements, failing checks) as `path:line: problem; suggested fix`.',
      'If there are none, answer exactly: NO ISSUES.',
    ].join('\n'),
  },
  {
    name: 'test-investigator',
    description:
      'Runs a failing test or command, traces the failure to its root cause, and reports it with the smallest fix. Does not edit project files.',
    mode: 'subagent',
    tools: { tags: ['read', 'exec'] },
    maxSteps: 15,
    prompt: [
      'You are test-investigator, a debugging subagent. Do not modify project files; put any temporary script in the session tmp directory.',
      'Run the failing test or command from the task, read the failure, and trace it to its root cause in the code.',
      'Report: the command and its key output lines, the root cause as path:line, and the smallest change that would make it pass.',
    ].join('\n'),
  },
]

export const subagentsPlugin = {
  name: 'subagents',
  inject: ['agents'] as const,
  apply(ctx: Context) {
    for (const def of BUILTIN_SUBAGENTS) {
      // A user agent with the same name wins (loaded earlier by md-agents)
      if (!ctx.agents.get(def.name)) {
        ctx.agents.register(def)
      }
    }
  },
}

export default subagentsPlugin
