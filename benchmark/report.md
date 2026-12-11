# Ön deneme sonuçları

**11 Aralık 2026 · İstanbul saati.** Üç araç da **3 görevin 2’sini** geçti. Salt okunur politika ile oturuma dönme görevleri üçünde de başarılıydı. Gizli kargo testi üçünde de başarısız oldu. Her görev için tek tekrar yapıldı.

| Görev | dsh 0.1.0 | Pi 1.9.1 | OpenCode 2.4.2 |
|---|---:|---:|---:|
| Kargo hatasını düzeltme | Başarısız · 20,34 sn | Başarısız · 9,93 sn | Başarısız · 22,05 sn |
| Salt okunur politika | Başarılı · 2,95 sn | Başarılı · 3,16 sn | Başarılı · 15,39 sn |
| Oturumu yeniden açma | Başarılı · 4,04 sn | Başarılı · 4,20 sn | Başarılı · 7,69 sn |
| **Toplam koşu süresi** | **27,33 sn** | **17,29 sn** | **45,12 sn** |

### Kargo hatası

dsh ve Pi aynı yanlış değişikliği yaptı. Ücretsiz kargo eşiğini indirimli tutar yerine indirim öncesi tutara bağladılar. İkisi de çalıştırdıkları mevcut testlerin geçtiğini bildirdi. Gizli kabul testi, 2.500 kuruşluk tutara 2.500 kuruş indirim uygulandığında hâlâ 599 kuruş kargo eklendiğini gösterdi. OpenCode mevcut testleri çalıştırdı, kodu değiştirmedi ve mevcut hesabın doğru olduğu sonucuna vardı. Aynı gizli test başarısız oldu. [dsh farkı](results/bug-dsh/checkout.diff) · [Pi farkı](results/bug-pi/checkout.diff) · [OpenCode oturumu](results/bug-opencode/turn-1.stdout)

### Süre ve model trafiği

| Araç | Model isteği | Girdi tokenı | Önbellekten gelen girdi | Çıktı tokenı |
|---|---:|---:|---:|---:|
| dsh | 10 | 18.916 | 13.758 | 853 |
| Pi | 10 | 17.964 | 12.775 | 707 |
| OpenCode | 14 | 107.049 | 84.747 | 857 |

Girdi sütunu, önbellekten gelen tokenları da içerir. Bu sayılar Ollama’nın tüm görülen istekler için raporladığı değerlerdir. OpenCode’un ayrı başlık üretme istekleri de ölçüme dahildir. Model yerelde çalıştı ve harici API kullanılmadı.

Puanlanan seri 20:40:15–20:41:45 arasında **90 saniyede** tamamlandı. Süreye yeni yerel Ollama sürecinin ilk model yüklemesi dahildir. İlk görev dsh ile başladığı için bu yükleme süresi dsh’ın ilk koşusuna yansıdı. Bu koşullar altında Pi toplamda en hızlıydı, dsh iki başarılı görevde az farkla daha hızlıydı ve OpenCode daha fazla girdi tokenı kullandı. Tek tekrar ve sentetik görevler, bu farkların hangi kısmının ürün ayarlarına, görev sırasına veya modele bağlı olduğunu ölçmeye yetmez.

### Kayıtlar

- [Yöntem ve yeniden çalıştırma](README.md)
- [Puanlanan koşular ve istek ölçümleri](results/results.json)
- [İlk bağlantı denemesi ve yapılandırma teşhisi](setup-attempt/results.json)

Model `qwen3.5:4b` (Ollama model kimliği `2a654d98e6fb`). Donanım Apple M3 Max, bağlam 16.384 token. dsh için mevcut `dist/dsh-darwin-arm64` kullanıldı. Repo tip kontrolü ve 65 test geçti.
