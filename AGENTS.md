# AGENTS.md: dev-shell-harness (`dsh`)

Bu dosya, bu repoda çalışan kodlama ajanları (Codex, Claude Code ve diğerleri) için ortak talimattır. `CLAUDE.md` bu dosyayı içe aktarır. **Kurallar yalnızca burada tutulur.**

## Proje

`dsh`, kişisel kullanım için eklenti tabanlı bir CLI kodlama ajanıdır (harness). Özellikleri:
- TypeScript ve Bun ile yazılır, Cordis v4 mikro-çekirdeği üzerine kuruludur.
- `bun build --compile` ile tek dosyalık bir binary olarak paketlenir.
- Linux, macOS ve Windows'ta çalışır.
- Felsefesi: **"Everything is a plugin."**

## Önce oku

1. `prompt.md`: ana spec
2. `docs/README.md`: belge indeksi ve okuma sırası
3. `docs/architecture.md` ve `docs/concepts.md`
4. O an üzerinde çalışılan fazla ilgili belgeler: `harness.md`, `context-engineering.md`, `llm.md`, `plugin-api.md`, `config.md`, `tech-notes.md`

`guides/project_definition.md` aynı mimarinin İngilizce özetidir; kural içermez.

Belgeler arasında bir çelişki görürsen `docs/decisions.md` geçerlidir. Çelişkiyi kullanıcıya da bildir.

## Mevcut durum

- Faz 0–6 uygulandı. Faz 7'nin (ajan döngüsü verimliliği, D-75–D-84) kodu ve testleri tamam; gerçek yerel modelle tekrarlı ölçüm bekliyor. Açık kalan elle doğrulamalar (gerçek Bifrost, macOS x64 ve Windows duman testleri, işletim sistemi bildirimleri) ve sonraki işler roadmap'te.
- İlerleme yalnızca `docs/roadmap.md`'de takip edilir.

## Çalışma kuralları

1. **Fazlara göre çalış.** İş `docs/roadmap.md`'deki sırayla yapılır. Bir fazın kabul kriterleri geçmeden sonrakine geçilmez. Biten maddeler roadmap'te `[x]` olarak işaretlenir.
2. **Önce karar, sonra kod.** Belgelerde karşılığı olmayan bir tasarım kararı gerekiyorsa önce `docs/decisions.md`'ye eklenir; emin olunamıyorsa kullanıcıya sorulur. "Açık sorular" bölümündeki varsayılanlar kullanılabilir, ama kullanıldıkları not edilir.
3. **Placeholder yok.** Kodda `// TODO`, sahte uygulama ya da yarım iş bırakılmaz. Kapsam dışı kalanlar roadmap'in "Sonra" bölümüne yazılır.
4. **Belgeleri birlikte güncelle.** API değişirse `plugin-api.md`, davranış değişirse ilgili belge aynı adımda güncellenir.
5. **Doğruladığını kaydet.** Bir kütüphane davranışını denemeyle doğruladıysan `docs/tech-notes.md`'ye ne doğrulandığını, nasıl doğrulandığını ve tarihi yaz. Tahmini bilgiyi "doğrulandı" diye yazma.
6. **Kullanıcının dosyalarına dokunma.** Testler bile kullanıcının gerçek `~/.dsh` klasörünü kullanmaz; geçici dizin ve `DSH_HOME` ile çalışır.

## Mimari kurallar (ihlal edilmez)

- **`src/core/` izole kalır.** Burada yalnızca tipler, arayüzler ve registry'ler bulunur; LLM tarafında da sadece aracı katman. `node:fs`, `node:child_process`, `fetch`/HTTP, terminal I/O ya da ajan döngüsü bu klasöre girmez.
- **Kod somut model adı bilmez.** LLM isteklerinde `needs`/`prefer` bildirilir; modeli router seçer (`docs/llm.md`).
- **Eklentilerin tüm kayıtları otomatik temizlenmeli.** Araç, komut, agent, widget, prompt bölümü ve pipeline adımı kayıtları servis içinde `this.ctx.effect(...)` ile yapılır. Böylece eklenti kapatılınca hepsi kendiliğinden düşer. Eklentinin kendi açtığı kaynaklar (zamanlayıcı, süreç, izleyici) da `ctx.effect` ile açılır.
- **Terminal girdisinin tek sahibi `ui` servisidir.** Hiçbir eklenti `process.stdin` okumaz; girdi için `ctx.ui.readLine`, `choose` ve `confirm` kullanılır.
- **Ayarlar** yalnızca `ctx.config.load(ad, varsayılan)` ile okunur. API anahtarları eklenti ayar dosyalarına yazılmaz; dosyada sadece ortam değişkeninin adı (`apiKeyEnv`) tutulur.
- **Kimlik ve gizli bilgiler** (e-posta, usercode, şifre, token) yalnızca global `identity.json`'da durur ve yalnızca `ctx.identity` ile okunur. Gizli değerler modele, geçmişe, loglara ve tmp dosyalarına girmez (D-40). Gizli bir değer gören her eklenti (API anahtarı okuyan sağlayıcılar dahil) onu `ctx.secrets.register` ile kaydeder (D-52).
- **Periyodik işler** için eklenti kendi zamanlayıcısını açmaz; `ctx.watch.register` kullanır (D-44). Yerel web sayfası açan eklentiler kendi sunucusunu değil `ctx.web`'i kullanır (D-45).
- **Ara çıktılar** `ctx.tmp` ile oturum klasörüne yazılır. Eklentiler projeye ya da işletim sisteminin geçici dizinine dosya bırakmaz (D-41).
- **Çapraz platform:**
  - Yollar her zaman `node:path` ile işlenir.
  - Shell seçimi ve süreç sonlandırma `docs/tech-notes.md`'deki kurallara göre yapılır.
  - İzin desenleri karşılaştırılırken yollar `/` ile normalize edilir.
- **Cordis:** `ctx.plugin` yerine `ctx.use` kullanılır. Cordis'in private alanlarına (`_state` gibi) dokunulmaz; durum takibi için `internal/status` event'i kullanılır.
- **Geçmiş yalnızca `ctx.context`'in metotlarıyla değişir** (`history` salt-okunurdur) ve her değişiklik oturum günlüğüne yazılır (D-47). Araç çağrısının başlangıcı, araç çalışmadan önce günlüğe girer.
- **Hatalar modele döner.** Araç hataları exception olarak döngüyü kırmaz; `isError: true` işaretli bir araç sonucu olarak modele gider. Hata metni bir sonraki adımı söyler (D-75).
- **Harness mesajları işaretlidir.** Harness'in modele yazdığı `user` mesajları `origin: 'harness'` taşır. Geçmişte tur başlangıcı arayan kod `isTurnStart` (`src/core/messages.ts`) kullanır (D-76). Ajan döngüsüne davranış ekleyen eklentiler döngüyü değiştirmez, `ctx.agent.registerTurnHook` kullanır.

## Kod stili

- TypeScript `strict`, ES modülleri. `any` yalnızca cordis tiplerinin yetmediği sınırlarda kullanılır, ve nedeni bir yorumla açıklanır.
- **Dil:** Kod içindeki yorumlar İngilizce ve kısa. Kullanıcıya görünen metinler (UI, hata mesajları, araç sonucunun `display` alanı) Türkçe. Modele giden metinler (system prompt, araç açıklamaları, araç sonucunun `content` alanı, harness mesajları) İngilizce, ama modele "kullanıcının dilinde cevap ver" talimatı verilir (D-75).
- Bağımlılık eklemeden önce düşün: her paket tek dosyalık binary'ye girer. Native modül eklenmez.
- Dosya ve eklenti adları kebab-case, araç adları snake_case.

## Komutlar

Bun sistemde kurulu değil; npm devDependency olarak projede (`node_modules/.bin/bun`).

```sh
DSH_HOME=<geçici-dizin> npm run dev -- [argümanlar]   # geliştirme modunda çalıştır
npm test                                             # testler (bun test)
npm run typecheck                                    # tip kontrolü (tsc --noEmit)
npm run build:darwin-arm64                           # tek hedef; build:all altı hedefi derler
npm run smoke:binary -- dist/dsh-darwin-arm64        # derlenmiş binary için duman testi
```

## Test

- Ajan davranışı gerçek bir LLM ile değil, `test/mock-llm.ts` içindeki senaryolu sahte OpenAI sunucusuyla test edilir.
- Her fazın kabul kriterleri test olarak yazılır. Testle doğrulanamayanlar (Ctrl+C, Windows'ta çalıştırma) roadmap'te "elle doğrulanacak" diye işaretlenir.
- Bir işi "bitti" diye raporlamadan önce tip kontrolü ve testler çalıştırılır. Başarısız olan bir şey varsa çıktısıyla birlikte söylenir.
- `ctx.web` kullanan eklentilerin testlerinde `web.json`'a `{ "port": 0 }` yazılır. Token'sız isteğin `401` aldığı, sayfadaki `<script nonce="…">` bloğunun `new Function(...)` ile ayrıştığı, sayfada satır içi olay işleyicisi bulunmadığı (D-74) ve `/plugins off <ad>` sonrasında yolların düştüğü sınanır.
