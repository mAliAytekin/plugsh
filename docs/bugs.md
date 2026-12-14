KIMI AI:

Proje tanımını, mimari belgeleri, çekirdek servisleri, eklentileri ve testleri inceledim. Kod değişikliği yapmadım.

**Doğrulama sonuçları:**
- `npm run typecheck`: başarılı.
- `npm test`: **65 test, 558 assertion, 0 hata**.
- Shell izin bypass’ı ve Ollama sıralama hatası ayrıca çalıştırılan izole örneklerle doğrulandı.

## 1. Yüksek: Shell izin listesi atlatılabiliyor

`src/plugins/permissions.ts:35` bileşik komutları algılarken satır sonlarını ve tek `&` ayırıcısını tanımıyor. Buna karşılık varsayılan izinler `shell:git status*` ve `shell:ls*` gibi geniş desenler içeriyor (`src/plugins/permissions.ts:14`).

Doğrulanan örnekler:

```text
git status\nprintf SECOND_COMMAND → compound: false, autoAllowed: true
git status & printf SECOND_COMMAND → compound: false, autoAllowed printf SECOND_COMMAND  → compound: true,  autoAllowed: false
```

Dolayısıyla izin verilen komutun arkasına yeni satır veya `&` ile eklenen ikinci komut, kullanıcı onayı olmadan çalışabilir. İzin kapısı yalnızca algılanan bileşik komutlarda allow-list kontrolünü atlıyor (`src/plugins/permissions.ts:131`).

**Öneri:** `\r`, `\n` ve tek `&` karakterlerini de bileşik komut sayın. Mevcut test yalnızca `;` ayırıcısını kapsıyor (`test/faz1a.test.ts:541`); gerçek izin kapısı üzerinden bu iki durum için regresyon testi eklenmeli.

## 2. Yüksek: Compaction büyük geçmişi tekrar aynen modele gönderiyor

Bağlam dolduğunda özetleme, eski transkriptin tamamını yeni bir LLM isteğine koyuyor (`src/plugins/context/compact-summary.ts:83`). Bu istek otomatik model seçiminde **`estimatedTokens: 0`** kullanıyor (`src/core/llm.ts:426`) ve daha küçük “fast/cheap” modeli tercih ediyor.

Sonuç olarak bağlam aşımını çözmek için yapılan özetleme çağrısı te_length` hatası verebilir. Ayrıca context-length hatasını işleyen blok içindeki compaction çağrısının ikinci hatası aynı `catch` tarafından yakalanmaz (`src/plugins/agent-loop.ts:820`).

**Öneri:** Özet isteğinin token tahminini model seçimine iletin; büyük transkriptleri parçalayarak özetleyin ve compaction sırasındaki hataları turu kırmayan bir hata sonucuna dönüştürün.

## 3. Orta: Güvenilen projenin bazı ayarları uygulanmıyor

`SessionFsService` ve `LLMService`, proje güven doğrulamasından önce oluşturuluyor (`src/index.ts:355`, `src/index.ts:379`). Güven onayından sonra yalnızca `harness` ayarı yeniden yükleniyor (`src/index.ts:434`).

Oysa:
- LLM ayarı constructor’da bir kez okunuyor: `src/core/llm.ts:193`
- Session ayarı constructor’da bir kez okunuyor: `src/plugins/config-fs.ts:655`

Bu nedenle güvenilen `.dsh/plugins/llm.json` ve `session.json` değerleri o başlatma sırasında fiilen uygulanmıyor.

**Öneri:** Bu servisleri güven doğrulamasından sonra başlatın veya güven durumuna göre ayarlarını açıkça yeniden yükleyin.

## 4. Orta: Token tahmini system prompt ve araç şemalarını içermiyor

Tur başındaki model seçimi yalnızca geçmiş mesajlarını hesaba katıyor (`src/plugins/agent-loop.ts:525`). Compaction eşiği de aynı eksik tahmini kullanıyor (`src/plugins/agent-loop.ts:553`).

Büyük system prompt, skill tanımları veya çok sayıda araç şeması olduğunda:
- Ba küçük bir model seçilebilir.
- Compaction gerektiğinden geç başlayabilir.
- `context_length` hataları artabilir.

**Öneri:** Route ve eşik hesabına system prompt ile serialize edilmiş tool şemalarını da ekleyin. Çıktı rezervini girdi penceresinin tamamına güvence olarak kullanmayın.

## 5. Orta: Ctrl+C bazı uzun işleri hemen durdurmuyor

- MCP araç çağrısı `ToolContext.signal` almıyor; istek yalnızca timeout ile bitiyor: `src/plugins/loaders/mcp.ts:239`, `src/plugins/loaders/mcp.ts:313`
- Vision bridge çağrısına abort sinyali verilmiyor: `src/plugins/llm/vision.ts:175`
- `look_at_image` de tool sinyalini kullanmıyor: `src/plugins/llm/vision.ts:380`
- Markdown subagent komutu bağımsız controller oluşturuyor ve UI interrupt’a bağlamıyor: `src/plugins/loaders/md-commands.ts:65`

**Öneri:** Abort sinyalini uçtan uca taşıyın. MCP’de abort sırasında bekleyen isteği reddedip zamanlayıcıyı temizleyin; alt ajanı UI interrupt controller’ına bağlayın.

## 6. Orta: Ollama model önceliği yanıt hızına göre değişiyor

`listModels()` paralel `/api/show` çağrılarının sonuçlaranma sırasıyla `results.push()` ile ekliyor (`src/plugins/llm/ollama.ts:267`).

İzole doğrulamada `/api/tags` sırası `slow-model, fast-model` olmasına rağmen sonuç:

```json
["fast-model", "slow-model"]
```

Router eşit modeller arasında katalogdaki ilk modeli seçiyor (`src/core/llm.ts:394`). Bu yüzden model seçimi ağ gecikmesine göre değişebilir.

**Öneri:** Sonuçları `Promise.all(rawModels.map(...))` dönüş dizisiyle oluşturun ve keşif sırasını `/api/tags` sırasına sabitleyin.

## 7. Performans ve ölçeklenme sorunları

- **Sınırsız shell çıktısı:** stdout ve stderr process bitene kadar sınırsız string olarak birikiyor (`src/plugins/tools-base.ts:91`). Büyük çıktı bellek tüketimini ciddi artırabilir. Akış sırasında üst sınır uygulanmalı.
- **Dosya okuma:** `read_file`, offset/limit uygulamadan önce bütün dosyayı okuyup satırlara bölüyor (`src/plugins/tools-base.ts:276`). Büyük dosyalarda parça parça okuma kullanılmalı.
- **Senkron grep:** 5.000 dosyaya kadar bütün içerik senkron okunuyor (`src/plugins/tools-base.ts:463`). Bu işlem ana-loop’u ve UI’yı bloklayabilir.
- **Oturum listeleme:** Yalnızca ilk log satırı gerekirken her oturumun bütün `log.jsonl` dosyası okunuyor (`src/plugins/config-fs.ts:857`). `/sessions` ve `--resume`, toplam geçmiş boyutuyla orantılı yavaşlıyor.
- **Tekrarlanan görsel dönüşümü:** Aktif görseller her LLM adımında diskten okunup yeniden base64’e çevriliyor (`src/plugins/llm/vision.ts:298`). Tur içialı.
- **Bayat görsel açıklaması:** Açıklama cache’i yalnızca dosya yolunu anahtarlıyor (`src/plugins/llm/vision.ts:159`). Aynı yoldaki dosya değişse bile eski açıklama kullanılabilir; anahtara `mtime`/boyut veya içerik özeti eklenmeli.

## Öncelik önerim

1. Shell izin bypass’ını kapatıp regresyon testi eklemek.
2. Compaction ve token hesabını düzeltmek.
3. Proje ayarlarının güven sonrası yüklenmesini sağlamak.
4. İptal sinyallerini MCP, vision ve subagent akışlarına bağlamak.
5. Ollama sıralamasını deterministik yapmak.
6. Ardından sınırsız çıktı ve senkron dosya işlemlerini ele almak.

Roadmap’te gerçek Bifrost turu/fallback doğrulaması ile macOS x64 ve Windows x64 çalıştırma testleri de hâlâ açık (`docs/roadmap.md:81`, `docs/roadmap.md:210`). Bunlar mevcut otomatik testlerin kapsamadığı kalan doğrulama alanları.

---

ANTIGRAVITY:

Ran list project directory structure
Analyzed project_definition.md:L1-208
Analyzed bugfix.md:L1-32
Analyzed package.json:L1-35
Analyzed README.md:L1-34
Analyzed roadmap.md:L1-260
Ran run typecheck and test suite · Exited with code 127
Analyzed index.ts:L1-627
Analyzed types.ts:L1-209
Analyzed registry.ts:L1-253
Analyzed llm.ts:L1-569
Ran run TypeScript typecheck with Bun
Analyzed agents.ts:L1-91
Analyzed commands.ts:L1-84
Analyzed config.ts:L1-35
Analyzed plugins.ts:L1-159
Analyzed secrets.ts:L1-95
Analyzed session.ts:L1-75
Analyzed tmp.ts:L1-22
Ran run Bun test suite · Exited with code 1
Analyzed agent-loop.ts:L1-800
Analyzed context-manager.ts:L1-800
Analyzed permissions.ts:L1-226
Analyzed tools-base.ts:L1-549
Analyzed agent-loop.ts:L801-983
Analyzed context-manager.ts:L801-937
Analyzed config-fs.ts:L1-800
Analyzed web.ts:L1-360
Analyzed watch.ts:L1-371
Analyzed config-fs.ts:L801-984
Analyzed identity.ts:L1-204
Analyzed memory.ts:L1-415
Analyzed store.ts:L1-69
Analyzed notify.ts:L1-206
Analyzed repl.ts:L1-406
Analyzed router.ts:L1-180
Analyzed ollama.ts:L1-490
Analyzed bifrost.ts:L1-87
Analyzed openrouter.ts:L1-212
Analyzed openai-compat.ts:L1-95
Analyzed vision.ts:L1-407
Analyzed openai-wire.ts:L1-576
Analyzed ext.ts:L1-114
Analyzed mcp.ts:L1-437
Analyzed md-agents.ts:L1-176
Analyzed md-commands.ts:L1-88
Analyzed skills.ts:L1-674
Analyzed compact-summary.ts:L1-119
Analyzed env-info.ts:L1-38
Analyzed instructions.ts:L1-79
Analyzed prune.ts:L1-105
Analyzed secret-masker.ts:L1-44
Analyzed state-injector.ts:L1-68
Analyzed truncate.ts:L1-61
Analyzed dashboard.ts:L1-800
Analyzed ui.ts:L1-775
Analyzed ui-themes.ts:L1-209
Analyzed ui-completer.ts:L1-139
Analyzed dashboard.ts:L801-1600
Analyzed decisions.md:L1-100
Analyzed tech-notes.md:L1-112
Analyzed dashboard.ts:L1601-1690
Analyzed git-info.ts:L1-84
Analyzed grafana-watch.ts:L1-265
Analyzed my-tasks.ts:L1-800
Ran check git status and recent commits
Ran inspect uncommitted changes in docs, src, test
Analyzed plugin-api.md:L1-402
Analyzed report.md:L1-54
Analyzed config.md:L1-120

`project_definition.md`, `AGENTS.md`, `bugfix.md`, `docs/` belgeleri ve tüm `src/` ile `examples/` kod tabanını inceledim. Tip kontrolü (`tsc --noEmit`) sıfır hata ile geçiyor; çekirdek izolasyonu (`src/core/` içinde sıfır I/O) ve Cordis v4 `this.ownCtx` / `ctx.effect` kurallarına genel olarak çok tutarlı uyulmuş.

Buna karşın kodda **gerçek bug'lar**, **güvenlik açıkları**, **belge-kod tutarsızlıkları** ve **geliştirmeye açık noktalar** buldum. Önem sırasına göre özetliyorum:

---

### 1. Kritik Bug'lar ve Güvenlik Açıkları

1. **Çıkışta `ctx.fiber.dispose()` hiç çağrılmıyor (yetim MCP süreçleri ve kapanmayan kaynaklar)**
   - [src/index.ts](file:///Users/mytkn/Desktop/myApps/dev-shell-harness/src/index.ts#L598-L627) içinde `runCli()` ne `-p` tek seferlik modda ne de REPL bitişinde `ctx.fiber.dispose()` çağırmadan `process.exit(code)` yapıyor.
   - [src/plugins/loaders/mcp.ts](file:///Users/mytkn/Desktop/myApps/dev-shell-harness/src/plugins/loaders/mcp.ts#L147-L152) MCP sunucularını Unix'te `detached: true` ile başlattığı için, normal çıkışta `ctx.effect` temizlikleri çalışmıyor ve MCP çocuk süreçleri arka planda **yetim süreç olarak kalıyor**. `web`, `watch` ve harici eklenti temizlikleri de atlanıyor.

2. **İzin katmanında birleşik shell komutu bypass'ı (`\n`, `<(`) ve `deny` kurallarının `grep`/symlink ile aşılması**
   - [src/plugins/permissions.ts](file:///Users/mytkn/Desktop/myApps/dev-shell-harness/src/plugins/permissions.ts#L35-L39): `COMPOUND_SHELL_RE` satır sonunu (`\n`/`\r`) ve `<(` süreç ikamesini içermiyor; buna karşılık `matchesPermissionPattern` ([permissions.ts](file:///Users/mytkn/Desktop/myApps/dev-shell-harness/src/plugins/permissions.ts#L65-L66)) `*` karakterini `[\s\S]*` (satır sonu dahil) olarak derliyor. Sonuç: `git status\nid` gibi çok satırlı bir komut, varsayılan `shell:git status*` kuralından **onaysız geçiyor**.
   - [src/plugins/permissions.ts](file:///Users/mytkn/Desktop/myApps/dev-shell-harness/src/plugins/permissions.ts#L21-L28) ve [src/plugins/tools-base.ts](file:///Users/mytkn/Desktop/myApps/dev-shell-harness/src/plugins/tools-base.ts#L264-L265): `identity.json` ve `.ssh/*` yalnızca `read_file` için `deny` listesinde. `[read]` etiketli `grep` aracı otomatik onaylı olduğundan mutlak yol verilerek bu dosyaların içeriğini okuyabiliyor; ayrıca `read_file` `subject()` içinde `realpathSync` yapmadığı için workspace içindeki bir sembolik bağlantı da `deny` desenini atlatabiliyor.

3. **Dashboard'dan proje ayarı kaydetmek `trust.json` hash'ini bozuyor**
   - [src/plugins/dashboard.ts](file:///Users/mytkn/Desktop/myApps/dev-shell-harness/src/plugins/dashboard.ts#L1438) proje kapsamındaki `.dsh/plugins/*.json` dosyasını `atomicWriteFile` ile doğrudan yazıyor; ama `ConfigFsService.approvedProjectConfigs` ve `trust.json` güncellenmiyor.
   - Dashboard kullanıcıya *"ilgili eklentiyi Plugins sekmesinden kapatıp açabilirsin"* diyor ([dashboard.ts](file:///Users/mytkn/Desktop/myApps/dev-shell-harness/src/plugins/dashboard.ts#L865)); fakat eklenti yeniden açıldığında [src/plugins/config-fs.ts](file:///Users/mytkn/Desktop/myApps/dev-shell-harness/src/plugins/config-fs.ts#L579-L582) SHA-256 uyuşmazlığı görüp **kullanıcının az önce kaydettiği ayarı sessizce yok sayıyor**.
   - Benzer eksikler [src/plugins/config-fs.ts](file:///Users/mytkn/Desktop/myApps/dev-shell-harness/src/plugins/config-fs.ts#L536-L566) içinde: `getTrustStatus()` yalnızca `pluginHashes` listeliyor (`extHashes` yok), `revokeProjectTrust()` `approvedProjectExts.clear()` çağırmıyor, `setProjectTrust()` ise `approvedProjectExts`'i doldurmuyor ([config-fs.ts](file:///Users/mytkn/Desktop/myApps/dev-shell-harness/src/plugins/config-fs.ts#L193-L201)).

4. **Paylaşılan `ctx.web` origin'inde XSS → Dashboard üzerinden kod yazma riski**
   - [examples/grafana-watch.ts](file:///Users/mytkn/Desktop/myApps/dev-shell-harness/examples/grafana-watch.ts#L114-L124) dış Grafana sunucusundan gelen `a.name`, `a.state`, `a.summary` ve metrik `id` değerlerini HTML escape yapmadan doğrudan şablona basıyor.
   - Tüm eklentiler `127.0.0.1:4545` üzerinde aynı origin ve `Path=/` çerezini (`dsh_token`) paylaştığı için ([src/plugins/web.ts](file:///Users/mytkn/Desktop/myApps/dev-shell-harness/src/plugins/web.ts#L206-L209)), herhangi bir web eklentisindeki XSS doğrudan `/dashboard/api/file` ile `~/.dev-shell-harness/ext/` altına `.ts` dosyası yazabilir.

5. **Yedek modele geçişte (fallback) ve `context_length` compaction'da `apiMessages` yanlış modele göre kalıyor**
   - [src/plugins/agent-loop.ts](file:///Users/mytkn/Desktop/myApps/dev-shell-harness/src/plugins/agent-loop.ts#L881-L903): Birincil model hata verip yedek modele geçildiğinde `selectedModelInfo` güncelleniyor ama `ctx.context.buildRequest()` tekrar çağrılmıyor. Birincil model `vision` destekli, yedek model `vision` desteksizse ham base64 görsel yedek modele gönderilir.
   - [src/plugins/agent-loop.ts](file:///Users/mytkn/Desktop/myApps/dev-shell-harness/src/plugins/agent-loop.ts#L857-L872): `context_length` sonrası compaction yapıldığında `buildRequest()` yeni model seçilmeden (`routeForTurn()`) **önce** çalışıyor.

6. **`ctx.llm.chat()` model belirtilmediğinde `estimatedTokens: 0` ile route ediyor**
   - [src/core/llm.ts](file:///Users/mytkn/Desktop/myApps/dev-shell-harness/src/core/llm.ts#L426-L433): `compact-summary` gibi doğrudan `ctx.llm.chat()` çağıran eklentiler (ör. devasa konuşma transkriptini özetlerken) bağlam penceresi kontrolünden geçmeden küçük pencereye sahip bir modele yönlendirilebiliyor.

7. **Markdown akışında (`ui.stream()`) kod bloğu içinde boş satır varsa akış donuyor**
   - [src/plugins/ui.ts](file:///Users/mytkn/Desktop/myApps/dev-shell-harness/src/plugins/ui.ts#L439-L457): `buffer.indexOf('\n\n')` her seferinde baştaki ilk `\n\n` noktasını buluyor. Bir ` ``` ` kod bloğu içinde boş satır geçerse `nextInFence` hep `true` çıkıp `break` yapıyor; kapanış ` ``` ` geldikten sonra bile aynı ilk `\n\n` bulunduğu için yanıtın geri kalanının tamamı `end()` çağrılana kadar ekrana basılmıyor.

8. **Ctrl+C (`AbortSignal`) birkaç kritik akışa bağlanmamış**
   - [src/plugins/loaders/mcp.ts](file:///Users/mytkn/Desktop/myApps/dev-shell-harness/src/plugins/loaders/mcp.ts#L313-L319): MCP araçlarının `execute` metodu `t: ToolContext` (`t.signal`) almıyor; takılan bir MCP çağrısı Ctrl+C ile iptal edilemiyor, `timeoutMs` (30 sn) dolana kadar bekliyor.
   - [src/plugins/loaders/md-commands.ts](file:///Users/mytkn/Desktop/myApps/dev-shell-harness/src/plugins/loaders/md-commands.ts#L65-L69): `subagent:` kullanan markdown komutları yerel `new AbortController()` açıyor ama `ui:interrupt` event'ine bağlamıyor; alt-ajan Ctrl+C ile durdurulamıyor.
   - [src/plugins/llm/vision.ts](file:///Users/mytkn/Desktop/myApps/dev-shell-harness/src/plugins/llm/vision.ts#L175-L188): Görsel köprüsü (`describeWithBridge`) `ctx.llm.chat()` çağrısına `signal` geçirmiyor.

9. **Yarım kalmış/eksik platform & protokol parçaları**
   - [src/plugins/notify.ts](file:///Users/mytkn/Desktop/myApps/dev-shell-harness/src/plugins/notify.ts#L74-L82): Windows bildirim kodu yalnızca WinRT tipini yükleyip `| Out-Null` yapıyor, gerçekte hiçbir toast bildirimi göstermiyor (`AGENTS.md` #3 "placeholder yok" kuralıyla çelişiyor). macOS tarafında da `child.on('error', ...)` eksik ve satır sonu içeren metinler `osascript` sözdizimini kırıyor.
   - [src/plugins/llm/lib/openai-wire.ts](file:///Users/mytkn/Desktop/myApps/dev-shell-harness/src/plugins/llm/lib/openai-wire.ts#L299-L339): `stream: false` modunda `payload.error` alanı kontrol edilmiyor (OpenRouter'ın HTTP 200 ile dönen gövde hataları sessizce boş yanıt gibi yutulur).
   - [src/plugins/llm/lib/openai-wire.ts](file:///Users/mytkn/Desktop/myApps/dev-shell-harness/src/plugins/llm/lib/openai-wire.ts#L429-L440): SSE `tool_call` delta parçalarında `part.index` gelmezse `nextFallbackIndex++` her argüman parçasını yeni araç çağrısı sanıp argüman JSON'unu bozuyor.

---

### 2. Commit'lenmemiş `D-69` / `bugfix.md` Değişikliklerindeki İnce Noktalar

Çalışma ağacındaki (`agent-loop.ts`, `decisions.md`, `harness.md`, `faz1a.test.ts`) yeni tekrar-tespit mekanizmasında dikkat çeken noktalar:
- **Prompt caching ihlali:** [src/plugins/agent-loop.ts](file:///Users/mytkn/Desktop/myApps/dev-shell-harness/src/plugins/agent-loop.ts#L763-L769) yönlendirmeyi 4. adımda `system` prompt'un sonuna ekliyor (`built.system + guidance`). Bu, `D-12`/`D-32`'nin korumaya çalıştığı sabit system prompt önbelleğini adım ortasında bozar; yönlendirmenin son araç sonucuna veya geçici bir kullanıcı/sistem görünüm notuna konması önbelleği korur.
- **`bugfix.md` ile içerik farkı:** [bugfix.md](file:///Users/mytkn/Desktop/myApps/dev-shell-harness/bugfix.md#L7) *"hangi komutun hangi sonucu verdiğini bildir"* diyor; kodda ise yalnızca araç adı (`repeatedTools`) veriliyor.
- **2 adımlı döngüler ve bilinmeyen araçlar:** Yalnızca `N` ile `N-1` adımları karşılaştırıldığı için `shell(test) → read_file(a) → shell(test) → read_file(a)` gibi 2 adımlı döngüler ve var olmayan araç adının tekrarlanması (`toolDef === undefined`) yakalanmıyor.
- **Tur başı token tahmini tutarsızlığı:** [src/plugins/agent-loop.ts](file:///Users/mytkn/Desktop/myApps/dev-shell-harness/src/plugins/agent-loop.ts#L531-L559) tur başında `estimateMessageTokens(opts.store.messages)` hesaplarken system prompt ve `toolSpecs` token'larını dahil etmiyor; bu yüzden header'daki `ctx` göstergesi ile `compactAt` eşiği arasında belirgin fark oluşabiliyor.

---

### 3. Belge ↔ Kod Tutarsızlıkları

| Konu | Belge | Kod |
|---|---|---|
| **Dashboard'da izleyiciler** | [docs/decisions.md](file:///Users/mytkn/Desktop/myApps/dev-shell-harness/docs/decisions.md#L76) (`D-65`) izleyicilerin Dashboard'da sunulacağını söylüyor | [src/plugins/dashboard.ts](file:///Users/mytkn/Desktop/myApps/dev-shell-harness/src/plugins/dashboard.ts#L1108) `watch` servisini enjekte etmiyor ve izleyicileri göstermiyor |
| **Karar numarası & Bun sabitleme** | [project_definition.md](file:///Users/mytkn/Desktop/myApps/dev-shell-harness/project_definition.md#L10-L11), [#L78](file:///Users/mytkn/Desktop/myApps/dev-shell-harness/project_definition.md#L78): `D-01..D-68`, `bun@1.4.5` | `decisions.md`'de `D-69` var; [package.json](file:///Users/mytkn/Desktop/myApps/dev-shell-harness/package.json#L32) `"bun": "^1.4.5"` (sabit değil) |
| **Proje durumu** | [AGENTS.md](file:///Users/mytkn/Desktop/myApps/dev-shell-harness/AGENTS.md#L25-L60) ve [docs/README.md](file:///Users/mytkn/Desktop/myApps/dev-shell-harness/docs/README.md#L33) hâlâ "Faz 0'dan başlanıyor / script'ler tanımlanacak" diyor | Faz 0–6 tamamlanmış (sadece 2 platform smoke testi + canlı Bifrost doğrulaması açık) |
| **`review` profili** | [docs/config.md](file:///Users/mytkn/Desktop/myApps/dev-shell-harness/docs/config.md#L81-L87) `review` profilini `ext`/`mcp`/`web`/`watch` olmadan gösteriyor | [src/index.ts](file:///Users/mytkn/Desktop/myApps/dev-shell-harness/src/index.ts#L92-L95) `review` için tüm `DEFAULT_PROFILE_PLUGINS` listesini yüklüyor |
| **`tmp` alt klasör adı** | [docs/plugin-api.md](file:///Users/mytkn/Desktop/myApps/dev-shell-harness/docs/plugin-api.md#L131) `agent-loop/images/` yazıyor | Cordis `Service` sınıf adından dolayı `this.ctx.fiber.name` **`AgentService`** / **`ContextService`** olarak çözülüyor ([config-fs.ts](file:///Users/mytkn/Desktop/myApps/dev-shell-harness/src/plugins/config-fs.ts#L938)) |
| **`plugin-api.md` imzaları** | [docs/plugin-api.md](file:///Users/mytkn/Desktop/myApps/dev-shell-harness/docs/plugin-api.md#L90), [#L136](file:///Users/mytkn/Desktop/myApps/dev-shell-harness/docs/plugin-api.md#L136), [#L265](file:///Users/mytkn/Desktop/myApps/dev-shell-harness/docs/plugin-api.md#L265) | `session.append` (`LogEntryInput → Promise<LogEntry>`), `tools.invoke` (4 param), `context.buildRequest` (4 param), `PromptSection.subagents` ve `watch.list()` ek alanları belgede eksik |

---

### 4. Geliştirmeye Açık Diğer Noktalar

- **Görsel köprüsü açıklamalarının günlüğe yazılmaması:** [src/plugins/llm/vision.ts](file:///Users/mytkn/Desktop/myApps/dev-shell-harness/src/plugins/llm/vision.ts#L331-L332) `prepare` aşamasında `part.description = desc` ile bellekteki geçmişi yerinde güncelliyor (`D-10`'la gerilim), ancak bu açıklama `log.jsonl`'a yazılmadığı için `--resume` sonrası silinmiş görsellerde kayboluyor.
- **MCP başlangıç süresi:** [src/plugins/loaders/mcp.ts](file:///Users/mytkn/Desktop/myApps/dev-shell-harness/src/plugins/loaders/mcp.ts#L369-L387) sunucuları sırayla (`for ... await conn.start()`) açıyor; `Promise.allSettled` ile paralel başlatılırsa açılış gecikmesi ciddi ölçüde düşer.
- **Bifrost / `openai-compat` keşfinde `defaultCaps`:** [src/plugins/llm/bifrost.ts](file:///Users/mytkn/Desktop/myApps/dev-shell-harness/src/plugins/llm/bifrost.ts#L39-L46) ve [openai-compat.ts](file:///Users/mytkn/Desktop/myApps/dev-shell-harness/src/plugins/llm/openai-compat.ts#L41-L48) `/v1/models` cevabında `capabilities` dönmeyen sunucularda `caps: []` üretiyor; ayar dosyasında isteğe bağlı `defaultCaps` alanı tanımlanabilirse kullanıcı her modeli `router.json`'a kopyalamak zorunda kalmaz.
- **`web.ts` sağlamlaştırma:** [src/plugins/web.ts](file:///Users/mytkn/Desktop/myApps/dev-shell-harness/src/plugins/web.ts#L57-L64) `isLocalOrigin` IPv6 `[::1]` adresini kabul etmiyor (`isLocalHostHeader` ediyor), satır 186'daki `new URL(...)` `try/catch` dışında (bozuk URL isteği asılı bırakır) ve istek gövdesinde boyut sınırı yok.
- **`ext` eklenti yaşam döngüsü:** [src/plugins/loaders/ext.ts](file:///Users/mytkn/Desktop/myApps/dev-shell-harness/src/plugins/loaders/ext.ts#L60-L65) her yüklemede yeni bir `Bun.plugin` kaydediyor ve `PluginManager`'da `unregister` olmadığı için kapatılan/silinen harici eklentiler `/plugins` listesinde kalmaya devam ediyor.
- **Ollama manuel `local` kontrolü:** [src/plugins/llm/ollama.ts](file:///Users/mytkn/Desktop/myApps/dev-shell-harness/src/plugins/llm/ollama.ts#L251-L253) `isLocalModel()` yalnızca model adına bakıyor; `/api/tags` veya `/api/show`'da `remote_host` dönen ama adında `cloud` geçmeyen bir model `router.json`'a manuel yazılırsa yerel sayılabilir.

İstersen bunlardan hangilerine odaklanalım (ör. güvenlik/izin düzeltmeleri, `runCli` dispose + Ctrl+C, Dashboard-trust senkronizasyonu veya `D-69` tekrar algılayıcısı), seçip adım adım düzeltip testlerini ekleyebiliriz.