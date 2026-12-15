import type { MessagePairs } from './index.ts'

// Core registries (commands, plugins, agents, tools).
export const coreMessages: MessagePairs = {
  'core.listener_error': ['{event} dinleyici hatası: {error}', '{event} listener error: {error}'],
  'core.cmd.duplicate': ['Komut zaten kayıtlı: /{name}', 'Command already registered: /{name}'],
  'core.cmd.alias_duplicate': ['Komut kısaltması zaten kayıtlı: /{alias}', 'Command alias already registered: /{alias}'],
  'core.cmd.unknown': ['Bilinmeyen komut: /{name}', 'Unknown command: /{name}'],
  'core.plugin.unknown': ['Bilinmeyen eklenti: {name}', 'Unknown plugin: {name}'],
  'core.plugin.required': ['Zorunlu eklenti kapatılamaz: {name}', 'A required plugin cannot be disabled: {name}'],
  'core.agent.duplicate': ['Agent zaten kayıtlı: {name}', 'Agent already registered: {name}'],
  'core.agent.unknown_mode': ['Bilinmeyen mod: {name}', 'Unknown mode: {name}'],
  'core.agent.not_primary': ["'{name}' birincil mod olarak kullanılamaz", "'{name}' cannot be used as a primary mode"],
  'core.tools.gate_duplicate': ['İzin kapısı zaten kayıtlı', 'Permission gate already registered'],
  'core.tools.duplicate': ['Araç zaten kayıtlı: {name}', 'Tool already registered: {name}'],
  'core.tools.unknown': ['Bilinmeyen araç: {name}', 'Unknown tool: {name}'],
  'core.tools.bad_json': ['Geçersiz araç argümanları (JSON hatası): {error}', 'Invalid tool arguments (JSON error): {error}'],
  'core.tools.not_object': ['Geçersiz araç argümanları: JSON nesnesi bekleniyordu', 'Invalid tool arguments: expected a JSON object'],
  'core.tools.bad_args': ['Geçersiz araç argümanları: {error}', 'Invalid tool arguments: {error}'],
  'core.tools.perm_check_failed': ['İzin kontrolü başarısız: {error}', 'Permission check failed: {error}'],
  'core.tools.error': ['Araç hatası ({name}): {error}', 'Tool error ({name}): {error}'],
}
