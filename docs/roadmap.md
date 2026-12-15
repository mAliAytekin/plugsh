# Yol haritası

Durum işaretleri: `[ ]` yapılmadı · `[~]` devam ediyor · `[x]` bitti. Bir fazın kabul kriterleri geçmeden sonraki faza başlanmaz.

## Faz 0: İskelet

- [x] `package.json` düzenlenir:
  - `"type": "module"`
  - cordis birebir sabitlenir
  - `chalk` ve `diff` eklenir
  - script'ler: `dev`, `typecheck`, `test`, `build:<hedef>`, `build:all`
- [x] `tsconfig.json` (strict, `moduleResolution: bundler`)
- [x] `core/types.ts`, `core/config.ts`, `core/registry.ts`, `core/commands.ts`, `core/agents.ts`, `core/plugins.ts`
- [x] `plugins/config-fs.ts`
- [x] `src/index.ts`: argüman parse, profil çözme, eklenti yükleme, `--help`, `--version`
- [x] Test altyapısı: `bun test`

**Kabul kriterleri:**
- `plugsh --help` çalışır.
- Bilinmeyen bir profil verilince mevcut profiller listelenir.
- Hata veren bir eklenti raporlanır ama açılış durmaz.
- Registry testi: eklenti kapatılınca kaydettiği araç ve komutlar silinir.
- `config.load` testi: varsayılan, global ve proje ayarları doğru birleştirilir; dosya yoksa varsayılan global'e yazılır.

## Faz 1a: Minimal harness + Ollama (tek sağlayıcı, dikey dilim)

Hedef: yerel Ollama ile uçtan uca çalışan, kullanılabilir bir ajan. Router yok; çekirdeğin varsayılan model seçimi kullanılır. API anahtarı gerekmez.

- [x] `core/llm.ts`: standart mesaj formatı, `ProviderError`, sağlayıcı registry'si, model kataloğu, akış birleştirme, retry, akış ortasında kopma kuralı, router arayüzü ve varsayılan seçim (`route()` asenkron, `RouteResult` döner)
- [x] `plugins/llm/ollama.ts`: `/api/chat` NDJSON, `num_ctx`, `keep_alive`, argüman nesnesi ↔ metin dönüşümü, `tool_name`, `/api/tags` + `/api/show` keşfi, hataların `ProviderError`'a çevrilmesi
- [x] `plugins/ui.ts`: blok blok markdown, header, paneller, spinner, `readLine`/`choose` (soru kuyruğu ile), araç renderer'ları, diff renklendirme
- [x] Proje güveni: `config.setProjectTrust`, `trust.json`, açılıştaki güven sorusu, `/trust`, proje `.plugsh/plugins/*.json` dosyalarının hash onayı (D-57)
- [x] `plugins/context-manager.ts`: mesaj deposu, `prompt` ve `tool-result` aşamaları, doğrulayıcı
- [x] `context/env-info.ts`, `context/instructions.ts`, `context/truncate.ts`
- [x] `plugins/agent-loop.ts`: `runLoop` (henüz alt-ajan yok), `send`, `interrupt`, `/retry`, araçların sıralı çalışması ve sonuçların orijinal sırayla eklenmesi
- [x] `core/secrets.ts`: `ctx.secrets` registry'si (D-52)
- [x] Oturum günlüğü (D-47, D-49): `core/session.ts` arayüzü, `config-fs`'te `log.jsonl` yazıcısı (tek yazıcı, `seq`, `tool-start`/`tool-end` için fsync, `tool-end`'in sonucun son halini taşıması, `ctx.secrets` ile maskeleme, kesilen asistan mesajının notuyla yazılması, `clear` kaydı, yarım satırı atlayan okuyucu), salt-okunur `history` ve `append`/`clear` metotları (D-59), `context-manager` ve `agent-loop`'un günlüğe yazması, `session.json` temizliği
- [x] `plugins/tools-base.ts`: shell, read_file, write_file, edit_file, list_dir, grep, find_files
- [x] `plugins/permissions.ts`: `ctx.tools.setPermissionGate` ile izin kapısı, zorunlu eklenti; kapı yokken fail closed (D-63)
- [x] `plugins/repl.ts`: `/help`, `/clear`, `/tools`, `/model`, `/plugins`, `/exit`
- [x] `-p` ile tek seferlik mod ve `--yes`
- [x] `test/mock-llm.ts`: senaryolu sahte sunucu. Protokol ayrı bir katman olarak yazılır (önce NDJSON, Faz 1b'de SSE eklenir). Metin, tool_call, hata enjeksiyonu ve akış ortasında kopma senaryolarını destekler.
- [x] `tech-notes.md`'deki doğrulanmamış Ollama maddelerini yerel kurulumda doğrula: `num_ctx`, `/api/show` yetenekleri, NDJSON, `think`

**Kabul kriterleri:**
- Sahte LLM ile: "dosyayı oku → düzenle → bitir" senaryosu uçtan uca geçer.
- Reddedilen `write_file` çağrısından sonra dosya değişmemiştir.
- `permissions` yüklenemediğinde (testte yükleme hatası enjekte edilir) `write_file` ve `shell` çağrıları çalıştırılmadan reddedilir, dosya değişmez, modele hata sonucu döner; `read_file` çalışır. `-p --yes` ile de aynı sonuç alınır (D-63).
- Agent-loop geçmişi yalnızca `store.append` ile değiştirir; ana oturumdaki her ekleme günlükte bulunur (D-62).
- Bozuk JSON argüman modele hata sonucu olarak döner ve döngü devam eder.
- Ctrl+C (akış sırasında ve araç çalışırken) sonrası gönderilen ilk istek geçerlidir.
- 8.000 karakteri aşan çıktı kırpılır.
- Günlük testleri:
  - "oku → düzenle → bitir" senaryosunun günlüğünde her araç çağrısı için önce `tool-start`, sonra sonucun kırpılmış halini taşıyan `tool-end` bulunur; araç sonuçları için ayrı `message` kaydı yoktur.
  - `tool-start` kaydı, araç çalışmaya başlamadan diske yazılmıştır (araç içinden günlük okunarak doğrulanır).
  - Son satırı yarım bırakılmış bir günlük hatasız okunur.
  - Ctrl+C ile kesilen cevap günlükte `[kullanıcı tarafından kesildi]` notuyla bulunur.
  - `/clear` günlüğe `clear` kaydı olarak girer; oturum kimliği değişmez.
- Hata testleri:
  - 5xx ve 429 hatasında, henüz bir event gelmediyse yeniden denenir.
  - Akış ortasında kopmada yeniden denenmez; kısmi metin `[bağlantı kesildi]` notuyla kalır ve tamamlanmamış araç çağrıları çalıştırılmaz.
- Güven testleri:
  - Güvenilmeyen projede `./.plugsh/plugins/permissions.json` içindeki `allow` listesi uygulanmaz.
  - Güvenilmeyen projede `ext` dosyası yüklenmez.
  - Güvenilen projede `.plugsh/plugins/permissions.json` değişince açılışta fark gösterilerek tekrar sorulur; reddedilirse dosya uygulanmaz. Yeni eklenen bir proje ayar dosyası için de sorulur.
  - Etkileşimsiz modda (`-p`) değişmiş proje ayar dosyası yok sayılır, değişmemiş ve onaylanmış dosyalar kullanılır, `stderr`'e uyarı yazılır; kontrol ilk model isteğinden önce biter (D-60).
- Ollama'nın nesne biçimindeki araç argümanları doğru dönüştürülür; araç sonuçları `tool_name` alanıyla gönderilir.
- Elle doğrulanacak: yerel Ollama ile, araç desteği olan bir modelle (örneğin `qwen2.5-coder`) bir tur.

## Faz 1b: Bifrost, openai-wire ve router

Hedef: İkinci sağlayıcı eklenir. İki sağlayıcı olunca router ve yedek model anlam kazanır.

- [x] `plugins/llm/lib/openai-wire.ts`: SSE ayrıştırma, araç çağrısı parçalarını `index`'e göre birleştirme, `ChatMessage` ↔ OpenAI biçimi dönüşümü, HTTP hatası → `ProviderError`
- [x] `plugins/llm/bifrost.ts`: openai-wire + API anahtarı/başlıklar + `/v1/models` keşfi
- [x] `plugins/llm/openai-compat.ts`: openai-wire + birden fazla uç nokta ayarı
- [x] `plugins/llm/router.ts`: `needs` ve bağlam penceresi kuralları, `prefer` (yetenek ve etiket), önceki tura sadakat, yedek model, `discoveryTimeoutMs`, `/model` komutu, header'da model gösterimi
- [x] agent-loop'ta `reason: 'context'`, `'caps'`, `'empty'`, `'require'` ve `context_length` hatası için açıklayıcı mesaj ve `/clear` önerisi (compaction Faz 2'de, D-48)
- [x] Sağlayıcıların API anahtarı değerini `ctx.secrets`'a kaydetmesi (D-52)
- [x] Sahte sunucuya SSE protokolünün eklenmesi
- [ ] `tech-notes.md`'deki doğrulanmamış Bifrost maddelerini gerçek kurulumda doğrula *(elle doğrulanacak: yerel `:8080`'de Bifrost şu an çalışmıyor)*

**Kabul kriterleri:**
- Sahte sunucuyla Bifrost (SSE) da Faz 1a senaryosunu geçer.
- `ollama` ya da `bifrost` eklentisi çalışırken kapatılınca, o sağlayıcının modelleri katalogdan düşer ve router diğer sağlayıcıyla devam eder.
- Router testleri:
  - Araç gerektiren istek `tools` yeteneği olmayan modele gitmez.
  - Bağlam penceresi yetmeyen model seçilmez; hiç uygun model yoksa `reason: 'context'` döner ve tur açıklayıcı bir mesajla biter.
  - 5xx sonrası yedek modele geçilir.
  - Ardışık turlarda model değişmez (önceki tura sadakat).
  - `prefer: [reasoning]` olan bir istek, `tools + reasoning` modeli yoksa `tools` modeliyle çalışır.
  - Keşif sürerken yapılan ilk istek en fazla `discoveryTimeoutMs` bekler.
- Elle doğrulanacak: gerçek Bifrost ile bir tur; Bifrost ile Ollama arasında yedek modele geçiş.

## Faz 1c: OpenRouter

- [x] `plugins/llm/openrouter.ts`: openai-wire + `HTTP-Referer`/`X-Title` başlıkları + `provider` tercih alanı + düşünme parametresi
- [x] `/api/v1/models` keşfi: `context_length` → `context`; `supported_parameters` içindeki `tools`/`reasoning` → yetenekler; giriş modalitesi `image` → `vision`; `include` desenleriyle filtreleme
- [x] `tech-notes.md`'deki doğrulanmamış OpenRouter maddelerini doğrula (giriş modalitesi alanının adı)

**Kabul kriterleri:**
- Sahte bir `/models` cevabından katalog doğru yeteneklerle oluşur; `include` dışındaki modeller kataloğa girmez.
- Elle doğrulanacak: OpenRouter ile bir tur; OpenRouter'dan keşfedilen bir modelin router tarafından seçilmesi.

## Faz 2: Context engineering

- [x] `prepare` ve `overflow` aşamaları
- [x] Görünüm ile geçmiş ayrımı
- [x] `context/prune.ts`, `context/state-injector.ts`, `context/compact-summary.ts`
- [x] Prompt bölümlerinde `static`/`dynamic` ayrımı; araç tanımlarının sabit sırada gönderilmesi
- [x] Token hesabı (usage + tahmin), header'da `ctx` widget'ı
- [x] `/compact [odak]`, `/context`, `/context pipeline`, `/context dump`
- [x] `ctx.tmp` (D-41): eklenti başına alt klasör, `/tmp` komutu, yolun `env-info` bölümünde verilmesi, tmp'ye yazmanın otomatik onayı
- [x] `truncate`: kırpılan çıktının tamamını tmp'ye yazma ve yolunu kırpma notuna ekleme (Q-03)
- [x] `--resume [id]` (yalnızca açılışta) ve `/sessions` (D-47, D-49): günlük kuyruğunun onarımı (D-56), geçmişi günlükten kurma, kesik araç çağrılarına sonuç ekleme, artık var olmayan dosyalara not düşme, mod ve model geri yükleme, özet satırı
- [x] Compaction'ın günlüğe `id`'li bir `compact` kaydı olarak yazılması; `/compact undo` ve `compact-undo` kaydı
- [x] Tur başı sırası: `route` → seçilen modele göre eşik → compaction → `route`; `reason: 'context'` ve `context_length` hatasında bir kez compaction yapıp yeniden deneme (D-48)
- [x] `context/secret-masker.ts`: `tool-result` aşamasında order 5, `ctx.secrets.mask`, `extraEnv` (D-52)

**Kabul kriterleri:**
- Compaction sonrası her `tool_call`'ın sonucu yerinde, istek geçerli.
- `prune` kapatılınca görünümde prune kaynaklı hiçbir kısaltma kalmaz. Diğer `prepare` adımları (`state-injector`) çalışmaya devam eder.
- `<state>` bloğu yalnızca turun kullanıcı mesajında bulunur ve turun adımları boyunca aynı kalır.
- Doğrulayıcı, bozuk bir adımı adıyla raporlar.
- Ardışık iki istekte system prompt birebir aynıdır (önbellek testi; dinamik bölümler yalnızca `<state>` bloğunda).
- Kırpılan bir çıktının tamamı tmp'deki dosyada bulunur ve kırpma notunda dosyanın yolu yazar.
- `write_file` ile oturum tmp klasörüne yazmak onay istemez; proje dizinine yazmak ister.
- `tmpKeepDays`'ten eski `tmp/` klasörleri ve `logKeepDays`'ten eski oturumlar açılışta silinir (test `PLUGSH_HOME` ile geçici dizinde çalışır).
- Devam testleri:
  - `edit_file` çalışırken süreç öldürülür (`tool-start` var, `tool-end` yok). `--resume` sonrası ilk istek geçerlidir ve o çağrının sonucu "oturum kesildi, sonucu bilinmiyor" metnidir.
  - Devam edilen oturumun geçmişi, kesintiden önceki geçmişle (kesik çağrının sonucu hariç) aynıdır.
  - Compaction sonrası `/compact undo` özgün mesajları geri getirir ve günlüğe `compact-undo` kaydı ekler (var olan satırlar değişmez); devam edilen oturumda geri alınmış compaction uygulanmaz.
  - Son satırı yarım kalmış bir oturuma devam edilince bozuk kuyruk kesilir (`.bad` dosyasına kopyalanır), yeni kayıtlar sağlam satırlar olarak eklenir ve `seq` kaldığı yerden devam eder.
  - Kesilmiş bir cevabı olan oturuma devam edilince geçmişte o cevap notuyla birlikte bulunur.
  - `mesaj A → compaction → /clear → mesaj B → --resume` sonrasında geçmişte yalnızca mesaj B bulunur; `/clear` öncesindeki compaction uygulanmaz (D-59).
  - tmp dosyası silinmiş bir oturuma devam edilince kırpma notunda "dosya artık mevcut değil" yazar ve istek geçerlidir.
- Bağlam penceresi yetmeyen model durumunda (`reason: 'context'`) ve `context_length` hatasında compaction yapılıp tur devam eder.
- Eşik, tur için seçilen modelin penceresine göre hesaplanır (pencereleri farklı iki modelle test edilir).
- Bifrost API anahtarının değerini içeren bir araç çıktısı geçmişe ve günlüğe `[gizli: …]` olarak girer.

## Faz 3: Agent'lar, modlar ve görsel

- [x] `core/agents.ts` entegrasyonu; `plan` ve `build` varsayılan modları
- [x] `/mode` komutu; kısayolun doğrulanması (Q-08)
- [x] `task` aracı: enum, paralel çalışma, sinyal aktarımı, rapor sınırı, alt-ajanlarda `task` olmaması
- [x] `expose: tool`
- [x] Alt-ajanlar için sessiz UI modu
- [x] Agent ve mod tanımlarında `needs`/`prefer` (örneğin `plan` → `prefer: [reasoning]`)
- [x] `plugins/memory.ts` (D-39, D-53): `memory_save`, `memory_read`, `memory_forget`; `memory` etiketi ve kapsam kuralı; indeks prompt bölümü; `/memory` ve `/remember`; kayıt bilgi satırı; alt-ajanlarda kapalı
- [x] `plugins/llm/vision.ts`: yapıştırılan yolları ayrıştırma (tırnak, `\ `, `file://`, `~`), doğrudan gönderme ile görsel köprüsü arasında seçim, `look_at_image` aracı, görsel budama

**Kabul kriterleri:**
- `plan` modunda yazma araçları modele gönderilmez.
- Mod değişince geçmiş korunur.
- Alt-ajanın ara mesajları ana geçmişe girmez.
- İki paralel `task` çağrısı çalışır. `[read_file, task, task, edit_file]` dizisinde sıralı, paralel, sıralı düzeni korunur ve sonuçlar geçmişe orijinal sırayla eklenir.
- Ctrl+C alt-ajanı da durdurur.
- Bir oturumda kaydedilen not, sonraki oturumun system prompt'unda indeks satırı olarak bulunur. Oturum içinde not kaydetmek o oturumun system prompt'unu değiştirmez.
- Alt-ajanlar hafıza araçlarını görmez.
- Görsel testleri:
  - Vision desteği olmayan tur modelinde görsel köprüsü çalışır. Asıl modele giden **istek görünümünde** görsel yerine açıklama metni bulunur. Geçmişte görsel parçası `description` alanıyla birlikte kalır, base64 verisi geçmişte tutulmaz.
  - Vision destekli modelde görsel doğrudan gider.
  - Bir sonraki turun **istek görünümünde** görsel, budanmış metinle değiştirilmiş olur.
  - `prune` kapatıldığında da görsel budaması çalışır (budamayı `vision` yapar).
  - macOS'ta sürükle-bırak ile oluşan yol biçimleri tanınır.

## Faz 4: İçerik yükleyicileri, harici eklentiler ve MCP

- [x] `loaders/md-agents.ts`, `loaders/md-commands.ts` (şablon ve agent komutu), `loaders/skills.ts` (skill aracı + prompt indeksi)
- [x] `loaders/ext.ts`: `.plugsh/ext/*.ts` dosyalarının yüklenmesi; proje `ext` dosyaları için hash onayı (değişen ya da yeni dosyada tekrar sorulur); hataların raporlanması
- [x] Global ve proje klasörlerinde aynı ad olunca projedekinin geçerli olması
- [x] Örnek bir harici eklenti: `git-info` (widget, prompt bölümü, komut)
- [x] `loaders/mcp.ts` (D-36, D-37):
  - stdio üzerinden JSON-RPC istemcisi: `initialize`, `tools/list`, `tools/call`, `notifications/tools/list_changed`
  - Sunucu başına bir süreç, `ctx.effect` ile açılır; sonlandırma `tech-notes.md`'deki kurallara göre yapılır
  - Araç adı `<sunucu>_<araç>`; etiketler ve zaman aşımı `mcp.json`'dan
  - MCP sonucundaki metin ve görsel içerikleri `ToolResult`'a çevrilir; `isError` hata sonucu olur
  - `/mcp` komutu: sunucuların durumu, araç sayısı, yeniden başlatma
  - Proje `mcp.json` sunucuları için komut ve argüman hash onayı
- [x] Araç sonucunda görsel (D-38): `ToolResult.images`, oturum tmp klasöründe `agent-loop/images/`, sağlayıcı eklentilerinde görselleri `user` mesajına taşıma, görsel köprüsü ve budamanın araç görsellerine uygulanması, `toolImagesKeepLast` (Q-12)
- [x] `plugins/identity.ts` (D-40): `identity.json`'u yalnızca global'den okuma (`scope: 'global'`), `value`/`env`/`cmd` kaynakları, eklenti başına `allow`, `exposeToModel` prompt bölümü, dosya izni uyarısı, `/whoami`
- [x] `identity` gizli alanlarının ve MCP `secretEnv` değerlerinin `ctx.secrets`'a kaydı; `memory_save`'in gizli değer içeren notu reddetmesi; varsayılan deny kuralları
- [x] `test/mock-mcp.ts`: testler için senaryolu sahte MCP sunucusu. Gerçek Playwright testlerde kullanılmaz.

**Kabul kriterleri:**
- Markdown dosyasıyla tanımlanan bir agent `task` aracıyla çağrılabilir.
- Şablon komutta `$ARGUMENTS` doğru yerine konur.
- Skill içeriği yalnızca çağrıldığında context'e girer.
- Derlenmiş binary harici eklentiyi yükler.
- Güvenilen bir projede `ext` dosyası değişince yüklenmeden önce tekrar onay istenir.
- Sahte MCP sunucusunun araçları `<sunucu>_<araç>` adıyla modele sunulur ve çağrılabilir. MCP'nin `isError` sonucu modele hata sonucu olarak döner, döngü kırılmaz.
- MCP sunucusu çökerse araçları registry'den düşer, kullanıcıya bir bilgi satırı basılır ve döngü sürer.
- `mcp` eklentisi kapatılınca ya da plugsh çıkınca sunucu süreçleri sonlanır. (Windows'ta elle doğrulanacak.)
- Güvenilen bir projede `mcp.json`'daki bir sunucunun komutu değişince sunucu başlatılmadan önce tekrar onay istenir.
- Gizli bir değer içeren araç çıktısı geçmişe, modele ve tmp'ye `[gizli: <alan>]` olarak girer.
- `allow` listesinde olmayan bir eklentinin `secret()` çağrısı hata verir.
- Proje `./.plugsh/plugins/identity.json` dosyası güvenilen projede bile okunmaz.
- `exposeToModel` kapalı alanlar system prompt'ta bulunmaz.
- Görsel döndüren bir araçta:
  - Vision destekli modelin **istek görünümünde** görsel, araç sonuçlarından hemen sonraki `user` mesajında bulunur.
  - Vision desteklemeyen modelde aynı yerde görsel köprüsünün açıklama metni bulunur.
  - Bir sonraki turun istek görünümünde görsel budanmış olur.

## Faz 5: Paketleme ve platform doğrulama

- [x] `npm run build:all` ile altı hedef derlendi (2026-12-11).
- [ ] Platform başına duman testi. `npm run smoke:binary -- <binary-yolu>` geçici bir ortamda `--profile=review` ile dosya okur, onaylı TypeScript eklentisini çağırır ve çıkış kodunu denetler.
  - [x] macOS ARM64
  - [x] Linux ARM64 ve x64 (glibc), x64 (musl ve `libstdc++`), Docker üzerinde
  - [ ] macOS x64: Intel veya Rosetta ile çalıştırılacak
  - [ ] Windows x64: Windows üzerinde çalıştırılacak
- [x] README: kurulum, ilk çalıştırma, eklenti yazma özeti

## Faz 6: İzleyiciler (D-44, D-45, D-46)

- [x] `plugins/watch.ts`: `ctx.watch` (kayıt, üst üste binmeme, kaydırma, hata geri çekilmesi, iptal), `/watch` komutu (`pause`, `off`, `on`, `--save`), `watch.json`
- [x] `plugins/web.ts`: tek yerel sunucu, eklenti başına yol, SSE, token, `Host`/`Origin` kontrolü, port seçimi
- [x] `plugins/notify.ts`: terminal ve işletim sistemi kanalları, tur sırasında erteleme, tekrar bastırma, "düzeldi" bildirimi, sessiz saatler
- [x] `plugins/store.ts`: eklenti başına JSON durum, atomik yazma
- [x] Router'da `require` ve `reason: 'require'`; `ModelInfo.local`'in yalnızca sağlayıcıdan gelmesi: Ollama'da loopback `baseUrl`'den ve bulut modeli değilse, `bifrost` ve `openai-compat`'ta yalnızca global `localModels`'tan (D-46, D-55, D-61)
- [x] Örnek izleyici: `grafana-watch` ext eklentisi (`examples/grafana-watch.ts`: izleyici, web sayfası, `grafana_alerts` ve `grafana_metric` araçları)

**Kabul kriterleri:**
- İzleyici çalışırken `/mode plan` ve `/mode build` geçişleri izleyiciyi etkilemez; izleyici çalışmaya devam eder.
- Tur sırasında gelen terminal bildirimi tur bitince basılır, akışı bölmez.
- Aynı `key` ile bekleme süresi içinde gönderilen ikinci bildirim gösterilmez.
- Önceki çalışması bitmemiş izleyicinin sıradaki çalışması atlanır. Hata veren izleyicinin aralığı uzar, `/watch` son hatayı gösterir, ajan döngüsü etkilenmez.
- `/watch off <id> --save` sonrası yeni oturumda izleyici kapalı başlar. `/plugins off <eklenti>` sonrası izleyicinin zamanlayıcısı, web yolu ve araçları kalmaz.
- İzleyicinin LLM çağrısı geçmişe girmez ve sonraki turun model seçimini değiştirmez.
- `require: ['local']` ile yapılan çağrıda yerel model yoksa çağrı yapılmaz; harici sağlayıcıya istek gitmez.
- `router.json`'da harici bir modele `local` yazılması ya da `tags`'e `local` eklenmesi o modeli yerel yapmaz; uyarı basılır.
- Yerel Ollama üzerinden çalışan bir bulut modeli `local` sayılmaz; `require: ['local']` ile bu model seçilmez ve ona istek gönderilmez (D-61).
- `localhost`'taki Bifrost üzerinden sunulan bir model, global `localModels`'ta yazmıyorsa `local` sayılmaz. Proje ayarındaki `localModels` yok sayılır.
- Token'sız ya da yerel olmayan `Host` başlıklı web isteği reddedilir.
- Testler sahte HTTP sunucusu ve sahte saatle çalışır. İşletim sistemi bildirimleri platform başına elle doğrulanacak.

## İnceleme sonrası regresyon kontrolleri

- [x] Başlangıç modu, alt-ajanın devraldığı araç sınırı ve otomatik model seçiminin oturum günlüğünden geri yüklenmesi.
- [x] Yanlış tipte araç argümanına eşleşen hata sonucu ve ilk akış olayından önceki sağlayıcı zaman aşımında yeniden deneme.
- [x] Sabit modelde zorunlu etiket ve yetenek kontrolü, mesaj geçmişinde ve sağlayıcı isteğinde kayıtlı gizli değerlerin maskelenmesi.
- [x] Açık oturumda değişen proje ayarı ve eklenti giriş dosyasının atlanması, Dashboard’un bağlantılı yolları reddetmesi.
- [x] MCP yeniden başlatıldıktan sonra yeni sunucunun araçlarının çağrılabilmesi.

- [x] Shell onayı ve dosya okuma izinleri, Grafana alarm metinlerinin HTML çıktısı, bağlam bütçesi ve parçalı özetleme.
- [x] CLI kapanışında temizleme, uzun çağrılarda iptal sinyali, Ollama keşif sırası ve proje onayından sonra LLM ve oturum ayarlarının uygulanması.

- [x] Kod bloğunda boş satır olan yanıtın akışının sürmesi (`ui.stream`).
- [x] Web yanıtlarında CSP nonce'u, eklentinin kendi politikası ve istek gövdesi sınırı (D-74).
- [x] İşletim sistemi bildiriminde başlık ve metnin betiğe değil veri olarak geçmesi; Windows toast bildirimi. *(Windows'ta elle doğrulanacak.)*
- [x] `openai-wire`: akışsız yanıttaki `error` alanı ve `index` taşımayan araç çağrısı parçaları.

## Faz 7: Ajan döngüsü verimliliği (D-75 – D-84)

Hedef: küçük yerel modelde tekrar döngülerini kırmak, doğrulanmamış "bitti" cevaplarını azaltmak, başarılı görev başına istek ve token sayısını düşürmek. Davranış etkisi tekrarlı benchmark ile ölçülür (D-84).

Dilim 1:
- [x] Tur defteri ve tur kancaları: `TurnState`, workspace parmak izi, `ctx.agent.registerTurnHook`, `origin: 'harness'` mesajları, `note` günlük kaydı (D-76)
- [x] Eyleme dönük araç hataları, İngilizce `content` ve Türkçe `display`, İngilizce kırpma notu, shell için kuyruk ağırlıklı kırpma (D-75)
- [x] `loop-guard`: tekrar notu, üçüncü özdeş çağrının atlanması, hata serisi notu, değişmemiş dosyanın tekrar okunması (D-77)
- [x] `completion-gate` ve `env-info`'da test komutu keşfi (D-78)
- [x] Ölçüm: `benchmark/run.py --repeats`, neden etiketleri, başarılı görev başına maliyet (D-84)

Dilim 2:
- [x] Yerleşik `build`/`plan` prompt'ları ve araç açıklamaları (D-75)
- [x] `task-state` bloğu ve `PrepareMeta.turn` (D-79)
- [x] Salt-okunur araçların paralel çalışması (D-80)

Dilim 3:
- [x] Görev odaklı compaction şablonu ve tmp yolu veren `prune` özeti (D-81)
- [x] Yerleşik `explorer`, `reviewer`, `test-investigator` alt-ajanları ve isteğe bağlı otomatik inceleme (D-82, D-78)
- [x] Takılmada model yükseltme, varsayılan kapalı (D-83)
- [x] Belgeler: `plugin-api.md`, `harness.md`, `config.md`, `context-engineering.md`, README

**Kabul kriterleri:**
- Workspace adını tekrarlayan yanlış yolda (`repo/repo/feed.py`) hata doğru yolu önerir. Aynı başarısız çağrının ikincisi not alır; üçüncüsü çalıştırılmaz ve günlükte `tool-start` kaydı yoktur.
- Dosya değiştikten sonra aynı komut yeniden çalışır ve not almaz.
- Kaynak dosya değişip kontrol çalıştırılmadan bitirilmek istenirse tek hatırlatma gider. Hatırlatma `origin: 'harness'` ile günlüğe girer, `<state>` bloğu gerçek kullanıcı mesajında kalır. Yalnızca `.txt` değiştiyse hatırlatma gitmez. Başarısız kontrolden sonra bitirilmek istenirse hata satırlarıyla bir hatırlatma gider.
- Bir adımdaki iki salt-okunur (`read` etiketli) çağrı paralel çalışır; sonuçlar ve `tool-end` kayıtları orijinal sırayla eklenir.
- `<task-state>` yalnızca istek görünümünde ve son mesajdadır; geçmişe ve günlüğe girmez.
- Budanan araç çıktısının tamamı özetteki tmp yolundadır.
- Yükseltme açıkken takılma eşiğinde sonraki istek başka bir modele gider; kapalıyken ya da model sabitken gitmez.
- Yerel 4B modelle `--repeats 3` benchmark'ı. *(Elle çalıştırılacak; derlenmiş binary ve yerel Ollama gerekir. Sonuç `benchmark/` altına yazılacak.)*

Kabul kriterlerinin ilk yedisi `test/faz7.test.ts`'de test olarak yazıldı ve geçiyor.

Yerel 4B modelle tek tekrarlı beş görev ölçümü 6/20 kabul grubu ve 0/5 tam görevle sonuçlandı. [Rapor](../benchmark/phase7/report.md)

## Tam yerelleştirme (D-94)

- [x] Yerleşik `tr`/`en` sözlükleri `src/core/locales/` altında; `t`, `lt`, `resolveText`, `tBuiltin` yardımcıları
- [x] Kullanıcıya görünen bütün metinler (CLI, REPL, UI, izinler, ajan döngüsü, sağlayıcılar, yükleyiciler, dashboard) sözlükten geliyor; komut ve ajan açıklamaları tembel (`/lang` sonrası `/help` yeni dilde)
- [x] İlk dil güven sorusundan önce seçiliyor; seçim harfleri arayüz diline uyuyor (`ChoiceOption.hotkey`)
- [x] `memory`, `look_at_image`, MCP ve `skill` araçlarının model içeriği İngilizce, `display` yerelleştirilmiş (D-75 uyumu)
- [x] Koruma testleri: anahtar ve `{değişken}` uyumu, sözlük dışında Türkçe metin taraması, `/lang en` + `/help`

## Sonra

- [ ] Modele giden kalan Türkçe işaretleri İngilizceye çevirmek: geçmiş kesinti işaretleri (`[kullanıcı tarafından kesildi]`, `[bağlantı kesildi]`) ve görsel işaretleri (`[görsel: …]`, `[araç görseli: …]`). Eski oturum günlükleri için okuma tarafında iki biçim de tanınmalı.

- [ ] Yerel 4B modelle kargo, stok ve sayfalama görevlerinde davranış kabulünü güvenilir biçimde geçmek. [Kabul ölçütleri](../bugfix.md) · [Tekrarlı ölçüm](../benchmark/bugfix/report.md)
- `pr-reviewer` eklentisi (tool, agent, komut, skill, renkli diff)
- `db` servisi ve sürücü eklentileri `db-postgres`, `db-oracle` (D-43, `db.md`). İlk adım: iki sürücünün derlenmiş binary'de çalıştığını doğrulamak.
- `sql-analyzer` eklentisi: `db` servisini kullanır (DDL okuma, `get_table_schema`, `deep_sql_audit`)
- MCP köprüsü için HTTP aktarımı, resource ve prompt desteği
- Konuşmayı geçmişteki bir noktadan dallandırma (`/fork`), oturum günlüğü üzerinden
- Çalışan oturumda başka bir oturuma geçmek (`/resume`; süreci `--resume` ile yeniden başlatarak)
- Konuşmadan otomatik hafıza çıkarımı (oturum sonunda not önerme)
- İzleyiciler için arka plan süreci (`--daemon`), açılışta başlatma (launchd, systemd, Görev Zamanlayıcı), `store` kilidi ve `/watch`'ın arka plan sürecine bağlanması
- `notify` için Teams/Slack webhook kanalı
- İzleyicinin bir bildirimden sonra ajanı kendiliğinden başlatması (açıkça açılan ayar, yalnızca okuma yapan modda)
- Harici eklentiler için `plugsh-types.d.ts`
- Anthropic'in yerel API'si
- LLM ile sınıflandırma yapan router adımı ("derin düşünme gerekli mi?")
- Araç çağırmayı desteklemeyen modeller için yedek yol (Q-10)
