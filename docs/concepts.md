# Kavramlar

Asıl ayrım iki soruya dayanır: **Kim tetikliyor?** (model mi, kullanıcı mı) ve **Nerede çalışıyor?** (ana konuşmada mı, ayrı bir konuşmada mı). Skill bir iş yapmaz, yalnızca bilgi verir. Plugin ise bunların hepsini sisteme taşıyan bir kutudur.

## Mutfak benzetmesi

Ana model **aşçı**, kullanıcı **müşteri**.

| Kavram | Benzetme | Kim tetikler? | Nerede çalışır? | Context'e etkisi |
|---|---|---|---|---|
| **Tool** | Bıçak: aşçı kullanır, sonucu hemen görür | Model | Ana konuşma | Sonuç ana context'e girer |
| **Agent (subagent)** | Yan odadaki yardımcı aşçı: işi kendi tezgâhında yapar, sadece bitmiş yemeği getirir | Model (`task` aracıyla), komut ya da `@ad` | Ayrı konuşma (izole `messages`) | Ana context'e yalnızca rapor girer |
| **Agent (primary) = mod** | Aşçının o anki çalışma biçimi: "sadece planla" ya da "uygula" | Kullanıcı (`/mode`, kısayol) | Ana konuşma | System prompt ve araç alt kümesi değişir, geçmiş korunur |
| **Command** | Menüdeki düğme: basılınca tanımlı bir iş başlar | Kullanıcı (`/ad`) | Bir işi tetikler | Türüne göre değişir (aşağıda) |
| **Skill** | Raftaki tarif kitabı: gerektiğinde açılır | Model (`skill` aracıyla) | Hiçbir şey çalıştırmaz | Prompt'ta yalnızca adı ve açıklaması durur, içerik açılınca girer |
| **İzleyici (watcher)** | Fırının zamanlayıcısı: aşçı başka işle uğraşırken çalar | Zamanlayıcı | Ajan döngüsünün dışında, arka planda | Yok; yalnızca bildirim, web sayfası ve isteğe bağlı araçlar |
| **Plugin** | Ekipman kolisi: içinden yukarıdakilerin hepsi çıkabilir | Kimse doğrudan kullanmaz | — | Taşıyıcıdır |

### Komutun üç türü

1. **Şablon:** Markdown metnidir, `$ARGUMENTS` yerine argüman konup ana ajana kullanıcı mesajı olarak gönderilir.
2. **Kod:** TypeScript fonksiyonudur. Örneğin `/plugins`, `/context`.
3. **Agent komutu:** Bir alt-ajanı izole bir context'te başlatır. Örneğin `/review` komutu `reviewer` agent'ını çalıştırır.

## Bir eklenti neler katabilir?

Tek bir eklenti şunların herhangi bir kombinasyonunu sisteme ekleyebilir: araçlar, agent'lar, komutlar, skill'ler, prompt bölümleri, context pipeline adımları, header widget'ları, araç çıktısı renderer'ları ve kendi ayar dosyası.

### Örnek: `pr-reviewer` (ileride yazılacak)

| Parça | Ne işe yarar? |
|---|---|
| Tool `git_diff` | Model küçük bir merak için çağırır; diff ana context'e girer |
| Agent `reviewer` | Büyük inceleme işi. Kendi context'inde 30 dosya okur, ana context'e yalnızca rapor döner |
| Command `/review` | Kullanıcı yazar, doğrudan `reviewer` agent'ını başlatır |
| Skill `review-checklist` | Takımın inceleme kuralları; `reviewer` agent'ı gerektiğinde okur |
| Config `pr-reviewer.json` | `defaultBranch`, `ignorePatterns`, özel kurallar |
| UI renderer | Diff satırlarını renklendirir: `+` yeşil, `-` kırmızı |

## Tool mu, agent mı?

| Durum | Seçim |
|---|---|
| Kısa iş, küçük sonuç (örneğin bir tablonun şeması) | **Tool** |
| Çok adımlı, dağınık bir iş; ara adımlar ana context'i şişirir (klasör denetimi, PR incelemesi) | **Agent** |
| İkisi de gerekiyor | **Hibrit**: aynı eklentide hem tool hem agent |

## Paylaşılan kaynaklar: sağlayıcı ve tüketici eklentiler (D-42)

Her eklentinin kendi ayar dosyası vardır. Ama bazı kaynakları birden çok eklenti kullanır: aynı veritabanı, aynı Jira, aynı kurumsal git sunucusu. Bu kaynağın bağlantı bilgisi ve şifresi her eklentinin ayar dosyasına kopyalanmaz.

**Kural:** Paylaşılan bir kaynak, ayarlarıyla birlikte tek bir **sağlayıcı eklentide** durur ve bir servis olarak sunulur. **Tüketici eklentiler** bu servisi `inject` eder ve kaynağa yalnızca **adıyla** başvurur. Kendi ayar dosyalarında yalnızca kendilerine ait ayarlar bulunur.

Örnek: aynı veritabanını kullanan üç eklenti.

```
                ┌────────────────────────────────────────────┐
                │  db  (servis: bağlantılar, havuz, güvenlik) │ ← db.json (tek yer)
                │   ├─ db-postgres   (sürücü eklentisi)      │
                │   └─ db-oracle     (sürücü eklentisi)      │
                └───────▲──────────────▲──────────────▲──────┘
           inject: [db] │              │              │
          ┌─────────────┴──┐  ┌────────┴───────┐  ┌───┴────────────┐
          │ sql-analyzer   │  │ schema-docs    │  │ migration-help │
          │ connection:erp │  │ connection:erp │  │ connection:erp │
          └────────────────┘  └────────────────┘  └────────────────┘
          sql-analyzer.json   schema-docs.json    migration-help.json
          (yalnızca kendi ayarları: maxRows, kurallar, çıktı klasörü…)
```

| Ne? | Nerede durur? |
|---|---|
| Kaynağın adresi, sürücüsü, bağlantı ayarları | Sağlayıcının ayar dosyası (`db.json`) |
| Şifre | `identity.json`; yalnızca sağlayıcı alabilir (`allow: ["db"]`, D-40) |
| Ortak güvenlik kuralları (salt-okunur, zaman aşımı, satır sınırı, prod onayı) | Sağlayıcının kodunda, bir kez |
| Hangi eklentinin hangi kaynağı kullanabileceği | Sağlayıcının ayarında (`allow`) |
| Tüketicinin kendi davranışı (kurallar, sınırlar, çıktı yeri) ve kullandığı kaynağın adı | Tüketicinin ayar dosyası (`sql-analyzer.json` → `connection: "erp-test"`) |

**Neden böyle?**

- **Şifre tek eklentide kalır.** Tüketici eklentiler şifreyi hiç görmez, yalnızca `ctx.db.query('erp-test', sql)` çağırır.
- **Erişim kaynak başına kısıtlanır.** Servis içindeki `this.ctx` çağıran eklentiye bağlı olduğu için (cordis, doğrulandı) sağlayıcı "bu eklenti bu kaynağı kullanabilir mi?" diye bakabilir.
- **Güvenlik kuralları tekrarlanmaz**, kaynak başına tek bağlantı havuzu açılır, şema gibi bilgiler bir kez çekilir.
- **Yaşam döngüsü kendiliğinden işler.** Sağlayıcı kapatılırsa ona bağlı eklentilerin askıya alınıp açılınca geri gelmesi bekleniyor (cordis `inject` davranışı; doğrulanmadı, `tech-notes.md`).
- **Agent'lar** servise doğrudan erişemez; sağlayıcının ya da tüketicinin araçlarını kullanır.

Aynı yapı LLM tarafında da var: `llm` servisi ve sağlayıcı eklentileri (D-34). Veritabanı için ayrıntılı taslak `db.md`'de.

## İzleyiciler (D-44)

Bazı eklentiler sen bir şey sormadan arka planda periyodik iş yapar: Grafana'daki alarmları takip edip eşik aşılınca haber vermek, bir gelen kutusunda konu bazında birikmeyi fark etmek gibi. Bunlara **izleyici** denir.

- **İzleyici bir mod değildir.** Mod ajanın gördüğünü değiştirir ve aynı anda yalnızca biri aktiftir. İzleyici moddan bağımsız bir eklentidir; `plan` ya da `build`'e geçmek onu etkilemez.
- **Context'e bir şey eklemez.** Ajan döngüsünün dışında çalışır. Sohbetten soru sorulabilsin diye `read` etiketli araçlar kaydedebilir.
- **Kapatılabilir:** `/watch pause`, `/watch off` (`--save` ile kalıcı), eklentiyi tamamen kaldırmak için `/plugins off`.

Ayrıntılar `watchers.md`'de.

## Modelin agent'ları çağırması

- **Varsayılan:** Tek bir `task(agent, prompt)` aracı vardır. Açıklamasında mevcut agent'ların listesi bulunur, her agent için tek satır. Araç listesi kısa kalır, token maliyeti düşük olur.
- **İsteğe bağlı:** Yapılandırılmış parametre gerektiren bir agent, tanımında `expose: tool` (ya da `both`) diyerek kendi aracı olarak da sunulabilir.
- Model aynı turda birden fazla `task` çağrısı yaparak agent'ları **paralel** çalıştırabilir.
- **Varsayılan olarak alt-ajanlar başka alt-ajan çağıramaz.** Alt-ajanın araç listesinde `task` bulunmaz. Agent tanımında `canDelegate: true` ile bu izin açılabilir.

## Yetki katmanları: profil, mod, izin

| Katman | Ne zaman belirlenir? | Neye karar verir? | Nasıl değişir? |
|---|---|---|---|
| **Profil** | Program başlarken (`--profile`) | Hangi eklentilerin yüklü olduğu ve araç politikası. Bu bir **sınırdır**: politikaya takılan araçlar kayıtlı olsa bile modele sunulmaz. | Yeniden başlatarak |
| **Mod** | Çalışırken | Yüklü olanlardan hangilerinin aktif olduğu: prompt, araç alt kümesi, model | Anında; konuşma devam eder |
| **İzin** | Her araç çağrısında | O çağrının onaylanıp onaylanmadığı | Kullanıcıya sorulur ya da kurala göre karar verilir |

Bir aracın kullanılabilmesi için önce profilde izinli, sonra aktif modda açık, son olarak da çağrısının onaylanmış olması gerekir.

- Profiller hafif tutulur. Varsayılan olarak tek bir `default` profil vardır; ihtiyaç oldukça yenisi eklenir (örneğin salt-okunur `review`).
- Modlar ayrı bir kavram değildir; `mode: primary` işaretli agent tanımlarıdır. Varsayılan olarak iki mod gelir:
  - `plan`: yalnızca okuma araçları, "plan öner, dosya değiştirme" talimatı, `prefer: [reasoning]`
  - `build`: tüm araçlar

### Örnek akış

1. `plugsh` komutu `default` profille başlar.
2. Konuşma `plan` modunda başlar; tasarım konuşulur.
3. Kullanıcı `/mode build` der. Aynı konuşma devam eder ve model artık uygulamaya geçer.
4. Program `--profile=review` ile başlatılsaydı, profilin araç politikası (`tools: { tags: [read] }`) yazma araçlarını engellerdi. Bu araçlar registry'de kayıtlı kalır, ama modele hiç sunulmaz ve çağrılamaz; hangi moda geçilirse geçilsin açılamaz.
