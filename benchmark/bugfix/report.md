# dsh düzeltmelerinin yeniden ölçümü

Bu rapor geri alınan deney sürümünün ölçümlerini içerir. Tablolardaki “Yeni dsh” bu sürümdür.

11 Aralık 2026. Aynı yerel Qwen3.5 4B modeli, 16.384 token bağlam, sıcaklık 0 ve kapalı düşünme kullanıldı. Karmaşık görevlerde süre sınırı 94 saniye, ön denemede 100 saniyeydi. Her ölçüm temiz bir çalışma alanında yapıldı. Önceki karşılaştırmadaki dsh bir kez, güncel dsh iki kez çalıştırıldı.

İki yeni koşuda 20 kabul grubundan 6 ve 1 tanesi geçti. Önceki sürüm 8 grubu geçmişti. Güncel sürümle iki koşuda da beş görevden dördü süre sınırına ulaştı.

## Beş karmaşık görev

Hücreler başarılı kabul grubu sayısını gösterir. Süre veya süreç hatasıyla biten koşularda diskte bırakılan kod da sınandı.

| Görev | Önceki dsh | Yeni dsh · 1 | Yeni dsh · 2 |
|---|---:|---:|---:|
| Ayar geçişi | 4/4 | 4/4 | 0/4 · süre |
| Sayfalama | 1/4 | 0/4 · süre | 0/4 · süre |
| Rezervasyon | 2/4 | 0/4 · süre | 0/4 · süre |
| Bağımlılık planı | 1/4 · süre | 1/4 · süre | 0/4 · hata |
| Ödeme defteri | 0/4 | 1/4 · süre | 1/4 · süre |
| Geçen kontrol grubu | 8/20 | 6/20 | 1/20 |
| Tam görev | 1/5 | 1/5 | 0/5 |
| Süre sınırına ulaşan görev | 1/5 | 4/5 | 4/5 |
| Toplam ajan süresi | 209.5 sn | 417.0 sn | 438.9 sn |

[guided-complex-1](results/guided-complex-1/results.json) · [guided-complex-2](results/guided-complex-2/results.json) · [Önceki karşılaştırma](../complex/report.md)

Planlayıcıda tekrar koruması bir koşuda dört özdeş kabuk yanıtından sonra turu 63 saniyede kapattı. Diğer koşuda model farklı adımlar izledi ve 94 saniyelik bütçeyi tüketti. Sayfalama ve stok için her iki koşu da süre sınırına ulaştı. [Tekrarın durdurulduğu koşu](results/guided-complex-2/planner-dsh/turn-1.stderr)

## Ön deneme

| Görev | 1. koşu | 2. koşu |
|---|---:|---:|
| Kargo | 2/3 | 2/3 |
| Salt okunur politika | 3/3 | 3/3 |
| Oturuma devam | 1/2 | 2/2 |

[guided-pilot-1](results/guided-pilot-1/results.json) · [guided-pilot-2](results/guided-pilot-2/results.json)

Kargo görevinde iki koşuda da mevcut testler başarılı oldu. Buna rağmen 2.500 kuruşluk siparişe aynı tutarda indirim uygulanınca beklenen sıfır toplam tutar sağlanamadı. Her iki çözüm de bu siparişe 599 kuruş kargo ekledi. [Kargo kabul çıktısı](results/guided-pilot-2/bug-dsh/acceptance.log)

## Değişiklikleri ayrı çalıştırma

Tekrar korumasının etkisini ayrı görmek için planlayıcı eski build talimatıyla da çalıştırıldı. Önceki karşılaştırmada 25 kabuk çağrısının 19’u aynı komuttu. Aşağıdaki sıklık, terminalde aynı görünen komutun tüm koşu boyunca en yüksek tekrar sayısıdır. Ajanın koruması ise **art arda gelen adımların sonucunu da** karşılaştırır.

| Sürüm ve koşu | Sonuç | Kontrol | Kabuk çağrısı | En sık komut |
|---|---|---:|---:|---:|
| [repeat-complex-1](results/repeat-complex-1/results.json) | timeout | 2/4 · süre | 7 | 3 |
| [repeat-complex-2](results/repeat-complex-2/results.json) | error | 1/4 · hata | 7 | 4 |
| [guided-complex-1](results/guided-complex-1/results.json) | timeout | 1/4 · süre | 5 | 2 |
| [guided-complex-2](results/guided-complex-2/results.json) | error | 0/4 · hata | 6 | 4 |

Kargo görevi için tekrar koruması kapalıyken statik talimatı ve son doğrulama hatırlatmalarını ayrı ayrı sınadık. Son ek deneyde ortak süre bütçesi ilk kargo koşusunu 49,4 saniyede kesti. İkinci ek koşu başlayamadı. Güncel sürümün yukarıdaki iki tam seri ölçümü tamamlandı.

| Doğrulama yaklaşımı | 1. koşu | 2. koşu |
|---|---:|---:|
| Yalnız statik talimat | [2/3](results/verification-pilot-1/results.json) | [2/3](results/verification-pilot-2/results.json) |
| Statik talimat ve adım hatırlatmaları | [1/3 · süre](results/check-only-pilot-1/results.json) | Süre bütçesi doldu |

## Ek girdilerle kontrol

Aynı iki koşunun bıraktığı kod, koşu sonrasında altı yeni örnekle yeniden çalıştırıldı. Bunlar yeni model çağrısı gerektirmeyen bağımsız kontrollerdir. [Kontrol kodu](check_outputs.py) · [Başlangıç ve referans kodlarıyla doğrulama](extra-fixtures.json)

| Koşu | Yeni örneklerle geçenler |
|---|---|
| [guided-complex-1](results/guided-complex-1/extra-checks.json) | 1/5 · migration |
| [guided-complex-2](results/guided-complex-2/extra-checks.json) | 0/5 · Hiçbiri |
| [guided-pilot-1](results/guided-pilot-1/extra-checks.json) | 0/1 · Hiçbiri |
| [guided-pilot-2](results/guided-pilot-2/extra-checks.json) | 0/1 · Hiçbiri |

## Doğrulama

Tip kontrolü, 67 Bun testi ve darwin-arm64 paket smoke testi geçti. Senaryolu testler uyarının modele ulaşmasını, dördüncü özdeş adımda turun kapanmasını ve bir düzenlemeden sonra aynı kontrolün tekrar yapılabilmesini kapsıyor. Rehberlik mesajları istek görünümüne eklenir ve kalıcı araç çıktıları korunur.

Ölçülen son binary için SHA-256 `2fa044993677a20a60cd22e1a587e619bd38f58cc859f0a3c00389cf6f580821`. Küçük model, sabit görevler ve iki tekrar bu sonuçların kapsamını belirler.
