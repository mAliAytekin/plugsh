import type { MessagePairs } from './index.ts'

// Agent loop, subagents, loop-guard and completion-gate notices.
export const agentMessages: MessagePairs = {
  'agent.mode.plan.desc': ['Salt-okunur planlama ve tasarım modu', 'Read-only planning and design mode'],
  'agent.mode.build.desc': ['Tüm araçlara erişimi olan varsayılan uygulama modu', 'Default implementation mode with access to all tools'],
  'agent.route.caps': [
    'Gereken yetenekleri ({missing}) taşıyan model yok; router.json veya sağlayıcı ayarlarını kontrol edin.',
    'No model has the required capabilities ({missing}); check router.json or the provider settings.',
  ],
  'agent.route.local': [
    'Bu iş yalnızca yerel bir modelle yapılabilir, ama yerel model yok (Ollama çalışıyor mu?).',
    'This task needs a local model, but none is available (is Ollama running?).',
  ],
  'agent.route.require': ['Zorunlu etiketleri ({missing}) taşıyan uygun model bulunamadı.', 'No suitable model has the required tags ({missing}).'],
  'agent.route.context': [
    'Bağlam penceresi yeten model yok (en büyük pencere: {window} token). /clear ile yeni konuşma başlatabilirsiniz.',
    'No model has a large enough context window (largest: {window} tokens). Start a new conversation with /clear.',
  ],
  'agent.subagent.failed': ['Alt-ajan hatası ({name}): {error}', 'Subagent error ({name}): {error}'],
  'agent.subagent.unknown': ['Bilinmeyen alt-ajan: {name}', 'Unknown subagent: {name}'],
  'agent.subagent.started': ['{name} başlatıldı', '{name} started'],
  'agent.subagent.report': ['Alt-ajan raporu: {name}', 'Subagent report: {name}'],
  'agent.subagent.aborted': ['[{name}] iptal edildi', '[{name}] aborted'],
  'agent.subagent.error': ['[{name}] hata: {error}', '[{name}] error: {error}'],
  'agent.cancelled': ['[iptal edildi]', '[cancelled]'],
  'agent.unknown_error': ['bilinmeyen hata', 'unknown error'],
  'agent.no_prev_msg': ['Yeniden denenecek önceki kullanıcı mesajı yok.', 'No previous user message to retry.'],
  'agent.hook_error': ['Tur kancası hatası ({id}): {error}', 'Turn hook error ({id}): {error}'],
  'agent.escalated': ['model yükseltildi: {from} → {to} (ilerleme durdu)', 'model escalated: {from} → {to} (progress stalled)'],
  'agent.thinking': ['{model} düşünüyor...', '{model} is thinking...'],
  'agent.response_interrupted': ['Yanıt kullanıcı tarafından kesildi.', 'Response interrupted by the user.'],
  'agent.disconnected_midstream': [
    'Bağlantı akış ortasında kesildi: {error}. Tekrar denemek için /retry kullanabilirsiniz.',
    'The connection dropped mid-stream: {error}. Use /retry to try again.',
  ],
  'agent.request_interrupted': ['İstek kullanıcı tarafından kesildi.', 'Request interrupted by the user.'],
  'agent.context_exceeded': [
    'Bağlam penceresi aşıldı: {error}. /clear ile yeni konuşma başlatabilirsiniz.',
    'Context window exceeded: {error}. Start a new conversation with /clear.',
  ],
  'agent.fallback_model': ['yedek model: {model}', 'fallback model: {model}'],
  'agent.llm_error': ['LLM hatası: {error}', 'LLM error: {error}'],
  'agent.length_nudge': [
    'yanıt çıktı sınırında kesildi; daha küçük adımla devam isteniyor',
    'response was cut at the output limit; asking to continue in smaller steps',
  ],
  'agent.tools_interrupted': ['Araç çalıştırması kullanıcı tarafından kesildi.', 'Tool execution interrupted by the user.'],
  'agent.max_steps': ['Maksimum adım sınırına ({maxSteps}) ulaşıldı.', 'Maximum step limit ({maxSteps}) reached.'],

  'agent.gate.verification_missing': [
    'doğrulama hatırlatması: değişiklikten sonra kontrol çalıştırılmadı',
    'verification reminder: no check was run after the change',
  ],
  'agent.gate.review_issues': ['otomatik inceleme sorun bildirdi', 'automatic review reported issues'],
  'agent.gate.check_failed': ['son kontrol başarısız; model uyarıldı', 'last check failed; the model was warned'],
  'agent.guard.loop_break': [
    'art arda tekrarlanan çağrılar durduruldu: {call}; son yanıt isteniyor',
    'stopped repeated consecutive calls: {call}; asking for a final answer',
  ],
  'agent.guard.skipped': ['tekrarlanan çağrı çalıştırılmadı: {call} (adım {steps})', 'repeated call not run: {call} (step {steps})'],
  'agent.guard.skipped_display': ['tekrarlanan çağrı çalıştırılmadı (adım {steps})', 'repeated call not run (step {steps})'],
  'agent.guard.repeat_noted': ['tekrar eden çağrı modele bildirildi: {call}', 'repeated call reported to the model: {call}'],
  'agent.guard.error_streak': ['art arda {count} hata; model uyarıldı', '{count} errors in a row; the model was warned'],
}
