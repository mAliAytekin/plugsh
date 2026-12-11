import type { Context } from 'cordis'

export interface SecretMaskerConfig {
  extraEnv: string[]
}

export const DEFAULT_SECRET_MASKER_CONFIG: SecretMaskerConfig = {
  extraEnv: [],
}

/**
 * Masks known secrets in tool results at order 5 — BEFORE `truncate` (order 90)
 * writes full outputs to tmp or history (D-52).
 */
export const secretMaskerPlugin = {
  name: 'secret-masker',
  inject: ['config', 'context', 'secrets'] as const,
  apply(ctx: Context) {
    const cfg = ctx.config.load('secret-masker', DEFAULT_SECRET_MASKER_CONFIG)

    for (const envName of cfg.extraEnv ?? []) {
      const value = process.env[envName]
      if (value) {
        ctx.secrets.register(envName, value)
      }
    }

    ctx.context.use('tool-result', {
      id: 'secret-masker',
      order: 5,
      run(result) {
        return {
          ...result,
          content: ctx.secrets.mask(result.content),
          ...(result.display !== undefined
            ? { display: ctx.secrets.mask(result.display) }
            : {}),
        }
      },
    })
  },
}

export default secretMaskerPlugin
