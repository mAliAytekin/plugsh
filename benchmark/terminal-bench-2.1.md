# Terminal-Bench 2.1 Sonuç Raporu (`dsh` · `deepseek-flash`)

Bu rapor, `dev-shell-harness` (`dsh`) kodlama ajanının **Terminal-Bench 2.1 (`terminal-bench/terminal-bench-2-1`, 89 görev)** resmi benchmark setindeki `pass@1` sonuçlarını, yayınlanan diğer harness sonuçlarıyla karşılaştırmasını ve değerlendirmesini içerir.

## 1. Koşu Özeti ve Yapılandırma

- **Veri seti:** `terminal-bench/terminal-bench-2-1` (89 görev, `pass@1`)
- **Altyapı:** Harbor `0.28.0` + Docker Desktop, host-side relay (`benchmark/tbench_agent.py`)
- **Model ve ayarlar:** `deepseek-flash` (`https://api.deepseek.com/v1`), `reasoning_effort=max`, `max_output_tokens=16384`, `maxSteps=120`, `temperature=0`
- **Harness sürümü:** `D-85`–`D-90` düzeltmeleri dahil güncel Linux statik binary
- **Not:** Ana 89 görevlik koşuda (`full89`) geçici DNS/Wi-Fi kopması ve `-p` bayrağı yüzünden hiç başlayamayan 14 görev (`11` Docker pull hatası, `2` 1. adım `502`, `1` `--prompt=` düzeltmesi) ayrıca telafi edilerek (`retry14`, `13/14` geçiş) 89/89 temiz sonuç birleştirildi.

| Metrik | Değer |
|---|---:|
| **Geçen Görev (`pass@1`)** | **65 / 89 (%73.03)** |
| **Toplam Model İsteği** | 3,312 |
| **Toplam Girdi Token** | 176,651,508 |
| **Önbellek İsabeti (KV Cache Hit)** | **174,011,904 (%98.51)** |
| **Toplam Çıktı Token** | 3,547,708 |
| **Toplam Maliyet** | **$3.0466** (geçen görev başına $0.0469) |

---

## 2. Harness Karşılaştırma Tablosu (`deepseek-flash`, `reasoning_effort=max`)

Diğer harness sonuçları, Apache Maka projesinin aynı model (`DeepSeek V4 Flash`, `reasoning_effort=max`) ve aynı 89 görevlik **Terminal-Bench 2.1** seti üzerinde yayınladığı 9-harness karşılaştırma raporundan (`maka/docs/eval/terminal-bench-2.1-deepseek-v4-flash-nine-arm.md`) alınmıştır.

| Sıra | Harness | Skor (`pass@1`) | Başarı Oranı | Toplam Token | KV Cache Hit | Toplam Maliyet |
|---:|---|---:|---:|---:|---:|---:|
| 1 | **Codex CLI** | 73 / 89 | **%82,0** | ~259,9M | — | ~$2,11 |
| 2 | **Apache Maka** | 69 / 89 | **%77,5** | — | — | — |
| 3 | **Pi** | 66 / 89 | **%74,2** | — | — | ~$1,30 |
| 4 | **`dsh` (bu repo)** | **65 / 89** | **%73.03** | **180.2M** | **%98.51** | **$3.05** |
| 4 | **DeepSeek Harness** (`@deepseek-ai/dsh`) | 65 / 89 | **%73,0** | — | — | — |
| 6 | **OpenCode** | 58 / 89 | **%65,2** | ~166,4M | — | ~$1,75 |

---

## 3. Değerlendirme ve Yorum

1. **Endüstri standardında güçlü konum:** `dsh`, ilk tam 89 görevlik Terminal-Bench 2.1 koşusunda **65/89 (%73,03)** ile **OpenCode'u (%65,2) 7 görev farkla (+7,8 puan) geçti**, DeepSeek Harness'ı (`@deepseek-ai/dsh`, **65/89 — %73,0**) birebir yakaladı ve **Pi'nin (66/89 — %74,2) yalnızca 1 görev gerisinde** kaldı.
2. **KV önbellek mimarisi tam doğrulandı:** 3.312 istek ve 176,65M girdi token'ı boyunca **%98,51 KV cache hit** korunması, `D-85` ve `D-89` ile yapılan önbellek dostu bağlam tasarımının uzun ve çok adımlı gerçek konteyner görevlerinde sıfır regresyonla çalıştığını kanıtlıyor.
3. **D-90 düzeltmesinin doğrudan karşılığı:** 2.0 pilotunda çalışma dizininde derleme artığı bıraktığı için kalan `polyglot-c-py` ile birlikte `cancel-async-tasks` ve `db-wal-recovery` görevlerinin üçü de 2.1 tam koşusunda geçti.
4. **Kalan 24 görevin yarısı zaman aşımı (`12/24`):** Başarısız 24 görevin **5'i** zaten yayınlanan 9 harness'ın tamamının kaldığı ortak imkânsız görevlerdir (`extract-moves-from-video`, `filter-js-from-html`, `gcode-to-text`, `make-doom-for-mips`, `torch-pipeline-parallelism`). Geriye kalanlarda asıl kayıp kalemi **12 `AgentTimeoutError`** (ağır QEMU, Stan, Caffe, FastText, Windows 3.11 görevleri `reasoning_effort=max` ile yerel Docker'da 4–6 paralel koşarken süre sınırına takıldı). Saf doğrulayıcı hatası (`VerifierFailed`) yalnızca **8 görevle** sınırlı kaldı.
5. **Sonraki yüksek getirili fırsat:** `Pi` (%74,2) ve `Maka` (%77,5) bandını geçmek için en net kaldıraç, uzun süren derleme/eğitim komutlarında zaman aşımı ve adım bütçesi yönetimi (arka plan/izlemeli komut yürütme veya uzun görevlerde `maxSteps` artışı) ile 8 `VerifierFailed` görevinin kök neden incelemesidir.

---

## 4. Başarısız 24 Görevin Özeti

| Görev | Neden | İstek | Girdi Token | Çıktı Token | Maliyet | Not |
|---|---|---:|---:|---:|---:|---|
| `adaptive-rejection-sampler` | `AgentTimeoutError` | 54 | 2,466,285 | 107,970 | $0.0792 |  |
| `caffe-cifar-10` | `AgentTimeoutError` | 54 | 1,982,115 | 48,800 | $0.0401 |  |
| `code-from-image` | `NonZeroAgentExitCodeError` | 32 | 719,245 | 31,671 | $0.0252 |  |
| `configure-git-webserver` | `VerifierFailed` | 23 | 342,113 | 21,090 | $0.0150 |  |
| `extract-moves-from-video` | `NonZeroAgentExitCodeError` | 28 | 241,341 | 13,279 | $0.0102 | 9 harness ortak fail |
| `filter-js-from-html` | `NonZeroAgentExitCodeError` | 120 | 11,230,627 | 125,257 | $0.1164 | 9 harness ortak fail |
| `gcode-to-text` | `AgentTimeoutError` | 48 | 2,040,680 | 57,740 | $0.0459 | 9 harness ortak fail |
| `gpt2-codegolf` | `AgentTimeoutError` | 62 | 3,006,141 | 70,447 | $0.0556 |  |
| `install-windows-3.11` | `AgentTimeoutError` | 64 | 2,161,684 | 44,218 | $0.0399 |  |
| `make-doom-for-mips` | `NonZeroAgentExitCodeError` | 120 | 14,031,208 | 95,930 | $0.1150 | 9 harness ortak fail |
| `mcmc-sampling-stan` | `AgentTimeoutError` | 48 | 1,353,224 | 37,049 | $0.0318 |  |
| `model-extraction-relu-logits` | `VerifierFailed` | 7 | 126,425 | 23,564 | $0.0152 |  |
| `overfull-hbox` | `AgentTimeoutError` | 22 | 235,823 | 8,656 | $0.0077 |  |
| `protein-assembly` | `VerifierFailed` | 42 | 2,389,616 | 82,269 | $0.0633 |  |
| `pytorch-model-cli` | `VerifierFailed` | 34 | 865,778 | 31,838 | $0.0240 |  |
| `qemu-alpine-ssh` | `AgentTimeoutError` | 45 | 1,592,278 | 46,111 | $0.0362 |  |
| `qemu-startup` | `AgentTimeoutError` | 55 | 2,124,408 | 52,613 | $0.0422 |  |
| `regex-chess` | `VerifierFailed` | 8 | 133,741 | 50,201 | $0.0332 |  |
| `rstan-to-pystan` | `AgentTimeoutError` | 57 | 1,652,895 | 34,286 | $0.0307 |  |
| `sanitize-git-repo` | `VerifierFailed` | 35 | 1,029,475 | 22,656 | $0.0217 |  |
| `torch-pipeline-parallelism` | `AgentTimeoutError` | 34 | 1,779,904 | 70,044 | $0.0602 | 9 harness ortak fail |
| `torch-tensor-parallelism` | `VerifierFailed` | 47 | 1,328,938 | 37,352 | $0.0360 |  |
| `train-fasttext` | `AgentTimeoutError` | 24 | 397,363 | 22,007 | $0.0163 |  |
| `winning-avg-corewars` | `VerifierFailed` | 69 | 5,036,024 | 120,396 | $0.0942 |  |

---

## 5. Tüm 89 Görev Detay Tablosu

| # | Görev | Durum | İstek | Girdi Token | Cache % | Çıktı Token | Maliyet | Koşu |
|---:|---|---|---:|---:|---:|---:|---:|---|
| 1 | `adaptive-rejection-sampler` | `AgentTimeoutError` | 54 | 2,466,285 | %98.1 | 107,970 | $0.0792 | `full89` |
| 2 | `bn-fit-modify` | **GEÇTİ** | 16 | 263,520 | %95.8 | 25,826 | $0.0179 | `retry14` |
| 3 | `break-filter-js-from-html` | **GEÇTİ** | 15 | 178,786 | %96.4 | 12,133 | $0.0088 | `full89` |
| 4 | `build-cython-ext` | **GEÇTİ** | 64 | 3,057,165 | %97.7 | 30,391 | $0.0376 | `full89` |
| 5 | `build-pmars` | **GEÇTİ** | 19 | 177,515 | %92.2 | 5,045 | $0.0056 | `retry14` |
| 6 | `build-pov-ray` | **GEÇTİ** | 53 | 1,733,140 | %97.4 | 20,324 | $0.0239 | `full89` |
| 7 | `caffe-cifar-10` | `AgentTimeoutError` | 54 | 1,982,115 | %98.3 | 48,800 | $0.0401 | `full89` |
| 8 | `cancel-async-tasks` | **GEÇTİ** | 10 | 109,966 | %95.9 | 12,247 | $0.0083 | `full89` |
| 9 | `chess-best-move` | **GEÇTİ** | 51 | 1,331,940 | %98.0 | 31,861 | $0.0270 | `full89` |
| 10 | `circuit-fibsqrt` | **GEÇTİ** | 24 | 987,021 | %97.7 | 47,372 | $0.0347 | `full89` |
| 11 | `cobol-modernization` | **GEÇTİ** | 66 | 4,916,011 | %99.1 | 94,582 | $0.0782 | `full89` |
| 12 | `code-from-image` | `NonZeroAgentExitCodeError` | 32 | 719,245 | %96.2 | 31,671 | $0.0252 | `full89` |
| 13 | `compile-compcert` | **GEÇTİ** | 44 | 1,039,251 | %97.0 | 19,955 | $0.0197 | `full89` |
| 14 | `configure-git-webserver` | `VerifierFailed` | 23 | 342,113 | %97.4 | 21,090 | $0.0150 | `full89` |
| 15 | `constraints-scheduling` | **GEÇTİ** | 7 | 51,946 | %89.4 | 6,001 | $0.0046 | `retry14` |
| 16 | `count-dataset-tokens` | **GEÇTİ** | 21 | 301,070 | %93.0 | 8,593 | $0.0092 | `full89` |
| 17 | `crack-7z-hash` | **GEÇTİ** | 22 | 223,165 | %95.0 | 7,190 | $0.0066 | `full89` |
| 18 | `custom-memory-heap-crash` | **GEÇTİ** | 29 | 710,322 | %97.8 | 28,886 | $0.0217 | `full89` |
| 19 | `db-wal-recovery` | **GEÇTİ** | 9 | 49,851 | %90.6 | 4,623 | $0.0036 | `full89` |
| 20 | `distribution-search` | **GEÇTİ** | 7 | 161,955 | %97.8 | 26,524 | $0.0169 | `retry14` |
| 21 | `dna-assembly` | **GEÇTİ** | 81 | 7,228,310 | %99.2 | 147,179 | $0.1187 | `full89` |
| 22 | `dna-insert` | **GEÇTİ** | 110 | 9,899,444 | %99.2 | 108,368 | $0.1069 | `full89` |
| 23 | `extract-elf` | **GEÇTİ** | 38 | 930,918 | %96.4 | 18,403 | $0.0188 | `full89` |
| 24 | `extract-moves-from-video` | `NonZeroAgentExitCodeError` | 28 | 241,341 | %95.7 | 13,279 | $0.0102 | `full89` |
| 25 | `feal-differential-cryptanalysis` | **GEÇTİ** | 10 | 150,354 | %96.8 | 16,537 | $0.0111 | `full89` |
| 26 | `feal-linear-cryptanalysis` | **GEÇTİ** | 10 | 269,823 | %96.8 | 33,974 | $0.0225 | `full89` |
| 27 | `filter-js-from-html` | `NonZeroAgentExitCodeError` | 120 | 11,230,627 | %99.5 | 125,257 | $0.1164 | `full89` |
| 28 | `financial-document-processor` | **GEÇTİ** | 37 | 631,680 | %96.6 | 17,935 | $0.0158 | `full89` |
| 29 | `fix-code-vulnerability` | **GEÇTİ** | 11 | 91,398 | %87.5 | 2,142 | $0.0032 | `retry14` |
| 30 | `fix-git` | **GEÇTİ** | 9 | 49,419 | %87.3 | 2,226 | $0.0024 | `retry14` |
| 31 | `fix-ocaml-gc` | **GEÇTİ** | 38 | 1,476,317 | %96.7 | 23,136 | $0.0255 | `full89` |
| 32 | `gcode-to-text` | `AgentTimeoutError` | 48 | 2,040,680 | %98.3 | 57,740 | $0.0459 | `full89` |
| 33 | `git-leak-recovery` | **GEÇTİ** | 7 | 29,535 | %83.6 | 3,540 | $0.0029 | `retry14` |
| 34 | `git-multibranch` | **GEÇTİ** | 25 | 486,233 | %97.6 | 28,021 | $0.0200 | `full89` |
| 35 | `gpt2-codegolf` | `AgentTimeoutError` | 62 | 3,006,141 | %99.0 | 70,447 | $0.0556 | `full89` |
| 36 | `headless-terminal` | **GEÇTİ** | 54 | 1,938,834 | %98.2 | 83,759 | $0.0612 | `retry14` |
| 37 | `hf-model-inference` | **GEÇTİ** | 15 | 126,952 | %94.8 | 10,227 | $0.0075 | `full89` |
| 38 | `install-windows-3.11` | `AgentTimeoutError` | 64 | 2,161,684 | %97.8 | 44,218 | $0.0399 | `full89` |
| 39 | `kv-store-grpc` | **GEÇTİ** | 17 | 97,497 | %87.8 | 4,804 | $0.0049 | `full89` |
| 40 | `large-scale-text-editing` | **GEÇTİ** | 43 | 1,746,143 | %99.1 | 69,003 | $0.0489 | `full89` |
| 41 | `largest-eigenval` | **GEÇTİ** | 33 | 1,028,687 | %98.9 | 47,129 | $0.0331 | `full89` |
| 42 | `llm-inference-batching-scheduler` | **GEÇTİ** | 38 | 2,766,915 | %98.8 | 85,978 | $0.0648 | `full89` |
| 43 | `log-summary-date-ranges` | **GEÇTİ** | 7 | 50,508 | %85.9 | 3,257 | $0.0032 | `full89` |
| 44 | `mailman` | **GEÇTİ** | 23 | 529,906 | %94.5 | 15,334 | $0.0151 | `retry14` |
| 45 | `make-doom-for-mips` | `NonZeroAgentExitCodeError` | 120 | 14,031,208 | %99.3 | 95,930 | $0.1150 | `full89` |
| 46 | `make-mips-interpreter` | **GEÇTİ** | 116 | 17,382,598 | %98.6 | 146,226 | $0.1748 | `full89` |
| 47 | `mcmc-sampling-stan` | `AgentTimeoutError` | 48 | 1,353,224 | %97.2 | 37,049 | $0.0318 | `full89` |
| 48 | `merge-diff-arc-agi-task` | **GEÇTİ** | 21 | 201,647 | %95.1 | 10,100 | $0.0081 | `full89` |
| 49 | `model-extraction-relu-logits` | `VerifierFailed` | 7 | 126,425 | %96.3 | 23,564 | $0.0152 | `full89` |
| 50 | `modernize-scientific-stack` | **GEÇTİ** | 7 | 50,240 | %89.9 | 6,475 | $0.0048 | `retry14` |
| 51 | `mteb-leaderboard` | **GEÇTİ** | 101 | 6,273,523 | %98.7 | 53,770 | $0.0627 | `full89` |
| 52 | `mteb-retrieve` | **GEÇTİ** | 27 | 266,201 | %95.7 | 10,265 | $0.0086 | `full89` |
| 53 | `multi-source-data-merger` | **GEÇTİ** | 7 | 47,282 | %90.1 | 7,661 | $0.0054 | `full89` |
| 54 | `nginx-request-logging` | **GEÇTİ** | 31 | 445,141 | %96.7 | 18,666 | $0.0147 | `full89` |
| 55 | `openssl-selfsigned-cert` | **GEÇTİ** | 10 | 51,546 | %91.1 | 4,330 | $0.0034 | `full89` |
| 56 | `overfull-hbox` | `AgentTimeoutError` | 22 | 235,823 | %94.7 | 8,656 | $0.0077 | `full89` |
| 57 | `password-recovery` | **GEÇTİ** | 17 | 264,610 | %92.9 | 9,868 | $0.0095 | `full89` |
| 58 | `path-tracing` | **GEÇTİ** | 43 | 2,692,931 | %97.3 | 40,804 | $0.0431 | `full89` |
| 59 | `path-tracing-reverse` | **GEÇTİ** | 31 | 1,601,612 | %96.7 | 60,501 | $0.0490 | `full89` |
| 60 | `polyglot-c-py` | **GEÇTİ** | 17 | 260,332 | %96.4 | 23,291 | $0.0161 | `full89` |
| 61 | `polyglot-rust-c` | **GEÇTİ** | 8 | 118,148 | %96.9 | 17,703 | $0.0115 | `full89` |
| 62 | `portfolio-optimization` | **GEÇTİ** | 36 | 1,028,855 | %98.2 | 37,167 | $0.0280 | `retry14` |
| 63 | `protein-assembly` | `VerifierFailed` | 42 | 2,389,616 | %98.1 | 82,269 | $0.0633 | `full89` |
| 64 | `prove-plus-comm` | **GEÇTİ** | 7 | 22,474 | %84.9 | 1,667 | $0.0016 | `full89` |
| 65 | `pypi-server` | **GEÇTİ** | 14 | 104,527 | %92.9 | 6,600 | $0.0054 | `full89` |
| 66 | `pytorch-model-cli` | `VerifierFailed` | 34 | 865,778 | %98.2 | 31,838 | $0.0240 | `full89` |
| 67 | `pytorch-model-recovery` | **GEÇTİ** | 34 | 1,385,154 | %95.6 | 56,344 | $0.0470 | `retry14` |
| 68 | `qemu-alpine-ssh` | `AgentTimeoutError` | 45 | 1,592,278 | %98.4 | 46,111 | $0.0362 | `full89` |
| 69 | `qemu-startup` | `AgentTimeoutError` | 55 | 2,124,408 | %98.6 | 52,613 | $0.0422 | `full89` |
| 70 | `query-optimize` | **GEÇTİ** | 41 | 944,839 | %98.6 | 32,768 | $0.0245 | `full89` |
| 71 | `raman-fitting` | **GEÇTİ** | 77 | 4,711,373 | %99.1 | 81,033 | $0.0693 | `full89` |
| 72 | `regex-chess` | `VerifierFailed` | 8 | 133,741 | %86.1 | 50,201 | $0.0332 | `full89` |
| 73 | `regex-log` | **GEÇTİ** | 18 | 438,398 | %98.3 | 33,841 | $0.0227 | `full89` |
| 74 | `reshard-c4-data` | **GEÇTİ** | 26 | 727,873 | %98.0 | 32,160 | $0.0237 | `full89` |
| 75 | `rstan-to-pystan` | `AgentTimeoutError` | 57 | 1,652,895 | %97.9 | 34,286 | $0.0307 | `full89` |
| 76 | `sam-cell-seg` | **GEÇTİ** | 107 | 9,251,706 | %99.4 | 119,435 | $0.1071 | `full89` |
| 77 | `sanitize-git-repo` | `VerifierFailed` | 35 | 1,029,475 | %96.7 | 22,656 | $0.0217 | `full89` |
| 78 | `schemelike-metacircular-eval` | **GEÇTİ** | 88 | 9,489,910 | %99.5 | 152,332 | $0.1269 | `full89` |
| 79 | `sparql-university` | **GEÇTİ** | 16 | 210,054 | %95.0 | 12,727 | $0.0098 | `full89` |
| 80 | `sqlite-db-truncate` | **GEÇTİ** | 10 | 150,157 | %94.5 | 20,767 | $0.0141 | `full89` |
| 81 | `sqlite-with-gcov` | **GEÇTİ** | 16 | 107,481 | %91.9 | 6,512 | $0.0055 | `full89` |
| 82 | `torch-pipeline-parallelism` | `AgentTimeoutError` | 34 | 1,779,904 | %95.1 | 70,044 | $0.0602 | `full89` |
| 83 | `torch-tensor-parallelism` | `VerifierFailed` | 47 | 1,328,938 | %95.1 | 37,352 | $0.0360 | `full89` |
| 84 | `train-fasttext` | `AgentTimeoutError` | 24 | 397,363 | %96.8 | 22,007 | $0.0163 | `full89` |
| 85 | `tune-mjcf` | **GEÇTİ** | 22 | 335,412 | %97.4 | 18,783 | $0.0136 | `retry14` |
| 86 | `video-processing` | **GEÇTİ** | 135 | 14,059,930 | %99.0 | 120,326 | $0.1348 | `full89` |
| 87 | `vulnerable-secret` | **GEÇTİ** | 10 | 102,854 | %86.6 | 3,766 | $0.0046 | `full89` |
| 88 | `winning-avg-corewars` | `VerifierFailed` | 69 | 5,036,024 | %99.1 | 120,396 | $0.0942 | `retry14` |
| 89 | `write-compressor` | **GEÇTİ** | 24 | 835,872 | %98.7 | 43,871 | $0.0304 | `full89` |
