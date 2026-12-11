import { Context, Service } from 'cordis'

/**
 * Pure interface for per-session temporary output storage (D-41).
 * Disk I/O lives in `plugins/config-fs.ts` to keep `src/core/` isolated.
 */
export abstract class TmpService extends Service {
  constructor(ctx: Context) {
    super(ctx, 'tmp')
  }

  abstract readonly root: string
  abstract dir(sub?: string): string
  abstract write(name: string, content: string | Uint8Array, sub?: string): Promise<string>
  abstract contains(p: string): boolean
}

declare module 'cordis' {
  interface Context {
    tmp: TmpService
  }
}
