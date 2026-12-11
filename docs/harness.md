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
  ┌ adım döngüsü (en fazla maxSteps):
  │ → context.buildRequest()        # prompt + prepare aşamaları (yalnızca görünüm)
  │ → llm.chat(stream)              # metin akışı ui'ya gider; ProviderError kuralları llm.md §2'de
  │ → araç çağrısı yoksa            → emit agent:turn-end → bitti
  │ → araç çağrıları "Araç çalıştırma sırası" kurallarıyla çalıştırılır; her biri için:
  │       tools.invoke(call):
  │         1. araç var mı ve aktif politikaya uyuyor mu?  hayırsa → hata sonucu
  │         2. argüman JSON'u parse edilir, zorunlu alanlar kontrol edilir    → hata sonucu
  │         3. izin kapısı (permissions)      # kapı yoksa: tüm etiketleri read olmayan araç reddedilir (D-63)
  │            serial tool:before             # diğer dinleyiciler; string dönen ilk dinleyici çağrıyı reddeder
  │         4. session.append(tool-start, { sync: true })   # araç çalışmadan önce diske
  │         5. execute(args, { signal, cwd, agent, callId })
  │         6. emit tool:after
  │       context.processToolResult()       # tool-result aşaması (maskeleme, kırpma)
  │       session.append(tool-end + sonucun son hali, { sync: true })   # D-49
  │ → sonuçlar geçmişe, tool_call'ların ORİJİNAL SIRASIYLA eklenir
  └ → adım döngüsünün başına dön
```

### Araç çalıştırma sırası

- **Varsayılan olarak sıralı:** Araç çağrıları, modelin yazdığı sırayla teker teker çalıştırılır.
- **Paralel çalışan tek araç `task`'tır:** Art arda gelen `task` çağrıları bir **grup** oluşturur ve `Promise.all` ile paralel çalışır. Grubun önündeki ve arkasındaki diğer araçlar sıralı çalışmaya devam eder. Örnek: `[read_file, task A, task B, edit_file]` → önce `read_file`, sonra A ile B paralel, sonra `edit_file`.
- **Sonuçların sırası:** Geçmişe eklenme sırası her zaman orijinal `tool_call` sırasıdır, tamamlanma sırası değil. Bu deterministik bir davranış sağlar ve testleri kolaylaştırır.
- **Görsel döndüren araçlar:** Sonuçtaki görseller `tool` mesajına `image` parçası olarak eklenir. Modele nasıl gideceği sağlayıcıya ve `vision` eklentisine bırakılır (D-38, `llm.md` §5).
- **MCP araçları:** `loaders/mcp.ts` tarafından kaydedilen araçlar diğer araçlardan farksızdır: aynı sıralı çalışma, aynı izin akışı, aynı kırpma (D-37).
- **Paralel alt-ajanların soruları:** Paralel çalışan alt-ajanlar izin sorabilir. `ui.choose`/`confirm` çağrıları bir kuyrukta sıraya girer, böylece aynı anda tek bir soru gösterilir. Her soruda hangi agent'ın sorduğu da yazılır.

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
- LLM'den 429 ya da 5xx gelirse en fazla 2 kez yeniden denenir (artan bekleme süresiyle). İstek iptal edildiyse denenmez. Denemeler de başarısız olursa router o modeli bu tur için dışarıda bırakır ve yedek bir model seçer (`llm.md` §4).
- Argüman tipleri ve zorunlu alanlar izin aşamasından önce doğrulanır. `subject` hatası da aynı çağrıya ait araç sonucu olarak döner.
- Sağlayıcı zaman aşımı ilk akış olayından önce gerçekleşirse yeniden denenebilir. Kullanıcı iptali turu sonlandırır.
- `maxSteps` dolarsa döngü durur, kullanıcıya bildirilir, `stopped: 'max_steps'` döner.
- Bir eklentinin event dinleyicisi hata fırlatırsa bu loglanır; tur devam eder.

## Ctrl+C davranışı

| An | Davranış |
|---|---|
| Model yazarken | Akış iptal edilir. O ana kadar gelen metin `\n[kullanıcı tarafından kesildi]` notuyla geçmişe eklenir ve günlüğe yazılır (D-56). |
| Araç çalışırken | Sinyal araca gider; shell'de süreç ağacı öldürülür. Henüz cevaplanmamış her `tool_call` için `[iptal edildi]` sonucu yazılır. Bu zorunlu, çünkü API her `tool_call`'ın bir sonucu olmasını ister. |
| İzin sorusu açıkken | Soru iptal edilir, çağrı reddedilir, tur durdurulur. |
| Boşta, satır doluyken | Satır temizlenir. |
| Boşta, satır boşken | İlk basışta "çıkmak için tekrar Ctrl+C" uyarısı verilir; 1,5 saniye içinde ikinci basış programı kapatır. |

**Süreç beklenmedik şekilde kapanırsa** (terminal kapandı, makine çöktü): Oturum günlüğü sayesinde `dsh --resume` ile devam edilir. Çalışırken kesilen araç çağrısına "sonucu bilinmiyor" sonucu eklenir, model etkisini kontrol eder (`context-engineering.md` "Oturum günlüğü", D-47).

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
- `task` aracının etiketi `agent`'tır ve varsayılan olarak otomatik onaylanır (`autoApproveTags`). Alt-ajanın kendi yazma ve shell çağrıları ise normal izin akışından geçer.
- Alt-ajanın raporu `tool-result` aşamasından geçer, yani kırpma uygulanır.

## İzinler (`permissions`)

**Fail closed (D-63):** `permissions` zorunlu bir eklentidir ve `/plugins off` ile kapatılamaz. Kendini `ctx.tools.setPermissionGate` ile kaydeder. Yüklenemezse açılışta uyarı basılır ve izin kapısı olmadığı için tüm etiketleri `read` olmayan araçlar (yazma, shell, ağ) çalıştırılmadan reddedilir; modele `İzin katmanı yüklü değil; bu araç çalıştırılamaz` hata sonucu döner. Bu, `-p` ve `--yes` ile de geçerlidir.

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
- **Ret durumu:** Döngü durmaz. Modele `Kullanıcı reddetti: <neden>` sonucu döner, model başka bir yol dener.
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
