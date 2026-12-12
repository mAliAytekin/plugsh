# Faz 7 sonrası beş görevli dsh ölçümü

11 Aralık 2026. Güncel çalışma ağacından derlenen macOS ARM64 dsh, aynı beş görevi temiz çalışma alanlarında birer kez çalıştırdı. Yerel Qwen3.5 4B modeli, 16.384 token bağlam, 2.048 çıktı tokenı, sıcaklık 0, kapalı düşünme ve 94 saniyelik görev bütçesi kullanıldı. Önceki iki ölçümle model manifesti aynı. Pi ve OpenCode puanları önceki karşılaştırmada yer alıyor. [Görev tanımları](../complex/README.md) · [Ham ölçümler](results/results.json)

## Önceki dsh koşularıyla karşılaştırma

| Ölçüt | İlk karşılaştırma | İzin ve bağlam düzeltmeleri | Faz 7 |
|---|---:|---:|---:|
| Geçen kabul grubu | 8/20 | 7/20 | 6/20 |
| Tam görev | 1/5 | 0/5 | 0/5 |
| Süresi dolan görev | 1 | 2 | 4 |
| Toplam ajan süresi | 209.5 sn | 303.3 sn | 434.6 sn |
| Model isteği | 84 | 132 | 83 |
| Girdi tokenı | 329.990 | 518.711 | 366.376 |
| Çıktı tokenı | 11.806 | 14.507 | 19.210 |

Girdi tokenları önbellekten okunan tokenları da içerir. Token toplamları sağlayıcının kullanım bildirdiği istekleri kapsar. Tam görev için dört kontrolün geçmesi ve dsh’ın süre içinde normal çıkması gerekir. [İlk karşılaştırma](../complex/report.md) · [İzin ve bağlam düzeltmeleri](../audit-fixes/report.md)

Önceki koşuya göre model isteği sayısı 132’den 83’e indi. Toplam ajan süresi 303,3 saniyeden 434,6 saniyeye çıktı ve süre sınırına ulaşan görev sayısı ikiden dörde yükseldi. Kabul grubunda bir puanlık düşüş gözlendi. Tek koşu, farkı belirli bir eklentiye bağlamak veya farklı modeller için genellemek için yetersizdir.

## Görev bazında sonuç

| Görev | İlk | Önceki | Faz 7 | Süre | Model isteği | Sonuç |
|---|---:|---:|---:|---:|---:|---|
| Ayar biçimi geçişi | 4/4 | 4/4 | 2/4 | 58.5 sn | 25 | normal çıkış, eksik kontrol · [Kabul](results/migration-dsh-r1/acceptance.log) · [Kod farkı](results/migration-dsh-r1/changes.diff) |
| İmleçle sayfalama | 1/4 | 0/4 | 1/4 | 94.0 sn | 19 | süre doldu · [Kabul](results/pagination-dsh-r1/acceptance.log) · [Kod farkı](results/pagination-dsh-r1/changes.diff) |
| Stok rezervasyonu | 2/4 | 0/4 | 3/4 | 94.0 sn | 9 | süre doldu · [Kabul](results/stock-dsh-r1/acceptance.log) · [Kod farkı](results/stock-dsh-r1/changes.diff) |
| Bağımlılık planı | 1/4 | 1/4 | 0/4 | 94.0 sn | 15 | süre doldu · [Kabul](results/planner-dsh-r1/acceptance.log) · [Kod farkı](results/planner-dsh-r1/changes.diff) |
| Ödeme defteri | 0/4 | 2/4 | 0/4 | 94.0 sn | 15 | süre doldu · [Kabul](results/ledger-dsh-r1/acceptance.log) · [Kod farkı](results/ledger-dsh-r1/changes.diff) |

## Gözlemler

- Sayfalama görevinde yinelenen yanlış dosya yolu önceki koşuda 37 kez, bu koşuda bir kez okundu. Araç hatası çalışma alanı kökünü ve doğru yolu önerdi. Ajan doğru dosyaya geçip eşit zaman damgası kontrolünü geçti. İstemciyi üç argümanlı çağrıya çevirdiği için mevcut istemci sözleşmesi hâlâ bozuk ve görev süre sınırına ulaştı. [Önceki araç kaydı](../audit-fixes/results/pagination-dsh/turn-1.stderr) · [Yeni araç kaydı](results/pagination-dsh-r1/turn-1.stderr)
- Stok rezervasyonunda atomiklik, aynı isteğin tekrarı ve çelişen kimlik kontrolleri geçti. Diskten yükleme sonrasında eski istek kimliği korunmadı. [Kabul kaydı](results/stock-dsh-r1/acceptance.log)
- Ayar geçişinde eski biçim ve geçersiz girdi kontrolleri geçti. Yeni şemanın varsayılanları ve CLI JSON çıktısı başarısız oldu. [Kabul kaydı](results/migration-dsh-r1/acceptance.log)
- Planlayıcı, önceki izin ve bağlam koşusundaki 34 isteğe karşı 15 model isteği yaptı. Her iki koşu da süre sınırına ulaştı. Faz 7 koşusunda son dosyadaki girinti hatası dört kabul grubunu da engelledi. [Kabul kaydı](results/planner-dsh-r1/acceptance.log)
- Ödeme defterinde tekrar koruması bir araç çağrısını atladı. Son kod bütün kabul gruplarında tutarı ondalık sayıya dönüştürürken hata verdi. [Oturum günlüğü](results/ledger-dsh-r1/dsh-log-1.jsonl) · [Kabul kaydı](results/ledger-dsh-r1/acceptance.log)

## Derleme ve doğrulama

Derleme SHA-256 değeri `9c872686ce93b164450ac345936e997efdf5beaa7864c6a806e8cf4525fabf9d`. Görev tanımları SHA-256 değeri `8ad8b107cb65ab0e423072c1b002a4575088cedf52be01427e64c8d17de67a7d`. TypeScript tip kontrolü, 90 otomatik test (738 doğrulama) ve macOS ARM64 paket testi geçti.
