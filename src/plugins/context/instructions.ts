import fs from 'node:fs'
import path from 'node:path'
import type { Context } from 'cordis'

const PROJECT_CANDIDATES = ['AGENTS.md', 'CLAUDE.md']

interface CachedFile {
  path: string
  mtimeMs: number
  text: string
}

function readCachedIfChanged(
  filePath: string,
  prev: CachedFile | undefined,
): CachedFile | undefined {
  if (!fs.existsSync(filePath)) return undefined
  try {
    const stat = fs.statSync(filePath)
    if (!stat.isFile()) return undefined
    if (prev && prev.path === filePath && prev.mtimeMs === stat.mtimeMs) {
      return prev
    }
    const text = fs.readFileSync(filePath, 'utf8').trim()
    return { path: filePath, mtimeMs: stat.mtimeMs, text }
  } catch {
    return undefined
  }
}

export const instructionsPlugin = {
  name: 'instructions',
  inject: ['context', 'config'] as const,
  apply(ctx: Context) {
    // Plain-text instructions are safe even in untrusted projects (config.md, D-66).
    const globalFile = path.join(ctx.config.paths.global, 'AGENTS.md')
    const workspace = ctx.config.paths.workspace

    let cachedGlobal: CachedFile | undefined
    let cachedProject: (CachedFile & { filename: string }) | undefined

    ctx.context.registerPromptSection({
      id: 'instructions',
      kind: 'static',
      order: 20,
      provide() {
        const blocks: string[] = []

        // 1. Global dsh instructions (`~/.dev-shell-harness/AGENTS.md`)
        cachedGlobal = readCachedIfChanged(globalFile, cachedGlobal)
        if (cachedGlobal && cachedGlobal.text.length > 0) {
          blocks.push(`## Global Instructions (dsh AGENTS.md)\n\n${cachedGlobal.text}`)
        }

        // 2. Project instructions (`<workspace>/AGENTS.md` or fallback `CLAUDE.md`)
        let nextProject: (CachedFile & { filename: string }) | undefined
        for (const filename of PROJECT_CANDIDATES) {
          const fullPath = path.join(workspace, filename)
          const loaded = readCachedIfChanged(
            fullPath,
            cachedProject?.filename === filename ? cachedProject : undefined,
          )
          if (loaded && loaded.text.length > 0) {
            nextProject = { ...loaded, filename }
            break
          }
        }
        cachedProject = nextProject
        if (cachedProject) {
          blocks.push(`## Project Instructions (${cachedProject.filename})\n\n${cachedProject.text}`)
        }

        return blocks.length > 0 ? blocks.join('\n\n') : undefined
      },
    })
  },
}

export default instructionsPlugin
