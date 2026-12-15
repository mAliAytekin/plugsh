// Built-in UI dictionaries (D-94). Each entry holds [tr, en] so both locales
// always share one key set; area files keep keys prefixed by their area.
import { agentMessages } from './agent.ts'
import { cliMessages } from './cli.ts'
import { configMessages } from './config.ts'
import { contextMessages } from './context.ts'
import { coreMessages } from './core.ts'
import { dashboardMessages } from './dashboard.ts'
import { llmMessages } from './llm.ts'
import { loaderMessages } from './loaders.ts'
import { pluginMessages } from './plugins.ts'
import { replMessages } from './repl.ts'
import { toolMessages } from './tools.ts'
import { uiMessages } from './ui.ts'

export type MessagePair = readonly [tr: string, en: string]
export type MessagePairs = Record<string, MessagePair>

export interface BuiltinLocale {
  code: string
  label: string
  messages: Record<string, string>
}

export const MESSAGE_AREAS: Record<string, MessagePairs> = {
  agent: agentMessages,
  cli: cliMessages,
  config: configMessages,
  context: contextMessages,
  core: coreMessages,
  dashboard: dashboardMessages,
  llm: llmMessages,
  loaders: loaderMessages,
  plugins: pluginMessages,
  repl: replMessages,
  tools: toolMessages,
  ui: uiMessages,
}

function mergeAreas(areas: Record<string, MessagePairs>): MessagePairs {
  const out: MessagePairs = {}
  for (const [area, pairs] of Object.entries(areas)) {
    for (const [key, pair] of Object.entries(pairs)) {
      if (Object.prototype.hasOwnProperty.call(out, key)) {
        throw new Error(`Duplicate i18n key '${key}' in area '${area}'`)
      }
      out[key] = pair
    }
  }
  return out
}

export const BUILTIN_MESSAGES: MessagePairs = mergeAreas(MESSAGE_AREAS)

function pick(index: 0 | 1): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, pair] of Object.entries(BUILTIN_MESSAGES)) out[key] = pair[index]
  return out
}

// Order matters: the first pack is the fallback when no i18n service exists.
export const BUILTIN_LOCALES: BuiltinLocale[] = [
  { code: 'tr', label: 'Türkçe', messages: pick(0) },
  { code: 'en', label: 'English', messages: pick(1) },
]
