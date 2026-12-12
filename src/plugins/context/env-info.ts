import fs from 'node:fs'
import os from 'node:os'
import type { Context } from 'cordis'
import { detectTestCommand } from '../agent/checks.ts'

export interface EnvInfoConfig {
  /** Project test command; empty means detect it from the workspace (D-78). */
  testCommand: string
}

export const DEFAULT_ENV_INFO_CONFIG: EnvInfoConfig = {
  testCommand: '',
}

export function detectDefaultShell(): string {
  if (process.platform === 'win32') {
    return 'powershell.exe'
  }
  return fs.existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh'
}

/** The configured test command, or the detected one (D-78). */
export function resolveTestCommand(ctx: Context): string | undefined {
  const cfg = ctx.config.load('env-info', DEFAULT_ENV_INFO_CONFIG)
  const configured = cfg.testCommand.trim()
  return configured || detectTestCommand(ctx.config.paths.workspace)
}

export const envInfoPlugin = {
  name: 'env-info',
  inject: ['context', 'config', 'tmp'] as const,
  apply(ctx: Context) {
    const today = new Date().toISOString().slice(0, 10)
    const shell = detectDefaultShell()
    const cwd = ctx.config.paths.workspace
    // Computed once so the static prompt stays cacheable
    const testCommand = resolveTestCommand(ctx)

    ctx.context.registerPromptSection({
      id: 'env-info',
      kind: 'static',
      order: 10,
      provide() {
        return [
          '## Environment',
          `- OS: ${process.platform} (${os.arch()})`,
          `- Shell: ${shell}`,
          `- Workspace: ${cwd}`,
          `- Session tmp directory: ${ctx.tmp.root}`,
          ...(testCommand ? [`- Test command: ${testCommand}`] : []),
          `- Date: ${today}`,
        ].join('\n')
      },
    })
  },
}

export default envInfoPlugin
