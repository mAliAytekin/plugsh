# Harness: ajan döngüsü

## Bir turun akışı

```
kullanıcı girdisi
  → vision: görsel yolları ayrıştırılır (bkz. llm.md §5)
  → dinamik prompt bölümleri tur için BİR KEZ hesaplanır (<state>; bkz. context-engineering.md)
  → await llm.route()                                  # tur için model; tur boyunca sabit (llm.md §4)
       reason 'context' → context.compact({force}) → route bir kez daha
       reason 'caps' | 'empty' | 'require' → açıklayıcı hata, tur biter
  → seçilen modelin penceresine göre token tahmini; eşik aşıldıysa → overflow (compaction) → route bir kez daha
       (Faz 1a–1c'de compaction yok: 'context' açıklayıcı hatayla biter, /clear önerilir; D-48)
  → emit  agent:turn-start
  → tur defteri (TurnState) açılır: workspace parmak izi alınır (D-76)
  ┌ adım döngüsü (en fazla maxSteps):
  │ → context.buildRequest(…, { turn })  # prompt + prepare aşamaları (yalnızca görünüm; task-state en sonda, D-79)
  │ → llm.chat(stream)              # metin akışı ui'ya gider; ProviderError kuralları llm.md §2'de
  │ → araç çağrısı yoksa            → beforeFinish kancaları (completion-gate, D-78)
  │       hatırlatma dönerse        → origin: 'harness' user mesajı eklenir → adım döngüsüne dön
  │       dönmezse                  → emit agent:turn-end → bitti
  │ → araç çağrıları "Araç çalıştırma sırası" kurallarıyla çalıştırılır; her biri için:
  │       beforeTool kancaları      # loop-guard: kanıtlanmış özdeş tekrar çalıştırılmaz (D-77)
  │       tools.invoke(call):
  │         1. araç var mı ve aktif politikaya uyuyor mu?  hayırsa → hata sonucu
  │         2. argüman JSON'u parse edilir, zorunlu alanlar kontrol edilir    → hata sonucu
  │         3. izin kapısı (permissions)      # kapı yoksa: tüm etiketleri read olmayan araç reddedilir (D-63)
  │            serial tool:before             # diğer dinleyiciler; string dönen ilk dinleyici çağrıyı reddeder
  │         4. session.append(tool-start, { sync: true })   # araç çalışmadan önce diske
  │         5. execute(args, { signal, cwd, agent, callId })
  │         6. emit tool:after
  │       context.processToolResult()       # tool-result aşaması (maskeleme, kırpma)
  │       write/exec/agent etiketliyse: workspace parmak izi → değişen dosyalar, defter kaydı
  │       afterTool kancaları       # loop-guard notları, tekrar okuma kısaltması
  │       session.append(tool-end + sonucun son hali, { sync: true })   # D-49
  │ → sonuçlar geçmişe, tool_call'ların ORİJİNAL SIRASIYLA eklenir
  │ → takılma puanı eşiği aştıysa ve açıksa: model yükseltme (D-83)
  └ → adım döngüsünün başına dön
```

### Araç çalıştırma sırası

- **Varsayılan olarak sıralı:** Yazan ve komut çalıştıran araç çağrıları, modelin yazdığı sırayla teker teker çalıştırılır.
- **Paralel gruplar (D-80):** Bütün etiketleri `read` olan art arda çağrılar bir grup, art arda `task` çağrıları ayrı bir grup oluşturur ve `Promise.all` ile paralel çalışır. Grubun önündeki ve arkasındaki diğer araçlar sıralı çalışmaya devam eder. Örnek: `[read_file, grep, edit_file, task A, task B]` → `read_file` ile `grep` paralel, sonra `edit_file`, sonra A ile B paralel. Paralel çalışan çağrıların sonuç hattı, tur kancaları, defter kaydı ve `tool-end` kaydı yine orijinal sırayla yapılır.
- **Sonuçların sırası:** Geçmişe eklenme sırası her zaman orijinal `tool_call` sırasıdır, tamamlanma sırası değil. Bu deterministik bir davranış sağlar ve testleri kolaylaştırır.
- **Görsel döndüren araçlar:** Sonuçtaki görseller `tool` mesajına `image` parçası olarak eklenir. Modele nasıl gideceği sağlayıcıya ve `vision` eklentisine bırakılır (D-38, `llm.md` §5).
- **MCP araçları:** `loaders/mcp.ts` tarafından kaydedilen araçlar diğer araçlardan farksızdır: aynı sıralı çalışma, aynı izin akışı, aynı kırpma (D-37).
- **Paralel alt-ajanların soruları:** Paralel çalışan alt-ajanlar izin sorabilir. `ui.choose`/`confirm` çağrıları bir kuyrukta sıraya girer, böylece aynı anda tek bir soru gösterilir. Her soruda hangi agent'ın sorduğu da yazılır.

## Tur defteri ve tur kancaları (D-76)

`runLoop` her tur için (alt-ajan turları dahil) bir `TurnState` tutar ve eklentilere tur kancalarıyla açar (`plugin-api.md` → `ctx.agent`):

- **Kayıtlar:** her araç çağrısı için adım, araç, normalize argüman anahtarı, sonuç özeti (hash), hata, atlanma ve değiştirdiği dosyalar.
- **Değişen dosyalar:** yazma araçlarının hedefi ve `write`, `exec`, `agent` etiketli her çağrıdan sonra alınan workspace parmak izi (yol + boyut + mtime). `.git`, `node_modules`, `dist`, `build`, `target`, önbellek ve sanal ortam klasörleri sayılmaz. 5000 dosyayı aşan workspace'te parmak izi alınmaz; böyle bir çağrı her zaman değişiklik sayılır. Workspace her değiştiğinde `epoch` artar.
- **Takılma puanı:** `loop-guard` müdahaleleri puanı artırır; model yükseltme bu puana bakar.
- **Harness mesajları:** kancaların modele yazdığı mesajlar `origin: 'harness'` taşıyan `user` mesajlarıdır, geçmişe ve günlüğe girer. Tur başlangıcı sayılmazlar: `<state>` bloğu, budama, görsel budama ve compaction kesim noktası gerçek kullanıcı mesajlarına bakar.
- **Günlük:** her müdahale günlüğe `{ t: 'note', kind, step, detail? }` olarak yazılır. Türler: `repeat`, `skip`, `loop-break`, `error-streak`, `read-dedup`, `verification-missing`, `test-failure`, `review`, `escalation`, `output-truncated`. Benchmark bu kayıtlardan neden etiketi çıkarır (D-84, D-86, D-88).
- **Çıktı sınırı kesintisi (D-86):** Model araç çağrısı olmadan çıktı token sınırında kesilirse (`finishReason` `'length'` veya `'max_tokens'`), `runLoop` turu bitirmek yerine `output-truncated` notu kaydeder ve daha küçük adımlarla devam isteyen bir `origin: 'harness'` mesajı ekler (tur başına en fazla 2 kez).

Yerleşik kanca eklentileri:

| Eklenti | Kanca | Davranış |
|---|---|---|
| `loop-guard` (D-77) | `beforeTool`, `afterTool` | Aynı araç + argüman, arada workspace değişmeden aynı sonucu verirse sonuca önceki adımı gösteren bir not eklenir. Böyle üçüncü çağrı çalıştırılmaz; not ve önceki sonucun kısaltılmışı döner, günlüğe yalnızca `tool-end` yazılır. Art arda üç hata bir kez not alır. Değişmemiş bir okuma sonucu tekrar gelirse içerik yerine "adım N'deki sonuçla aynı" notu döner (önceki sonuç kırpıldıysa ya da arada compaction olduysa yapılmaz). Dosya değişikliği sayımı sıfırlar. `agent` ve `memory` etiketli araçlar kapsam dışıdır. |
| `completion-gate` (D-78) | `beforeFinish` | Yalnızca ana oturumda ve `exec` aracı sunuluyorsa. Turda kaynak kod uzantılı bir dosya değiştiyse ve son değişiklikten sonra kontrol niteliğinde bir `exec` çağrısı yoksa ya da son kontrol başarısızsa modele bir kez hatırlatma gider. İsteğe bağlı olarak kontroller geçtikten sonra `reviewer` alt-ajanı bir kez çalışır, bulduğu sorunlar harness mesajı olarak eklenir. |

"Kontrol niteliğinde" komut: projenin test komutunu içeren ya da `test`, `pytest`, `tsc`, `npm`, `python`, `node`, `cargo`, `go`, `make` gibi bir çalıştırıcı sözcüğü taşıyan komut. `cat`, `ls`, `grep` sayılmaz.

**Model yükseltme (D-83):** `agent.json` → `escalation.enabled` açıksa ve turun takılma puanı `afterStuck`'a ulaşırsa, tur içinde bir kez mevcut model hariç tutularak `prefer` (varsayılan `['reasoning']`) ile yeniden yönlendirilir. Model değişimi harness mesajı, `note` kaydı ve `⤴` satırıyla bildirilir. Model sabitse (`/model`, `--model`, ajan tanımı) yapılmaz. Sonraki tur normal yönlendirmeye döner. Varsayılan kapalıdır, çünkü veri başka bir sağlayıcıya gidebilir.

## `runLoop`: tek döngü servisi

Ana oturum da alt-ajanlar da `ctx.agent.runLoop(options)` fonksiyonunu kullanır.

```ts
interface RunOptions {
  agent: string                 // 'build', 'plan', 'reviewer' ...
  store: MessageStore           // geçmiş buradan okunur, yalnızca store.append ile eklenir (D-62)
  system?: string               // verilmezse context servisi kurar
  tools?: ToolDefinition[]      // verilmezse aktif agent'ın araç kümesi
  model?: string                // verilmezse tur başında llm.route() ile seçilir
  maxSteps?: number
  signal: AbortSignal
  output: 'stream' | 'quiet'    // quiet: alt-ajan için kısa ilerleme satırları
}
interface MessageStore {
  readonly messages: readonly ChatMessage[]
  append(msg: ChatMessage): void
}
interface RunResult {
  text: string
  steps: number
  stopped: 'done' | 'max_steps' | 'aborted' | 'error'
  error?: string
}
```

| | Ana oturum | Alt-ajan |
|---|---|---|
| `store` | `ctx.context`: kalıcı oturum geçmişi, her ekleme günlüğe yazılır | Her çağrıda bellekte yeni, boş bir depo; eklemeler günlüğe `agent` alanıyla yazılır (hata ayıklama için), ana geçmişe girmez |
| Araçlar | Profil ∩ aktif mod | Profil ∩ aktif mod ∩ çağıranın araç kümesi ∩ agent tanımı (D-67) |
| UI | Akışlı markdown | Sessiz: `▸ reviewer` başlığı, araç satırları, sonunda rapor paneli |
| Sonuç | Ekrana yazılır | `task` aracının sonucu olarak ana ajana döner (boyut sınırlı) |
| İptal | Ctrl+C | Ana döngünün `signal`'ı alt-ajana aktarılır |

## Hata politikası

Model asla programı çökertmemeli:

- Bilinmeyen araç, bozuk JSON, eksik argüman ya da aracın fırlattığı hata, `isError: true` işaretli bir **araç sonucu** olarak modele döner.
- Araç sonuçlarının modele giden metni (`content`) İngilizcedir ve bir sonraki adımı söyler: bulunamayan yolda workspace kökü, tekrarlanan yol parçası için düzeltilmiş yol, aynı adlı dosyalar ve en yakın dizinin içeriği; `edit_file` eşleşmezse en yakın satırlar; bilinmeyen araçta mevcut araçların listesi. Terminalde gösterilen kısa metin Türkçe `display` alanındadır (D-75).
- LLM'den 429 ya da 5xx gelirse en fazla 2 kez yeniden denenir (artan bekleme süresiyle). İstek iptal edildiyse denenmez. Denemeler de başarısız olursa router o modeli bu tur için dışarıda bırakır ve yedek bir model seçer (`llm.md` §4).
- Argüman tipleri ve zorunlu alanlar izin aşamasından önce doğrulanır. `subject` hatası da aynı çağrıya ait araç sonucu olarak döner.
- Sağlayıcı zaman aşımı ilk akış olayından önce gerçekleşirse yeniden denenebilir. Kullanıcı iptali turu sonlandırır.
- `maxSteps` dolarsa döngü durur, kullanıcıya bildirilir, `stopped: 'max_steps'` döner.
- Bir eklentinin event dinleyicisi hata fırlatırsa bu loglanır; tur devam eder.

## Ctrl+C davranışı

| An | Davranış |
|---|---|
| Model yazarken | Akış iptal edilir. O ana kadar gelen metin `\n[kullanıcı tarafından kesildi]` notuyla geçmişe eklenir ve günlüğe yazılır (D-56). |
| Araç çalışırken | Sinyal araca gider; shell'de süreç ağacı öldürülür. Henüz cevaplanmamış her `tool_call` için `[cancelled by the user]` sonucu yazılır. Bu zorunlu, çünkü API her `tool_call`'ın bir sonucu olmasını ister. |
| İzin sorusu açıkken | Soru iptal edilir, çağrı reddedilir, tur durdurulur. |
| Boşta, satır doluyken | Satır temizlenir. |
| Boşta, satır boşken | İlk basışta "çıkmak için tekrar Ctrl+C" uyarısı verilir; 1,5 saniye içinde ikinci basış programı kapatır. |

**Süreç beklenmedik şekilde kapanırsa** (terminal kapandı, makine çöktü): Oturum günlüğü sayesinde `plugsh --resume` ile devam edilir. Çalışırken kesilen araç çağrısına "sonucu bilinmiyor" sonucu eklenir, model etkisini kontrol eder (`context-engineering.md` "Oturum günlüğü", D-47).

Uygulama: `ui` servisi kesmeyi `bail('ui:interrupt')` ile duyurur. Kesmeyi ele alan dinleyici `true` döner (örneğin `agent-loop` çalışan bir tur varsa). Hiçbir dinleyici ele almazsa `ui` kendi boşta davranışını uygular. Ayrıntı için `tech-notes.md`'deki raw mode notuna bakın.

## Modlar (birincil agent'lar)

- Varsayılan modlar `plan` ve `build`'dir. `agent-loop` bunları kaydeder; `harness.json` içindeki `defaultMode` hangisiyle başlanacağını belirler.
- `/mode <ad>` (ve doğrulandıktan sonra bir klavye kısayolu) modu değiştirir. Geçmiş korunur; system prompt ve araç kümesi değişir.
- Mod değişince prompt caching bir kez boşa gider. Bu kabul edilebilir.
- Yeni oturumda komut satırındaki mod veya `defaultMode` uygulanır. Devam edilen oturumda komut satırı seçimi kayıtlı moda göre önceliklidir.
- Terminalden, Dashboard’dan veya bir eklentiden yapılan mod ve model seçimleri günlüğe girer. `/model auto` sabitlemenin kaldırıldığını kaydeder.
- Header'da aktif mod gösterilir.

## Alt-ajanlar ve `task` aracı

- `task(agent: string, prompt: string)`: `agent` alanı, `subagent` ya da `all` modundaki agent'ların adlarından oluşan bir enum'dur. Açıklamada her agent için tek satır bulunur.
- Agent tanımı `expose: 'tool' | 'both'` derse, ayrıca kendi parametre şemasıyla ayrı bir araç olarak da kaydedilir.
- Alt-ajanların araç listesinde varsayılan olarak `task` yoktur; `canDelegate: true` ile açılabilir.
- Model aynı turda art arda birden çok `task` çağırırsa bunlar paralel çalışır ("Araç çalıştırma sırası" bölümüne bakın). UI satırları agent adıyla önekli basılır.
- **Yerleşik dar alt-ajanlar (D-82, `subagents` eklentisi):** `explorer` (yalnızca `read`; ilgili dosya ve satırları raporlar), `reviewer` (`read` + `exec`; `git diff` ve kontrollerle sorunları `path:line` olarak raporlar, sorun yoksa `NO ISSUES`), `test-investigator` (`read` + `exec`; başarısız testin kök nedenini ve en küçük düzeltmeyi raporlar). Hiçbiri dosya değiştirmez. Aynı adlı bir kullanıcı ajanı varsa (`agents/*.md`) o kullanılır.
- `task` aracının etiketi `agent`'tır ve varsayılan olarak otomatik onaylanır (`autoApproveTags`). Alt-ajanın kendi yazma ve shell çağrıları ise normal izin akışından geçer.
- Alt-ajanın raporu `tool-result` aşamasından geçer, yani kırpma uygulanır.

## İzinler (`permissions`)

**Fail closed (D-63):** `permissions` zorunlu bir eklentidir ve `/plugins off` ile kapatılamaz. Kendini `ctx.tools.setPermissionGate` ile kaydeder. Yüklenemezse açılışta uyarı basılır ve izin kapısı olmadığı için tüm etiketleri `read` olmayan araçlar (yazma, shell, ağ) çalıştırılmadan reddedilir; modele `Permission layer is not loaded; …` hata sonucu döner, terminalde `İzin katmanı yüklü değil; bu araç çalıştırılamaz` görünür. Bu, `-p` ve `--yes` ile de geçerlidir.

Kurallar şu sırayla uygulanır:

1. **deny** listesinde eşleşme varsa → reddedilir.
2. `write_file` ya da `edit_file` hedefi oturum tmp klasörünün içindeyse (`ctx.tmp.contains`) ve `autoApproveTmpWrites` açıksa → geçer (D-41). Shell komutları bu kurala girmez.
3. Aracın **tüm** etiketleri `autoApproveTags` içindeyse (varsayılan `['read', 'agent', 'memory']`) → geçer. Etiketleri `[read, write]` olan bir araç otomatik onaylanmaz.
4. **allow** listesinde ya da oturum boyunca izin verilenler arasında eşleşme varsa → geçer.
5. `--yes` verildiyse → geçer.
6. Etkileşimsiz moddaysa → reddedilir ("allow listesine ekleyin ya da --yes kullanın").
7. Hiçbiri değilse kullanıcıya sorulur: bir panelde araç adı, konu (subject) ve önizleme (örneğin diff) gösterilir. Seçenekler: **[E]vet / [h]ayır / [o]turum boyunca evet**. Hayır derken isteğe bağlı bir neden yazılabilir.

Ayrıntılar:

- **Desen biçimi:** `araç:konuGlob`, örneğin `shell:git status*`, `write_file:*/src/*`, `read_file:*/.ssh/*`. Yalnızca `araç` yazılırsa o aracın her çağrısı eşleşir. `*` her şeyle eşleşir, `/` dahil. Yollar karşılaştırılmadan önce `/` ile normalize edilir.
- **Konu (subject):** Aracın `subject(args)` fonksiyonundan gelir. `shell` için komut metni, dosya araçları için mutlak yoldur.
- **Shell onayı.** Yalnızca basit sözcüklerden oluşan komutlar otomatik onaya uygundur. Varsayılan git kuralları tam alt komutu ve tanınan gösterim seçeneklerini kontrol eder. Diğer seçenekler, ayraçlar, shell ifadeleri ve çok satırlı girdiler normal onay akışına gider.
- **Dosya okuma.** `read_file` ret desenleri `grep` için de geçerlidir. İstenen yol ile gerçek dosya yolu kontrol edilir. Dizin araması yasaklı dosyaları atlar. Global kimlik dosyasını yalnızca kimlik servisi okur.
- **Ret durumu:** Döngü durmaz. Modele `Permission denied: Kullanıcı reddetti: <neden>. Do not repeat this call; …` sonucu döner, model başka bir yol dener.
- **Kabul testi:** Reddedilen bir `write_file` çağrısından sonra hedef dosyanın içeriği değişmemiş olmalı.

## Event'ler

| Event | Mod | İmza (özet) | Amaç |
|---|---|---|---|
| `tool:before` | serial | `(e: ToolEvent) => string \| void` | Çağrıyı reddetmek; string dönen ilk dinleyici kazanır |
| `tool:after` | emit | `(e: ToolEvent, r: ToolResult)` | Gözlem, log |
| `agent:turn-start` | emit | `(info: TurnInfo)` | |
| `agent:turn-end` | emit | `(info: TurnInfo, r: RunResult)` | |
| `agent:mode-changed` | emit | `(mode: string, prev: string)` | |
| `llm:pin-changed` | emit | `(id?: string)` | Sabit model değişti veya otomatik seçime geçildi |
| `llm:usage` | emit | `(usage: Usage, agent: string)` | Token hesabı |
| `context:compacted` | emit | `(info: CompactionInfo)` | |
| `ui:interrupt` | bail | `() => boolean \| void` | Ctrl+C'yi ele almak |
| `repl:before-prompt` | parallel | `() => Promise<void>` | Widget'ları tazelemek (örneğin git durumu) |
| `watch:report` | emit | `(id: string, report: WatchReport)` | İzleyici bir çalışmayı bitirdi (`watchers.md`) |
| `notify:sent` | emit | `(n: Notification)` | Gözlem; web sayfaları canlı güncelleme için dinler |
