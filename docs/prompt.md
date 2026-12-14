# dev-shell-harness (`dsh`): Ana Spec v2

> Bu dosya kodlama ajanına verilen ana talimattır. Ayrıntılar `docs/` altındadır.
> Bu dosya ile `docs/` çelişirse **`docs/decisions.md` geçerlidir**.

**Rolün:** Kıdemli Sistem Mimarı ve TypeScript/Bun uzmanı.

**Görev:** "Everything is a plugin" felsefesiyle kişisel kullanım için bir CLI kodlama ajanı (harness) inşa et. Gereksinimler:
- Cordis v4 mikro-çekirdeği üzerine kurulu olacak.
- Linux, Windows ve macOS'ta çalışacak.
- `bun build --compile` ile tek dosyalık bir binary olarak paketlenecek.
- Komutun adı `dsh`.

---

## 0. Çalışma kuralları (vibecoding)

1. **Önce dokümanları oku.** Sıra: `docs/README.md` → `architecture.md` → `concepts.md`. Ardından o anki fazla ilgili belgeler: `harness.md`, `context-engineering.md`, `llm.md`, `plugin-api.md`, `config.md`, `tech-notes.md`.
2. **Fazlara göre çalış.** İş `docs/roadmap.md`'deki sırayla yapılır. Bir faz bitip kabul kriterleri geçmeden sonrakine başlanmaz. Biten maddeler roadmap'te işaretlenir.
3. **Kararları belgele.** Yeni bir tasarım kararı gerekirse kod yazılmadan önce `docs/decisions.md`'ye eklenir; emin olunamıyorsa kullanıcıya sorulur. "Açık sorular" bölümündeki varsayılanlar kullanılabilir, ama kullanıldıkları decisions'ta not edilir.
4. **Placeholder bırakma.** Kod içinde `// TODO` ya da yarım iş bulunmaz. Kapsam dışı kalan şeyler roadmap'in "Sonra" bölümüne yazılır.
5. **Belgeleri güncel tut.** Bir API ya da davranış değişirse ilgili doküman aynı adımda güncellenir.
6. **Öğrendiklerini kaydet.** Bir kütüphanenin davranışıyla ilgili yeni bir şey doğrulandığında `docs/tech-notes.md`'ye nasıl doğrulandığıyla birlikte yazılır.

## 1. Teknoloji ve kısıtlar

- **Dil ve runtime:** TypeScript (`strict`), Bun. Node API'leri (`node:fs`, `node:path`, `node:child_process`) tercih edilir. Bun'a özgü API'ler yalnızca gerçekten gerekiyorsa kullanılır.
- **Çekirdek çatı:** `cordis@4.0.0-rc.15`, **birebir sabit** (`^` olmadan). `ctx.plugin` deprecated olduğu için yerine `ctx.use` kullanılır. Doğrulanmış davranışlar `docs/tech-notes.md`'de.
- **Arayüz:** `marked`, `marked-terminal`, `cli-highlight`, `chalk`. React/Ink ya da tam ekran TUI kütüphaneleri kullanılmaz.
- **Çapraz platform:**
  - Dosya yolları her zaman `node:path` ile işlenir.
  - Shell komutları: Windows'ta `pwsh` varsa o, yoksa `powershell.exe -NoProfile -NonInteractive -Command`. Diğer sistemlerde `/bin/bash -c`, bash yoksa `/bin/sh -c`.
  - Süreç sonlandırma: Unix'te process group'a sinyal gönderilir, Windows'ta `taskkill /T /F` kullanılır.
- **Derleme hedefleri:** `bun-darwin-arm64`, `bun-darwin-x64`, `bun-linux-x64`, `bun-linux-x64-musl`, `bun-linux-arm64`, `bun-windows-x64`.
- **LLM:** LLM de eklenti mantığındadır. Çekirdekte yalnızca standart mesaj formatı, sağlayıcı (provider) registry'si ve model kataloğu bulunur. Sağlayıcılar ve model yönlendirici (router) eklentidir. Her sağlayıcı ayrı bir eklentidir. Faz 1'de üç aşamada eklenirler:
  - 1a: `ollama` (Ollama'nın yerel `/api/chat` API'si)
  - 1b: `bifrost` (OpenAI uyumlu gateway) ve genel amaçlı `openai-compat`
  - 1c: `openrouter`

  OpenAI protokolünü konuşan sağlayıcılar ortak bir kütüphane modülü (`openai-wire`) kullanır.

  Router, istek için gereken yeteneklere göre model seçer: `tools`, `vision`, `reasoning` ve bağlam penceresi. Ayrıntılar `docs/llm.md`'de.

## 2. Kapsam

- **Şimdi:** `docs/roadmap.md`'deki Faz 0–6. Sırasıyla: iskelet, minimal harness (1a: Ollama, 1b: Bifrost + router, 1c: OpenRouter), context engineering, agent ve modlar, içerik yükleyicileri, harici eklentiler ve MCP köprüsü, paketleme, izleyiciler.
- **Sonra:** `pr-reviewer`, `db` servisi (Postgres, Oracle) ve onu kullanan `sql-analyzer`, konuşmayı dallandırma (`/fork`), LLM ile sınıflandırma yapan router.

## 3. Klasör yapısı

`docs/architecture.md` içindeki klasör yapısına kesin olarak uyulur. Tüm kod tek dosyaya yazılmaz; her sorumluluk kendi modülündedir.

## 4. Mimari kurallar (özet)

1. **Çekirdek izolasyonu.** `src/core/` yalnızca tipleri, arayüzleri, registry'leri ve LLM aracı katmanını içerir. Dosya sistemi, shell, ağ (HTTP), terminal UI ve ajan döngüsü bu klasörde bulunmaz.
2. **Her şey eklentidir.** Çekirdek servisler dışındaki her yetenek `ctx.use` ile takılıp çıkarılabilir. Eklentilerin yaptığı her kayıt `ctx.effect` üzerinden yapılır; böylece eklenti kapatılınca o kayıtlar otomatik silinir (hot-unload).
3. **Üç çekirdek registry:** `tools`, `commands`, `agents`. Bunların yanında `plugins` (eklenti yöneticisi), `config` (yalnızca arayüz) ve `llm` servisleri bulunur.
4. **Kavramlar.** Plugin bir taşıyıcıdır. Tool, modelin çağırdığı bir fonksiyondur. Agent ayrı bir context'te çalışan bir işçidir: `primary` ise mod olarak, `subagent` ise `task` aracı üzerinden kullanılır. Command, kullanıcının yazdığı bir `/komut`tur. Skill, gerektiğinde yüklenen bilgidir. Ayrıntılar `docs/concepts.md`'de.
5. **Üç katmanlı yetki.**
   - Profil (başlangıçta): neyin yüklü olduğu.
   - Mod (çalışırken): neyin aktif olduğu.
   - İzin (her çağrıda): çağrının onaylanıp onaylanmadığı.

   Bir aracın kullanılabilmesi için üç katmandan da geçmesi gerekir.
6. **Context engineering bir pipeline'dır.** Aşamalar: `prompt`, `tool-result`, `prepare`, `overflow`. Stratejiler eklenti olarak takılır. Geçmiş ile LLM'e giden istek görünümü birbirinden ayrıdır. Ayrıntılar `docs/context-engineering.md`'de.
7. **Harness tek bir döngü servisidir.** `runLoop`'u hem ana oturum hem alt-ajanlar kullanır. Hatalar modele araç sonucu olarak döner. Ctrl+C geçmişi geçerli bir durumda bırakır. Ayrıntılar `docs/harness.md`'de.
8. **Ayarlar eklenti başınadır.** `ctx.config.load(name, defaults)` çağrısı `~/.dev-shell-harness/plugins/<name>.json` ve `./.dsh/plugins/<name>.json` dosyalarını okuyup birleştirir. Kimlik ve gizli bilgiler yalnızca global `identity.json`'da durur (D-40); ara çıktılar `ctx.tmp` ile oturum klasörüne yazılır (D-41). Ayrıntılar `docs/config.md`'de.
9. **LLM üç katmandır.** Çekirdek `llm` aracı katmandır, sağlayıcılar ve router eklentidir. Kod somut bir model adı bilmez; ihtiyaç duyduğu yetenekleri (`needs`) bildirir. Model tur başında seçilir ve tur boyunca sabit kalır; yalnızca hata durumunda yedek modele geçilir. Görsel, seçilen model destekliyorsa doğrudan ona gider; desteklemiyorsa görsel köprüsüyle metne çevrilir. Ayrıntılar `docs/llm.md`'de.
10. **Kod gerektirmeyen içerik.** Markdown dosyaları agent, komut ve skill olarak yüklenir: `.dsh/agents/*.md`, `.dsh/commands/*.md`, `.dsh/skills/*/SKILL.md`. Kod eklentileri (`.dsh/ext/*.ts`) binary yeniden derlenmeden çalışma anında yüklenir.

## 5. Global kabul kriterleri

Bunlar her fazın sonunda geçerli olmalı:

- `bun run typecheck` hatasız tamamlanır.
- `bun test` yeşil geçer. Ajan davranışı, sahte (mock) bir OpenAI sunucusuyla uçtan uca test edilir.
- Reddedilen bir `write_file` çağrısından sonra hedef dosyanın içeriği değişmemiştir.
- Bir eklenti kapatıldığında kaydettiği tüm araçlar, komutlar, widget'lar ve pipeline adımları kaybolur.
- Ctrl+C'den sonra gönderilen ilk LLM isteği başarılı olur; yani geçmiş geçerli kalmıştır.

## 6. İş bitince

Derleme ve çalıştırma komutlarını kısaca özetle, `docs/roadmap.md`'yi güncelle.
