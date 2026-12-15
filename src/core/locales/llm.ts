import type { MessagePairs } from './index.ts'

// LLM mediation layer, router and providers.
export const llmMessages: MessagePairs = {
  'llm.aborted': ['İstek iptal edildi', 'Request aborted'],
  'llm.provider_duplicate': ['Sağlayıcı zaten kayıtlı: {id}', 'Provider already registered: {id}'],
  'llm.discovery_failed': ['Model keşfi başarısız ({id}): {error}', 'Model discovery failed ({id}): {error}'],
  'llm.model_not_found': ['Model katalogda bulunamadı: {model}', 'Model not found in catalog: {model}'],
  'llm.no_route': ['Uygun model seçilemedi ({reason})', 'No suitable model could be selected ({reason})'],
  'llm.model_unfit': ['Model istek gereksinimlerini karşılamıyor: {model}', 'Model does not meet the request requirements: {model}'],
  'llm.provider_missing': ['Sağlayıcı yüklü değil: {provider}', 'Provider is not loaded: {provider}'],
  'llm.timeout': ['LLM isteği zaman aşımına uğradı ({ms} ms)', 'LLM request timed out ({ms} ms)'],
  'llm.catalog.empty': [
    'Model kataloğu boş. Yerel Ollama başlatın ya da OpenRouter (OPENROUTER_API_KEY + plugins/openrouter.json) veya OpenAI uyumlu bir API (plugins/openai-compat.json — DeepSeek, vLLM vb.) bağlayın. Ayarları tarayıcıdan düzenlemek için /dashboard kullanabilirsiniz.',
    'Model catalog is empty. Start local Ollama, or connect OpenRouter (OPENROUTER_API_KEY + plugins/openrouter.json) or an OpenAI-compatible API (plugins/openai-compat.json — DeepSeek, vLLM, etc.). Run /dashboard to edit configs in your browser.',
  ],
  'llm.router.local_ignored': [
    "router.json içindeki '{id}' modelinde 'local' yok sayıldı; yerel bilgisi yalnızca sağlayıcıdan gelir.",
    "Ignored 'local' on model '{id}' in router.json; locality comes only from the provider.",
  ],
  'llm.router.pin_unfit': [
    "Sabitlenen model '{model}' bu isteğin gereksinimlerini karşılamıyor; uygun başka bir model seçiliyor.",
    "Pinned model '{model}' does not meet this request's requirements; selecting another suitable model.",
  ],
  'llm.err.auth': ['{provider} kimlik doğrulama hatası ({status}): {body}', '{provider} authentication error ({status}): {body}'],
  'llm.err.rate_limit': ['{provider} hız sınırı aşıldı ({status}): {body}', '{provider} rate limit exceeded ({status}): {body}'],
  'llm.err.server': ['{provider} sunucu hatası ({status}): {body}', '{provider} server error ({status}): {body}'],
  'llm.err.context': ['{provider} bağlam penceresi aşıldı: {body}', '{provider} context window exceeded: {body}'],
  'llm.err.rejected': ['{provider} isteği reddedildi ({status}): {body}', '{provider} rejected the request ({status}): {body}'],
  'llm.err.response': ['{provider} yanıt hatası: {error}', '{provider} response error: {error}'],
  'llm.err.connection': ['{provider} bağlantı hatası ({url}): {error}', '{provider} connection error ({url}): {error}'],
  'llm.err.empty_body': ['{provider} boş yanıt gövdesi döndürdü', '{provider} returned an empty response body'],
  'llm.err.bad_sse': ['{provider} geçersiz SSE JSON verisi: {data}', '{provider} sent invalid SSE JSON data: {data}'],
  'llm.err.bad_ndjson': ['Geçersiz Ollama NDJSON satırı: {data}', 'Invalid Ollama NDJSON line: {data}'],
  'llm.err.stream_broken': ['{provider} akışı kesildi: {error}', '{provider} stream broke: {error}'],
  'llm.err.stream_incomplete': ['{provider} akışı tamamlanmadan kapandı', '{provider} stream closed before completing'],
  'vision.too_many': [
    "Mesaj başına en fazla {max} görsel eklenebilir; '{name}' atlandı.",
    "At most {max} images can be attached per message; '{name}' was skipped.",
  ],
  'vision.too_large': ["'{name}' {max} MB sınırını aşıyor ({size}); eklenmedi.", "'{name}' exceeds the {max} MB limit ({size}); not attached."],
  'vision.no_model_fallback': [
    'Vision destekli bir model bulunamadı; görsel yalnızca dosya yolu olarak iletildi.',
    'No vision-capable model found; the image was passed only as a file path.',
  ],
  'vision.file_missing': ['Görsel dosyası bulunamadı: {path}', 'Image file not found: {path}'],
  'vision.bad_ext': ['Desteklenmeyen görsel uzantısı: {ext}', 'Unsupported image extension: {ext}'],
  'vision.no_model': ['Katalogda vision destekli model bulunamadı.', 'No vision-capable model in the catalog.'],
  'vision.failed': ['Görsel incelenemedi.', 'The image could not be inspected.'],
}
