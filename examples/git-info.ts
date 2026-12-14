import { execSync } from 'node:child_process'

interface MinimalContext {
  config: { paths: { workspace: string } }
  ui: {
    c: { magenta(s: string): string; yellow(s: string): string }
    info(s: string): void
    registerHeaderWidget(w: { id: string; order?: number; render(): string | undefined }): () => void
  }
  context: {
    registerPromptSection(s: {
      id: string
      kind: 'static' | 'dynamic'
      order?: number
      provide(): string | undefined
    }): () => void
  }
  commands: {
    register(c: { name: string; description: string; run(): void }): () => void
  }
  on(event: string, fn: () => void): () => void
}

/**
 * Example external plugin (`.plugsh/ext/git-info.ts`).
 * Demonstrates runtime loading with zero `cordis` import (works inside compiled `plugsh` binary).
 */
export default {
  name: 'git-info',
  inject: ['ui', 'context', 'commands', 'config'],
  apply(ctx: MinimalContext) {
    const cwd = ctx.config.paths.workspace
    let branch = ''
    let dirty = false

    const refresh = () => {
      try {
        branch = execSync('git rev-parse --abbrev-ref HEAD', {
          cwd,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        }).trim()
        const status = execSync('git status --porcelain', {
          cwd,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        }).trim()
        dirty = status.length > 0
      } catch {
        branch = ''
        dirty = false
      }
    }

    refresh()
    ctx.on('repl:before-prompt', refresh)

    ctx.ui.registerHeaderWidget({
      id: 'git',
      order: 30,
      render: () => {
        if (!branch) return undefined
        const mark = dirty ? ctx.ui.c.yellow('*') : ''
        return `${ctx.ui.c.magenta(`⎇ ${branch}`)}${mark}`
      },
    })

    ctx.context.registerPromptSection({
      id: 'git-status',
      kind: 'dynamic',
      order: 50,
      provide: () => (branch ? `git branch: ${branch}${dirty ? ' (dirty)' : ' (clean)'}` : undefined),
    })

    ctx.commands.register({
      name: 'git',
      description: 'Mevcut git dalı ve çalışma ağacı durumunu gösterir',
      run: () => {
        refresh()
        ctx.ui.info(branch ? `Git dalı: ${branch}${dirty ? ' (değişiklik var)' : ' (temiz)'}` : 'Git deposu değil.')
      },
    })
  },
}
