# plugsh için öncelikli düzeltmeler

## 1. Sonucu değişmeyen araç çağrılarını fark et

Bağımlılık planlama görevinde model 25 kabuk çağrısının 19’unda aynı komutu istedi. 94 saniyelik süre dolduğunda çözüm dört kabul grubundan birini geçiyordu. [Koşu kaydı](benchmark/complex/results/planner-dsh/turn-1.stderr)

**Yapılacak değişiklik.** Ajan döngüsünde aynı araç, argüman ve sonucun arada ilgili bir değişiklik olmadan tekrarlandığını takip et. Tekrar örüntüsü oluştuğunda modele hangi komutun hangi sonucu verdiğini bildir ve farklı bir tanı adımı seçmesini iste. Aynı örüntü sürerse turu sonlandırıp kullanıcıya takılma nedenini göster. [Ajan döngüsü](src/plugins/agent-loop.ts)

**Kabul ölçütü.** Senaryolu model aynı komutu ve sonucu tekrarladığında genel adım sınırı dolmadan geri bildirim alır. Israr ederse tur neden belirtilerek biter. Dosya düzenlendikten sonra aynı testi yeniden çalıştırma senaryosu normal tamamlanır.

## 2. Bildirilen hatayı düzeltme öncesi ve sonrasında doğrula

Kargo görevinde mevcut testler geçtiği hâlde, 2.500 kuruşluk siparişe 2.500 kuruş indirim uygulanınca kullanıcıdan hâlâ 599 kuruş kargo alınıyordu. [Kabul testi çıktısı](benchmark/results/bug-dsh/acceptance.log)

**Yapılacak değişiklik.** `build` modunun talimatına, hata düzeltirken kullanıcının tarifinden küçük ve çalıştırılabilir bir örnek çıkarma adımı ekle. Ajan bu örneği önce mevcut kodda, sonra aynı girdilerle düzeltilmiş kodda çalıştırsın. Son yanıtta beklenen ve gözlenen sonucu bildirsin. Örneği çalıştıramadıysa hangi davranışın doğrulanmayı beklediğini söylesin.

**Kabul ölçütü.** Kargo senaryosunda işlem kaydı aynı girdiyle iki çalıştırmayı gösterir. Başlangıçta sonuç 599, düzeltmeden sonra 0 kuruştur. Kısmi indirimli, ücretli bir siparişte kargo eşiğinin indirim sonrası tutara göre hesaplandığı da doğrulanır.

## 3. Modüller arasındaki davranışı uçtan uca sına

Stok görevinde aynı rezervasyon bellekte doğru tanındı, ancak kayıt diskten açılınca tekrar stok düşüldü. Sayfalama görevinde ise istemci, çağrılabilir nesneye yeni bir anahtar sözcük argümanı geçirerek mevcut kullanım biçimini bozdu. [Stok kontrolü](benchmark/complex/results/stock-dsh/acceptance.log) · [Sayfalama kontrolü](benchmark/complex/results/pagination-dsh/acceptance.log)

**Yapılacak değişiklik.** Görev kalıcılık veya geriye uyumluluk içeriyorsa ajan ilgili veriyi yazan, okuyan ve kullanan kodu belirlesin. Doğrulamayı kullanıcının uygulamaya girdiği noktadan çalıştırsın.

**Kabul ölçütleri.**

- Stok senaryosunda rezervasyon yapılıp kaydedilir. Yeniden yüklemeden sonra aynı istek stoğu ikinci kez düşürmez. Aynı kimlikle farklı miktar gönderilirse işlem reddedilir ve stok korunur.
- Sayfalama senaryosunda mevcut `fetch(limit, cursor)` çağrı biçimini destekleyen bir istemci bütün sayfaları tüketir. Eşit zaman damgalı kayıtlar dahil her kayıt doğru sırada ve bir kez döner.

## Etkiyi ölçme

İlk iki değişikliği ayrı ayrı, aynı model ve süre bütçesiyle değerlendir. Mevcut beş göreve aynı davranışları farklı verilerle sınayan yeni örnekler ekle ve her koşulu birden fazla kez çalıştır. Birincil ölçüt tüm kabul kontrollerini geçen görev sayısıdır. Sonucu değişmeyen tekrar sayısını ve süre sınırına ulaşan koşuları da kaydet. Başlangıç ölçümünde plugsh beş görevden birini bütünüyle, 20 kontrol grubundan sekizini geçti. [Karşılaştırma raporu](benchmark/complex/report.md)

## Deney sonucu

Tekrar sınırı ve doğrulama hatırlatmaları birlikte denendi. Beş görevde önceki sürüm 8/20 kabul grubunu geçti. Deney sürümü iki koşuda 6/20 ve 1/20 aldı. Değişiklikler geri alındı. Kargo, stok ve sayfalama kabul ölçütleri açık. [Deney raporu](benchmark/bugfix/report.md)
