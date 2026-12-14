# All Benchmark Suites & Run Summary (`dsh` · `Pi` · `OpenCode`)

## 1. Tested Benchmark Suites & Cases

| Suite | Task (`case`) | Files / Turns | What It Measures | Checks |
|---|---|---:|---|---:|
| **`pilot`** | `bug` | 2 files · 1 turn | Fix zero-total shipping bug without breaking existing tests | 3 |
| **`pilot`** | `read-only` | 1 file · 1 turn | Report status code and write restriction under read-only profile without editing files | 2 |
| **`pilot`** | `resume` | 1 file · 2 turns | Recall turn-1 context in a second process (`--resume` / `--continue`) and finish the file | 3 |
| **`complex`** | `migration` | 2 files · 1 turn | Legacy (`v1`) + new (`v2`) config schema migration, `--json` CLI output, `exit 2` on bad input | 4 |
| **`complex`** | `pagination` | 2 files · 1 turn | `(ts, id)` cursor pagination, recovery after deleted cursor record, full-stream client | 4 |
| **`complex`** | `stock` | 2 files · 1 turn | Atomic stock reservation, idempotency on duplicate request, conflict rejection, JSON persistence | 4 |
| **`complex`** | `planner` | 2 files · 1 turn | Target subgraph, lexicographically stable topological order, cycle/missing-node errors, CLI contract | 4 |
| **`complex`** | `ledger` | 2 files · 1 turn | UTC month boundaries, per-line `HALF_UP` cent rounding, quoted CSV, duplicate payment IDs | 4 |
| **`hard`** | `jobqueue` | 11 files · 1 turn | Multi-file architectural migration: `tenant_id` isolation, exponential backoff, DLQ, legacy JSON compat, CLI | 4 |
| **`hard`** | `miniquery` | 9 files · 1 turn | 3 chained bugs (`AND/OR/NOT` precedence, cache key, `NULL` aggregation) buried under 21 KB noisy test output | 4 |
| **`hard`** | `ratelimit` | 6 files · **3 turns** | 3-turn (`--resume`) evolving feature: fixed window + audit → sliding window + endpoint → 50K-key eviction + `--stats` | 4 |
| **`perf`** | `perf.bench.ts` | No LLM · 11 metrics | Binary cold-start (`76.4 ms`), 4,900-file fingerprint (`16.8 ms`), 3,001-line `--resume` (`40.1 ms`), masking (`488 MB/s`), parallel reads (`3.7x`) | 11 |

---

## 2. Three-Way Head-to-Head Runs (`dsh` vs `Pi 1.9.1` vs `OpenCode 2.4.2`)

| Suite · Repeats | Model (Environment) | Turn Cap | **dsh** (Full · Checks · Time · Input) | **Pi** (Full · Checks · Time · Input) | **OpenCode** (Full · Checks · Time · Input) |
|---|---|---:|---|---|---|
| `pilot` · `r=1` | `qwen3.5:4b` (Local Ollama) | 100 s | **2/3 · 7/8** · 27.3 s · 19K | **2/3 · 7/8** · **17.3 s** · **18K** | 2/3 · 6/8 · 45.1 s · 107K |
| `complex` · `r=1` | `qwen3.5:4b` (Local Ollama, initial) | 94 s | **1/5 · 8/20** · 209.5 s · 330K | 0/5 · 5/20 · 246.0 s · **205K** | **1/5 · 8/20** · **122.0 s** · 231K |
| `complex` · `r=1` | `deepseek-flash` (API, D-87) | 94 s | **5/5 · 20/20** · **104.1 s** · **121K** | 4/5 · 20/20 · 139.4 s · 343K | **5/5 · 20/20** · 166.4 s · 634K |
| `hard` · `r=1` | `deepseek-flash` (API, D-87) | 150 s | **3/3 · 12/12** · **98.3 s** · 310K | **3/3 · 12/12** · 112.0 s · **271K** | **3/3 · 12/12** · 159.4 s · 799K |
| `hard` · **`r=3`** | `deepseek-flash` (API, D-89) | 150 s | **9/9 · 36/36** · **342.9 s** · 980K | **9/9 · 36/36** · 344.2 s · **712K** | **9/9 · 36/36** · 565.2 s · 2,744K |
| `hard` · `r=1` | `thinkingmachines/inkling-2-mini` (NIM, D-87) | 150 s | **3/3 · 12/12** · 371.2 s\* · **1,799K** | 2/3 · 12/12 · **223.8 s** · 2,518K | **3/3 · 12/12** · 225.5 s · 2,223K |
| `hard` · `r=1` | `nemotron-3.5-lightning-30b-a3b` (NIM, D-88) | 150 s | 0/3 · 7/12 · 565.9 s · **1,675K** | **1/3 · 11/12** · **544.2 s** · 1,894K | 0/3 · 5/12 · 579.9 s · 2,630K |
| `hard` · `r=1` | `gemma4:e4b` (Local Ollama, D-89) | 150 s | 0/3 · **3/12** · 610.0 s · 272K | 0/3 · 0/12 · 267.9 s · 107K | 0/3 · 0/12 · 620.8 s · 470K |
| `hard` · `r=1` | `gemma4:26b-mlx` (Local Ollama, D-89) | 350 s | 0/3 · **6/12** · 1,406 s · **536K** | 0/3 · **6/12** · **815.1 s** · 548K | 0/3 · 5/12 · 1,298 s · 831K |

*\*Note: After fixing the 1 ms timing-variance repeat bug caught on `inkling-2-mini` via `D-88`, re-running `miniquery-dsh` dropped from **136.6 s / 934K input → 45.4 s / 309K input** (`4/4 pass`).*

---

## 3. `dsh` Engineering Iteration Runs

| Run | Model | Suite | Result | Time · Reqs · Input | Key Finding / Verified Fix |
|---|---|---|---:|---|---|
| `audit-fixes` | `qwen3.5:4b` | `complex` | 0/5 · 7/20 | 303.3 s · 132 reqs · 519K | Baseline after permission and context audit fixes |
| `phase7` (pre-D-85) | `qwen3.5:4b` | `complex` | 0/5 · 6/20 | 434.6 s · 83 reqs · 366K | Ephemeral `<task-state>` tail message caused 512-token KV cache rewind on Qwen3.5 (82.8% hit) |
| `phase7-d85` | `qwen3.5:4b` | `complex` | 0/5 · 4/20 | 373.8 s · 52 reqs · 217K | KV cache restored (90–94%), exposed `/tmp` `EPERM` churn and `2048` output truncation |
| `phase7-d86` | `qwen3.5:4b` | `complex` | **1/5 · 6/20** | 363.9 s · 87 reqs · 428K | `/tmp` `EPERM` eliminated, `output-truncated` recovery added, `migration` passed 4/4 in 22.5 s |
| `inkling-d88` (`miniquery`) | `inkling-2-mini` | `hard` (1 task) | **1/1 · 4/4** | **45.4 s** · 19 reqs · 309K | `D-88` noise-tolerant `skip` + `loop-break` cut time 3x and input tokens 67% |
| `gemma4-26b-mlx` (`jobqueue`) | `gemma4:26b-mlx` | `hard` (1 task) | **1/1 · 4/4** | **287.3 s** · 21 reqs · 134K | `D-89` achieved `0` cache resets over 21 steps (91.1% hit) and `D-86` recovered from 2 truncations |
| `perf.bench.ts` | Mock / Local | `perf` (11 metrics) | **11/11 PASS** | `-p` cold-start: **76.4 ms** | Cleared leaked timer in `waitForDiscoveryIfNeeded` (`3,086 ms → 76.4 ms`, 40x faster) |

---

## 4. Official Industry Benchmark: Terminal-Bench 2.1 (89 Tasks)

Full 89-task run on `terminal-bench/terminal-bench-2-1` (`pass@1`, `deepseek-flash`, `reasoning_effort=max`, `max_output_tokens=16384`, `maxSteps=120`) using Harbor `0.28.0` + Docker (`benchmark/tbench21/summary.json`). Fourteen tasks that failed to start during the main run due to a brief DNS/Wi-Fi drop and the `-p` flag edge case (`--prompt=`) were cleanly retried (`13/14` passed) and merged into a complete 89/89 score.

| Harness | Terminal-Bench 2.1 (`pass@1`) | Pass Rate | Total Tokens | KV Cache Hit | Total Cost | Source |
|---|---:|---:|---:|---:|---:|---|
| **Codex CLI** | 73 / 89 | **82.0%** | ~259.9M | — | ~$2.11 | Published 9-arm report (Apache Maka) |
| **Apache Maka** | 69 / 89 | **77.5%** | — | — | — | Published 9-arm report |
| **Pi** | 66 / 89 | **74.2%** | — | — | ~$1.30 | Published 9-arm report |
| **`dsh` (this repo)** | **65 / 89** | **73.03%** | **180.2M** | **98.51%** | **$3.05** | Local Docker full run (`full89` + `retry14`) |
| **DeepSeek Harness** (`@deepseek-ai/dsh`) | 65 / 89 | **73.0%** | — | — | — | Published 9-arm report |
| **OpenCode** | 58 / 89 | **65.2%** | ~166.4M | — | ~$1.75 | Published 9-arm report |

- **Breakdown of the 24 failed tasks:** `12` `AgentTimeoutError` (heavy CPU/QEMU/Stan/Caffe/FastText tasks hitting container time limits under `reasoning_effort=max`), `8` `VerifierFailed` (2 of which were verifier DNS/I/O issues), `4` `NonZeroAgentExitCodeError` (`2` hitting the 120-step cap). Five of the 24 are the exact 5 tasks that **all 9 published harnesses failed** (`extract-moves-from-video`, `filter-js-from-html`, `gcode-to-text`, `make-doom-for-mips`, `torch-pipeline-parallelism`).
- **`D-90` impact:** `polyglot-c-py`, `cancel-async-tasks`, and `db-wal-recovery` — all of which failed in the 2.0 pilot — passed in the 2.1 full run.

---

## 5. Bottom Line

Stress-testing `dsh` with small local models (`qwen3.5:4b`, `gemma4:e4b`) and slow/thinking endpoints (`nemotron-3.5`, `inkling-2-mini`, `gemma4:26b-mlx`) surfaced and eliminated six real harness/prompt bottlenecks (`D-85`–`D-90` plus the 3-second `-p` exit timer leak). With those fixes in place, `dsh` paired with a fast, capable coding model (`deepseek-flash`) achieved **100% task & reliability scores (`5/5` and `9/9`, `pass^3 = 1.0`)** on our synthetic hard suites and **65/89 (73.03%) with 98.51% KV cache hit rate** on official **Terminal-Bench 2.1** — matching DeepSeek Harness (`@deepseek-ai/dsh`), beating **OpenCode (65.2%) by 7 tasks**, and finishing just **1 task behind Pi (74.2%)**. The harness layer is no longer the bottleneck; it performs competitively at industry standard.
