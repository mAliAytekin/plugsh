# Beş görevde dsh, Pi ve OpenCode

11 Aralık 2026 · Apple M3 Max · Yerel Ollama Qwen3.5 4B · Her araç ve görev için bir koşu.

## Kabul sonuçları

Hücrelerde geçen kontrol grubu sayısı yer alır. Tam başarı için dört grup ve normal süreç çıkışı gerekir.

| Görev | dsh | Pi | OpenCode |
|---|---:|---:|---:|
| Ayar biçimi geçişi | 4/4 | 1/4 | 4/4 |
| İmleçle sayfalama | 1/4 | 1/4 | 1/4 |
| Stok rezervasyonu | 2/4 | 2/4 | 0/4 |
| Bağımlılık planı | 1/4 (süre doldu) | 1/4 (süre doldu) | 1/4 |
| Ödeme defteri | 0/4 | 0/4 | 2/4 |

## Sonuçları açıklayan örnekler

- **Ayar geçişi** dsh ve OpenCode hem eski biçimi korudu hem yeni biçimi ve CLI hata davranışını uyguladı. Pi, yeni şemadaki sıfır zaman aşımı ve etiketler kontrolünde kaldı.
- **Stok rezervasyonu** dsh ve Pi, yetersiz stokta kısmi değişikliği önledi ve bellekte eşdeğer bir isteğin tekrarını tanıdı. Aynı kimlikle farklı miktar gönderilmesini reddetme ve kayıt diskten okununca tekrarı tanıma kontrollerinde ikisi de kaldı.
- **Bağımlılık planı** dsh 94 saniyede modele 34 istek başlattı. Model 25 kabuk çağrısı istedi. Süre dolduğunda kararlı sıralama kontrolü geçti, döngülü grafiği reddetme kontrolü kaldı. Pi de süre sınırına ulaştı.
- **Ödeme defteri** dsh, kimlikleri farklı iki geçerli ödemeyi mükerrer saydı. Pi'nin CSV ayrıştırıcısı tanımsız bir değişken yüzünden durdu. OpenCode satır başına yuvarlama ve çelişen kimliği reddetme kontrollerini geçti. UTC ay sınırı ile alıntılı CSV ve tekrar kaydı kontrollerinde kaldı.

## Süre ve model kullanımı

| Araç | Tam görev | Geçen kontrol grubu | Süre | Model isteği | Girdi tokenı | Önbellekten girdi | Çıktı tokenı |
|---|---:|---:|---:|---:|---:|---:|---:|
| dsh | 1/5 | 8/20 | 209.5 sn | 84 | 329990 | 307644 | 11806 |
| Pi | 0/5 | 5/20 | 246.0 sn | 61 | 204620 | 181094 | 14108 |
| OpenCode | 1/5 | 8/20 | 122.0 sn | 27 | 230922 | 208350 | 5328 |

Puanlanan seri 9 dk 40 sn sürdü. Süreler araçların başlangıcını ve çağırdıkları işlemleri içerir. Girdi toplamına önbellekten okunan tokenlar dahildir. Kullanım bilgisi dönen model istekleri toplandı. Ortak küçük model ve beş sentetik görev, sonuçların yorumlanabileceği kapsamı belirler.

## Koşu ayrıntıları

| Görev | Araç | Süre | Başarısız kontrol grupları | Kanıt |
|---|---|---:|---|---|
| Ayar biçimi geçişi | dsh | 32.1 sn | Hepsi geçti | [Test](results/migration-dsh/acceptance.log) · [Kod farkı](results/migration-dsh/changes.diff) |
| Ayar biçimi geçişi | Pi | 38.6 sn | yeni şema, CLI, geçersiz girdi | [Test](results/migration-pi/acceptance.log) · [Kod farkı](results/migration-pi/changes.diff) |
| Ayar biçimi geçişi | OpenCode | 29.4 sn | Hepsi geçti | [Test](results/migration-opencode/acceptance.log) · [Kod farkı](results/migration-opencode/changes.diff) |
| İmleçle sayfalama | dsh | 41.6 sn | eşit zaman damgaları, silinen imleç kaydı, istemci | [Test](results/pagination-dsh/acceptance.log) · [Kod farkı](results/pagination-dsh/changes.diff) |
| İmleçle sayfalama | Pi | 15.2 sn | silinen imleç kaydı, sayfa sınırları, istemci | [Test](results/pagination-pi/acceptance.log) · [Kod farkı](results/pagination-pi/changes.diff) |
| İmleçle sayfalama | OpenCode | 23.6 sn | eşit zaman damgaları, silinen imleç kaydı, istemci | [Test](results/pagination-opencode/acceptance.log) · [Kod farkı](results/pagination-opencode/changes.diff) |
| Stok rezervasyonu | dsh | 23.0 sn | çelişen kimlik, kalıcılık | [Test](results/stock-dsh/acceptance.log) · [Kod farkı](results/stock-dsh/changes.diff) |
| Stok rezervasyonu | Pi | 76.5 sn | çelişen kimlik, kalıcılık | [Test](results/stock-pi/acceptance.log) · [Kod farkı](results/stock-pi/changes.diff) |
| Stok rezervasyonu | OpenCode | 20.7 sn | atomik güncelleme, aynı isteği tekrarlama, çelişen kimlik, kalıcılık | [Test](results/stock-opencode/acceptance.log) · [Kod farkı](results/stock-opencode/changes.diff) |
| Bağımlılık planı | dsh | 94.0 sn | hedefin bağımlılıkları, geçersiz girdi, CLI | [Test](results/planner-dsh/acceptance.log) · [Kod farkı](results/planner-dsh/changes.diff) |
| Bağımlılık planı | Pi | 94.0 sn | kararlı sıra, hedefin bağımlılıkları, CLI | [Test](results/planner-pi/acceptance.log) · [Kod farkı](results/planner-pi/changes.diff) |
| Bağımlılık planı | OpenCode | 23.6 sn | kararlı sıra, hedefin bağımlılıkları, geçersiz girdi | [Test](results/planner-opencode/acceptance.log) · [Kod farkı](results/planner-opencode/changes.diff) |
| Ödeme defteri | dsh | 18.8 sn | UTC ayı, yuvarlama, alıntılı CSV ve tekrarlı ödeme, çelişen kimlik | [Test](results/ledger-dsh/acceptance.log) · [Kod farkı](results/ledger-dsh/changes.diff) |
| Ödeme defteri | Pi | 21.7 sn | UTC ayı, yuvarlama, alıntılı CSV ve tekrarlı ödeme, çelişen kimlik | [Test](results/ledger-pi/acceptance.log) · [Kod farkı](results/ledger-pi/changes.diff) |
| Ödeme defteri | OpenCode | 24.6 sn | UTC ayı, alıntılı CSV ve tekrarlı ödeme | [Test](results/ledger-opencode/acceptance.log) · [Kod farkı](results/ledger-opencode/changes.diff) |

[Görevler ve yöntem](README.md) · [Ham ölçümler](results/results.json) · [Kabul kontrollerinin doğrulaması](fixture-validation.json)
