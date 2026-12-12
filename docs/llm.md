# LLM katmanı: sağlayıcılar, model kataloğu, router, görsel

LLM de "everything is a plugin" mantığındadır. Çekirdek yalnızca **aracı katmandır**. Hangi API ile konuşulacağını sağlayıcı (provider) eklentileri, hangi modelin kullanılacağını router eklentisi belirler.

```
ctx.llm.chat(istek, { needs: ['tools'], agent: 'build' })
        │
        ▼
  core/llm.ts: mesajları standart formatta tutar, router'a sorar, sağlayıcıyı çağırır, cevabı birleştirir
        │
        ├─► [router eklentisi]    istek ve gereksinimler → model (katalogdan)
        │
        └─► [provider eklentisi]  standart format → sağlayıcının API'si → normalize edilmiş akış
                 ollama · bifrost · openrouter · openai-compat (her biri ayrı eklenti)
```

## 1. Standart mesaj formatı (çekirdek)

```ts
type ContentPart =
  | { type: 'text'; text: string }
  | { type: 'image'; path: string; mediaType: string; data?: string; description?: string }
  // data: base64, gerektiğinde yüklenir; geçmişte saklanmaz
  // description: görsel köprüsünün ürettiği metin, geçmişte saklanır (bkz. §5)

interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string | ContentPart[] | null   // tool mesajı da görsel parçası içerebilir (D-38)
  tool_calls?: ToolCall[]          // arguments her zaman JSON metni olarak tutulur (OpenAI biçimi)
  tool_call_id?: string
  name?: string                    // tool mesajında aracın adı (Ollama bunu istiyor)
  reasoning_content?: string       // düşünmeli modellerin çok turlu araç çağrısında geri beklediği düşünce metni (D-87)
  origin?: 'harness'               // harness'in yazdığı user mesajı (D-76); sağlayıcıya gönderilmez
}
```

Bu formatı her sağlayıcı kendi API'sine çevirir. Örneğin:
- **Görsel:** OpenAI protokolünde (`openai-wire`) `image_url` (data URL) olur, Ollama'da mesajın `images` dizisine base64 olarak girer.
- **Araç mesajındaki görsel:** OpenAI protokolü ve Ollama araç mesajında görsel kabul etmez. Sağlayıcı eklentisi `tool` mesajlarındaki görselleri ayırır ve o adımın araç sonuçlarından hemen sonra gelen bir `user` mesajına koyar: `[araç görseli: browser_screenshot (call_ab12)]` + görsel. Araç mesajında görseli kabul ettiği doğrulanan bir sağlayıcı bu taşımayı yapmayabilir.
- **Araç argümanları:** Ollama nesne olarak bekler ve nesne olarak döndürür. Ollama sağlayıcısı giderken metni parse eder, dönüşte nesneyi metne çevirir.

## 2. Sağlayıcı arayüzü

```ts
interface ProviderDefinition {
  id: string                                       // 'ollama', 'bifrost', 'openrouter', 'openai-compat:<ad>'
  chat(req: ProviderRequest): AsyncIterable<StreamEvent>
  listModels?(): Promise<ModelInfo[]>              // model keşfi (isteğe bağlı)
}
interface ProviderRequest {
  model: ModelInfo; messages: ChatMessage[]; tools?: ToolSpec[]; signal: AbortSignal
}
type StreamEvent =
  | { type: 'text'; delta: string }
  | { type: 'reasoning'; delta: string }
  | { type: 'tool_call'; call: ToolCall }           // sağlayıcı kendi parça birleştirmesini yapar, tamamlanmış çağrı verir
  | { type: 'usage'; usage: Usage }
  | { type: 'done'; finishReason: string }
```

Akış tek tip olduğu için mesajı birleştirme işi çekirdekte yapılır; her sağlayıcı bunu ayrıca yazmaz. Bunlar da çekirdekte: yeniden deneme, zaman aşımı ve sinyalin sağlayıcıya iletilmesi.

### Ortak hata sözleşmesi

Çekirdek sağlayıcıya özgü hata metinlerini yorumlamaz. Sağlayıcılar her hatayı bu tipe çevirerek fırlatır:

```ts
class ProviderError extends Error {
  kind: 'auth' | 'rate_limit' | 'server' | 'network' | 'timeout'
      | 'context_length' | 'bad_request' | 'unsupported' | 'aborted'
  status?: number          // HTTP durum kodu
  retryable: boolean       // rate_limit, server, network, timeout → true
  retryAfterMs?: number    // Retry-After başlığından
  cause?: unknown
}
```

| Hata türü (`kind`) | Çekirdeğin ve agent-loop'un tepkisi |
|---|---|
| `aborted` | Hata sayılmaz. İptal akışı uygulanır (`harness.md`). |
| `retryable: true` | Akıştan **henüz hiçbir event gelmediyse**: aynı modelle en fazla `retries` kez yeniden denenir. Yine olmazsa router'dan yedek model istenir (§4). |
| `context_length` | Token tahmini yanılmış demektir. `context.compact({ force: true })` çalıştırılır, model seçimi ve istek **bir kez** tekrarlanır. İkinci kez gelirse hata kullanıcıya gösterilir. |
| `auth`, `bad_request`, `unsupported` | Yeniden denenmez. O model bu tur için dışarıda bırakılır ve yedek model denenir. Yedek de yoksa açıklayıcı bir hata gösterilir (örneğin "BIFROST_API_KEY tanımlı değil"). |

**Akışın ortasında kopma:** Event'ler gelmeye başladıktan sonra bir hata oluşursa otomatik yeniden deneme ve yedek modele geçiş **yapılmaz**, çünkü ekrana basılmış metin tekrarlanırdı. Bunun yerine:
- O ana kadar gelen metin geçmişe `[bağlantı kesildi]` notuyla eklenir.
- Tamamlanmış araç çağrıları **atılır**, çalıştırılmaz.
- Tur `stopped: 'error'` ile biter. Kullanıcı `/retry` ile aynı turu (gerekirse başka bir modelle) yeniden başlatabilir.

### Sağlayıcıların yapısı (D-34)

**Her sağlayıcı ayrı bir eklentidir.** Her biri:
- kendi ayar dosyasına sahiptir,
- `ctx.llm.registerProvider` ile kaydolur,
- `/plugins off <ad>` ile çalışırken kapatılabilir,
- okuduğu API anahtarının değerini `ctx.secrets.register` ile kaydeder; böylece anahtar araç çıktılarında, günlükte ve tmp'de maskelenir (D-52).

Yeni bir sağlayıcı eklemek çekirdeğe dokunmayı gerektirmez. Sağlayıcıyı sisteme dahil etmek için eklenti profile eklenir ve ayar dosyası doldurulur.

OpenAI protokolünü konuşan sağlayıcılar ortak bir **kütüphane modülü** kullanır. Bu modül bir eklenti değildir; durumu yoktur ve hiçbir şey kaydetmez:

```
plugins/llm/lib/openai-wire.ts   # SSE ayrıştırma, araç çağrısı parçalarını birleştirme,
                                 # ChatMessage ↔ OpenAI biçimi dönüşümü, HTTP hatası → ProviderError
plugins/llm/ollama.ts            # eklenti: kendi protokolü (NDJSON), openai-wire kullanmaz
plugins/llm/bifrost.ts           # eklenti: openai-wire + Bifrost'a özgü kısımlar
plugins/llm/openrouter.ts        # eklenti: openai-wire + OpenRouter'a özgü kısımlar
plugins/llm/openai-compat.ts     # eklenti: openai-wire + yalnızca ayar (vLLM, LM Studio gibi diğer uç noktalar)
```

Bu yapıyla bir sağlayıcı eklentisi yalnızca kendine özgü olanı içerir: kimlik doğrulama, başlıklar, model keşfi, özel parametreler.

### `ollama` (Faz 1a, yerel `/api/chat`)

İlk yazılacak sağlayıcı bu. API anahtarı gerektirmez ve yereldeki Ollama ile hemen denenebilir.

- **Neden OpenAI uyumlu `/v1` değil de yerel API?** Yerel API'de bağlam penceresi (`options.num_ctx`) ve modelin bellekte kalma süresi (`keep_alive`) ayarlanabiliyor. Ollama'nın varsayılan bağlam penceresi küçük, ve aşılırsa konuşma **sessizce kırpılıyor**. Sağlayıcı `num_ctx` değerini katalogdaki `context` değerinden alır.
- **Akış:** NDJSON (her satırda bir JSON). Araç çağrıları parça parça değil, tamamlanmış nesneler olarak gelir.
- **Araç sonucu gönderimi:** `role: 'tool'` ile birlikte `tool_name` ve `content` alanları gönderilir.
- **Model keşfi:** `/api/tags` model listesini verir, `/api/show` yetenekleri verir (`tools`, `vision`, `thinking`; doğrulanacak). Bu bilgiler katalogu otomatik doldurur. Paralel keşif sonuçları katalogda `/api/tags` sırasını korur. `baseUrl` loopback adresiyse modeller `local: true` alır (D-55); Ollama başka bir makinedeyse kendiliğinden `false` olur.
- **Dikkat:** Küçük yerel modeller araç çağırmada tutarsız olabilir. Elle denemeler araç desteği olan bir modelle yapılmalı (örneğin `qwen2.5-coder`). Otomatik testler zaten sahte sunucuyla çalışır.

### `bifrost` (Faz 1b)

- Gateway OpenAI uyumlu (`{baseUrl}/chat/completions`). Model adları `provider/model` biçiminde, örneğin `openai/gpt-4o-mini`. Önek, Bifrost'ta yapılandırılmış sağlayıcının adıdır. Bkz. `tech-notes.md`.
- **Akış:** SSE (`openai-wire`).
- **Model keşfi:** `/v1/models` model adlarını verir. Yetenek bilgisi gelmeyebilir; bu durumda `router.json`'da elle tanımlanır (doğrulanacak).
- **Bifrost'a özgü olanlar:** API anahtarı ve başlıklar. Bifrost'un kendi yedek model ve sanal anahtar (virtual key) özellikleri gerekirse bu eklentiye ayar olarak eklenir.

### `openrouter` (Faz 1c)

- **Uç nokta:** `https://openrouter.ai/api/v1`, protokol OpenAI uyumlu (`openai-wire`).
- **Model keşfi en zengin olan sağlayıcı:** `/api/v1/models` her model için bağlam penceresini (`context_length`) ve desteklenen parametreleri (`supported_parameters`) veriyor. Katalog buradan şu kurallarla otomatik doldurulur:
  - `supported_parameters` içinde `tools` varsa → `tools` yeteneği
  - `reasoning` varsa → `reasoning` yeteneği
  - Giriş modalitelerinde `image` varsa → `vision` yeteneği (alan adı doğrulanacak)
  - Fiyat bilgisinden `cheap` etiketi üretilebilir
- **Keşif filtresi:** Yüzlerce model olduğu için hepsi kataloğa alınmaz. Yalnızca `openrouter.json` → `models` listesindeki ya da `include` desenlerine uyan modeller eklenir.
- **OpenRouter'a özgü olanlar:** İsteğe bağlı `HTTP-Referer` ve `X-Title` başlıkları; arka plandaki sağlayıcı tercihi (`provider` alanı); düşünme parametresi.

### `openai-compat` (Faz 1b, genel amaçlı)

- Bifrost ve OpenRouter dışındaki OpenAI uyumlu uç noktalar için (vLLM, LM Studio vb.). Birden fazla uç nokta tanımlanabilir; her biri `openai-compat:<ad>` kimliğiyle kaydedilir. `openai-wire` üzerine yalnızca ayar okuma eklenir, ek kod neredeyse yoktur.

### Sonra

- Anthropic'in yerel API'si

## 3. Model kataloğu

```ts
interface ModelInfo {
  id: string             // bizim kullandığımız ad: 'bf-gpt', 'qwen-coder'
  provider: string       // 'ollama' | 'bifrost' | 'openrouter' | 'openai-compat:<ad>'
  model: string          // sağlayıcıdaki adı: 'openai/gpt-4o-mini' | 'qwen2.5-coder:14b'
  context: number        // bağlam penceresi (token)
  maxOutput?: number
  caps: Cap[]            // 'tools' | 'vision' | 'reasoning'
  tags?: string[]        // serbest etiketler: 'fast', 'cheap', 'strong' ('local' burada yazılamaz)
  local?: boolean        // ayrılmış: yalnızca sağlayıcı verir (D-55)
}
```

- **Kaynaklar:** `router.json` içindeki `models` listesi (elle tanımlanır, **sıra öncelik demektir**) ve sağlayıcıların keşfettikleri. Aynı `id` iki yerde varsa elle yazılan geçerli olur.
- **Keşfedilen modeller listenin sonuna** eklenir; elle sıralanmış öncelikler değişmez.
- **`local` (D-55):** Bu değeri yalnızca sağlayıcı verir.
  - `ollama`: İki koşul birlikte sağlanırsa modele kendiliğinden `local: true` verir: `baseUrl` `localhost`, `127.0.0.1` ya da `::1` olmalı, **ve** model bir bulut modeli olmamalı. Ollama yerel API'si üzerinden bulut modelleri de çalıştırabildiği için yalnızca adres yetmez (D-61). Bulut modeli adındaki `cloud` etiketinden ya da keşif bilgisindeki uzak sunucu alanından anlaşılır; emin olunamayan model yerel sayılmaz. Tespit yöntemi gerçek Ollama ile doğrulanacak (`tech-notes.md`).
  - `bifrost` ve `openai-compat`: URL'ye **bakılmaz**. `localhost`'taki bir gateway isteği harici bir sağlayıcıya iletebilir; yerel olan gateway'dir, model değil. Bir model gerçekten yerelse (LM Studio ya da Bifrost'un arkasındaki bir Ollama gibi) kullanıcı bunu global sağlayıcı ayarında açıkça yazar: `localModels: ["ollama/qwen2.5-coder:14b"]`. Bu alan yalnızca global'den okunur.
  - `router.json`'da elle yazılan `local` alanı ya da `tags` içindeki `local` yok sayılır ve uyarı basılır.

## 4. Router: yetenek kurallarıyla seçim

Kod somut bir model adı bilmez; **ihtiyaçlarını** bildirir.

```ts
interface RouteRequest {
  needs: Cap[]              // zorunlu yetenekler
  prefer?: string[]         // tercihler: yetenek ya da etiket olabilir ('reasoning', 'fast'...); zorunlu değil
  require?: string[]        // zorunlu: hepsi modelin tags listesinde olmalı; 'local' ayrılmıştır, ModelInfo.local'e bakılır (D-46, D-55)
  estimatedTokens: number
  pin?: string              // açıkça istenen model id'si
  exclude?: string[]        // bu turda hata veren modeller
  agent: string
  previous?: string         // önceki turun modeli
}
type RouteResult =
  | { ok: true; model: ModelInfo; fallback: boolean }
  | { ok: false; reason: 'context'; largestWindow: number }      // bağlam penceresi yeten model yok
  | { ok: false; reason: 'caps'; missing: Cap[] }                 // gereken yetenekte model yok
  | { ok: false; reason: 'require'; missing: string[] }           // zorunlu etiketleri taşıyan model yok
  | { ok: false; reason: 'empty' }                                // katalog boş

route(req: RouteRequest): Promise<RouteResult>
```

`route()` **asenkrondur ve exception fırlatmaz**; aday bulamazsa nedenini sonuç olarak döner. Compaction'ı `llm` değil, **`agent-loop` yönetir**. Böylece çekirdek `llm`'in `context` servisine bağımlılığı olmaz:

```
agent-loop:  route → (reason: 'context' ise) context.compact({ force }) → route bir kez daha
             → seçilen modelin penceresine göre eşik kontrolü → aşıldıysa compact → route bir kez daha
             → buildRequest → chat
             (Faz 1a–1c'de compaction yok; 'context' açıklayıcı hatayla biter, D-48)
```

**Doğrudan model seçimi.** `chat({ model, needs, require, ... })` seçilmiş modelin yeteneklerini ve zorunlu etiketlerini sağlayıcı çağrısından önce denetler. Koşul sağlanmazsa `unsupported` hatası verir. Zaman aşımı ile kullanıcının iptali ayrı hata türleridir.

**Model keşfi ve ilk istek:** Keşif açılışı bekletmez. Ama `route()` ilk çağrıldığında süren bir keşif varsa en fazla `discoveryTimeoutMs` (varsayılan 3.000 ms) kadar bekler. Elle tanımlanmış uygun bir aday zaten varsa hiç beklemez. Zaman aşımında elde ne varsa onunla devam eder; keşif bitince katalog güncellenir.

### `needs` ve `prefer` nereden gelir?

| Kaynak | Etkisi |
|---|---|
| İstekte araç tanımları var | `needs` += `tools` |
| Agent ya da mod tanımı | Tanımdaki `needs` ve `prefer`. Örneğin `plan` modunda `prefer: [reasoning]`. Bu bir **tercihtir**, zorunluluk değildir: `tools + reasoning` yeteneklerini birlikte taşıyan model yoksa plan modu yine çalışır. |
| Görsel | **Eklenmez.** Model görsele bakılmadan seçilir; görselin doğrudan mı köprüyle mi gideceğine sonra karar verilir (bkz. §5) |
| Geçmiş, sistem metni ve araç şemalarının token tahmini | `model.context ≥ estimatedTokens + rezerv` (rezerv: `maxOutput` ya da 8.000) |

### Seçim algoritması

1. **Sabitlenmiş model varsa** (`--model`, `/model <id>`, agent tanımında `model:`), zorunlu yetenekleri karşılıyorsa o seçilir. Karşılamıyorsa uyarı verilir ve normal seçime geçilir.
2. **Adaylar belirlenir:** Katalogda yetenekleri `needs`'i kapsayan, etiketleri `require`'ı kapsayan, bağlam penceresi yeten, `exclude` listesinde olmayan ve sağlayıcısı yüklü olan modeller. Sabitlenmiş model de `require`'ı karşılamıyorsa kullanılmaz.
3. **Önceki tura sadakat:** Önceki turun modeli hâlâ aday listesindeyse ve o model bir yedek seçim değilse, o model kullanılır. Bu, prompt caching'i korur ve modelin her turda değişmesini önler.
4. **Değilse:** Adaylar, `prefer` listesindeki öğelerden kaçını karşıladıklarına göre sıralanır (bir öğe modelin `caps` ya da `tags` listesinde varsa karşılanmış sayılır). Eşitlikte katalog sırası belirler; ilki seçilir.
5. **Hiç aday yoksa:** `{ ok: false, reason }` döner.
   - `context` → agent-loop compaction çalıştırır ve seçimi tekrarlar (yukarıdaki akış).
   - `caps` → açıklayıcı bir hata verilir. Örneğin: "Araç çağırabilen model yok, router.json'a `tools` yetenekli bir model ekleyin."
   - `empty` → "Model kataloğu boş; Bifrost/Ollama erişilebilir mi, router.json dolu mu?"
   - `require` → "Bu iş yalnızca yerel bir modelle yapılabilir, ama yerel model yok (Ollama çalışıyor mu?)". Yedek modele geçilmez (D-46, D-55).

### Yaşam döngüsü kuralları

- **Model tur başında seçilir**, tur boyunca bütün adımlar aynı modeli kullanır.
- **Yedek model (fallback):** `ProviderError` kurallarına göre (§2) o model `exclude` listesine eklenir ve seçim tekrarlanır. Bu yalnızca akıştan henüz hiçbir event gelmediyse yapılır. UI'da `⤷ yedek model: <id>` satırı basılır. Kullanıcı iptali bir hata sayılmaz; yedek modele geçilmez.
- **Alt-ajanlar** kendi başlangıçlarında, kendi `needs`/`prefer` değerleriyle ayrıca yönlendirilir.
- **Compaction özeti:** `needs: []`, `prefer: ['fast', 'cheap']`.
- **Zorunlu etiket (D-46):** `require` karşılanamazsa yedek modele geçilmez; çağrı yapılmaz. Hassas verinin harici sağlayıcıya gitmemesi bu kurala dayanır.
- **Arka plan çağrıları:** İzleyicilerin LLM çağrılarında `previous` verilmez, sonuçları geçmişe girmez. Böylece ana konuşmanın "önceki tura sadakat" kuralı etkilenmez (`watchers.md`).
- **Router eklentisi yoksa** çekirdekteki varsayılan davranış uygulanır: sabitlenmiş model, yoksa katalogdaki ilk uygun model.
- **Görünürlük:** Header seçilen modeli gösterir (`⚙ bf-gpt`). `/model` komutu katalogu yetenekleriyle listeler, model sabitler ya da sabitlemeyi kaldırır.

**Sonra:** Ucuz bir modelle "bu iş derin düşünme gerektiriyor mu?" diye soran bir LLM sınıflandırıcı. Ayrı bir router adımı olarak, varsayılanda kapalı.

## 5. Görsel (D-24)

### Girdi

Kullanıcı görselin dosya yolunu prompt'a yapıştırır. `repl` girdisi şu kurallarla taranır:

- **Tanınan yol biçimleri:** mutlak yollar, `~/`, `./` ile başlayan göreli yollar, `file://` önekli yollar, tırnak içindeki yollar, ve `\ ` ile kaçırılmış boşluk içeren yollar. Son ikisi macOS terminaline dosya sürükleyip bırakıldığında oluşan biçimlerdir.
- **Tanınan uzantılar:** `png`, `jpg`, `jpeg`, `webp`, `gif`. Dosya gerçekten var olmalıdır.
- **Sınırlar:** Görsel başına en fazla 20 MB, mesaj başına en fazla 4 görsel (`vision.json`'da ayarlanabilir).
- **Sonuç:** Mesaj metnindeki yol `[görsel #1: ekran.png]` etiketine dönüşür, görsel ise mesaja `image` parçası olarak eklenir. UI'da `🖼 ekran.png (412 KB)` bilgisi gösterilir.

### Yönlendirme kararı

| Durum | Davranış |
|---|---|
| Turun modeli `vision` destekliyor | Görsel **doğrudan** gönderilir. En yüksek doğruluk, ek çağrı yok. |
| Turun modeli `vision` desteklemiyor, katalogda vision destekli model var | **Görsel köprüsü:** Vision destekli model görseli kullanıcının sorusuyla birlikte **bir kez** görür ve ayrıntılı bir metin açıklaması üretir. Ekrandaki yazılar, hata mesajları ve koddaki satırlar birebir aktarılır, arayüz düzeni de tarif edilir. Bu açıklama görsel parçasının `description` alanına yazılır ve geçmişte saklanır. **İstek görünümünde** ise görselin yerine bu açıklama metni gider. Tur, asıl model ile devam eder. |
| Hiç vision destekli model yok | Görsel eklenmez. Kullanıcı uyarılır, yalnızca dosya yolu metin olarak kalır. |

**Gerekçe:** Turu vision destekli bir modele yönlendirmek kolay görünür, ama bu modeller çoğu zaman kod yazmada daha zayıftır. Ayrıca model değiştiği için prompt caching boşa gider, ve geçmişe giren görseli sonraki modeller okuyamaz. Görsel köprüsü bu üç sorunu da önler: asıl model değişmez, geçmişte görselin yolu ve metin açıklaması durduğu için sonraki modeller de onu okuyabilir, görselin token maliyeti bir kez ödenir.

### Takip aracı ve görselin geçmişteki ömrü

- **`look_at_image(path, question)` aracı** (etiketi `read`): Katalogda vision destekli bir model varsa kaydedilir. Ana model görsele sonradan tekrar bakmak isterse bunu çağırır; sonuç metin olarak döner. Kayıtlı bir görsel köprüsü açıklaması varsa önce o kullanılır.
- **Görselin ömrü:** Görsel parçaları yalnızca eklendikleri **tur boyunca** gönderilir; bir görsel her istekte yeniden gönderilirse her seferinde token maliyeti doğar. Sonraki turlarda `vision` eklentisinin `prepare` adımı görseli görünümde `[görsel #1: ekran.png | özet: … | tekrar bakmak için look_at_image]` metniyle değiştirir.
### Araç sonucundaki görseller (D-38)

Playwright'ın `screenshot` aracı gibi bazı araçlar görsel döndürür (`ToolResult.images`, bkz. `plugin-api.md`). Bu görseller kullanıcı görselleriyle aynı kurallara tabidir:

- **Yer:** Görsel geçmişte `tool` mesajının içinde `image` parçası olarak durur. İstek görünümünde nereye konacağına sağlayıcı eklentisi karar verir (§1).
- **Yönlendirme:** Yukarıdaki tablo aynen geçerlidir. Tur modeli vision desteklemiyorsa görsel köprüsü görseli metne çevirir; bu durumda soru kullanıcının mesajı değil, aracın adı ve argümanlarıdır ("Bu, `browser_screenshot` aracının çıktısı; sayfada ne görünüyor?").
- **Aynı turdaki sınır (Q-12):** Bir turda birden çok araç görseli oluşursa yalnızca son `toolImagesKeepLast` (varsayılan 3) tanesi tam gönderilir, öncekiler budanmış metne iner.
- **Sonraki turlar:** Kullanıcı görselleri gibi budanır.
- **Dosyalar:** Base64 gelen görseller oturum tmp klasörüne (`agent-loop/images/<callId>-<n>.<uzantı>`, D-41) yazılır. Dosyalar `tmpKeepDays` sonunda silinir; repo kirlenmez.

- **Uygulama:** Görsel köprüsü ve görsel budama `plugins/llm/vision.ts` eklentisindedir. Bu eklenti `prepare` aşamasına adım, `look_at_image` aracı ve girdi ayrıştırıcısı kaydeder.

## 6. Ayarlar

`ollama.json`, `bifrost.json`, `openrouter.json`, `openai-compat.json`, `router.json`, `vision.json` ve çekirdeğin `llm.json` dosyası. Örnekler `config.md`'de.
