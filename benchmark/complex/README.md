# Beş görevli karşılaştırma

[Sonuç raporu](report.md) · [Görevler, başlangıç dosyaları ve kabul kontrolleri](../complex_cases.py) · [Ham sonuçlar](results/results.json)

Her araç, iki Python modülünden oluşan beş ayrı çalışma alanında çalışır. Her görev tek kullanıcı mesajıyla başlar. Ajan kaynak dosyalarını inceleyebilir, düzenleyebilir ve kendi testlerini ekleyebilir. Kabul kontrolleri işlem bitince dosyalara uygulanır.

| Görev | Ölçülen davranış |
|---|---|
| Ayar biçimi geçişi | İki şema sürümü, eski çağrılar, CLI çıktısı ve geçersiz girdi |
| İmleçle sayfalama | Eşit zaman damgaları, silinen son kayıt, son sayfa ve tüm sayfaları tüketen istemci |
| Stok rezervasyonu | Tekrarlanan ürünler, kısmi hatada stok bütünlüğü, aynı istek kimliği ve diskten yeniden yükleme |
| Bağımlılık planı | Hedeflerin ihtiyaç duyduğu alt grafik, kararlı sıralama, döngüler, eksik düğümler ve CLI hata sözleşmesi |
| Ödeme defteri | Saat dilimi sınırında ay değişimi, satır başına ondalık yuvarlama, alıntılı CSV ve tekrar eden ödeme kimlikleri |

Her görevde dört kontrol grubu vardır. Bir görevin geçmesi için dördünün de geçmesi ve ajanın süre sınırında normal şekilde çıkması gerekir. Başlangıç dosyaları yalnızca eski ayar biçimi kontrolünden geçer. Ayrı bir referans uygulama çalıştırıldığında 20 grubun tümü geçer. [Kontrol doğrulaması](fixture-validation.json)

Koşucu yerel Ollama modelini kısa bir istekle önceden yükler. Her ajana her görevde aynı 94 saniyeyi verir. Uygulamalar sırayla çalışır ve ilk sıradaki araç görevden göreve değişir. Her koşu için stdout, stderr, kabul testi çıktısı ve çalışma alanındaki fark ilgili alt klasörde saklanır. Toplam süreye sınır koyan mutlak bitiş zamanı ve süreç başına süre sınırı ayrı uygulanır.

Yeniden çalıştırmak için [kurulum örneğindeki](../README.md) komuta aşağıdaki seçenekleri ekle ve çıktı için yeni bir dizin kullan.

```sh
--suite complex --turn-seconds 94
```
