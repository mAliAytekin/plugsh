import type { MessagePairs } from './index.ts'

// Context manager: validation, prompt sections and compaction.
export const contextMessages: MessagePairs = {
  'context.validate.system_role': ["Mesaj #{index} beklenmeyen 'system' rolü taşıyor", "Message #{index} has an unexpected 'system' role"],
  'context.validate.unmatched_id': ['Mesaj #{index} eşleşmeyen tool_call_id içeriyor: {id}', 'Message #{index} has an unmatched tool_call_id: {id}'],
  'context.validate.missing_before': ['Mesaj #{index} öncesi eksik araç sonucu: {ids}', 'Missing tool result before message #{index}: {ids}'],
  'context.validate.orphan_tool': [
    "Mesaj #{index} öncesinde eşleşen bir tool_call olmadan 'tool' rolü kullanılmış",
    "Message #{index} uses the 'tool' role without a matching tool_call",
  ],
  'context.validate.missing': ['Eksik araç sonucu: {ids}', 'Missing tool result: {ids}'],
  'context.validate.history': ['Bağlam doğrulama hatası (kaynak: history): {error}', 'Context validation error (source: history): {error}'],
  'context.validate.step': ['Bağlam doğrulama hatası (adım: {id}): {error}', 'Context validation error (step: {id}): {error}'],
  'context.dynamic_section_error': ['Dinamik prompt bölümü hatası ({id}): {error}', 'Dynamic prompt section error ({id}): {error}'],
  'context.section_error': ['Prompt bölümü hatası ({id}): {error}', 'Prompt section error ({id}): {error}'],
  'context.no_overflow': [
    'Bağlam eşiği aşıldı ancak aktif bir overflow (compaction) eklentisi yok. /clear kullanabilirsiniz.',
    'The context threshold was exceeded but no overflow (compaction) plugin is active. You can use /clear.',
  ],
  'context.compact_failed': ['Bağlam özetlenemedi: {error}', 'Could not summarize the context: {error}'],
  'context.compacted': [
    'Bağlam özetlendi ({before} → {after} token). Geri almak için: /compact undo',
    'Context summarized ({before} → {after} tokens). To undo: /compact undo',
  ],
}
