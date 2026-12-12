# dsh dokümanları

Bu klasör, projeyi vibecoding ile geliştirirken insan ve kodlama ajanı için ortak referanstır. Ana talimat `../prompt.md`'de; buradaki belgeler o talimatın ayrıntılarını içerir. Ajanların çalışma kuralları `../AGENTS.md`'dedir (`CLAUDE.md` onu içe aktarır).

## Okuma sırası

[dsh görsel rehberi (PDF)](../output/pdf/dsh-gorsel-rehber.pdf), bir sepet hatası üzerinden ajan döngüsünü, eklentileri, araçları, modları ve izinleri anlatır.

| # | Belge | İçerik |
|---|---|---|
| 0 | [../project_definition.md](../project_definition.md) | İngilizce mimari özeti: katmanlar, Cordis desenleri, güvenlik sınırları, genişletme yolları. Kural içermez; kurallar `../AGENTS.md`'de |
| 1 | [architecture.md](architecture.md) | Katmanlar, çekirdek servisler, klasör yapısı, açılış sırası, yaşam döngüsü |
| 2 | [concepts.md](concepts.md) | Plugin, tool, agent, command, skill, mod, profil: farkları ve ne zaman hangisi |
| 3 | [harness.md](harness.md) | Ajan döngüsü, araç pipeline'ı, hata politikası, Ctrl+C, alt-ajanlar, modlar, izinler |
| 4 | [context-engineering.md](context-engineering.md) | Context pipeline'ı, geçmiş ile görünüm ayrımı, kırpma, compaction, token hesabı |
| 4b | [llm.md](llm.md) | Sağlayıcı eklentileri (Ollama, Bifrost, OpenRouter, openai-compat), model kataloğu, yetenek tabanlı router, görsel |
| 4c | [db.md](db.md) | Paylaşılan veritabanı servisi taslağı (Sonra): bağlantılar, Postgres ve Oracle sürücüleri, güvenlik kuralları |
| 4d | [watchers.md](watchers.md) | İzleyiciler: arka planda periyodik iş yapan eklentiler, `watch`/`web`/`notify`/`store` servisleri, `/watch` |
| 5 | [plugin-api.md](plugin-api.md) | Eklenti yazma: servis arayüzleri, event'ler, markdown içerik formatları |
| 6 | [config.md](config.md) | `.dsh` klasör düzeni, ayar birleştirme kuralları, CLI argümanları |
| 7 | [tech-notes.md](tech-notes.md) | Doğrulanmış teknik bilgiler ve tuzaklar |
| 8 | [roadmap.md](roadmap.md) | Fazlar, görevler, kabul kriterleri ve ilerleme |
| 9 | [decisions.md](decisions.md) | Karar kaydı ve açık sorular |

## Belgeleri güncelleme kuralları

- **Karar** değiştiyse `decisions.md`'ye yeni bir kayıt eklenir. Eski kayıt silinmez, "yerine geçti: D-xx" diye işaretlenir.
- **Bir API değiştiyse** `plugin-api.md` aynı commit'te güncellenir.
- **Bir kütüphane davranışı doğrulandıysa** `tech-notes.md`'ye eklenir: ne doğrulandı, nasıl doğrulandı, hangi tarihte.
- **İlerleme** yalnızca `roadmap.md`'de işaretlenir.

## Mevcut durum (2026-12-11)

- Faz 0–6 uygulandı. Faz 7'nin (ajan döngüsü verimliliği) kodu ve testleri tamam; gerçek modelle tekrarlı ölçüm bekliyor. Açık kalan elle doğrulamalar ve sonraki işler `roadmap.md`'de.
- İlerleme yalnızca `roadmap.md`'de takip edilir.
