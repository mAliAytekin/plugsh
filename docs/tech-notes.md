# Teknik notlar

> Her not şu bilgileri içerir: **ne doğrulandı**, **nasıl doğrulandı**, **hangi tarihte**. Doğrulanmamış bilgiler açıkça "doğrulanmadı" diye işaretlenir.

## Ortam (güncellendi: 2026-12-11, Faz 0 kurulumuyla doğrulandı)

- **Bun** sistemde kurulu değil. Projeye npm devDependency olarak eklendi (`bun@1.4.5`, `node_modules/.bin/bun`) ve `npm run dev` / `npm test` ile çalışıyor.
- **Kurulu sürümler:** `cordis@4.0.0-rc.15` (birebir sabit), `marked@15.0.12`, `marked-terminal@7.3.1`, `cli-highlight@2.1.11`, `chalk@^5.4.1`, `diff@^7.0.0`, `typescript@5.9.3`, `@types/node`, `@types/bun`, `@types/diff`.
- `package.json` `"type": "module"` ile kuruldu; `tsc --noEmit` (Bun üzerinden ve doğrudan) sıfır hatayla doğrulandı (2026-12-11).
- **Cordis `FiberState` notu (doğrulandı: 2026-12-11, `tsc --noEmit` + `bun -e`):** `cordis@4.0.0-rc.15` çalışma zamanında `FiberState` nesnesini dışa aktarıyor ancak `.d.ts` dosyasında `declare const enum FiberState` olarak tanımlı. `isolatedModules` + `verbatimModuleSyntax` açıkken TS2748 verdiği için `src/core/plugins.ts` içinde sabit sayısal değerler (`ACTIVE=2, FAILED=3, DISPOSED=4`) kullanılır; `fiber.state` public getter'dır ve `internal/status` event'i ile izlenir.
- **Çağıran eklenti adı (doğrulandı: 2026-12-11, `bun -e`):** `Service` içinde `this.ctx.fiber.name` doğrudan çağıran eklentinin `name` alanını verir.
- **`Service` içinde sıkı `inject` kuralı (doğrulandı: 2026-12-11, `bun test`):** Bir `Service` metodu içindeki `this.ctx`, **çağıran** eklentinin bağlamıdır. Servis kendi `inject` ettiği bağımlılıklara (`ctx.secrets`, `ctx.session` vb.) erişirken `this.ctx` kullanırsa, o servisi `inject` etmemiş çağıran eklentiler `cannot get property "<svc>" without inject` hatası alır. Çözüm: servis kurucusunda `private readonly ownCtx = ctx` saklanır; çağıranın yaşam döngüsüne bağlanan kayıtlar için `this.ctx.effect`, servisin kendi bağımlılıkları için `this.ownCtx` kullanılır.
- **Servis proxy kimliği (doğrulandı: 2026-12-11, `bun test`):** `ctx.context` gibi servis erişimleri her okumada çağıran bağlamına bağlı yeni bir proxy döndürebilir; bu yüzden `opts.store === ctx.context` gibi referans eşitliği karşılaştırması güvenilir değildir (`isMainSession` açık boolean bayrağıyla geçilir).

## Cordis v4 (doğrulandı: 2026-12-10, scratchpad'de bun ile yazılan deneme betikleriyle)

- **Servis içindeki `this.ctx` çağıranın bağlamına bağlı.** Bir eklenti `ctx.tools.register()` çağırdığında, servis içindeki `this.ctx` o eklentinin fiber'ına aittir (denemede `uid: 2`). Bu sayede `this.ctx.effect(...)` kaydı çağıran eklentiye bağlanır.
- **Effect'ler otomatik temizleniyor.** `fiber.dispose()` çağrısından sonra effect'in döndürdüğü temizlik fonksiyonu çalıştı; araç registry'den silindi.
- **`ctx.serial` dinleyiciyi bekliyor.** 50 ms bekleyen bir async dinleyici beklendi; string dönen dinleyici zinciri kesti ve o değer döndü (`'denied'`). Hiçbir dinleyici değer dönmezse sonuç `undefined`.
- **Hata davranışı.** `apply` içinde fırlatılan hata `await ctx.plugin(...)` çağrısını reject ediyor. Fiber'ın `_state` alanı `3` (`FAILED`) oluyor; hata `_failure` alanında. Bu alanlar private olduğu için durum takibinde `internal/status` event'i tercih edilmeli.
- **`ctx.plugin` deprecated.** Yerine `ctx.use` kullanılmalı (`registry.d.ts`'de böyle yazıyor).
- **`waterfall` beklediğimiz gibi değil.** Cordis'in kendi `internal/*` event'lerinde imza `(…args, next)` biçiminde, yani middleware gibi çalışıyor; "değeri sırayla dönüştür" anlamına gelmiyor. Context pipeline bu yüzden kendi küçük kayıt yapımızla yazılacak.
- **Bağımlılıklar.** v4'ün yalnızca iki bağımlılığı var: `cosmokit` ve `@standard-schema/spec`. Logger, Context'in içinde yerleşik geliyor.
- **`ctx.get` inject kuralına takılmıyor (doğrulandı: 2026-12-15, scratchpad'de bun deneme betiği, `cordis@4.0.0-rc.15`).** `inject` listesinde olmayan bir servise `ctx.i18n` ile erişmek "cannot get property without inject" hatası fırlatıyor. `ctx.get('i18n')` ise servis kuruluysa servisi, değilse `undefined` döndürüyor. `t()` yardımcısı bu yüzden `ctx.get` kullanır ve hiçbir eklentinin `inject` listesine `i18n` eklemesi gerekmez (D-94).
- **Sürüm geçmişi.** v3 (`3.18.1`) en son 2024-09'da yayınlandı. v4 `rc.15` ise 2026-12-07'de yayınlandı. Birçok API `@experimental` etiketli.

## Cordis v4: doğrulanacaklar

- **Bağımlı eklentilerin askıya alınması:** `inject` ile bir servise bağlı eklentinin, servis kapatılınca askıya alınıp servis geri gelince yeniden yüklendiği varsayılıyor (`db`, izleyiciler, paylaşılan kaynaklar). Henüz denenmedi; ilk kullanıldığı fazda bun ile deneme betiğiyle doğrulanacak.

## Bun derleme (doğrulandı: 2026-12-11, `dist/dsh-darwin-arm64` tam uygulama derlemesiyle)

- `bun build src/index.ts --compile --target=bun-darwin-arm64 --outfile dist/dsh-darwin-arm64` tüm `dsh` uygulamasını (317 modül, tüm Faz 0–6 eklentileri dahil) 136 ms'de 88 MB tek dosyalık binary olarak derledi (macOS arm64, 2026-12-11).
- 2026-12-11, Bun 1.4.5. `npm run build:all` altı binary üretti. `test/package-smoke.ts`, macOS ARM64 ile Docker’da Linux ARM64 ve x64 (glibc), x64 (musl) üzerinde sahte Ollama üzerinden dosya okudu. Derlenmiş binary, onaylı bir TypeScript eklentisini `Bun.plugin` / `builder.module` ile doğrulanan bellek içi kaynaktan yükledi. Eklentinin Node yerleşik modül importu çalıştı ve `import.meta.dir` kaynak dizinini verdi. Alpine 3.22 taban imajında musl çalışma zamanı `libstdc++.so.6` eksikliği bildirdi. Kitaplığı içeren Alpine imajında aynı test geçti.
- **Harici `.ts` dosyası çalışma anında yüklenebiliyor:** Derlenmiş `dist/dsh-darwin-arm64` binary'si `DSH_HOME/ext/git-info.ts` (bugünkü adıyla `PLUGSH_HOME`) harici eklentisini `await import(fileUrl)` ile sorunsuz yükledi ve canlı Ollama ile `read_file` turunu tamamladı (2026-12-11).
- **Doğrulanmadı:** Harici dosya `import 'cordis'` yapabilir mi? Muhtemelen yapamaz (`examples/git-info.ts` ve `examples/grafana-watch.ts` yalnızca `ctx` üzerinden çalışır).
- **Doğrulanmadı:** Diğer platformlar için çapraz derleme (cross-compile) sırasında Bun hedef runtime'ı ağdan indiriyor; bunun için internet gerekir.

## marked-terminal (doğrulandı: 2026-12-10)

- Çıktı bir TTY değilken (pipe) renkler kapanıyor; başlıklar ve kalın yazı düz metin olarak çıkıyor. Bu beklenen davranış, çünkü chalk TTY olmayan çıktıda renkleri otomatik kapatıyor.
- Liste ve kod blokları 4 boşlukla girintileniyor. `reflowText` gibi seçeneklerin ayarı Faz 1a'da denenecek.
- `marked-terminal` 7.x, `marked >=13 <19` sürümlerini istiyor; `marked@15` uyumlu.

## Bilinen tuzaklar (doğrulanmadı, Faz 1a'da denenecek)

- **Readline ve raw mode.** Readline TTY'de stdin'i raw moda alıyor. Bu yüzden Ctrl+C işletim sistemi sinyali olarak gelmiyor, readline'ın `'SIGINT'` event'i olarak geliyor. Ajan çalışırken readline duraklatılırsa Ctrl+C hiç algılanmayabilir. Plan: çalışma sırasında `setRawMode(false)` ve `process.on('SIGINT')`, girdi beklerken readline'ın `'SIGINT'` event'i. İkisi de aynı `interrupt()` fonksiyonuna gider. Bun'ın readline uyumluluğu ayrıca denenecek.
- **Tab kısayolu.** Tab tuşu readline'ın otomatik tamamlamasıyla çakışıyor. Mod değiştirmek için Shift+Tab (`\x1b[Z`) adayı; denenecek (Q-08).
- **Windows'ta CRLF.** `edit_file` aranan metni bulamazsa ve dosya `\r\n` kullanıyorsa, aranan ve yeni metin CRLF'e çevrilip tekrar denenmeli.
- **Shell süreçleri.** Unix'te `detached: true` ile process group oluşturulup `process.kill(-pid)` ile kapatılmalı. Windows'ta `taskkill /pid <pid> /T /F` kullanılmalı.

## Bifrost (web kaynaklarından, 2026-12-10; kendi kurulumunda doğrulanacak)

- Bifrost, Maxim AI'ın geliştirdiği bir LLM gateway'i. Varsayılan olarak yerelde `:8080` portunda çalışıyor. Birleşik uç noktası `/v1/chat/completions`, model adları `provider/model` biçiminde (örneğin `openai/gpt-4o-mini`). Kaynaklar: [GitHub](https://github.com/maximhq/bifrost), [API referansı](https://docs.getbifrost.ai/api-reference/openai-integration/create-chat-completion-openai-format.md).
- OpenAI SDK'sının doğrudan kullanılabilmesi için ayrıca `/openai/v1/chat/completions` yolu var. Bizim `bifrost` eklentimiz birleşik `/v1` uç noktasını kullanır. Kaynak: [OpenAI uyumluluğu](https://www.getmaxim.ai/docs/bifrost/usage/http-transport/integrations/openai-compatible).
- Model adındaki önek, Bifrost'ta yapılandırılmış sağlayıcının adıdır; bu ad özel bir ad da olabilir (örneğin `vllm-local/...`).
- Bifrost, cevapların tüm sağlayıcılar için OpenAI uyumlu döndüğünü söylüyor. Kaynak: [desteklenen sağlayıcılar](https://docs.getbifrost.ai/providers/supported-providers/overview).
- **Doğrulanmadı:** `/v1/models` uç noktasının modellerin yeteneklerini (görsel, araç) döndürüp döndürmediği. Döndürmüyorsa yetenekler `router.json`'da elle tanımlanır.

## Ollama yerel API (doğrulandı: 2026-12-11, yerel Ollama `http://localhost:11434` ve `qwen2.5:7b` ile canlı test)

- `/api/tags` cevabında her model için `capabilities` (`completion`, `tools`, `vision`, `thinking`, `audio`) ve `details.context_length` alanları doğrudan dönüyor (doğrulandı: 2026-12-11, `curl /api/tags`). `ollama.ts` bunlar varsa `/api/show` çağırmadan keşfi anında tamamlar, yoksa `/api/show`'a düşer.
- `options.num_ctx` ile bağlam penceresi ayarlanabiliyor; ancak yerel modeller `262144` gibi çok büyük doğal pencere bildirebildiği için `ollama.ts` keşfedilen değeri `defaultNumCtx` (32768) ile sınırlar ki yerel RAM taşmasın.
- `/api/chat` NDJSON akışı, nesne biçimindeki `tool_calls[].function.arguments` dönüşümü ve `role: 'tool'` + `tool_name` araç sonucu dönüşü canlı `qwen2.5:7b` ile `read_file` çağrılarak uçtan uca doğrulandı (2026-12-11).
- `/api/chat` mesajlarında görseller `images` dizisinde base64 olarak gönderiliyor. Kaynak: [Ollama chat API](https://docs.ollama.com/api/chat.md).
- **Henüz ayrıca doğrulanmadı:** `think` isteği ve cevaptaki `message.thinking` alanının farklı reasoning modellerinde (`qwen3`, `gemma4`) akış davranışı.

## OpenRouter (doğrulandı: 2026-12-11, canlı `GET https://openrouter.ai/api/v1/models` ile)

- `/api/v1/models` cevabında doğrulanan alanlar:
  - `context_length` ve `top_provider.context_length` (ikisi de varsa küçük olanı alınır) ile `top_provider.max_completion_tokens`
  - `architecture.input_modalities` (ör. `["text", "image", "file"]`) → `"image"` varsa `vision` yeteneği
  - `supported_parameters` içinde `"tools"` → `tools`, `"reasoning"` veya `"include_reasoning"` → `reasoning`
  - `pricing.prompt` ondalık metin (token başına USD, ör. `"0.000008"`) → `<= 0.000001` (`$1/1M`) ise `cheap` etiketi
- `OPENROUTER_API_KEY` ortamda tanımlı değilse `openrouter` uzaktan keşif yapıp kataloğu kimliksiz bulut modelleriyle doldurmaz.
- **Henüz doğrulanmadı (canlı ücretli istek gerektirir):** Akıştaki düşünme alanının canlı cevaptaki adı (`delta.reasoning` ve `delta.reasoning_content` ikisi de `openai-wire.ts`'te desteklenir).

## MCP (doğrulandı: 2026-12-11, `test/mock-mcp.ts` + `test/faz4.test.ts`; gerçek Playwright MCP ayrıca denenmedi)

- Sıfır bağımlılıklı stdio JSON-RPC 2.0 istemcisi (`plugins/loaders/mcp.ts`) `initialize`, `notifications/initialized`, `tools/list` (sayfalama dahil), `tools/call` (metin, base64 görsel → `ToolResult.images`, `isError`), `notifications/tools/list_changed`, süreç çökmesinde araç düşürme ve eklenti kapanınca süreç ağacı sonlandırma akışlarıyla doğrulandı (2026-12-11).
- Gerçek Playwright MCP (`npx @playwright/mcp`) canlı ortamda henüz denenmedi.

## Veritabanı sürücüleri (doğrulanmadı; `db` servisi yazılırken denenecek)

- **Postgres:** Bun'ın dahili bir Postgres istemcisi (`Bun.sql`) olduğu biliniyor; derlenmiş binary'de ve kurumsal ağda (TLS, kimlik doğrulama yöntemi) çalıştığı denenmedi. Yedek aday saf JS `postgres` paketi.
- **Oracle:** `oracledb` paketinin "thin" modunun Oracle Instant Client olmadan çalıştığı biliniyor. Bun'da ve derlenmiş binary'de çalışıp çalışmadığı denenmedi. Çalışmazsa alternatif aranacak; native modül eklenmez.
- **Salt-okunur oturum:** Postgres'te `default_transaction_read_only`, Oracle'da `SET TRANSACTION READ ONLY` kullanılacak; ikisi de gerçek DB ile denenecek.

## Oturum günlüğü (macOS'ta doğrulandı: 2026-12-11, `test/faz1a.test.ts` + `test/faz2.test.ts`; Windows'ta henüz denenmedi)

- Bun'da `node:fs` ile sona ekleme + `fsyncSync`, `truncateSync` ile bozuk kuyruk onarımı (`.bad` yedeğiyle) ve `ctx.tmp.contains` için `realpathSync` / en yakın mevcut üst klasör çözümü macOS'ta testlerle doğrulandı (2026-12-11).
- Windows'ta `fsync`, `truncateSync` ve büyük/küçük harf / sürücü harfi kontrolü Faz 5'te doğrulanacak.

## Ollama bulut modelleri (doğrulanmadı; Faz 6'da denenecek)

- Ollama yerel API'si üzerinden bulut modelleri de çalıştırabiliyor (kaynak: Ollama Cloud belgeleri, Codex'in aktardığı bilgi; kendim denemedim).
- Bu modellerin `/api/tags` ve `/api/show` çıktısında nasıl ayırt edildiği (adındaki `cloud` etiketi, uzak sunucu alanı) gerçek kurulumda denenecek. D-61'in tespit kuralı bu sonuca göre kesinleşecek.

## İzleyiciler (doğrulanmadı; Faz 6'da denenecek)

- **İşletim sistemi bildirimleri:** Komutları `osNotificationCommand` üretir (`src/plugins/notify.ts`).
  - **macOS (doğrulandı: 2026-12-11, macOS'ta `osascript` ve `osacompile` ile, bildirim gösterilmeden):** `osascript -e 'on run argv' -e '…' -e 'end run' <başlık> <metin>` biçiminde argümanlar `item N of argv` ile okunur. Tırnak, ters bölü, yeni satır ve `--help` gibi `-` ile başlayan metinler veri olarak geçti. `display notification (item 2 of argv) with title (item 1 of argv)` betiği `osacompile` ile hatasız derlendi.
  - **Linux (doğrulanmadı):** `notify-send -- <başlık> <metin>`. `--`, `-` ile başlayan metnin seçenek sayılmaması içindir. `notify-send` masaüstünde kurulu olmayabilir; eksikse `error` olayı yutulur.
  - **Windows (doğrulanmadı, elle doğrulanacak):** Windows PowerShell 5.1 (`powershell.exe`) WinRT `ToastNotificationManager` ile `ToastText02` şablonunu gösterir. PowerShell 7 (`pwsh`) WinRT tiplerini yüklemediği için kullanılmaz. Bildirim, Windows PowerShell'in AppUserModelID'siyle (`{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe`) gönderilir. Başlık ve metin `PLUGSH_NOTIFY_TITLE` / `PLUGSH_NOTIFY_BODY` ortam değişkenleriyle geçer.
- **Terminale prompt beklenirken yazmak:** readline satırı açıkken araya bir satır basıp prompt'u yeniden çizmek gerekir; "Bilinen tuzaklar"daki readline notlarıyla birlikte denenecek.
- **Grafana API:** Tetiklenmiş alarmları ve sorgu sonuçlarını veren uç noktalar kurumdaki Grafana sürümünde doğrulanacak.

## LLM protokolü (OpenAI uyumlu)

- **İstek:** `POST {baseUrl}/chat/completions`, gövde `{ model, messages, tools, stream: true, stream_options: { include_usage: true } }`.
- **Cevap akışı:** SSE formatında `data: {...}` satırları, sonunda `data: [DONE]`.
  - Metin `choices[0].delta.content` alanında gelir.
  - Araç çağrıları `delta.tool_calls[{ index, id, function: { name, arguments } }]` olarak parça parça gelir; `index`'e göre biriktirilir.
  - Kullanım bilgisi son parçada `usage` alanında gelir.
- **`index` göndermeyen sunucular (Ollama'nın OpenAI uyumlu ucu gibi):** `openai-wire` parçayı aynı `id`'li çağrıya ekler. `id` yoksa parça son çağrının devamıdır; yeni bir fonksiyon adı taşıyorsa yeni çağrı başlar. `id` hiç gelmezse `call_<rastgele>` üretilir. `stream_options` alanı yok sayılabilir. (Davranış `test/faz1b.test.ts`'te sahte SSE ile sınandı, 2026-12-11.)
- **DeepSeek (`deepseek-flash` / `deepseek-v4-pro`, canlı API ile doğrulandı: 2026-12-12):** `https://api.deepseek.com/v1/models` `context_window` (1.048.576), üst düzey `input_modalities` (`["text","image"]`) ve `effort` (`low`/`high`/`max`) alanlarını döndürür. Çok turlu araç çağrısında düşünme modundaki asistan mesajı `reasoning_content` olmadan geri gönderilirse `HTTP 400` (`The reasoning_content in the thinking mode must be passed back to the API`) döner; `reasoning_content` geri gönderildiğinde `HTTP 200` ile çalışır (D-87). Akışlı yanıtlarda `stream_options: { include_usage: true }` ile `prompt_tokens_details.cached_tokens` ve `completion_tokens_details.reasoning_tokens` gelir.

## Workspace parmak izi ve tur defteri (macOS'ta doğrulandı: 2026-12-11, `test/faz7.test.ts`)

- `fs.statSync(...).mtimeMs` Bun 1.4.5'te macOS (APFS) üzerinde kesirli milisaniye döndürüyor. Aynı boyutla art arda yeniden yazılan bir dosyada 200 denemenin hepsinde `size:mtime` imzası değişti (scratchpad betiği, `writeFileSync` + `statSync` çiftleri). Linux ve Windows dosya sistemlerinde mtime çözünürlüğü denenmedi; kaba çözünürlüklü bir dosya sisteminde aynı boyutlu hızlı yeniden yazma kaçabilir. Bu yüzden yazma araçlarının hedef yolu parmak izinden bağımsız olarak değişiklik sayılır.
- `snapshotWorkspace` testi: içerik değişikliği ve yeni dosya bulunur, `node_modules` içindeki değişiklik yok sayılır, dosya sınırı aşılınca parmak izi alınmaz.
- Paralel salt-okunur çağrılar: iki `read` etiketli araç bir adımda `Promise.all` ile çalıştı; hızlı olan önce bitti, `tool-end` kayıtları ve geçmişe eklenme orijinal sırayla yapıldı.
- Windows'ta (`\` ayraçlı yollar, büyük/küçük harf) parmak izi ve `notFoundHints` henüz denenmedi; yollar `/` ile normalize edilerek tutuluyor.
