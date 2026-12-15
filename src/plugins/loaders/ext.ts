import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Component, Context } from 'cordis'
import { t } from '../../core/i18n.ts'
import type { HarnessConfig } from '../../core/types.ts'
import { ConfigFsService } from '../config-fs.ts'

interface DiscoveredExt {
  name: string
  absPath: string
  approved?: { source: string; hash: string }
}

/**
 * Runtime loader for external TypeScript/JavaScript plugins in `.plugsh/ext/*.ts` (D-17, D-26).
 * Works even inside a `bun build --compile` single-file binary.
 * Global ext files are always trusted; project ext files require both project trust AND hash approval.
 */
export const extLoaderPlugin = {
  name: 'ext',
  inject: ['config', 'plugins', 'ui'] as const,
  async apply(ctx: Context) {
    const harness = ctx.config.load<Partial<HarnessConfig>>('harness', {
      ext: { enabled: true },
    })
    if (harness.ext?.enabled === false) {
      return
    }

    const configFs = ctx.config instanceof ConfigFsService ? ctx.config : undefined
    const discovered = new Map<string, DiscoveredExt>()

    const scanDir = (dir: string, requireHashApproval: boolean) => {
      if (!fs.existsSync(dir)) return
      for (const entry of fs.readdirSync(dir).sort()) {
        if (!entry.endsWith('.ts') && !entry.endsWith('.js')) continue
        const absPath = path.resolve(path.join(dir, entry))
        if (!fs.statSync(absPath).isFile()) continue
        const approved = requireHashApproval ? configFs?.readApprovedProjectExt(absPath) : undefined
        if (requireHashApproval && !approved) continue
        const name = path.basename(entry, path.extname(entry))
        discovered.set(name, { name, absPath, approved })
      }
    }

    scanDir(path.join(ctx.config.paths.global, 'ext'), false)
    if (ctx.config.paths.project) {
      scanDir(path.join(ctx.config.paths.project, 'ext'), true)
    }

    const loadedNames: string[] = []
    for (const item of discovered.values()) {
      try {
        let specifier: string
        if (item.approved) {
          // Keep the original module directory for relative imports. Execute the verified bytes.
          const { hash, source } = item.approved
          specifier = `${item.absPath}?plugsh=${hash}`
          const loader = item.absPath.endsWith('.ts') ? 'ts' : 'js'
          Bun.plugin({
            name: 'plugsh-approved-ext',
            setup(builder) {
              builder.module(specifier, () => ({ contents: source, loader }))
            },
          })
        } else {
          specifier = `${pathToFileURL(item.absPath).href}?t=${fs.statSync(item.absPath).mtimeMs}`
        }
        const mod = (await import(specifier)) as { default?: Component }
        const component = mod.default
        if (
          !component ||
          (typeof component !== 'function' && typeof component !== 'object')
        ) {
          ctx.ui.warn(t(ctx, 'loaders.ext.no_default', { path: item.absPath }))
          continue
        }

        const pluginName =
          typeof component === 'object' && 'name' in component && component.name
            ? String(component.name)
            : item.name

        ctx.plugins.register({
          name: pluginName,
          component,
          source: 'ext',
        })
        await ctx.plugins.enable(pluginName)
        loadedNames.push(pluginName)
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        ctx.ui.error(t(ctx, 'loaders.ext.load_failed', { name: item.name, error: msg }))
      }
    }

    // Disposing the `ext` loader cleanly disables every external plugin it loaded
    ctx.effect(() => {
      return async () => {
        for (const name of loadedNames) {
          try {
            await ctx.plugins.disable(name)
          } catch {
            // Ignore cleanup errors
          }
        }
      }
    }, 'ext.loaded-cleanup')
  },
}

export default extLoaderPlugin
