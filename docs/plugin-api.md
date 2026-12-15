# Eklenti API'si

> Buradaki imzalar sözleşmedir. Kod bu sözleşmeye uymalı; sözleşme değişirse önce bu belge güncellenir.

## Eklentinin anatomisi

Bir eklenti üç biçimde yazılabilir:

```ts
// 1) Nesne eklenti: en yaygın biçim
export default {
  name: 'git-info',
  inject: ['ui', 'context', 'commands', 'config'],   // bu servisler hazır olunca apply çalışır
  apply(ctx: Context) {
    const cfg = ctx.config.load('git-info', { showDirty: true })
    ctx.ui.registerHeaderWidget({ id: 'git', order: 30, render: () => `⎇ ${branch}` })
    ctx.commands.register({ name: 'git', description: 'git durumu', run: async () => { /* ... */ } })
    ctx.on('repl:before-prompt', refresh)
  },
}

// 2) Fonksiyon eklenti: (ctx, config) => void

// 3) Servis sınıfı: başka eklentilere bir servis sunacaksa
export class MyService extends Service {
  static inject = ['config']
  constructor(ctx: Context) { super(ctx, 'my') }
}
// Tip için: declare module 'cordis' { interface Context { my: MyService } }
```

**Kurallar:**

- **Temizlik otomatik olmalı.** Kayıt fonksiyonlarının hepsi temizliği kendisi yapar, çünkü içeride `ctx.effect` kullanır. Eklentinin kendi açtığı kaynaklar (zamanlayıcı, süreç, dosya izleyici) da `ctx.effect(() => { ...; return () => temizle() })` ile açılır.
- **Ayar adı:** `ctx.config.load(ad, varsayılan)` çağrısında `ad` genellikle eklentinin adıyla aynıdır.
- **Global durum tutma.** Eklenti tekrar yüklenebilir olmalı; modül seviyesinde durum saklanmaz.
- **Paylaşılan kaynak (D-42).** Başka eklentilerin de kullanacağı bir kaynağın (veritabanı, Jira gibi) bağlantı bilgisi tüketici eklentinin ayarına yazılmaz. Kaynak bir sağlayıcı eklentide servis olarak sunulur (biçim 3); tüketici `inject` eder ve kaynağa adıyla başvurur. Sağlayıcı, çağıran eklentiyi servis içindeki `this.ctx` üzerinden tanır ve kaynak başına `allow` listesini uygular. Örnek: `db.md`.

## Çekirdek servisler

### `ctx.secrets` (D-52)

```ts
register(label: string, value: string): Disposable   // bilinen bir gizli değer; eklenti kapanınca düşer
maskMessage(msg: ChatMessage): ChatMessage           // mesaj metni, görsel yolu, açıklama ve araç argümanları
maskArguments(raw: string): string                  // JSON argümanlarındaki metin değerleri
mask(text: string): string                          // bilinen değerleri [gizli: <label>] ile değiştirir
```

- Disk ya da ağ erişimi yoktur, yalnızca bellekteki bir registry'dir.
- Kaydedenler: API anahtarı okuyan sağlayıcılar, `identity` (gizli alanlar), `mcp` (`secretEnv` değerleri).
- Kullananlar: `secret-masker` adımı, oturum günlüğü, `tmp`, `store`, `memory`.
- 4 karakterden kısa değerler maskelenmez; aksi halde sıradan metinler de bozulur.

### `ctx.config`

```ts
load<T extends object>(name: string, defaults: T, opts?: { scope?: 'global' }): T
// varsayılan ← ~/.plugsh ← ./.plugsh birleştirilir; dosya yoksa global'e varsayılan yazılır
// scope: 'global' → proje dosyası hiç okunmaz (identity gibi projenin ezmemesi gereken ayarlar)
save<T>(name: string, value: T, scope?: 'global' | 'project'): void
resolvePath(p: string): string                         // göreli yollar workspace köküne göre çözülür
paths: { global: string; project?: string; workspace: string }   // project: proje güvenilmiyorsa undefined
projectTrusted: boolean
setProjectTrust(state: 'trusted' | 'session' | 'denied'): void   // yalnızca bootstrap çağırır (config.md "Proje güveni")
```

### `ctx.tmp` (D-41)

```ts
readonly root: string                     // ~/.plugsh/sessions/<proje>-<tarih>-<id>/tmp
dir(sub?: string): string                 // çağıran eklentinin klasörü: <root>/<eklenti>[/<sub>]; yoksa oluşturulur
write(name: string, content: string | Uint8Array, sub?: string): Promise<string>   // dir(sub) içine yazar, mutlak yolu döner
contains(p: string): boolean              // yol oturum klasörünün içinde mi (permissions kullanır; kurallar aşağıda)
```

- Eklenti adı verilmez: servis içindeki `this.ctx` çağıran eklentiye bağlı olduğu için klasör adı oradan gelir.
- **`contains` sınır kontrolü:** Otomatik onay buna dayandığı için kesin tanımlıdır:
  1. Yol `path.resolve` ile mutlak hale getirilir.
  2. Gerçek yol bulunur: dosya varsa `realpath`; yoksa var olan en yakın üst klasörün `realpath`'i ile kalan kısım birleştirilir. Böylece sembolik bağlantıyla dışarı çıkış yakalanır.
  3. `root`'un `realpath`'ine göre `path.relative` alınır; sonuç `..` ile başlıyorsa, mutlaksa ya da boşsa `false`.
  4. Windows'ta karşılaştırma büyük/küçük harfe duyarsızdır ve sürücü harfi farklıysa `false`.
- `write` metin içeriği `ctx.secrets.mask()` ile maskeleyerek yazar (D-52).
- Dosyalar eklenti kapatılınca silinmez; `session.json` → `tmpKeepDays` sonunda silinir.

### `ctx.session` (D-47)

```ts
readonly id: string                               // <proje>-<tarih>-<id>
append(e: LogEntry, opts?: { sync?: boolean }): Promise<void>   // sync: fsync ile diske yazılması beklenir
read(id?: string): AsyncIterable<LogEntry>        // varsayılan: bu oturum; yarım kalmış son satır atlanır
reopen(id: string): Promise<{ lastSeq: number; repairedBytes: number }>   // yalnızca --resume: bozuk kuyruğu keser (.bad'e kopyalar), seq'i devam ettirir (D-56)
list(filter?: { workspace?: string }): SessionInfo[]   // en yeniden eskiye

type LogEntry = { ts: number; seq: number; agent?: string } & (
  | { t: 'session'; v: 1; workspace: string; profile: string; mode: string; resumedFrom?: string }
  | { t: 'message'; msg: ChatMessage }                      // geçmişe giren user ve assistant mesajları
  | { t: 'tool-start'; callId: string; tool: string; args: string }   // araç çalışmadan önce, sync: true
  | { t: 'tool-end'; callId: string; result: ChatMessage }            // tool-result aşamasından sonra; sonucun son hali, sync: true (D-49)
  | { t: 'compact'; id: string; fromSeq: number; toSeq: number; summary: string }
  | { t: 'compact-undo'; compactId: string }                          // geri alma; var olan satır değiştirilmez
  | { t: 'mode'; mode: string } | { t: 'model'; model: string; pinned: boolean }
  | { t: 'permission'; callId: string; decision: 'allow' | 'deny'; by: 'rule' | 'user' | 'yes' }
  | { t: 'clear' }                                            // /clear: replay o ana kadarki geçmişi sıfırlar (D-59)
  | { t: 'note'; kind: string; step: number; detail?: string }   // tur kancası müdahalesi; replay yok sayar (D-76)
  | { t: 'end'; reason: 'exit' | 'interrupt' | 'error' })
```

- Yazıcı tektir; `append` çağrıları sıraya girer, `seq` oturum boyunca artar.
- Her kayıt diske yazılmadan önce `ctx.secrets.mask()` ile maskelenir. Görsellerin base64 verisi yazılmaz, yalnızca yol.
- Alt-ajanların mesajları da `agent` alanıyla yazılır (hata ayıklama için), ama `--resume` yalnızca ana geçmişi kurar.
- `origin: 'harness'` taşıyan `user` mesajları (tur kancalarının hatırlatmaları) diğer mesajlar gibi yazılır ve `--resume`'da geri gelir (D-76).
- Eklentiler günlüğe doğrudan mesaj yazmaz; mesajlar `ctx.context` üzerinden geçmişe girerken yazılır. Eklentiler yalnızca kendi olaylarını ekleyebilir (ileride telemetri gibi okuyucular için).

### `ctx.tools`

```ts
interface ToolDefinition<A = any> {
  name: string                          // snake_case, benzersiz
  description: string
  parameters: JSONSchema                // type: 'object'
  tags: ToolTag[]                       // 'read' | 'write' | 'exec' | 'network' | 'agent' | 'memory'
  execute(args: A, t: ToolContext): Awaitable<string | ToolResult>
  subject?(args: A): string             // izin deseni için konu: komut metni, dosya yolu...
  preview?(args: A, t: ToolContext): Awaitable<string | undefined>   // onay panelinde gösterilir (diff vb.)
}
interface ToolContext { signal: AbortSignal; cwd: string; agent: string; callId: string; allowedTools?: readonly string[] }
interface ToolResult { content: string; isError?: boolean; display?: string; data?: unknown; images?: ToolImage[] }
// content: modele gider; İngilizce ve bir sonraki adımı söyleyen metin (D-75)
// display: yalnızca UI'da gösterilir; hata satırı (↳) display ?? content basar
// images: araç sonucundaki görseller (D-38), örneğin tarayıcı ekran görüntüsü
type ToolImage =
  | { path: string; mediaType: string; label?: string }    // diskteki dosya
  | { data: string; mediaType: string; label?: string }    // base64; agent-loop oturum tmp klasörüne (agent-loop/images/) yazar

register(tool: ToolDefinition): Disposable
get(name: string): ToolDefinition | undefined
list(filter?: ToolPolicy): ToolDefinition[]       // her zaman profil politikasıyla kesiştirilir
invoke(call: ToolCall, t: ToolContext): Promise<ToolResult>
setPermissionGate(gate: (e: ToolEvent) => Promise<{ allow: true } | { allow: false; reason: string }>): Disposable
// yalnızca permissions eklentisi; tek kapı olabilir. Kapı yoksa invoke, tüm etiketleri 'read' olmayan aracı reddeder (D-63)
interface ToolPolicy { tags?: ToolTag[]; allow?: string[]; deny?: string[] }
```

**Politika anlamı:** Bir araç, politikaya ancak şu üç koşulun hepsini sağlarsa geçer:

1. `tags` verildiyse, aracın **tüm** etiketleri `tags` içinde olmalı. Örneğin `tags: [read]` politikası `[read, write]` etiketli bir aracı geçirmez.
2. `allow` verildiyse ve boş değilse, aracın adı bu listede olmalı.
3. Aracın adı `deny` listesinde olmamalı. `deny` her zaman `allow`'dan önce gelir.

**Araç sonucunda görsel (D-38):** `images` dolu dönerse `agent-loop` her görseli bir `image` parçası olarak `tool` mesajına ekler. Base64 veri önce diske yazılır, geçmişte yalnızca yol tutulur. Görselin modele nasıl gideceğine (doğrudan, `user` mesajına taşınarak ya da görsel köprüsüyle metne çevrilerek) sağlayıcı ve `vision` eklentisi karar verir; araç bununla uğraşmaz. Ayrıntılar `llm.md` §5'te.

**Politikaların birleşimi:** Profil, aktif mod ve agent tanımı politikaları **sırayla** uygulanır; araç hepsinden geçmelidir (kesişim). Profilin politikası bir **sınırdır**: politikaya takılan araçlar registry'de kayıtlı kalır, ama modele sunulmaz ve `invoke` ile çağrılamaz. Model böyle bir aracın adını uydurup çağırırsa "bilinmeyen araç" hatası alır.

```ts
```

### `ctx.commands`

```ts
interface CommandDefinition {
  name: string; description: LocalizedText; usage?: LocalizedText; aliases?: string[]   // LocalizedText: D-94
  run(args: string, c: CommandContext): Awaitable<void | CommandResult>
}
interface CommandResult { prompt?: string; exit?: boolean }   // prompt: ana ajana mesaj olarak gönderilir
register(cmd: CommandDefinition): Disposable
list(): CommandDefinition[]
execute(line: string): Promise<CommandResult | void>
```

### `ctx.agents`

```ts
interface AgentDefinition {
  name: string
  description: LocalizedText             // task aracının açıklamasına girer (modele giden metin İngilizce olmalı)
  mode: 'primary' | 'subagent' | 'all'
  prompt: string                         // system prompt (veya ona eklenecek metin)
  tools?: ToolPolicy                     // profil politikasıyla kesiştirilir
  model?: string                         // sabitlenmiş model id'si (isteğe bağlı)
  needs?: Cap[]                          // zorunlu yetenekler (dikkatli kullan: karşılanmazsa agent çalışmaz)
  prefer?: string[]                      // tercihler, yetenek ya da etiket: plan → ['reasoning'], explorer → ['fast']
  maxSteps?: number
  expose?: 'task' | 'tool' | 'both'      // varsayılan 'task'
  parameters?: JSONSchema                // expose 'tool' ya da 'both' ise
  canDelegate?: boolean                  // alt-ajan olarak çalışırken task aracını görebilir mi
}
register(def: AgentDefinition): Disposable
get(name): AgentDefinition | undefined
list(mode?: AgentDefinition['mode']): AgentDefinition[]
active: string                           // aktif birincil agent (mod)
setActive(name: string): void            // agent:mode-changed yayınlar
```

### `ctx.llm`

Tipler ve kurallar `llm.md`'de: `ChatMessage`, `ContentPart`, `ProviderDefinition`, `StreamEvent`, `ModelInfo`, `RouteRequest`.

```ts
interface ChatRequest {
  messages: ChatMessage[]; tools?: ToolSpec[]; signal?: AbortSignal
  agent: string
  needs?: Cap[]; prefer?: string[]          // router'a ipucu ('tools' araç varsa otomatik eklenir)
  require?: string[]                        // zorunlu etiketler, örneğin ['local'] (D-46)
  model?: string                            // sabitlenmiş model id'si (ya da route() ile seçilen)
  onText?(delta: string): void; onReasoning?(delta: string): void
}
interface ChatResult { message: ChatMessage; usage?: Usage; finishReason: string; model: string }

chat(req: ChatRequest): Promise<ChatResult>
route(req: RouteRequest): Promise<RouteResult>           // tur başında agent-loop çağırır; hata fırlatmaz (llm.md §4)
registerProvider(p: ProviderDefinition): Disposable
setRouter(r: (req: RouteRequest, catalog: ModelInfo[]) => RouteResult): Disposable
// Sağlayıcılar hataları ProviderError olarak fırlatır (llm.md §2)
models(): ModelInfo[]                                    // elle tanımlananlar + keşfedilenler
addModels(list: ModelInfo[], source: string): Disposable // sağlayıcının keşif sonuçları
pin(id?: string): void;  pinned?: string  // değişiklikte llm:pin-changed yayımlanır
```

### `ctx.plugins`

```ts
list(): { name: string; state: 'active' | 'failed' | 'disabled'; required: boolean; source: 'builtin' | 'ext'; error?: string }[]
enable(name: string): Promise<void>;  disable(name: string): Promise<void>
```

### `ctx.i18n` (D-91)

```ts
readonly locale: string
registerLocale(code: string, messages: Record<string, string>, meta?: { label?: string }): Disposable
hasLocale(code: string): boolean
listLocales(): { code: string; label: string; keys: number }[]
setLocale(code: string): boolean
t(key: string, vars?: Record<string, string | number>): string
```

- Salt bellekte çalışır (`src/core/i18n.ts`), disk erişimi yoktur.
- `registerLocale` `this.ctx.effect` kullanır; harici bir dil paketi eklentisi (`/plugins off`) kapatıldığında sözlüğü otomatik düşer ve aktif dil o ise varsayılan dile dönülür.
- Yerleşik `tr` ve `en` sözlükleri `src/core/locales/` altında alan dosyalarında `'anahtar': ['tr', 'en']` çiftleri olarak tutulur ve servis kurulurken kalıcı temel katman olarak yüklenir (D-94). Yinelenen anahtar başlangıçta hata verir. Harici paketler bu anahtarları ezebilir veya yeni dil ekleyebilir.
- Yerleşik `i18n` eklentisi `plugins/i18n.json` (`--lang` / `PLUGSH_LANG` öncelikli) ayarını okur ve `/lang [kod [--save] | list]` komutunu sunar. İlk dil güven sorusundan önce seçilir.

Yardımcılar (`src/core/i18n.ts`, D-94):

```ts
type LocalizedText = string | (() => string)
t(ctx: Context | undefined, key: string, vars?: I18nVars): string   // ctx.get('i18n') kullanır; inject gerekmez, servis yoksa yerleşik TR
lt(ctx: Context, key: string, vars?: I18nVars): () => string        // tembel metin: komut/ajan açıklaması, usage
resolveText(text: LocalizedText | undefined): string                // LocalizedText okuyan her yer bunu kullanır
tBuiltin(locale: string, key: string, vars?: I18nVars): string      // bağlam kurulmadan önceki CLI metni (--help, argüman hataları)
```

- Kullanıcıya görünen her metin (UI, hata mesajı, `ToolResult.display`) bir sözlük anahtarından `t()` ile üretilir. Kayıt anında sabitlenen metinler (komut açıklaması, `usage`) `lt()` ile verilir ki `/lang` sonrası `/help` yeni dilde görünsün.
- Modele giden metin (`ToolResult.content`, araç açıklamaları, harness mesajları) sözlüğe girmez, İngilizce kalır (D-75).
- Bağlam dışı yardımcılar isteğe bağlı `ctx` alır ve dil seçimini ondan yapar: `createOllamaProvider(cfg, ctx?)`, `OpenAiWireOptions.ctx`, `sanitizeRouterModels(models, onWarn, ctx?)`, `createCapabilityRouter(cfg, { onWarn, ctx })`, `parseImagePathsFromText(text, cwd, cfg, ctx?)`, `validateMessages(messages, ctx?)`.
- `test/i18n.test.ts` her anahtarın iki dilde aynı `{değişken}` adlarını taşıdığını ve `src/core/locales` dışında Türkçe metin kalmadığını (izinli eski işaretler hariç) denetler.

## Eklenti servisleri

### `ctx.ui`

```ts
c: ChalkInstance                                   // ortak renk paleti
print(markdown: string): void
stream(): { push(delta: string): void; end(): void }   // blok blok markdown render (Q-05)
info / warn / error / success(text: string): void
banner(title: string, meta: string[]): void        // açılış bilgi kartı (temalı)
panel(title: string, body: string, opts?: { color?: string }): void
clearScreen(): void                                // terminal ekranını temizler (\x1b[2J\x1b[3J\x1b[H)
diff(unifiedDiff: string): string                  // temalı diff (+ / - / @@)
progressBar(ratio: number, width?: number): string // mini ilerleme çubuğu (ctx göstergesi)
spinner(text: string): { update(t: string): void; stop(): void }
registerHeaderWidget(w: { id: string; order?: number; render(): string | undefined }): Disposable
registerToolRenderer(tool: string, r: { call?(e: ToolEvent): string | void; result?(e: ToolEvent, r: ToolResult): string | void }): Disposable
registerTheme(name: string, palette: Partial<UiThemePalette>): Disposable    // eklenti temaları (D-64)
setTheme(name: string, opts?: { save?: boolean }): void
listThemes(): string[]
readonly activeTheme: string
colorize(role: keyof UiThemePalette, text: string): string
badge(text: string, bgRole: keyof UiThemePalette, fgRole?: keyof UiThemePalette): string
registerCompleter(fn: (line: string) => { items: string[]; replace: string } | undefined): Disposable   // Tab tamamlama (D-64)
complete(line: string): [string[], string]
readLine(prompt: string): Promise<string | null | typeof INTERRUPT | typeof CYCLE_MODE>
choose<K extends string>(question: string, choices: { key: K; label: string; hotkey?: string }[], def?: K): Promise<K | null>
// hotkey: ekranda gösterilen/eşleşen harf (arayüz diline göre); dönen değer her zaman sabit key'dir (D-94)
confirm(question: string, def?: boolean): Promise<boolean | null>
interactive: boolean
```

**Terminal girdisinin tek sahibi `ui`'dır.** Hiçbir eklenti `process.stdin` okumaz.

### `ctx.context`

```ts
use(stage: 'tool-result' | 'prepare' | 'overflow', step: PipelineStep): Disposable
registerPromptSection(s: { id: string; kind: 'static' | 'dynamic'; order?: number; provide(): Awaitable<string | undefined> }): Disposable
readonly history: readonly ChatMessage[]          // salt-okunur görünüm (D-59)
append(msg: ChatMessage): void                    // geçmişe ekler ve günlüğe yazar
clear(): void                                     // /clear: geçmişi boşaltır, günlüğe 'clear' kaydı yazar
buildRequest(agent: string, messages: readonly ChatMessage[], systemOverride?: string, meta?: { model?: ModelInfo; isSubagent?: boolean; signal?: AbortSignal; turn?: TurnState }): Promise<{ system: string; messages: ChatMessage[] }>
// prepare adımları meta.turn ile çalışan turun defterini okur (task-state, D-79); agent döngüsü dışında yoktur
processToolResult(r: ToolResult, meta: ToolEvent): Promise<ToolResult>
compact(opts?: { force?: boolean; focus?: string; signal?: AbortSignal }): Promise<boolean>
undoCompact(): Promise<boolean>                   // son compaction'ı günlükteki özgün mesajlarla geri alır (D-47)
resume(sessionId: string): Promise<ResumeReport>  // yalnızca açılışta (--resume); geçmişi günlükten kurar, kesik çağrıları raporlar (D-49)
usage(): { estimated: number; window: number }
```

### `ctx.agent`

```ts
runLoop(opts: RunOptions): Promise<RunResult>      // bkz. harness.md
runSubAgent(name: string, prompt: string, opts: { signal: AbortSignal; allowedTools?: readonly string[] }): Promise<RunResult>
send(input: string): Promise<RunResult>            // ana oturuma kullanıcı mesajı
interrupt(): boolean
registerTurnHook(hook: TurnHook): Disposable       // D-76; ctx.effect ile, eklenti kapanınca düşer

interface TurnHook {
  id: string
  order?: number                                   // küçük önce; loop-guard 20, completion-gate 50
  beforeTool?(call: TurnToolCall, turn: TurnState): Awaitable<ToolResult | void>      // sonuç dönerse araç çalışmaz
  afterTool?(record: TurnToolRecord, result: ToolResult, turn: TurnState): Awaitable<ToolResult | void>   // sonucu değiştirir
  beforeFinish?(text: string, turn: TurnState): Awaitable<{ message: string; display?: string } | void>   // tur sürer
}
interface TurnToolCall { callId: string; name: string; tool?: ToolDefinition; args?: Record<string, unknown>; argsKey: string }
interface TurnToolRecord {
  step: number; callId: string; tool: string; tags: readonly ToolTag[]
  argsKey: string        // argümanların anahtarları sıralı JSON'u
  subject: string
  resultKey: string      // modelin gördüğü sonucun hash'i, kancaların notlarından önce
  isError: boolean
  skipped: boolean       // bir kanca cevapladı, araç çalışmadı
  changed: readonly string[]   // bu çağrının değiştirdiği workspace yolları ('/' ile)
  epochBefore: number; epochAfter: number
  excerpt: string        // sonucun başı ve sonu
  truncated: boolean
}
interface TurnState {
  readonly agent: string; readonly input: string; readonly isMainSession: boolean
  readonly step: number; readonly maxSteps: number; readonly workspace: string
  readonly toolNames: readonly string[]            // bu turda modele sunulan araçlar
  readonly records: readonly TurnToolRecord[]      // afterTool'da o anki kayıt henüz yok
  readonly changedFiles: ReadonlyMap<string, number>   // yol → son değiştiği adım
  readonly epoch: number                           // workspace her değiştiğinde artar
  readonly compactions: number; readonly stuck: number
  readonly notes: readonly { step: number; kind: string; detail?: string }[]
  readonly signal: AbortSignal
  readonly finalAnswerReason?: string              // bir kanca araçları kapatıp final yanıt istediyse (D-88)
  note(kind: string, detail?: string, opts?: { stuck?: boolean }): void   // günlüğe 'note' yazar; stuck puanı artırır
  requestFinalAnswer(reason: string): void         // bir sonraki adımda araçsız final yanıt ister (D-88)
}
```

- Kancalar her turda (alt-ajan turları dahil) çağrılır. Yalnızca ana oturumda çalışması gereken kanca `turn.isMainSession`'a bakar.
- `beforeFinish` bir mesaj dönerse mesaj `origin: 'harness'` ile geçmişe eklenir ve tur sürer; `maxSteps` dolduysa kancalar çağrılmaz. Kancanın kendi sınırını (kaç kez hatırlatacağı) kendisi tutması gerekir; tur başına durum için `WeakMap<TurnState, …>` yeterlidir.
- Kancanın hata fırlatması loglanır, tur sürer.
- Harness mesajları tur başlangıcı değildir. Geçmişte "tur" arayan eklentiler `isTurnStart(msg)` (`src/core/messages.ts`) kullanır.

### `ctx.identity` (D-40)

```ts
get(field: string): string | undefined     // gizli olmayan alanlar; gizli bir alan istenirse hata
secret(field: string): Promise<string>     // yalnızca alanın allow listesindeki eklentiler; diğerleri hata alır
mask(text: string): string                 // ctx.secrets.mask'e devreder; gizli alanlar yüklenince ctx.secrets'a kaydedilir
fields(): { name: string; secret: boolean; exposeToModel: boolean }[]
```

- `secret()` çağıranı servis içindeki `this.ctx` üzerinden tanır; izin kontrolü eklenti adına göre yapılır.
- `cmd` kaynaklı değerler ilk `secret()` çağrısında çalıştırılır ve oturum boyunca bellekte tutulur.

### `ctx.watch` (D-44)

```ts
register(w: WatcherDefinition): Disposable
interface WatcherDefinition {
  id: string                       // kebab-case, benzersiz; genellikle eklentinin adı
  description: string
  intervalMs: number               // en az 10_000
  run(t: { signal: AbortSignal; lastRunAt?: number }): Promise<WatchReport | void>
}
interface WatchReport { summary?: string; openAlerts?: number; pageUrl?: string }   // /watch satırında gösterilir
list(): { id: string; state: 'running' | 'paused' | 'off' | 'error'; lastRunAt?: number; lastError?: string; report?: WatchReport }[]
pause(id: string, ms?: number): void
resume(id: string): void
setEnabled(id: string, on: boolean, opts?: { save?: boolean }): void   // save: watch.json → disabled
```

- Zamanlama kuralları (üst üste binmeme, kaydırma, hata geri çekilmesi) `watchers.md`'de.
- `watch.json`'da `disabled` listesindeki izleyiciler kaydolur ama başlatılmaz.

### `ctx.web` (D-45)

```ts
route(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, handler: (req: Request) => Response | Promise<Response>): Disposable
// path çağıran eklentinin önekinin altına bağlanır: /<eklenti>/<path>
sse(path: string): { send(event: string, data: unknown): void }   // canlı güncelleme için Server-Sent Events
url(path?: string): string        // token'lı tam adres: http://127.0.0.1:4545/<eklenti>/<path>?t=…
ready(): Promise<void>            // sunucu port bağlanana kadar bekler
listPages(): { plugin: string; path: string; url: string }[]  // kayıtlı tüm eklenti kök web sayfalarını listeler (D-65)
```

- Sunucu ilk `route` çağrısında açılır, son yol düşünce kapanır. Yalnızca `127.0.0.1`'e bağlanır.
- Token açılışta üretilir; ilk istekte adresten okunup çereze yazılır. Token'sız istek, `Host` başlığı yerel olmayan istek ve yazma isteklerinde yabancı `Origin` reddedilir.
- Port `web.json`'dan gelir (varsayılan 4545); doluysa boş bir port seçilir ve `url()` onu döner.
- Her yanıta `Content-Security-Policy`, `X-Content-Type-Options: nosniff` ve `Referrer-Policy: no-referrer` eklenir (D-74). HTML yanıtındaki her `<script` etiketine yanıt başına üretilen nonce'u sunucu ekler. Satır içi olay işleyicisi (`onclick="…"`), `javascript:` adresi, `eval` ve dış kaynak çalışmaz; olaylar `addEventListener` ile bağlanır. Eklentinin kendi CSP başlığı korunur, tarayıcı iki politikayı birlikte uygular.
- İstek gövdesi `web.json` → `maxBodyBytes` (varsayılan 1 MiB) ile sınırlıdır; aşan istek handler'a ulaşmadan `413` alır.

### `ctx.notify` (D-45)

```ts
send(n: { key: string; title: string; body?: string; level: 'info' | 'warn' | 'critical'; url?: string }): void
resolve(key: string, body?: string): void     // durum düzeldi: "düzeldi" bildirimi, key'in bekleme süresi sıfırlanır
recent(): Notification[]                      // son 50 bildirim
```

- Terminal kanalında bildirim, tur sırasında sıraya alınır; tur bitince ya da prompt beklenirken basılır.
- `key` tekrar bastırma içindir: aynı `key` `cooldownMinutes` dolmadan tekrar gönderilmez.

### `ctx.store` (D-45)

```ts
get<T>(key: string): Promise<T | undefined>
set<T>(key: string, value: T): Promise<void>  // atomik yazma: geçici dosya + rename
delete(key: string): Promise<void>
dir(): string                                 // ~/.plugsh/data/<eklenti>/ (çağıran eklentiye göre)
```

- Eklenti adı `this.ctx`'ten gelir; her eklenti yalnızca kendi klasörünü görür.
- Değerler JSON olarak saklanır ve yazılmadan önce `ctx.secrets.mask()` ile maskelenir.

## Event'ler

`harness.md` içindeki event tablosuna bakın. Event tipleri `core/types.ts` içinde `declare module 'cordis' { interface Events { ... } }` ile tanımlanır.

## Markdown içerik formatları

Hem `~/.plugsh/` hem `./.plugsh/` taranır. Aynı ad iki yerde varsa proje klasöründeki geçerli olur. Proje klasörü yalnızca proje güvenilirse taranır (`config.paths.project`). Yükleyiciler proje yolunu her zaman buradan alır, kendileri hesaplamaz.

**Agent:** `.plugsh/agents/reviewer.md`

```md
---
description: Kod değişikliklerini inceler, güvenlik ve doğruluğa odaklanır
mode: subagent
tools: { tags: [read] }
prefer: [fast]
maxSteps: 20
---
Sen kıdemli bir kod inceleyicisin. ...
```

**Komut:** `.plugsh/commands/fix-issue.md`

```md
---
description: Bir issue'yu düzelt
agent: build          # isteğe bağlı: hangi modda çalışacağı; `subagent: reviewer` yazılırsa izole çalışır
---
Şu issue'yu incele ve düzelt: $ARGUMENTS
```

**Skill:** `.plugsh/skills/sql-style/SKILL.md` (Claude Code ve opencode ile aynı format)

```md
---
name: sql-style
description: Takımın SQL yazım kuralları; SQL yazarken ya da incelerken kullan
---
...içerik; aynı klasördeki ek dosyalara göreli yolla referans verilebilir...
```

## Harici kod eklentileri (`.plugsh/ext/*.ts`)

- **Güven:** Global `ext` dosyaları her zaman yüklenir. Proje `ext` dosyaları yalnızca güvenilen projede ve onaylanmış hash'le yüklenir (`config.md` "Proje güveni").
- `default export` bir nesne ya da fonksiyon eklentisi olmalıdır. Derlenmiş binary bu dosyayı çalışma anında `import()` ile yükler; bu davranış doğrulandı (`tech-notes.md`).
- **Sınırlama (doğrulanmadı, muhtemel):** Harici dosya `import { Service } from 'cordis'` yapamaz, çünkü binary'nin içindeki modül dışarıdan çözülemez. Bu yüzden harici eklentiler yalnızca `ctx` üzerinden çalışır. Servis sınıfı gerekiyorsa eklenti dahili (`src/plugins`) olarak yazılır.
- Tip desteği için ileride bir `plugsh-types.d.ts` dosyası üretilecek (roadmap: Sonra).

## Dashboard dosya işlemleri

Dashboard ayar, skill, komut, ajan, eklenti ve talimat dosyalarını yönetirken kapsam kökünden itibaren sembolik bağlantı içeren yolları reddeder (D-65, D-68).
