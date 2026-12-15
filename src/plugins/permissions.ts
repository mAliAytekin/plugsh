import type { Context } from 'cordis'
import { t } from '../core/i18n.ts'
import { yesNoChoices } from './ui.ts'
import type { PermissionDecision, ToolEvent, ToolTag } from '../core/types.ts'

export interface PermissionsConfig {
  autoApproveTags: ToolTag[]
  autoApproveTmpWrites: boolean
  allow: string[]
  deny: string[]
}

export const DEFAULT_PERMISSIONS_CONFIG: PermissionsConfig = {
  autoApproveTags: ['read', 'agent', 'memory'],
  autoApproveTmpWrites: true,
  allow: [
    'shell:git status*',
    'shell:git diff*',
    'shell:git log*',
    'shell:ls*',
    'shell:pwd',
  ],
  deny: [
    'shell:*sudo *',
    'shell:rm -rf /*',
    'shell:git push --force*',
    'read_file:*/.ssh/*',
    'read_file:*/.plugsh/plugins/identity.json',
    'read_file:*/.plugsh/plugins/identity.json',
    'shell:*identity.json*',
  ],
}

export interface PermissionsPluginOptions {
  yes?: boolean
}

// Only literal command words are eligible for unattended execution.
export function isCompoundShellCommand(command: string): boolean {
  return !/^[A-Za-z0-9_./:@%+=, -]+$/.test(command) || /[\r\n]/.test(command)
}

function matchesShellAllow(pattern: string, command: string): boolean {
  if (!matchesPermissionPattern(pattern, 'shell', command)) return false
  if (!DEFAULT_PERMISSIONS_CONFIG.allow.includes(pattern) || !pattern.endsWith('*')) return true
  const prefix = pattern.slice('shell:'.length, -1)
  if (command === prefix) return true
  if (!command.startsWith(prefix + ' ')) return false
  // Broad legacy defaults must not grant arbitrary executable names or options.
  const args = command.slice(prefix.length).trim().split(/ +/)
  if (prefix === 'ls') return args.every(arg => !arg.startsWith('-') || /^-[alh]+$/.test(arg))
  const options = ['--short', '--branch', '--porcelain', '--stat', '--oneline', '--name-only', '--cached', '-s', '-b']
  return args.every(arg => options.includes(arg))
}

export function normalizeSubject(subject: string): string {
  return subject.replace(/\\/g, '/')
}

/**
 * Pattern format: `toolName` or `toolName:glob`.
 * `*` matches everything including `/` (harness.md).
 */
export function matchesPermissionPattern(
  pattern: string,
  toolName: string,
  subject: string,
): boolean {
  const colonIdx = pattern.indexOf(':')
  if (colonIdx === -1) {
    return toolName === pattern
  }
  const patTool = pattern.slice(0, colonIdx)
  if (patTool !== toolName) return false

  const glob = pattern.slice(colonIdx + 1)
  const normSubject = normalizeSubject(subject)
  let regexStr = '^'
  for (const ch of glob) {
    if (ch === '*') {
      regexStr += '[\\s\\S]*'
    } else if (ch === '?') {
      regexStr += '[\\s\\S]'
    } else if ('\\^$.|+()[]{}'.includes(ch)) {
      regexStr += `\\${ch}`
    } else {
      regexStr += ch
    }
  }
  regexStr += '$'
  return new RegExp(regexStr, process.platform === 'win32' ? 'i' : '').test(normSubject)
}

export function createPermissionsPlugin(options: PermissionsPluginOptions = {}) {
  return {
    name: 'permissions',
    inject: ['config', 'tools', 'ui', 'session', 'tmp', 'i18n'] as const,
    apply(ctx: Context) {
      const cfg = ctx.config.load('permissions', DEFAULT_PERMISSIONS_CONFIG)
      const sessionAllow = new Set<string>()
      const autoYes = Boolean(options.yes)

      const recordDecision = (
        callId: string,
        decision: 'allow' | 'deny',
        by: 'rule' | 'user' | 'yes',
      ) => {
        void ctx.session.append({ t: 'permission', callId, decision, by })
      }

      const gate = async (e: ToolEvent): Promise<PermissionDecision> => {
        const toolName = e.tool.name
        const subject = normalizeSubject(e.subject)

        // 1. Deny list always wins
        for (const pat of cfg.deny) {
          if (matchesPermissionPattern(pat, toolName, subject)) {
            recordDecision(e.callId, 'deny', 'rule')
            return {
              allow: false,
              reason: t(ctx, 'perm.denied.rule', { rule: pat }),
            }
          }
        }

        // 2. Auto-approve write_file / edit_file inside session tmp directory (D-41; never shell)
        if (
          cfg.autoApproveTmpWrites &&
          (toolName === 'write_file' || toolName === 'edit_file') &&
          e.subject &&
          ctx.tmp.contains(e.subject)
        ) {
          recordDecision(e.callId, 'allow', 'rule')
          return { allow: true }
        }

        // 3. All tool tags inside autoApproveTags
        const skipAllow = toolName === 'shell' && isCompoundShellCommand(e.subject)
        if (
          !skipAllow && e.tool.tags.length > 0 &&
          e.tool.tags.every((tag) => cfg.autoApproveTags.includes(tag))
        ) {
          recordDecision(e.callId, 'allow', 'rule')
          return { allow: true }
        }

        // 3. Allow list & session allow (compound shell commands skip allow rules)
        if (!skipAllow) {
          for (const pat of cfg.allow) {
            if (toolName === 'shell' ? matchesShellAllow(pat, subject) : matchesPermissionPattern(pat, toolName, subject)) {
              recordDecision(e.callId, 'allow', 'rule')
              return { allow: true }
            }
          }
          if (sessionAllow.has(JSON.stringify([toolName, subject]))) {
            recordDecision(e.callId, 'allow', 'rule')
            return { allow: true }
          }
        }

        // 4. --yes flag
        if (autoYes) {
          recordDecision(e.callId, 'allow', 'yes')
          return { allow: true }
        }

        // 5. Non-interactive mode cannot ask -> deny
        if (!ctx.ui.interactive) {
          recordDecision(e.callId, 'deny', 'rule')
          return {
            allow: false,
            reason: t(ctx, 'perm.denied.noninteractive'),
          }
        }

        // 6. Interactive approval panel
        const bodyLines: string[] = [
          t(ctx, 'perm.panel.agent', { agent: e.context.agent }),
          t(ctx, 'perm.panel.tool', { tool: toolName }),
          ...(subject ? [t(ctx, 'perm.panel.subject', { subject })] : []),
        ]

        if (e.tool.preview) {
          try {
            const preview = await e.tool.preview(e.args, e.context)
            if (preview) {
              bodyLines.push('', ctx.ui.diff(preview))
            }
          } catch {
            // Preview failure must not block the approval flow
          }
        }

        ctx.ui.panel(
          t(ctx, 'perm.panel.title', { tool: toolName }),
          bodyLines.join('\n'),
          { color: 'yellow' },
        )

        const answer = await ctx.ui.choose<'e' | 'h' | 'o'>(
          t(ctx, 'perm.prompt.question', { tool: toolName }),
          [
            ...yesNoChoices(ctx),
            { key: 'o', label: t(ctx, 'perm.choice.session'), hotkey: t(ctx, 'perm.choice.session.key') },
          ],
          'e',
        )

        if (answer === 'e') {
          recordDecision(e.callId, 'allow', 'user')
          return { allow: true }
        }

        if (answer === 'o') {
          sessionAllow.add(JSON.stringify([toolName, subject]))
          recordDecision(e.callId, 'allow', 'user')
          return { allow: true }
        }

        if (answer === 'h') {
          const reasonInput = await ctx.ui.readLine(`${t(ctx, 'perm.reason_prompt')} `)
          const baseDenied = t(ctx, 'perm.denied.user')
          const reasonText =
            typeof reasonInput === 'string' && reasonInput.trim().length > 0
              ? `${baseDenied}: ${reasonInput.trim()}`
              : baseDenied
          recordDecision(e.callId, 'deny', 'user')
          return { allow: false, reason: reasonText }
        }

        // Ctrl+C / closed prompt
        recordDecision(e.callId, 'deny', 'user')
        return { allow: false, reason: t(ctx, 'perm.denied.cancelled') }
      }

      ctx.tools.setPermissionGate(gate)
    },
  }
}

export default createPermissionsPlugin()
