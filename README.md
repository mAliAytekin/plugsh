# `plugsh` — Plugin-Based CLI Coding Agent (Harness)

**English** · [Türkçe](tr_README.md)

**"Everything is a plugin."**  
A personal, terminal-first CLI coding agent (harness) inspired by the plugin-based Cordis architecture of **DeepSeek Harness**, built from scratch with TypeScript + Bun on **Cordis v4** (`4.0.0-rc.15`) and compilable into a single standalone cross-platform binary (macOS / Linux / Windows).

> [!NOTE]
> `plugsh` uses its own command name (`plugsh`), global directory (`~/.plugsh`, overridable via `PLUGSH_HOME`) and project directory (`.plugsh/`), so it coexists cleanly alongside DeepSeek Harness (`dsh`, `~/.dsh`, `DSH_HOME`) on the same machine.

## Features

- **Isolated Core & Hot-Unload:** `src/core/` contains zero I/O; all plugin registrations are managed via `ctx.effect` and unload cleanly on `/plugins off <name>`.
- **Three-Layer Authority:** `Profile` (startup boundary) → `Mode` (`plan` / `build`, toggle with Shift+Tab) → `Permissions` (fail-closed gate: `deny > tmp > autoApproveTags > allow > --yes > prompt`).
- **Multi-Provider LLM & Capability-Based Router:**
  - Provider plugins: `ollama` (local `/api/chat` NDJSON), `bifrost`, `openrouter`, `openai-compat` (vLLM, LM Studio, etc.).
  - Code never hardcodes concrete model names; it declares `needs` / `prefer` / `require`. Falls back automatically on pre-stream errors; `require: ['local']` keeps sensitive data from leaving local providers.
- **Context Engineering Pipeline:** `prompt` (static/dynamic + KV prompt cache preservation), `tool-result` (`secret-masker` → `truncate` + `ctx.tmp`), `prepare` (`prune`, `state-injector`, `vision`, `task-state`), `overflow` (`compact-summary` + `/compact undo`).
- **Agent Loop Guards:** Turn ledger and turn hooks (`ctx.agent.registerTurnHook`); `loop-guard` annotates proven identical repeats, skips the third call, and breaks consecutive skip loops (`D-88`); `completion-gate` nudges once when source code changed without a passing check (`D-78`); read-only tools execute in parallel (`D-80`); actionable English tool errors guide the next step (`D-75`). Optional: stuck-turn model escalation and automated code review (`explorer`, `reviewer`, `test-investigator` subagents).
- **Durable Session Log:** Append-only `~/.plugsh/sessions/<id>/log.jsonl` with synchronous `tool-start` / `tool-end` writes and crash recovery via `plugsh --resume [id]`.
- **Subagents, Persistent Memory & Vision Bridge:** Parallel `task` subagents, cross-session `memory` notes, and a vision bridge (`look_at_image`) for non-vision models.
- **Extensibility:**
  - Code-free markdown extensions: `.plugsh/agents/*.md`, `.plugsh/commands/*.md`, `.plugsh/skills/*/SKILL.md`
  - Runtime external TypeScript plugins: `.plugsh/ext/*.ts` (loaded even inside the compiled single binary without rebuilding)
  - Stdio **MCP bridge** (`mcp.json`) + tool image support (`D-38`)
  - Corporate identity & secret masking service (`identity.json`, `ctx.secrets`)
  - Background **watchers** (`ctx.watch`, `ctx.web`, `ctx.notify`, `ctx.store`)

## Installation & Running

```sh
npm install
npm run typecheck
npm test

# Start interactive mode in development
npm run dev

# Start with a specific model or read-only profile
npm run dev -- --model=qwen2.5:7b
npm run dev -- --profile=review

# Single-shot (non-interactive) execution
npm run dev -- -p "Summarize the files under src/core"

# Resume a previous session
npm run dev -- --resume
```

Use `PLUGSH_HOME` to test cleanly without touching your real `~/.plugsh` directory:

```sh
PLUGSH_HOME=/tmp/plugsh-test npm run dev
```

## Single-Binary Compilation

```sh
npm run build:darwin-arm64    # macOS Apple Silicon → dist/plugsh-darwin-arm64
npm run build:darwin-x64      # macOS Intel         → dist/plugsh-darwin-x64
npm run build:linux-x64       # Linux x64           → dist/plugsh-linux-x64
npm run build:linux-x64-musl  # Alpine x64          → dist/plugsh-linux-x64-musl
npm run build:linux-arm64     # Linux arm64         → dist/plugsh-linux-arm64
npm run build:windows-x64     # Windows x64         → dist/plugsh-windows-x64.exe
npm run build:all             # Build all six targets
```

The Alpine x64 musl binary requires `libstdc++` on the host. Verify a compiled binary with a file-read and external-plugin smoke test via `npm run smoke:binary -- <binary-path>` (runs in an isolated temporary workspace with a local mock Ollama server).

### First-Run & LLM Setup (Prebuilt Binary)

Prebuilt binaries from **GitHub Releases** require **no Node.js or Bun installation**:

```sh
chmod +x plugsh-darwin-arm64
./plugsh-darwin-arm64
# macOS (if Gatekeeper blocks an unsigned downloaded binary):
# xattr -d com.apple.quarantine ./plugsh-darwin-arm64
```

On first launch, `plugsh` automatically creates default config files under `~/.plugsh/plugins/*.json`:
- **Local Ollama (zero config):** If Ollama is running on `http://127.0.0.1:11434`, `plugsh` discovers models automatically and is ready immediately.
- **Cloud / OpenAI-compatible APIs** (DeepSeek, OpenRouter, vLLM, Bifrost, etc.): Export your API key as an environment variable (e.g., `export OPENROUTER_API_KEY=...` or `DEEPSEEK_API_KEY=...`) and configure the endpoint in `~/.plugsh/plugins/openrouter.json` or `openai-compat.json` (plus `router.json`) — or edit them directly in the browser via `/dashboard`.

## Core Slash Commands

| Command | Description |
|---|---|
| `/help` | List all available slash commands |
| `/mode [plan \| build]` | Show or switch active mode (shortcut: **Shift+Tab**) |
| `/model [id \| auto]` | List model catalog or pin/unpin a model |
| `/tools` | List tools exposed under the active profile & mode |
| `/plugins [on \| off <name>]` | Enable or hot-unload plugins at runtime |
| `/context [pipeline \| dump]` | Show token breakdown, pipeline stages, or dump the last request |
| `/compact [focus \| undo]` | Summarize history or undo the last compaction |
| `/sessions` | List saved sessions for this workspace (`plugsh --resume <id>`) |
| `/memory` · `/remember <note>` | Manage persistent memory notes |
| `/mcp [restart <name>]` | Show MCP server status or restart a server |
| `/watch [pause \| off \| on]` | Manage background watchers |
| `/dashboard [open \| url]` | Open the local web dashboard (`plugins`, `config`, `skills`, `commands`, `agents`, `tools`) |
| `/skills [new \| add \| show \| remove \| reload]` | List, scaffold, import, inspect, remove, or reload skills |
| `/theme [name [--save] \| preview]` | Switch or preview terminal color themes |
| `/whoami` · `/trust [revoke]` | Inspect masked identity fields and project trust status |
| `/clear [screen]` · `/retry` · `/tmp` · `/exit` | Screen, retry, tmp directory, and session exit controls |

## Writing an External Plugin (`.plugsh/ext/*.ts`)

Drop a `.ts` file into `~/.plugsh/ext/` (global) or `./.plugsh/ext/` (project, SHA-256 hash-approved) to add tools, commands, widgets, prompt sections, or watchers without recompiling the binary:

```ts
export default {
  name: 'hello-ext',
  inject: ['tools', 'commands', 'ui'],
  apply(ctx: any) {
    ctx.tools.register({
      name: 'hello_world',
      description: 'Sample greeting tool',
      parameters: { type: 'object', properties: {} },
      tags: ['read'],
      execute: () => 'Hello plugsh!',
    })
    ctx.commands.register({
      name: 'hello',
      description: 'Prints a greeting',
      run: () => ctx.ui.success('Hello!'),
    })
  },
}
```

Ready-made examples:
- [examples/git-info.ts](examples/git-info.ts): Header widget, dynamic prompt section, and `/git` command.
- [examples/grafana-watch.ts](examples/grafana-watch.ts): Periodic Grafana alert/metric watcher, local web dashboard, and `grafana_alerts` / `grafana_metric` tools.
- [examples/my-tasks.ts](examples/my-tasks.ts): JSON-backed task tracker web app (`ctx.web` + SSE), `/tasks` CLI command, and AI tools.

## Directory Layout & Configuration Sources

All global (`~/.plugsh` or `$PLUGSH_HOME`) and project (`.plugsh/`) paths are resolved in one place: [`src/plugins/config-fs.ts`](src/plugins/config-fs.ts) (`ConfigFsService`). All other plugins read paths via `ctx.config.paths`:

- **Global directory precedence:** `options.globalDir` → `process.env.PLUGSH_HOME` → `~/.plugsh`
- **Project directory:** `<workspace>/.plugsh` *(active only after project trust approval; project files override global definitions with the same name)*

| Subdirectory / File | Source Module | When It Is Created |
|---|---|---|
| `plugins/<name>.json` | [`src/plugins/config-fs.ts`](src/plugins/config-fs.ts) (`load`) | Auto-created with defaults whenever a plugin calls `ctx.config.load(name, defaults)` (`harness.json` defaults live in [`src/index.ts`](src/index.ts)) |
| `sessions/` · `tmp/` · `trust.json` | [`src/plugins/config-fs.ts`](src/plugins/config-fs.ts) | On session start and when project trust is recorded |
| `data/<plugin>/*.json` | [`src/plugins/store.ts`](src/plugins/store.ts) | When a plugin persists data via `ctx.store` |
| `history` | [`src/plugins/ui.ts`](src/plugins/ui.ts) | When commands are entered in the interactive REPL (secrets masked) |
| `AGENTS.md` | [`src/plugins/context/instructions.ts`](src/plugins/context/instructions.ts) · [`src/plugins/dashboard.ts`](src/plugins/dashboard.ts) | Global `~/.plugsh/AGENTS.md` + project `AGENTS.md` (`CLAUDE.md`) edited manually or via Dashboard → **AGENTS.md** |
| `skills/` · `commands/` · `agents/` · `ext/` | [`src/plugins/loaders/`](src/plugins/loaders/) | Via `/skills new\|add`, Dashboard, or adding files directly |
| `memory.md` · `identity.json` | [`src/plugins/memory.ts`](src/plugins/memory.ts) · [`src/plugins/identity.ts`](src/plugins/identity.ts) | When `/remember` is used or the global identity file is created |

## Benchmarks & Terminal-Bench 2.1

Official **Terminal-Bench 2.1 (`terminal-bench/terminal-bench-2-1`, 89 tasks, `pass@1`)** comparison using the same model (`deepseek-flash`, `reasoning_effort=max`):

| Harness | Score (`pass@1`) | Pass Rate | KV Cache Hit | Source |
|---|---:|---:|---:|---|
| **Codex CLI** | 73 / 89 | **82.0%** | — | Published 9-arm report (Apache Maka) |
| **Apache Maka** | 69 / 89 | **77.5%** | — | Published 9-arm report |
| **Pi** | 66 / 89 | **74.2%** | — | Published 9-arm report |
| **`plugsh` (this repo)** | **65 / 89** | **73.03%** | **98.51%** | [`benchmark/en_terminal-bench-2.1.md`](benchmark/en_terminal-bench-2.1.md) |
| **DeepSeek Harness** (`@deepseek-ai/dsh`) | 65 / 89 | **73.0%** | — | Published 9-arm report |
| **OpenCode** | 58 / 89 | **65.2%** | — | Published 9-arm report |

- Full 89-task Terminal-Bench 2.1 report: [`benchmark/en_terminal-bench-2.1.md`](benchmark/en_terminal-bench-2.1.md) ([TR](benchmark/terminal-bench-2.1.md))
- All synthetic + multi-model benchmark runs (`pilot`, `complex`, `hard`, `perf`): [`benchmark/en_all_benchmark.md`](benchmark/en_all_benchmark.md) ([TR](benchmark/all_benchmark.md))

## Documentation

- Interactive HTML guide & narrated architecture video: [`en_tutorial/index.html`](en_tutorial/index.html) ([TR](tutorial/index.html))
- Practical usage, concepts table, and step-by-step extension guide: [`guides/en_tutorial.md`](guides/en_tutorial.md) ([TR](guides/tutorial.md))
- Architectural summary for AI agents (Codex, Claude, Cursor, etc.) and developers: [`guides/project_definition.md`](guides/project_definition.md)
- Prompt template for AI-assisted plugin development: [`guides/en_plugin-dev-prompt.md`](guides/en_plugin-dev-prompt.md) ([TR](guides/plugin-dev-prompt.md))
- Full internal design docs, decision log (`D-01`–`D-90`), and roadmap (Turkish): [`docs/README.md`](docs/README.md)

## Development Credits

- **Architecture & Design:** Mehmet Ali Aytekin + Claude Opus 5.5
- **Code & Architecture Review:** Mehmet Ali Aytekin + Kimi 3.1 Pro
- **Development, Debugging, Benchmarking & Documentation:** Gemini 4 Neon
