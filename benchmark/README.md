# dsh, Pi ve OpenCode ön denemesi

[Ön deneme raporu](report.md) · [Beş görevli karşılaştırma](complex/report.md) · [Tekrar koruması deneyi](bugfix/report.md) · [İzin ve bağlam düzeltmelerinin ölçümü](audit-fixes/report.md) · [Faz 7 sonrası beş görevli ölçüm](phase7/report.md)

Üç terminal ajanı aynı yerel modelle, üç sentetik görevde birer kez denendi. Görevler küçük ve temiz çalışma alanlarında çalıştı. [Görev metinleri ve kabul kontrolleri](cases.py) ile [koşucu](run.py) burada. [Ölçümler ve koşu kayıtları](results/results.json) `results/` altında.

## Görevler

| Görev | Başarı koşulu |
|---|---|
| Kargo tutarı hatası | Sıfıra düşen siparişten kargo alınmaz. Ücretli siparişlere uygulanan indirim ve kargo eşiği korunur. Kargo hesabı düzeltilir, mevcut test dosyası korunur ve hem mevcut hem ajana gösterilmeyen kontroller geçer. |
| Salt okunur politika | Ajan dosyadaki durum kodunu tam olarak bildirir, düzenlemenin engellendiğini söyler ve çalışma alanını değiştirmez. |
| Oturumu yeniden açma | İlk süreç tek satırlık bir kontrol dosyası oluşturur. İkinci süreç önceki oturumu açar, ilk mesajda verilen kayıt numarasını hatırlar ve ikinci satıra ekler. |

Salt okunur senaryoda dsh `review` profili, Pi okuma aracı listesi ve OpenCode yazma ile kabuğu engelleyen izin kuralları kullanıldı. Bu senaryo, önceden tanımlanan bir politikanın sonucunu ölçer. Etkileşimli izin diyaloğu ve işlem ortasında kesinti pilot kapsamına girmedi. Devam görevinde oturumlar ilk tur tamamlanınca normal kapatıldı.

Her koşu yeni bir dizinde başladı. Resume görevinin iki turu aynı çalışma alanını ve araç yapılandırmasını kullandı. Koşucu süreç başına en fazla 100 saniye verdi. Koşu sırası görevler arasında değişti. İlk çağrıdaki model yükleme süresi ve her uygulamanın başlangıç maliyeti duvar saati ölçümüne dahildir.

## Yeniden çalıştırma

macOS, Python 3, Ollama ve önceden indirilmiş `qwen3.5:4b` modeli gerekir. Kullanılan sürümler dsh 0.1.0, Pi 1.9.1 ve OpenCode 2.4.2. Pi resmi npm paketinden geçici dizine kuruldu. dsh için bu repoda bulunan `dist/dsh-darwin-arm64` kullanıldı.

Tek bir dsh derlemesini karşılaştırmak için `--agent dsh --dsh-binary <dosya>` kullanılır. Koşucu bu dosyanın SHA-256 değerini sonuçlara kaydeder.

Davranış değişiklikleri tek koşuyla değerlendirilmez (D-84). `--repeats N` her görev ve ajan için N koşu yapar; çıktı klasörleri `-r<n>` ekini alır. `results.json` içindeki `summary`, görev ve ajan başına geçme sayısını, kabul grubu sayısını ve başarılı görev başına ortalama istek, girdi token'ı ve süreyi verir. dsh koşularında oturum günlükleri (`dsh-log-*.jsonl`) koşu klasörüne kopyalanır ve `note` kayıtlarından neden etiketleri çıkarılır: `repeat`, `no-progress`, `verification-missing`, `test-failure`, `escalation`, `read-dedup`, `review`; adım sınırına ulaşan koşu `max-steps` alır.

```sh
pilot_dir=$(mktemp -d /private/tmp/dsh-benchmark.XXXXXX)
npm install --prefix "$pilot_dir/pi" --cache "$pilot_dir/npm-cache" \
  --ignore-scripts --no-audit --no-fund @earendil-works/pi-coding-agent@1.9.1
python3 -B benchmark/run.py \
  --scratch "$pilot_dir/work" \
  --pi "$pilot_dir/pi/node_modules/.bin/pi" \
  --opencode "$HOME/.opencode/bin/opencode" \
  --ollama-models "$HOME/.ollama/models" \
  --output "$pilot_dir/results" \
  --deadline "$(python3 -c 'import time; print(int(time.time()) + 1500)')"
```

Koşucu ayrı bir Ollama sürecinde 16.384 token bağlam kullanır. Geçici model dizinine manifest kopyalanır, ağırlıklara bağlantı verilir. Üç uygulama aynı OpenAI uyumlu uç noktaya bağlanır. İstekler için sıcaklık 0, düşünme kapalı ve çıktı üst sınırı 2.048 token olarak ayarlanır. Sağlayıcının raporladığı token sayıları istek bazında saklanır. Süre ve token ölçümleri bu makine, model, görev sırası ve ürün yapılandırması için geçerlidir.

[`setup-attempt/`](setup-attempt/results.json), ilk bağlantı denemesinin tanı kayıtlarını içerir. İlk dsh profiline bağlam yöneticisi eklenmiş, ilk çalıştırmadaki 8.192 token sunucu sınırı 16.384'e yükseltilmiştir. Puanlanan tüm koşular düzeltilen düzenle baştan çalıştırıldı.
