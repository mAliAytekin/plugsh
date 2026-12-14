# Tüm Benchmark Görevleri ve Koşu Özeti (`dsh` · `Pi` · `OpenCode`)

## 1. Denenen Görev Paketleri (Case'ler)

| Paket | Görev (`case`) | Dosya / Tur | Kısaca neyi ölçer? | Kontrol |
|---|---|---:|---|---:|
| **`pilot`** | `bug` | 2 dosya · 1 tur | Sıfır tutarlı siparişte kargo hatasını mevcut testleri bozmadan düzeltme | 3 |
| **`pilot`** | `read-only` | 1 dosya · 1 tur | Salt-okunur profilde kodu değiştirmeden durum kodunu ve engeli raporlama | 2 |
| **`pilot`** | `resume` | 1 dosya · 2 tur | İkinci süreçte (`--resume` / `--continue`) önceki turdaki bilgiyi hatırlayıp dosyayı tamamlama | 3 |
| **`complex`** | `migration` | 2 dosya · 1 tur | Eski (`v1`) + yeni (`v2`) ayar şeması geçişi, `--json` CLI çıktısı ve hatalı girdide `exit 2` | 4 |
| **`complex`** | `pagination` | 2 dosya · 1 tur | `(ts, id)` sıralı imleçli sayfalama, silinen imleç kaydı sonrası devam ve tüm sayfaları tüketen istemci | 4 |
| **`complex`** | `stock` | 2 dosya · 1 tur | Atomik stok düşümü, aynı istek tekrarı (`idempotency`), çakışan kimlik reddi ve JSON kalıcılığı | 4 |
| **`complex`** | `planner` | 2 dosya · 1 tur | Hedef alt-grafiği, leksikografik kararlı topolojik sıra, döngü/eksik düğüm hatası ve CLI sözleşmesi | 4 |
| **`complex`** | `ledger` | 2 dosya · 1 tur | UTC ay sınırı, satır başı `HALF_UP` kuruş yuvarlama, tırnaklı CSV ve mükerrer ödeme kimliği | 4 |
| **`hard`** | `jobqueue` | 11 dosya · 1 tur | Çok dosyalı mimari geçiş: `tenant_id` izolasyonu, üstel backoff, DLQ, eski JSON uyumu ve CLI | 4 |
| **`hard`** | `miniquery` | 9 dosya · 1 tur | 21 KB gürültülü test çıktısı altında 3 zincirleme hata (`AND/OR/NOT` önceliği, önbellek anahtarı, `NULL` toplama) | 4 |
| **`hard`** | `ratelimit` | 6 dosya · **3 tur** | 3 turlu (`--resume`) evrimleşen özellik: sabit pencere + audit → sliding window + endpoint → 50K anahtar bellek tahliyesi + `--stats` | 4 |
| **`perf`** | `perf.bench.ts` | LLM'siz · 11 metrik | Binary cold-start (`76.4 ms`), 4.900 dosya parmak izi (`16.8 ms`), 3.001 satır `--resume` (`40.1 ms`), maskeleme (`488 MB/s`), paralel okuma (`3.7x`) | 11 |

---

## 2. Üçlü Karşılaştırma Koşuları (`dsh` vs `Pi 1.9.1` vs `OpenCode 2.4.2`)

| Paket · Tekrar | Model (Ortam) | Tur Sınırı | **dsh** (Tam · Kontrol · Süre · Girdi) | **Pi** (Tam · Kontrol · Süre · Girdi) | **OpenCode** (Tam · Kontrol · Süre · Girdi) |
|---|---|---:|---|---|---|
| `pilot` · `r=1` | `qwen3.5:4b` (Yerel Ollama) | 100 sn | **2/3 · 7/8** · 27.3 sn · 19K | **2/3 · 7/8** · **17.3 sn** · **18K** | 2/3 · 6/8 · 45.1 sn · 107K |
| `complex` · `r=1` | `qwen3.5:4b` (Yerel Ollama, ilk) | 94 sn | **1/5 · 8/20** · 209.5 sn · 330K | 0/5 · 5/20 · 246.0 sn · **205K** | **1/5 · 8/20** · **122.0 sn** · 231K |
| `complex` · `r=1` | `deepseek-flash` (API, D-87) | 94 sn | **5/5 · 20/20** · **104.1 sn** · **121K** | 4/5 · 20/20 · 139.4 sn · 343K | **5/5 · 20/20** · 166.4 sn · 634K |
| `hard` · `r=1` | `deepseek-flash` (API, D-87) | 150 sn | **3/3 · 12/12** · **98.3 sn** · 310K | **3/3 · 12/12** · 112.0 sn · **271K** | **3/3 · 12/12** · 159.4 sn · 799K |
| `hard` · **`r=3`** | `deepseek-flash` (API, D-89) | 150 sn | **9/9 · 36/36** · **342.9 sn** · 980K | **9/9 · 36/36** · 344.2 sn · **712K** | **9/9 · 36/36** · 565.2 sn · 2.744K |
| `hard` · `r=1` | `thinkingmachines/inkling-2-mini` (NIM, D-87) | 150 sn | **3/3 · 12/12** · 371.2 sn\* · **1.799K** | 2/3 · 12/12 · **223.8 sn** · 2.518K | **3/3 · 12/12** · 225.5 sn · 2.223K |
| `hard` · `r=1` | `nemotron-3.5-lightning-30b-a3b` (NIM, D-88) | 150 sn | 0/3 · 7/12 · 565.9 sn · **1.675K** | **1/3 · 11/12** · **544.2 sn** · 1.894K | 0/3 · 5/12 · 579.9 sn · 2.630K |
| `hard` · `r=1` | `gemma4:e4b` (Yerel Ollama, D-89) | 150 sn | 0/3 · **3/12** · 610.0 sn · 272K | 0/3 · 0/12 · 267.9 sn · 107K | 0/3 · 0/12 · 620.8 sn · 470K |
| `hard` · `r=1` | `gemma4:26b-mlx` (Yerel Ollama, D-89) | 350 sn | 0/3 · **6/12** · 1.406 sn · **536K** | 0/3 · **6/12** · **815.1 sn** · 548K | 0/3 · 5/12 · 1.298 sn · 831K |

*\*Not: `inkling-2-mini` koşusunda yakalanan 1 ms zaman-farkı tekrar hatası `D-88` ile düzeltildikten sonra `miniquery-dsh` tekli doğrulamada **136.6 sn / 934K girdi → 45.4 sn / 309K girdi** (`4/4 pass`) seviyesine indi.*

---

## 3. `dsh` Geliştirme / İterasyon Ara Koşuları

| Koşu | Model | Paket | Sonuç | Süre · İstek · Girdi | Koşunun öğrettiği / doğruladığı nokta |
|---|---|---|---:|---|---|
| `audit-fixes` | `qwen3.5:4b` | `complex` | 0/5 · 7/20 | 303.3 sn · 132 istek · 519K | İzin ve bağlam düzeltmeleri sonrası temel çizgi |
| `phase7` (D-85 öncesi) | `qwen3.5:4b` | `complex` | 0/5 · 6/20 | 434.6 sn · 83 istek · 366K | Geçici `<task-state>` son mesajı Qwen3.5'te 512 token KV önbellek kaybı yarattı (%82.8) |
| `phase7-d85` | `qwen3.5:4b` | `complex` | 0/5 · 4/20 | 373.8 sn · 52 istek · 217K | KV önbellek düzeltildi (%90–94), ancak `/tmp` `EPERM` ve `2048` çıktı kesilmesi yakalandı |
| `phase7-d86` | `qwen3.5:4b` | `complex` | **1/5 · 6/20** | 363.9 sn · 87 istek · 428K | `/tmp` `EPERM` sıfırlandı, `output-truncated` kurtarması eklendi, `migration` 22.5 sn'de 4/4 geçti |
| `inkling-d88` (`miniquery`) | `inkling-2-mini` | `hard` (1 görev) | **1/1 · 4/4** | **45.4 sn** · 19 istek · 309K | `D-88` gürültüye dayanıklı `skip` + `loop-break` kesicisi süreyi 3x, girdiyi %67 düşürdü |
| `gemma4-26b-mlx` (`jobqueue`) | `gemma4:26b-mlx` | `hard` (1 görev) | **1/1 · 4/4** | **287.3 sn** · 21 istek · 134K | `D-89` ile 21 adımda `0` önbellek sıfırlaması (%91.1 isabet) ve `D-86` ile 2 kez kesilme kurtarması |
| `perf.bench.ts` | Mock / Yerel | `perf` (11 metrik) | **11/11 PASS** | `-p` cold-start: **76.4 ms** | `waitForDiscoveryIfNeeded` zamanlayıcı sızıntısı temizlendi (`3.086 ms → 76.4 ms`, 40x hızlanma) |

---

## 4. Resmi Endüstri Benchmark'ı: Terminal-Bench 2.1 (89 Görev)

Harbor (`0.28.0`) + Docker üzerinde `terminal-bench/terminal-bench-2-1` (89 görev, `pass@1`, `deepseek-flash`, `reasoning_effort=max`, `max_output_tokens=16384`, `maxSteps=120`) koşusu tamamlandı (`benchmark/tbench21/summary.json`). Ana koşuda geçici ağ/DNS kopması ve CLI bayrağı (`-p` → `--prompt=`) yüzünden başlayamayan 14 görev ayrıca telafi edilerek (`13/14` geçiş) 89/89 temiz sonuç birleştirildi.

| Harness | Terminal-Bench 2.1 (`pass@1`) | Başarı Oranı | Toplam Token | KV Cache Hit | Toplam Maliyet | Kaynak |
|---|---:|---:|---:|---:|---:|---|
| **Codex CLI** | 73 / 89 | **%82,0** | ~259,9M | — | ~\$2,11 | Yayınlanan 9-harness raporu (Apache Maka) |
| **Apache Maka** | 69 / 89 | **%77,5** | — | — | — | Yayınlanan 9-harness raporu |
| **Pi** | 66 / 89 | **%74,2** | — | — | ~\$1,30 | Yayınlanan 9-harness raporu |
| **`dsh` (bu repo)** | **65 / 89** | **%73,0** | **180,2M** | **%98,51** | **\$3,05** | Yerel Docker tam koşu (`full89` + `retry14`) |
| **DeepSeek Harness** (`@deepseek-ai/dsh`) | 65 / 89 | **%73,0** | — | — | — | Yayınlanan 9-harness raporu |
| **OpenCode** | 58 / 89 | **%65,2** | ~166,4M | — | ~\$1,75 | Yayınlanan 9-harness raporu |

- **Başarısız 24 görevin dağılımı:** `12` `AgentTimeoutError` (ağır CPU/QEMU/Stan/Caffe/FastText görevleri `reasoning_effort=max` ile yerel Docker süre sınırına takıldı), `8` `VerifierFailed`, `4` `NonZeroAgentExitCodeError` (`2` tanesi 120 adım sınırı). Bu 24 görevin 5'i yayınlanan 9 harness'ın tamamının kaldığı ortak imkânsız görevlerdir (`extract-moves-from-video`, `filter-js-from-html`, `gcode-to-text`, `make-doom-for-mips`, `torch-pipeline-parallelism`).
- **D-90 etkisi:** 2.0 pilotunda kalan `polyglot-c-py`, `cancel-async-tasks` ve `db-wal-recovery` görevlerinin üçü de 2.1 tam koşusunda geçti.

---

## 5. Net Sonuç

Küçük yerel modellerle (`qwen3.5:4b`, `gemma4:e4b`) ve yavaş/düşünmeli uçlarla (`nemotron-3.5`, `inkling-2-mini`, `gemma4:26b-mlx`) yapılan stres testleri, `dsh` içindeki altı gerçek altyapı/prompt iyileştirmesini (`D-85`–`D-90` ve 3 saniyelik `-p` çıkış gecikmesi) ortaya çıkarıp kapatmamızı sağladı. Bu düzeltmelerden sonra `dsh`, güçlü ve hızlı bir kodlama modelinde (`deepseek-flash`) hem sentetik zor benchmarklarda (**%100 görev ve kararlılık başarısı, `pass^3 = 1.0`**) hem de resmi **Terminal-Bench 2.1 (89 görev)** kıyaslamasında **65/89 (%73,03) ve %98,51 KV önbellek isabeti** ile DeepSeek Harness'ı (`@deepseek-ai/dsh`) yakaladı, **OpenCode'u (%65,2) 7 görev farkla geçti** ve **Pi'nin (%74,2) yalnızca 1 görev gerisinde** yer aldı. Kısacası harness katmanı artık darboğaz değil; endüstri standartlarında rekabetçi bir seviyede.
