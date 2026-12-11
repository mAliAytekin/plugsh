import { Context, Service } from 'cordis'
import type { ProjectTrustState } from './types.ts'

export interface ConfigPaths {
  global: string
  project?: string
  workspace: string
}

export interface ConfigLoadOptions {
  scope?: 'global'
}

/**
 * Pure interface for plugin configuration access.
 * Disk I/O lives in `plugins/config-fs.ts` to keep `src/core/` isolated.
 */
export abstract class ConfigService extends Service {
  constructor(ctx: Context) {
    super(ctx, 'config')
  }

  abstract load<T extends object>(name: string, defaults: T, opts?: ConfigLoadOptions): T
  abstract save<T>(name: string, value: T, scope?: 'global' | 'project'): void
  abstract resolvePath(p: string): string
  abstract readonly paths: ConfigPaths
  abstract readonly projectTrusted: boolean
  abstract setProjectTrust(state: ProjectTrustState): void
}

declare module 'cordis' {
  interface Context {
    config: ConfigService
  }
}
