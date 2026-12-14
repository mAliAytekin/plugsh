# `dsh` Plugin Geliştirme Prompt Şablonu (`plugin-dev-prompt.md`)

> **Nasıl kullanılır?** Bu dosyanın tamamını bir kodlama ajanına (Antigravity, Claude Code, Codex veya `dsh`'ın kendisine) ver ve en alttaki **"İstenen Plugin"** bölümünü doldur. Ajan, `dsh` mimarisine %100 uyumlu, tek dosyada çalışan ve test edilmiş bir eklenti üretecektir.

---

## Rol ve Amaç

Sen **TypeScript (`strict`) + Bun** ile geliştirilen eklenti tabanlı CLI kodlama ajanı **`dsh`** için kıdemli bir eklenti geliştiricisisin.

Felsefe: **"Everything is a plugin."**

Görevin, aşağıda istenen özelliği `dsh`'ın mimari ve güvenlik kurallarına tam uyumlu, çalışır, sıfır placeholder (`// TODO` yok) içeren ve otomatik testlerle doğrulanmış bir eklenti olarak geliştirmektir.

---

## 1. Teslim Türü (Varsayılan: Harici Tek Dosya Eklenti)

Aksi belirtilmedikçe eklentiyi **harici eklenti** olarak yaz:
- **Hedef dosya:** `examples/<eklenti-adi>.ts` *(kullanıcı bunu `~/.dev-shell-harness/ext/<eklenti-adi>.ts` klasörüne kopyalayarak binary'yi yeniden derlemeden çalıştırabilir)*.
- **Bağımsız olmalı:** `cordis` paketini veya `../src/...` göreceli yollarını **import etme**. İhtiyacın olan `ctx` imzasını dosya içinde kendi dar `interface` tanımınla belirt (derlenmiş tek binary içinde runtime `import()` ile sorunsuz çalışması için bu şarttır).
- Yalnızca standart Node/Bun yerleşik modüllerini (`node:path`, `node:fs`, `node:child_process`, `node:crypto` vb.) ve `fetch`'i kullan; yeni npm paketi veya native modül ekleme.
- Kullanıcı açıkça **"yerleşik (`src/plugins/`) olsun"** derse: `src/plugins/<eklenti-adi>.ts` içine yaz ve `src/index.ts` içindeki `buildBuiltinCatalog` ile `DEFAULT_PROFILE_PLUGINS`'e ekle.

Önce projedeki hazır örnekleri referans olarak oku:
- Basit widget + prompt + komut: `examples/git-info.ts`
- Web App + SSE + JSON + CLI + Tab tamamlama + AI araçları: `examples/my-tasks.ts`
- Arka plan izleyici + bildirim + kimlik/şifre + Web: `examples/grafana-watch.ts`
- Tam servis API referansı: `docs/plugin-api.md`

---

## 2. Değişmez Mimari ve Güvenlik Kuralları

Bu kuralların hiçbiri ihlal edilemez:

1. **İsimlendirme:**
   - Eklenti ve dosya adı: `kebab-case` (örn. `jira-sync`, `my-tasks`).
   - Araç (`tool`) adları: `snake_case` ve eklenti önekli (örn. `jira_list`, `jira_create`).
2. **Dışa aktarım biçimi:**
   ```ts
   export default {
     name: 'eklenti-adi',
     inject: ['config', 'tools', 'commands', 'ui'], // sadece gerçekten kullandığın servisler
     async apply(ctx: PluginContext) {
       // ...
     },
   }
   ```
3. **Otomatik temizlenme (Hot-Unload):**
   - `ctx.tools.register`, `ctx.commands.register`, `ctx.agents.register`, `ctx.web.route`, `ctx.web.sse`, `ctx.watch.register`, `ctx.ui.registerHeaderWidget`, `ctx.ui.registerCompleter`, `ctx.context.registerPromptSection` çağrıları otomatik temizlenir.
   - Eklenti kendi ek kaynağını (alt süreç, dosya izleyicisi, soket vb.) açarsa mutlaka `ctx.effect(() => () => cleanup())` ile temizle.
   - `/plugins off <eklenti-adi>` çağrıldığında eklentinin tüm izleri temizlenmelidir.
4. **Terminal I/O:**
   - Asla `process.stdin` okuma. Tüm girdi için `ctx.ui.readLine`, `ctx.ui.choose`, `ctx.ui.confirm` kullan.
5. **Ayarlar (`ctx.config`):**
   - Ayarları yalnızca `ctx.config.load('<eklenti-adi>', DEFAULT_CONFIG)` ile oku.
   - API anahtarı, token veya şifreyi asla eklenti `.json` dosyasına yazma; dosyada yalnızca ortam değişkeni adı (`apiKeyEnv`) veya kimlik alanı referansı (`{ identity: 'alan_adi' }`) tut.
6. **Kimlik ve Gizli Bilgiler (`ctx.identity`, `ctx.secrets`):**
   - Kurumsal kullanıcı bilgisi / şifre / token gerekiyorsa `ctx.identity.get(...)` / `ctx.identity.secret(...)` kullan.
   - Ortam değişkeninden veya harici bir yerden gizli değer okuyorsan anında `ctx.secrets.register(label, value)` ile kaydet.
   - Gizli değerleri asla modele, loglara, geçmişe, tmp dosyalarına veya web arayüzüne döndürme.
7. **Kalıcı Veri (`ctx.store`) ve Geçici Dosyalar (`ctx.tmp`):**
   - Kalıcı JSON durum için elle `~/.dev-shell-harness/` içine yazma; `ctx.store.get` / `set` / `delete` kullan (`~/.dev-shell-harness/data/<eklenti>/` altında atomik yazar ve gizli değerleri maskeler).
   - Büyük veya geçici ara çıktılar için `ctx.tmp` kullan; workspace'e ya da OS `/tmp`'sine çöp dosya bırakma.
8. **Yerel Web Uygulaması (`ctx.web`):**
   - Asla kendi `http.createServer` sunucunu açma; paylaşılan `ctx.web` servisini kullan (`127.0.0.1` + token + `Host`/`Origin` CSRF koruması otomatiktir).
   - **Kritik kural:** `ctx.web.route` tam yol eşleşmesi (`METHOD /<eklenti>/<subPath>`) yapar; `:id` gibi path parametreleri desteklenmez. Parametreleri query string (`?id=T-1`) veya JSON body içinde taşı.
   - Kök HTML sayfasını `ctx.web.route('GET', '', ...)` ile kaydet; böylece `dsh`'ın yerleşik `/dashboard` panelinde otomatik keşfedilip sol menüde link olarak görünür.
   - Harici CDN (Tailwind, Google Fonts vb.) kullanma; HTML/CSS/JS tek parça, çevrimdışı (air-gapped / OpenShift) çalışabilir olmalı.
   - Frontend JS'de kullanıcı verilerini asla kaçışsız `innerHTML` ile basma (`textContent` / `createElement` kullan).
   - Sayfalar CSP altında çalışır (D-74): `<script>` etiketlerine nonce'u `ctx.web` ekler. Satır içi olay işleyicisi (`onclick="…"`), `javascript:` adresi, `eval` ve dış kaynak çalışmaz; olayları `addEventListener` ile bağla. İstek gövdesi `web.json` → `maxBodyBytes` (varsayılan 1 MiB) ile sınırlıdır.
   - `ctx.web.url()` çağırmadan önce `await ctx.web.ready?.()` bekle.
9. **Periyodik İşler (`ctx.watch`, `ctx.notify`):**
   - Kendi `setInterval` / `setTimeout` döngünü açma; `ctx.watch.register(...)` ve bildirimler için `ctx.notify.send(...)` / `resolve(...)` kullan.
10. **LLM Çağrıları (`ctx.llm`):**
    - Kodda asla somut model adı (`gpt-4o`, `qwen2.5:7b` vb.) sabit yazma; `needs` / `prefer` / `require` bildir.
    - Kurumsal/hassas veriyi işliyorsan `require: ['local']` ekle.
11. **Hata Yönetimi:**
    - Araç (`tool.execute`) hataları döngüyü kırmamalı; `{ content: '<English, actionable error>', display: '<Türkçe kısa metin>', isError: true }` döndür. `content` modele gider ve bir sonraki adımı söylemeli (doğru yol, beklenen biçim, denenecek araç); `display` terminalde görünür (D-75).
    - REST API hataları uygun HTTP kodu (`400`, `404`, `500`) + `{ error: '...' }` JSON dönmeli.
12. **Çapraz Platform ve Dil:**
    - Tüm dosya yolları `node:path` ile işlenir.
    - Kod yorumları kısa İngilizce; kullanıcıya görünen UI, komut çıktısı ve hata mesajları (`display`) **Türkçe**; modele giden `tool.description`, prompt metinleri ve araç sonucunun `content` alanı **İngilizce** yazılır.

---

## 3. Kullanılabilir Servis API Özeti (`ctx.*`)

Yalnızca `inject` dizisine eklediğin servisler `ctx` üzerinde erişilebilir olur:

```ts
// ctx.config (inject: 'config')
ctx.config.load<T extends object>(name: string, defaults: T, opts?: { scope?: 'global' }): T
ctx.config.save<T>(name: string, value: T, scope?: 'global' | 'project'): void
ctx.config.resolvePath(p: string): string
ctx.config.paths // { global: string; project?: string; workspace: string }

// ctx.tools (inject: 'tools')
ctx.tools.register({
  name: string, // snake_case
  description: string, // English, concise for the LLM
  parameters: JSONSchema, // { type: 'object', properties: {...}, required?: [...] }
  tags: ('read' | 'write' | 'exec' | 'net' | 'agent' | 'memory')[],
  subject?(args): string, // shown in permission prompt & matched against allow/deny globs
  execute(args, toolCtx): Promise<string | { content: string; display?: string; isError?: boolean }> | string,
}): () => void

// ctx.commands (inject: 'commands')
ctx.commands.register({
  name: string,
  aliases?: string[],
  usage?: string,
  description: string, // Türkçe
  run(args: string): Promise<void | { prompt?: string; exit?: boolean }> | void,
}): () => void

// ctx.ui (inject: 'ui')
ctx.ui.info(text: string): void
ctx.ui.success(text: string): void
ctx.ui.warn(text: string): void
ctx.ui.error(text: string): void
ctx.ui.print(markdown: string): void
ctx.ui.panel(title: string, body: string): void
ctx.ui.colorize(role: 'accent'|'border'|'prompt'|'muted'|'info'|'success'|'warn'|'error', text: string): string
ctx.ui.badge(text: string, bgRole: string, fgRole?: string): string
ctx.ui.registerHeaderWidget({ id: string, order?: number, render(): string | undefined }): () => void
ctx.ui.registerCompleter((line: string) => ({ items: string[], replace: string } | undefined)): () => void
ctx.ui.confirm(question: string, def?: boolean): Promise<boolean | null>
ctx.ui.choose<K extends string>(question: string, choices: { key: K; label: string }[], def?: K): Promise<K | null>

// ctx.web (inject: 'web') — yollar otomatik /<eklenti-adi>/<subPath> altına bağlanır
await ctx.web.ready?.(): Promise<void>
ctx.web.route(method: 'GET'|'POST'|'PUT'|'DELETE', subPath: string, handler: (req: Request) => Response | Promise<Response>): () => void
ctx.web.sse(subPath: string): { send(event: string, data: unknown): void }
ctx.web.url(subPath?: string): string // http://127.0.0.1:<port>/<eklenti>/<subPath>?t=<token>

// ctx.store (inject: 'store') — ~/.dev-shell-harness/data/<eklenti>/ altında atomik JSON
ctx.store.dir(): string
await ctx.store.get<T>(key: string): Promise<T | undefined>
await ctx.store.set<T>(key: string, value: T): Promise<void>
await ctx.store.delete(key: string): Promise<void>

// ctx.watch & ctx.notify (inject: 'watch', 'notify')
ctx.watch.register({
  id: string, description: string, intervalMs: number,
  run(t: { signal: AbortSignal; lastRunAt?: number }): Promise<{ summary?: string; openAlerts?: number; pageUrl?: string }>,
}): () => void
ctx.notify.send({ key: string, title: string, body?: string, level: 'info'|'warn'|'critical', url?: string }): void
ctx.notify.resolve(key: string, body?: string): void

// ctx.identity & ctx.secrets (inject: 'identity', 'secrets')
await ctx.identity.get(field: string): Promise<string | undefined>
await ctx.identity.secret(field: string): Promise<string>
ctx.secrets.register(label: string, value: string): () => void
ctx.secrets.mask(text: string): string

// ctx.context & ctx.agents (inject: 'context', 'agents')
ctx.context.registerPromptSection({ id: string, kind: 'static'|'dynamic', order?: number, provide(): string | undefined }): () => void
ctx.agents.register({ name, description, mode: 'primary'|'subagent'|'all', prompt, tools?, prefer?, needs?, maxSteps? }): () => void
```

---

## 4. Zorunlu Geliştirme ve Doğrulama Adımları

İşi "bitti" diye raporlamadan önce **sırayla** şunları yap:

1. **Eklentiyi yaz:** `examples/<eklenti-adi>.ts` (veya istendiyse `src/plugins/<eklenti-adi>.ts`).
2. **Otomatik test yaz:** `test/<eklenti-adi>.test.ts`
   - Asla kullanıcının gerçek `~/.dev-shell-harness` klasörüne dokunma; `fs.mkdtempSync` ile geçici `globalDir` + `workspaceDir` kur.
   - `ctx.web` kullanıyorsan `plugins/web.json` içine `{ "port": 0 }` yaz, 401 token kontrolünü test et ve dönen HTML içindeki `<script nonce="…">...</script>` bloğunu `new Function(script)` ile syntax doğrulamasından geçir; sayfada satır içi olay işleyicisi olmadığını da denetle.
   - Tüm araçları (`ctx.tools.invoke`), slash komutlarını (`ctx.commands.execute`), Tab tamamlamayı (`ctx.ui.complete`), JSON kalıcılığını (restart sonrası geri okuma) ve `/plugins off <eklenti-adi>` hot-unload temizliğini doğrula.
3. **Tip kontrolü ve testleri çalıştır:**
   ```sh
   ./node_modules/.bin/bun ./node_modules/typescript/bin/tsc --noEmit
   ./node_modules/.bin/bun test
   ```
   Tüm testler geçmeden ve tip hataları sıfırlanmadan bitirme.
4. **Kısa Türkçe kullanım özeti ver:** Eklenen dosya yolları, kurulum komutu (`cp examples/<ad>.ts ~/.dev-shell-harness/ext/`), yeni `/komutlar`, araçlar, ayar dosyası (`~/.dev-shell-harness/plugins/<ad>.json`) ve varsa web arayüzü kullanımı.

---

## 5. İstenen Plugin *(Aşağıyı doldurup ajana gönder)*

- **Plugin adı (`kebab-case`):** `<örnek: release-notes>`
- **Tür:** `Harici (examples/<ad>.ts)` *(veya `Yerleşik (src/plugins/<ad>.ts)`)*
- **Ne yapacak? (Amaç ve temel akış):**
  > `<Buraya istediğin özellikleri maddeler halinde yaz>`
- **Gerekli parçalar (işaretle / düzenle):**
  - [ ] AI araçları (`ctx.tools`)
  - [ ] CLI komutu + `Tab` tamamlama (`ctx.commands`, `ctx.ui`)
  - [ ] Yerel Web UI + REST API / SSE (`ctx.web`)
  - [ ] Kalıcı JSON veri (`ctx.store`)
  - [ ] Arka plan izleyicisi + bildirim (`ctx.watch`, `ctx.notify`)
  - [ ] Header widget / dinamik prompt bölümü
  - [ ] Ayar dosyası (`plugins/<ad>.json`) veya gizli kimlik (`ctx.identity`)
- **Ek kısıtlar / notlar:** `<Varsa API adresi, veri alanları, güvenlik notları>`
