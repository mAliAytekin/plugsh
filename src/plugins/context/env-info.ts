import fs from 'node:fs'
import os from 'node:os'
import type { Context } from 'cordis'

export function detectDefaultShell(): string {
  if (process.platform === 'win32') {
    return 'powershell.exe'
  }
  return fs.existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh'
}

export const envInfoPlugin = {
  name: 'env-info',
  inject: ['context', 'config', 'tmp'] as const,
  apply(ctx: Context) {
    const today = new Date().toISOString().slice(0, 10)
    const shell = detectDefaultShell()
    const cwd = ctx.config.paths.workspace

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
          `- Date: ${today}`,
        ].join('\n')
      },
    })
  },
}

export default envInfoPlugin
