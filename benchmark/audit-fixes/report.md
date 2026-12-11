# İzin ve bağlam düzeltmelerinin ölçümü

11 Aralık 2026 tarihinde yerel Qwen3.5 4B ile aynı beş görevi birer kez çalıştırdık. Görev başına süre sınırı 94 saniyeydi. Önceki karşılaştırmada dsh 8/20 kontrol grubunu ve bir tam görevi geçti. Bu koşuda 7/20 kontrol grubu geçti ve beş görevden hiçbiri normal çıkışla bütün kontrolleri tamamlamadı. [Önceki ölçüm](../complex/report.md) · [Ham sonuçlar](results/results.json)

| Görev | Geçen kontrol | Koşunun sonu |
|---|---:|---|
| Ayar geçişi | 4/4 | Kod bütün kontrolleri geçti. Ajan 40 adım sınırına ulaştı. |
| Sayfalama | 0/4 | Ajan 40 adım sınırına ulaştı. |
| Stok | 0/4 | Süre doldu. |
| Planlayıcı | 1/4 | Süre doldu. |
| Ödeme defteri | 2/4 | Ajan tamamladı. İki kontrol başarısız oldu. |

Koşu, izin ve bağlam düzeltmelerini içeren `1bfb13ca8e7ce603fb5f93c3955825dd047fecb299fe4059f49517db79ac0bd1` SHA-256 değerli derlemeyle yapıldı. Tek tekrar, puan farkını belirli bir değişikliğe bağlamak için yetersizdir.

Kapanış ve oturum saklama düzenlemelerini de içeren son macOS ARM64 derlemesinin SHA-256 değeri `65f2fa3462d01e9dae9b1f7d9204dcafbd8aaad0edd00f82a3f8c7ded2ce228f`. Bu sürümde tip kontrolü, 70 otomatik test (582 doğrulama) ve MCP alt sürecinin kapandığını kontrol eden derlenmiş paket testi geçti.
