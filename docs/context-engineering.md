# Context engineering

**Amaç:** Modelin her turda **doğru, yeterli ve ucuz** bir bağlam görmesi. `context-manager` bu stratejileri kendisi uygulamaz; bir **pipeline çalıştırır**, stratejileri eklentiler takar.

## Çekirdek sorumluluklar (context-manager)

Bunlar eklentiye çevrilmez, çünkü güvenlik ağı görevi görürler:

- **Mesaj deposu:** Ana oturumun geçmişi. Bu gerçekte ne olduğunun kaydıdır.
- **Pipeline çalıştırıcı:** Aşamaları ve adımları `order` sırasıyla çalıştırır, her adımın süresini ve token etkisini kaydeder.
- **Token hesabı:** Aşağıdaki "Token hesabı" bölümüne bakın.
- **Doğrulayıcı:** Pipeline bittikten sonra kontrol eder: her `tool_call`'ın bir sonucu var mı, mesaj sırası geçerli mi, system mesajı tek ve başta mı? Hata varsa istek API'ye **gönderilmez**; hatayı hangi adımın oluşturduğu raporlanır.
- **Varsayılan davranış:** Hiç `overflow` adımı yoksa eşik aşılınca uyarı verilir ve `/clear` önerilir.

## Pipeline aşamaları

| Aşama | Ne zaman çalışır? | Girdi → çıktı | Çalışma biçimi | Varsayılan eklentiler |
|---|---|---|---|---|
| `prompt` | İstek kurulurken | → `PromptSection[]` | Tüm bölümler toplanır | `env-info`, `instructions`, `memory`, `identity`, eklentilerin bölümleri |
| `tool-result` | Her araç sonucu geçmişe girmeden önce | `ToolResult → ToolResult` | Zincir: her adım öncekinin çıktısını dönüştürür | `secret-masker`, `truncate` |
| `prepare` | Her LLM isteğinden hemen önce | `ChatMessage[] → ChatMessage[]` (**yalnızca görünüm**) | Zincir | `prune`, `state-injector`, `vision` (görsel köprüsü ve görsel budama) |
| `overflow` | Token eşiği aşıldığında | Geçmişi **kalıcı olarak** küçültür | Sıralı: bir adım "yeterince yer açtım" diyene kadar sıradaki çalışır | `compact-summary` |

Kayıt API'si:

```ts
ctx.context.use('tool-result', { id: 'truncate', order: 90, run(result, meta) { ... } })
ctx.context.registerPromptSection({ id: 'git', kind: 'dynamic', order: 50, provide() { ... } })
```

Adımlar `ctx.effect` ile kaydedilir; eklenti kapatılınca kendi adımları da düşer. Cordis event'leri burada kullanılmaz, çünkü açık `order` numarasına ve görünürlüğe ihtiyacımız var. Cordis'te sıra yalnızca kayıt sırası ve `prepend` ile belirlenir.

**Sıra önemlidir.** Örneğin `secret-masker` (order 5) mutlaka `truncate` adımından önce çalışmalı; `truncate` kırptığı çıktının tamamını tmp'ye yazdığı için aksi halde gizli bilgi maskelenmeden diske yazılır. Önerilen `order` aralıkları:

| Aralık | Kullanım |
|---|---|
| 0–19 | Güvenlik ve maskeleme |
| 20–49 | Zenginleştirme |
| 50–79 | Kaydetme ve gözlem |
| 80–99 | Kırpma |

## Geçmiş ile istek görünümü

- **Geçmiş:** Gerçekte ne olduğu. Her değişiklik oturum günlüğüne yazılır; `--resume` ve hata ayıklama bunu kullanır (D-47).
- **Görünüm:** Bu turda LLM'e giden hal.

`prepare` aşamasındaki adımlar yalnızca görünümü değiştirir. Geçmişi kalıcı olarak değiştiren tek aşama `overflow`'dur. Bu yüzden `prune` eklentisini kapatmak tüm geçmişi geri getirir.

## System prompt ve prompt caching

Prompt caching modele bağlıdır; router önceki turun modelini mümkün olduğunca korur (`llm.md` §4). DeepSeek ve OpenAI gibi sağlayıcılar, isteğin başı önceki istekle aynıysa o kısmı önbellekten karşılar; bu hem ucuz hem hızlıdır. Bu yüzden prompt bölümleri ikiye ayrılır:

- `kind: 'static'`: oturum boyunca değişmeyen bölümler. Temel talimatlar, ortam bilgisi (işletim sistemi, kabuk, cwd, oturum tmp klasörü), `AGENTS.md`, skill indeksi, hafıza indeksi, modele açık kimlik alanları. Bunlar system prompt'ta `order` sırasıyla durur. Araç tanımları da sabit bir sırada gönderilir (ada göre sıralı).
- `kind: 'dynamic'`: her turda değişebilen bölümler. Git durumu, saat, aktif veritabanı. Bunlar **system prompt'a girmez**. `state-injector` bunları kısa bir `<state>…</state>` bloğu olarak ekler. Kurallar:
  - **Nereye?** **Turun kullanıcı mesajının** sonuna, yani turu başlatan ve `role: 'user'` olan mesaja. Araç döngüsünde son mesaj genellikle bir `tool` mesajı olur; blok oraya eklenmez.
  - **Ne zaman hesaplanır?** Tur başında **bir kez**, ve tur boyunca sabit kalır. Böylece turun adımları arasında istek başı (prefix) değişmez ve önbellek korunur.
  - **Geçmişe yazılır mı?** Hayır, yalnızca görünümde. Önceki turların kullanıcı mesajlarında `<state>` bloğu bulunmaz. Bu yüzden yeni bir tur başlayınca önbellek, bir önceki kullanıcı mesajından itibaren boşa gider; ondan öncesi korunur.

Mod değişimi ve eklenti açıp kapatmak bu sabit kısmı değiştirir; önbellek bir kez boşa gider, bu kabul edilebilir.

Kullanıcı mesajındaki kayıtlı gizli değerler girdi işlenmeden maskelenir. Ana ve alt-ajan geçmişi mesajları maskeler. Sağlayıcıya gönderilen mesajlar da o çağrı anındaki gizli değer kaydıyla denetlenir.

## Araç çıktısı temizliği (`tool-result`)

- **`truncate`:** Varsayılan sınır 8.000 karakter. Aşılırsa başın %60'ı ve sonun %40'ı korunur, araya `[… N karakter kırpıldı …]` yazılır. Ardından bir ipucu eklenir: "Daha fazlası için offset/limit ya da grep kullan." Sınır araç bazında ayarlanabilir (`perTool`).
- **Araçların kendi biçimi:** `read_file` satır numarası ekler, varsayılan olarak 2000 satır ve satır başına 2000 karakter sınırı uygular. `grep` en fazla 100 sonuç döndürür.
- **Tam çıktı (D-41):** Kırpılan çıktının tamamı oturum tmp klasörüne (`truncate/<callId>.txt`) yazılır ve yolu kırpma notuna eklenir: `[… N karakter kırpıldı; tamamı: <yol>]`. Model gerekirse `read_file` ya da `grep` ile okur.
- **`secret-masker`** (order 5): Araç çıktısındaki bilinen gizli değerleri `[gizli: <alan>]` ile değiştirir (`ctx.secrets.mask`, D-52). Çıktı geçmişe, modele ve tmp'ye ancak bundan sonra ulaşır. Sağlayıcıların API anahtarları ve `identity` gizli alanları registry'ye zaten kayıtlıdır; `secret-masker.json` → `extraEnv` yalnızca başka ortam değişkenleri içindir.

## Kademeli compaction (`overflow`)

**Eşik:** Tur için seçilen modelin `context` değerinin `context.compactAt` oranı (varsayılan 0,75). Router, bağlam penceresi yeten model bulamazsa da `overflow` aşaması tetiklenir; compaction'dan sonra model seçimi tekrarlanır (`llm.md` §4).

1. **`prune`** (`prepare` aşamasında her turda, ucuz): `keepRecentTurns` (varsayılan 3) turdan eski ve 1.500 karakterden büyük araç sonuçlarını görünümde `[eski çıktı: read_file src/x.ts, 340 satır]` biçiminde bir özete indirir.
2. **`compact-summary`** (`overflow` aşamasında, LLM çağrısı yapar):
   - Sistem metni, araç şemaları ve geçmiş model seçiminden önce bütçelenir. Özet isteği pencereye sığmazsa geçmiş daha küçük parçalar halinde özetlenir. Ara özetler birleştirilir. Özetleme başarısız olur veya kesilirse geçmiş korunur.
   - Son `keepRecentTurns` tur olduğu gibi korunur.
   - **Kesme noktası her zaman bir kullanıcı mesajının önüne** denk getirilir; bir `tool_call` ile onun sonucu birbirinden ayrılmaz.
   - Eski kısım şu şablonla özetlenir: **Hedef · Verilen kararlar · Dokunulan dosyalar · Açık işler · Kritik bilgiler**.
   - Geçmişte o kısmın yerine tek bir `user` mesajı konur: `[Önceki konuşmanın özeti]\n…`.
   - **Özgün mesajlar kaybolmaz:** Günlüğe yalnızca bir `compact` kaydı eklenir (`id`, hangi `seq` aralığının hangi özetle değiştiği); özgün mesajlar günlükte durur. `/compact undo` son compaction'ı geri alır ve bunu ayrı bir `compact-undo` kaydı olarak yazar (D-47, D-49).
   - `context:compacted` event'i yayınlanır ve UI'da bir bilgi satırı basılır.
3. **Elle:** `/compact [odak]`. Odak metni özetleme prompt'una eklenir. `/compact undo` son compaction'ı geri alır.

## Oturum günlüğü (D-47)

```
~/.dsh/sessions/<proje>-<tarih>-<id>/
  ├── log.jsonl     # yalnızca ekleme yapılan olay günlüğü (logKeepDays: 30)
  └── tmp/          # ara çıktılar (tmpKeepDays: 7)
```

**Ne yazılır:** Geçmişi değiştiren her şey: kullanıcı ve asistan mesajları, `/clear`, araç çağrısının başlangıcı ve bitişi (bitiş kaydı sonucun kırpma ve maskeleme sonrası halini taşır; D-49), compaction, mod ve model değişimi, izin kararları. Kayıt tipleri `plugin-api.md` → `ctx.session`.

**Dayanıklılık:**

- Her kayıt hemen dosyanın sonuna eklenir.
- Araç olay sırası: `tool-start` (araç **çalışmadan önce**, fsync) → çalıştır → `tool-result` aşaması → `tool-end` (sonucun son haliyle, fsync). Böylece "araç çalıştı mı?" sorusunun cevabı günlükte bulunur.
- **Asistan mesajı geçmişe girdiği an yazılır (D-56):** akış normal bitince, ya da kesilince notuyla birlikte (`[kullanıcı tarafından kesildi]`, `[bağlantı kesildi]`; araç çağrıları atılmış). Yalnızca süreç akış ortasında ölürse cevap ne geçmişe ne günlüğe girer.
- Süreç yazma sırasında kapanırsa son satır yarım kalabilir; okuyucu yarım satırı atlar.
- **Kuyruk onarımı (D-56):** `--resume` yazıcıyı açmadan önce son geçerli tam satırı bulur ve bozuk kuyruğu dosyadan keser; kesilen kısım `log.tail-<zaman>.bad` dosyasına kopyalanır. `seq`, okunan en büyük değerin devamından başlar. Aksi halde yeni ilk kayıt yarım satırla birleşip kaybolurdu.

**Devam etmek (`dsh --resume [id]`):** Yalnızca açılışta yapılır. Çalışan bir oturumda başka bir oturuma geçilmez; `/sessions` oturumları listeler ve devam komutunu gösterir (D-49).

1. Id verilmezse bu workspace'in en son oturumu seçilir.
2. `message` kayıtları sırayla geçmişe eklenir. Bir `clear` kaydına gelince o ana kadar kurulan geçmiş sıfırlanır; öncesindeki compaction'lar da düşer (D-59). Araç sonuçları, asistan mesajındaki `tool_call` sırasıyla `tool-end` kayıtlarından kurulur. `compact` kayıtları uygulanır; bir `compact-undo` kaydıyla geri alınmış olanlar hariç.
3. **Kesik araç çağrıları:**
   - `tool-start` yazılmış ama `tool-end` yazılmamış çağrıya şu sonuç eklenir (`isError: true`): `[Oturum bu araç çalışırken kesildi; sonucu bilinmiyor. Etkisini kontrol et (örneğin dosyanın şimdiki hali).]`
   - Asistan mesajında olup hiç başlamamış çağrıya: `[Oturum kesildi; bu çağrı çalıştırılmadı.]`
   - İkisi de zorunlu, çünkü API her `tool_call`'ın bir sonucu olmasını ister.
4. **Artık var olmayan dosyalar:** tmp klasörü günlükten kısa yaşar (`tmpKeepDays` < `logKeepDays`). Kırpma notundaki yol artık yoksa nota "(dosya artık mevcut değil)" eklenir. Görsel dosyası yoksa açıklaması varsa o kullanılır, yoksa `[görsel: ekran.png | dosya artık mevcut değil]` metni gider.
5. Mod ve sabitlenmiş model geri yüklenir.
6. Bir özet basılır: `Oturum devam ediyor: 12 tur · son mesaj: "…" · 1 araç çağrısı kesik (edit_file src/x.ts)`.
7. Günlüğe aynı dosyada devam edilir; başa `resumedFrom` içeren bir `session` kaydı eklenir.
8. Workspace farklıysa uyarı verilir.

**Sonra:** Konuşmayı geçmişteki bir noktadan dallandırmak (`/fork`); günlük buna hazırdır, çünkü her mesajın bir `seq` numarası vardır.

## Görseller

Görsel parçaları yalnızca eklendikleri tur boyunca gönderilir. Sonraki turlarda `vision` eklentisinin `prepare` adımı görseli metin bir özetle değiştirir. Tur modeli görsel desteklemiyorsa görsel köprüsü görseli metne çevirir. Araçların döndürdüğü görseller de (D-38) aynı kurallara tabidir; bir tur içinde yalnızca son birkaçı tam gönderilir (Q-12). Ayrıntılar `llm.md` §5'te.

## Hafıza (D-39)

`memory` eklentisi kullanıcıyı ve projeyi oturumlar arasında hatırlamayı sağlar.

```
~/.dsh/memory/                          # kullanıcı: rol, tercihler, çalışma biçimi, düzeltmeler
~/.dsh/projects/<ad>-<hash>/memory/     # proje: kararlar, kısıtlar (repoya girmez)
  ├── MEMORY.md     # indeks: her not için tek satır (- [başlık](dosya.md): kısa açıklama)
  └── <ad>.md       # bir not = bir dosya; frontmatter: name, description, type (user | feedback | project)
```

- **Araçlar:** `memory_save(name, description, type, content, scope)` ve `memory_forget(name, scope?)` (`memory` etiketi), `memory_read(name, scope?)` (`read`). Kayıt aynı adlı notu günceller; indeks satırı kendiliğinden yazılır.
- **Kapsam (D-53):** `scope` verilmezse önce proje, sonra kullanıcı notlarına bakılır. Ad iki kapsamda da varsa `memory_forget` için `scope` zorunludur.
- **Ne kaydedilir:** System prompt'taki kısa talimat modele şunu söyler: kullanıcı bir tercih belirttiğinde, modeli düzelttiğinde ya da bir proje kararı verdiğinde kaydet. Repodan okunabilen bilgileri, yalnızca bu konuşmayı ilgilendiren ayrıntıları ve gizli bilgileri kaydetme.
- **Prompt'a girişi:** İki indeks (kullanıcı ve proje) oturum başında okunur ve static bir prompt bölümü olur; toplam `indexMaxChars` (varsayılan 2.000) karakterle sınırlıdır. Oturum içinde kaydedilen not system prompt'u değiştirmez, böylece önbellek bozulmaz; yeni not bir sonraki oturumda indekse girer.
- **Görünürlük:** Her kayıtta bir bilgi satırı basılır: `● hafızaya kaydedildi: tercih-kisa-cevap`. `memory` etiketi varsayılan olarak otomatik onaylanır; onay istenirse `permissions.json` → `autoApproveTags` listesinden çıkarılır (Q-13, D-53).
- **Komutlar:** `/memory` notları listeler, açar ve siler. `/remember <metin>` modele kaydetmesini söyler.
- **Alt-ajanlar:** Hafıza indeksini ve araçlarını varsayılan olarak görmez (`memory.json` → `subagents`).
- **Gizli bilgi kontrolü:** `memory_save`, `ctx.secrets.mask()` ile değiştirilecek bir değer içeren notu reddeder.
- **Proje anahtarı:** Workspace kökünün mutlak yolu `/` ile normalize edilip hash'lenir; klasör adı okunabilirlik için başa eklenir.

## Token hesabı

Ayrı bir tokenizer kullanılmaz. Görseller için sabit bir tahmin kullanılır: görsel başına 1.000 token. Son LLM cevabındaki `usage.prompt_tokens` gerçek değer kabul edilir. O cevaptan sonra eklenen mesajlar için karakter sayısı / 4 ile tahmin yapılır ve üstüne eklenir. Henüz hiç cevap yoksa tamamı tahmindir.

## Görünürlük

- **Header widget'ı:** `ctx 23k/128k`. Eşiğe yaklaştıkça sarı, aşınca kırmızı gösterilir.
- **`/context`:** Token dağılımını gösterir: system prompt bölümleri (bölüm bazında), araç tanımları, geçmiş, son isteğin görünüm farkı.
- **`/context pipeline`:** Aşamalar, adımlar, `order` numaraları ve son çalıştırmadaki etkileri (kaç token kazandırdıkları).
- **`/context dump`:** LLM'e giden son isteği oturum tmp klasörüne (`context-manager/last-request.json`) yazar.

## Ayarlar (`context.json` ve adım eklentilerinin kendi dosyaları)

```json
{ "compactAt": 0.75, "keepRecentTurns": 3, "validate": true }
```

`truncate.json` → `{ "maxChars": 8000, "headRatio": 0.6, "perTool": {} }`. `prune.json` ve `compact-summary.json` de benzer şekilde kendi ayar dosyalarına sahiptir. Ayrıntılar `config.md`'de.
