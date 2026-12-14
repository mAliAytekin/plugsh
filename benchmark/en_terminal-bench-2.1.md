# Terminal-Bench 2.1 Evaluation Report (`dsh` · `deepseek-flash`)

This report presents the official **Terminal-Bench 2.1 (`terminal-bench/terminal-bench-2-1`, 89 tasks)** `pass@1` evaluation results for `dev-shell-harness` (`dsh`), along with a comparison against published harness baselines and root-cause analysis.

## 1. Run Summary & Configuration

- **Dataset:** `terminal-bench/terminal-bench-2-1` (89 tasks, `pass@1`)
- **Infrastructure:** Harbor `0.28.0` + Docker Desktop, host-side relay (`benchmark/tbench_agent.py`)
- **Model & Settings:** `deepseek-flash` (`https://api.deepseek.com/v1`), `reasoning_effort=max`, `max_output_tokens=16384`, `maxSteps=120`, `temperature=0`
- **Harness Build:** Static Linux binaries including `D-85`–`D-90` fixes
- **Note:** Fourteen tasks that never started during the main run (`full89`) due to a brief DNS/Wi-Fi drop and the `-p` flag edge case (`11` Docker pull errors, `2` step-1 `502` errors, `1` `--prompt=` fix) were cleanly retried (`retry14`, `13/14` passed) and merged into a complete 89/89 score.

| Metric | Value |
|---|---:|
| **Tasks Passed (`pass@1`)** | **65 / 89 (73.03%)** |
| **Total Model Requests** | 3,312 |
| **Total Input Tokens** | 176,651,508 |
| **KV Cache Hit** | **174,011,904 (98.51%)** |
| **Total Output Tokens** | 3,547,708 |
| **Total Cost** | **$3.0466** ($0.0469 per passing task) |

---

## 2. Harness Comparison Table (`deepseek-flash`, `reasoning_effort=max`)

External harness baselines come from the Apache Maka 9-arm comparison report (`maka/docs/eval/terminal-bench-2.1-deepseek-v4-flash-nine-arm.md`) using the same underlying model (`DeepSeek V4 Flash`, `reasoning_effort=max`) on the same 89-task **Terminal-Bench 2.1** benchmark.

| Rank | Harness | Score (`pass@1`) | Pass Rate | Total Tokens | KV Cache Hit | Total Cost |
|---:|---|---:|---:|---:|---:|---:|
| 1 | **Codex CLI** | 73 / 89 | **82.0%** | ~259.9M | — | ~$2.11 |
| 2 | **Apache Maka** | 69 / 89 | **77.5%** | — | — | — |
| 3 | **Pi** | 66 / 89 | **74.2%** | — | — | ~$1.30 |
| 4 | **`dsh` (this repo)** | **65 / 89** | **73.03%** | **180.2M** | **98.51%** | **$3.05** |
| 4 | **DeepSeek Harness** (`@deepseek-ai/dsh`) | 65 / 89 | **73.0%** | — | — | — |
| 6 | **OpenCode** | 58 / 89 | **65.2%** | ~166.4M | — | ~$1.75 |

---

## 3. Commentary & Takeaways

1. **Competitive industry standing:** On its very first full 89-task Terminal-Bench 2.1 run, `dsh` scored **65/89 (73.03%)**, beating **OpenCode (65.2%) by 7 full tasks (+7.8 percentage points)**, tying **DeepSeek Harness (`@deepseek-ai/dsh`, 65/89 — 73.0%)**, and finishing just **1 task behind Pi (66/89 — 74.2%)**.
2. **KV-cache architecture validated at scale:** Sustaining a **98.51% KV cache hit rate** across 3,312 requests and 176.65M input tokens confirms that `D-85` and `D-89` (view/history separation + appending `<task-state>` to the trailing `tool` message) hold with zero cache-reset regressions across long real-world container trajectories.
3. **Direct payoff from `D-90`:** `polyglot-c-py` (which failed the 2.0 pilot only due to leftover test binaries), `cancel-async-tasks`, and `db-wal-recovery` all passed in the 2.1 full run.
4. **Root causes of the 24 failed tasks:** **5** are universal failures across all 9 published harnesses (`extract-moves-from-video`, `filter-js-from-html`, `gcode-to-text`, `make-doom-for-mips`, `torch-pipeline-parallelism`); **2** were verifier-side DNS/I/O errors (`protein-assembly`, `torch-tensor-parallelism`); **11** were compute/stream timeouts under 4–6 concurrent local Docker containers with `reasoning_effort=max`; only **6** were genuine solution/verifier failures, 4 of which were near-misses.
5. **Highest-leverage next step:** Passing `Pi` (74.2%) and targeting `Maka` (77.5%) primarily hinges on long-running command execution budgets / background monitoring for heavy compute tasks plus inspecting the 6 genuine verifier near-misses.

---

## 4. Summary of the 24 Failed Tasks

| Task | Reason | Reqs | Input Tokens | Output Tokens | Cost | Note |
|---|---|---:|---:|---:|---:|---|
| `adaptive-rejection-sampler` | `AgentTimeoutError` | 54 | 2,466,285 | 107,970 | $0.0792 |  |
| `caffe-cifar-10` | `AgentTimeoutError` | 54 | 1,982,115 | 48,800 | $0.0401 |  |
| `code-from-image` | `NonZeroAgentExitCodeError` | 32 | 719,245 | 31,671 | $0.0252 |  |
| `configure-git-webserver` | `VerifierFailed` | 23 | 342,113 | 21,090 | $0.0150 |  |
| `extract-moves-from-video` | `NonZeroAgentExitCodeError` | 28 | 241,341 | 13,279 | $0.0102 | Universal fail (0/9 harnesses) |
| `filter-js-from-html` | `NonZeroAgentExitCodeError` | 120 | 11,230,627 | 125,257 | $0.1164 | Universal fail (0/9 harnesses) |
| `gcode-to-text` | `AgentTimeoutError` | 48 | 2,040,680 | 57,740 | $0.0459 | Universal fail (0/9 harnesses) |
| `gpt2-codegolf` | `AgentTimeoutError` | 62 | 3,006,141 | 70,447 | $0.0556 |  |
| `install-windows-3.11` | `AgentTimeoutError` | 64 | 2,161,684 | 44,218 | $0.0399 |  |
| `make-doom-for-mips` | `NonZeroAgentExitCodeError` | 120 | 14,031,208 | 95,930 | $0.1150 | Universal fail (0/9 harnesses) |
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
| `torch-pipeline-parallelism` | `AgentTimeoutError` | 34 | 1,779,904 | 70,044 | $0.0602 | Universal fail (0/9 harnesses) |
| `torch-tensor-parallelism` | `VerifierFailed` | 47 | 1,328,938 | 37,352 | $0.0360 |  |
| `train-fasttext` | `AgentTimeoutError` | 24 | 397,363 | 22,007 | $0.0163 |  |
| `winning-avg-corewars` | `VerifierFailed` | 69 | 5,036,024 | 120,396 | $0.0942 |  |

---

## 5. Full 89-Task Detail Table

| # | Task | Status | Reqs | Input Tokens | Cache % | Output Tokens | Cost | Run |
|---:|---|---|---:|---:|---:|---:|---:|---|
| 1 | `adaptive-rejection-sampler` | `AgentTimeoutError` | 54 | 2,466,285 | 98.1% | 107,970 | $0.0792 | `full89` |
| 2 | `bn-fit-modify` | **PASS** | 16 | 263,520 | 95.8% | 25,826 | $0.0179 | `retry14` |
| 3 | `break-filter-js-from-html` | **PASS** | 15 | 178,786 | 96.4% | 12,133 | $0.0088 | `full89` |
| 4 | `build-cython-ext` | **PASS** | 64 | 3,057,165 | 97.7% | 30,391 | $0.0376 | `full89` |
| 5 | `build-pmars` | **PASS** | 19 | 177,515 | 92.2% | 5,045 | $0.0056 | `retry14` |
| 6 | `build-pov-ray` | **PASS** | 53 | 1,733,140 | 97.4% | 20,324 | $0.0239 | `full89` |
| 7 | `caffe-cifar-10` | `AgentTimeoutError` | 54 | 1,982,115 | 98.3% | 48,800 | $0.0401 | `full89` |
| 8 | `cancel-async-tasks` | **PASS** | 10 | 109,966 | 95.9% | 12,247 | $0.0083 | `full89` |
| 9 | `chess-best-move` | **PASS** | 51 | 1,331,940 | 98.0% | 31,861 | $0.0270 | `full89` |
| 10 | `circuit-fibsqrt` | **PASS** | 24 | 987,021 | 97.7% | 47,372 | $0.0347 | `full89` |
| 11 | `cobol-modernization` | **PASS** | 66 | 4,916,011 | 99.1% | 94,582 | $0.0782 | `full89` |
| 12 | `code-from-image` | `NonZeroAgentExitCodeError` | 32 | 719,245 | 96.2% | 31,671 | $0.0252 | `full89` |
| 13 | `compile-compcert` | **PASS** | 44 | 1,039,251 | 97.0% | 19,955 | $0.0197 | `full89` |
| 14 | `configure-git-webserver` | `VerifierFailed` | 23 | 342,113 | 97.4% | 21,090 | $0.0150 | `full89` |
| 15 | `constraints-scheduling` | **PASS** | 7 | 51,946 | 89.4% | 6,001 | $0.0046 | `retry14` |
| 16 | `count-dataset-tokens` | **PASS** | 21 | 301,070 | 93.0% | 8,593 | $0.0092 | `full89` |
| 17 | `crack-7z-hash` | **PASS** | 22 | 223,165 | 95.0% | 7,190 | $0.0066 | `full89` |
| 18 | `custom-memory-heap-crash` | **PASS** | 29 | 710,322 | 97.8% | 28,886 | $0.0217 | `full89` |
| 19 | `db-wal-recovery` | **PASS** | 9 | 49,851 | 90.6% | 4,623 | $0.0036 | `full89` |
| 20 | `distribution-search` | **PASS** | 7 | 161,955 | 97.8% | 26,524 | $0.0169 | `retry14` |
| 21 | `dna-assembly` | **PASS** | 81 | 7,228,310 | 99.2% | 147,179 | $0.1187 | `full89` |
| 22 | `dna-insert` | **PASS** | 110 | 9,899,444 | 99.2% | 108,368 | $0.1069 | `full89` |
| 23 | `extract-elf` | **PASS** | 38 | 930,918 | 96.4% | 18,403 | $0.0188 | `full89` |
| 24 | `extract-moves-from-video` | `NonZeroAgentExitCodeError` | 28 | 241,341 | 95.7% | 13,279 | $0.0102 | `full89` |
| 25 | `feal-differential-cryptanalysis` | **PASS** | 10 | 150,354 | 96.8% | 16,537 | $0.0111 | `full89` |
| 26 | `feal-linear-cryptanalysis` | **PASS** | 10 | 269,823 | 96.8% | 33,974 | $0.0225 | `full89` |
| 27 | `filter-js-from-html` | `NonZeroAgentExitCodeError` | 120 | 11,230,627 | 99.5% | 125,257 | $0.1164 | `full89` |
| 28 | `financial-document-processor` | **PASS** | 37 | 631,680 | 96.6% | 17,935 | $0.0158 | `full89` |
| 29 | `fix-code-vulnerability` | **PASS** | 11 | 91,398 | 87.5% | 2,142 | $0.0032 | `retry14` |
| 30 | `fix-git` | **PASS** | 9 | 49,419 | 87.3% | 2,226 | $0.0024 | `retry14` |
| 31 | `fix-ocaml-gc` | **PASS** | 38 | 1,476,317 | 96.7% | 23,136 | $0.0255 | `full89` |
| 32 | `gcode-to-text` | `AgentTimeoutError` | 48 | 2,040,680 | 98.3% | 57,740 | $0.0459 | `full89` |
| 33 | `git-leak-recovery` | **PASS** | 7 | 29,535 | 83.6% | 3,540 | $0.0029 | `retry14` |
| 34 | `git-multibranch` | **PASS** | 25 | 486,233 | 97.6% | 28,021 | $0.0200 | `full89` |
| 35 | `gpt2-codegolf` | `AgentTimeoutError` | 62 | 3,006,141 | 99.0% | 70,447 | $0.0556 | `full89` |
| 36 | `headless-terminal` | **PASS** | 54 | 1,938,834 | 98.2% | 83,759 | $0.0612 | `retry14` |
| 37 | `hf-model-inference` | **PASS** | 15 | 126,952 | 94.8% | 10,227 | $0.0075 | `full89` |
| 38 | `install-windows-3.11` | `AgentTimeoutError` | 64 | 2,161,684 | 97.8% | 44,218 | $0.0399 | `full89` |
| 39 | `kv-store-grpc` | **PASS** | 17 | 97,497 | 87.8% | 4,804 | $0.0049 | `full89` |
| 40 | `large-scale-text-editing` | **PASS** | 43 | 1,746,143 | 99.1% | 69,003 | $0.0489 | `full89` |
| 41 | `largest-eigenval` | **PASS** | 33 | 1,028,687 | 98.9% | 47,129 | $0.0331 | `full89` |
| 42 | `llm-inference-batching-scheduler` | **PASS** | 38 | 2,766,915 | 98.8% | 85,978 | $0.0648 | `full89` |
| 43 | `log-summary-date-ranges` | **PASS** | 7 | 50,508 | 85.9% | 3,257 | $0.0032 | `full89` |
| 44 | `mailman` | **PASS** | 23 | 529,906 | 94.5% | 15,334 | $0.0151 | `retry14` |
| 45 | `make-doom-for-mips` | `NonZeroAgentExitCodeError` | 120 | 14,031,208 | 99.3% | 95,930 | $0.1150 | `full89` |
| 46 | `make-mips-interpreter` | **PASS** | 116 | 17,382,598 | 98.6% | 146,226 | $0.1748 | `full89` |
| 47 | `mcmc-sampling-stan` | `AgentTimeoutError` | 48 | 1,353,224 | 97.2% | 37,049 | $0.0318 | `full89` |
| 48 | `merge-diff-arc-agi-task` | **PASS** | 21 | 201,647 | 95.1% | 10,100 | $0.0081 | `full89` |
| 49 | `model-extraction-relu-logits` | `VerifierFailed` | 7 | 126,425 | 96.3% | 23,564 | $0.0152 | `full89` |
| 50 | `modernize-scientific-stack` | **PASS** | 7 | 50,240 | 89.9% | 6,475 | $0.0048 | `retry14` |
| 51 | `mteb-leaderboard` | **PASS** | 101 | 6,273,523 | 98.7% | 53,770 | $0.0627 | `full89` |
| 52 | `mteb-retrieve` | **PASS** | 27 | 266,201 | 95.7% | 10,265 | $0.0086 | `full89` |
| 53 | `multi-source-data-merger` | **PASS** | 7 | 47,282 | 90.1% | 7,661 | $0.0054 | `full89` |
| 54 | `nginx-request-logging` | **PASS** | 31 | 445,141 | 96.7% | 18,666 | $0.0147 | `full89` |
| 55 | `openssl-selfsigned-cert` | **PASS** | 10 | 51,546 | 91.1% | 4,330 | $0.0034 | `full89` |
| 56 | `overfull-hbox` | `AgentTimeoutError` | 22 | 235,823 | 94.7% | 8,656 | $0.0077 | `full89` |
| 57 | `password-recovery` | **PASS** | 17 | 264,610 | 92.9% | 9,868 | $0.0095 | `full89` |
| 58 | `path-tracing` | **PASS** | 43 | 2,692,931 | 97.3% | 40,804 | $0.0431 | `full89` |
| 59 | `path-tracing-reverse` | **PASS** | 31 | 1,601,612 | 96.7% | 60,501 | $0.0490 | `full89` |
| 60 | `polyglot-c-py` | **PASS** | 17 | 260,332 | 96.4% | 23,291 | $0.0161 | `full89` |
| 61 | `polyglot-rust-c` | **PASS** | 8 | 118,148 | 96.9% | 17,703 | $0.0115 | `full89` |
| 62 | `portfolio-optimization` | **PASS** | 36 | 1,028,855 | 98.2% | 37,167 | $0.0280 | `retry14` |
| 63 | `protein-assembly` | `VerifierFailed` | 42 | 2,389,616 | 98.1% | 82,269 | $0.0633 | `full89` |
| 64 | `prove-plus-comm` | **PASS** | 7 | 22,474 | 84.9% | 1,667 | $0.0016 | `full89` |
| 65 | `pypi-server` | **PASS** | 14 | 104,527 | 92.9% | 6,600 | $0.0054 | `full89` |
| 66 | `pytorch-model-cli` | `VerifierFailed` | 34 | 865,778 | 98.2% | 31,838 | $0.0240 | `full89` |
| 67 | `pytorch-model-recovery` | **PASS** | 34 | 1,385,154 | 95.6% | 56,344 | $0.0470 | `retry14` |
| 68 | `qemu-alpine-ssh` | `AgentTimeoutError` | 45 | 1,592,278 | 98.4% | 46,111 | $0.0362 | `full89` |
| 69 | `qemu-startup` | `AgentTimeoutError` | 55 | 2,124,408 | 98.6% | 52,613 | $0.0422 | `full89` |
| 70 | `query-optimize` | **PASS** | 41 | 944,839 | 98.6% | 32,768 | $0.0245 | `full89` |
| 71 | `raman-fitting` | **PASS** | 77 | 4,711,373 | 99.1% | 81,033 | $0.0693 | `full89` |
| 72 | `regex-chess` | `VerifierFailed` | 8 | 133,741 | 86.1% | 50,201 | $0.0332 | `full89` |
| 73 | `regex-log` | **PASS** | 18 | 438,398 | 98.3% | 33,841 | $0.0227 | `full89` |
| 74 | `reshard-c4-data` | **PASS** | 26 | 727,873 | 98.0% | 32,160 | $0.0237 | `full89` |
| 75 | `rstan-to-pystan` | `AgentTimeoutError` | 57 | 1,652,895 | 97.9% | 34,286 | $0.0307 | `full89` |
| 76 | `sam-cell-seg` | **PASS** | 107 | 9,251,706 | 99.4% | 119,435 | $0.1071 | `full89` |
| 77 | `sanitize-git-repo` | `VerifierFailed` | 35 | 1,029,475 | 96.7% | 22,656 | $0.0217 | `full89` |
| 78 | `schemelike-metacircular-eval` | **PASS** | 88 | 9,489,910 | 99.5% | 152,332 | $0.1269 | `full89` |
| 79 | `sparql-university` | **PASS** | 16 | 210,054 | 95.0% | 12,727 | $0.0098 | `full89` |
| 80 | `sqlite-db-truncate` | **PASS** | 10 | 150,157 | 94.5% | 20,767 | $0.0141 | `full89` |
| 81 | `sqlite-with-gcov` | **PASS** | 16 | 107,481 | 91.9% | 6,512 | $0.0055 | `full89` |
| 82 | `torch-pipeline-parallelism` | `AgentTimeoutError` | 34 | 1,779,904 | 95.1% | 70,044 | $0.0602 | `full89` |
| 83 | `torch-tensor-parallelism` | `VerifierFailed` | 47 | 1,328,938 | 95.1% | 37,352 | $0.0360 | `full89` |
| 84 | `train-fasttext` | `AgentTimeoutError` | 24 | 397,363 | 96.8% | 22,007 | $0.0163 | `full89` |
| 85 | `tune-mjcf` | **PASS** | 22 | 335,412 | 97.4% | 18,783 | $0.0136 | `retry14` |
| 86 | `video-processing` | **PASS** | 135 | 14,059,930 | 99.0% | 120,326 | $0.1348 | `full89` |
| 87 | `vulnerable-secret` | **PASS** | 10 | 102,854 | 86.6% | 3,766 | $0.0046 | `full89` |
| 88 | `winning-avg-corewars` | `VerifierFailed` | 69 | 5,036,024 | 99.1% | 120,396 | $0.0942 | `retry14` |
| 89 | `write-compressor` | **PASS** | 24 | 835,872 | 98.7% | 43,871 | $0.0304 | `full89` |
