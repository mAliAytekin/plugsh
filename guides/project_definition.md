# `dev-shell-harness` (`dsh`) — Project Architecture & Engineering Definition

> **Purpose of this document:** An English architecture overview for AI coding agents (Codex, Claude Code, Antigravity, Cursor, etc.) and human engineers: architecture, invariants, code layout, verified Cordis v4 patterns, security boundaries, and development workflow.
>
> **Binding rules live only in [`AGENTS.md`](AGENTS.md)**; read it first. This file summarizes and does not add rules. When documents disagree, [`docs/decisions.md`](docs/decisions.md) wins.

---

## 1. What Is `dsh`?

**`dev-shell-harness` (`dsh`)** is a personal & workplace **plugin-based CLI coding agent (harness)** built on:
- **Runtime & Language:** TypeScript (`strict`, ESM `"type": "module"`), **Bun** (npm devDependency `bun@^1.4.5`; the lockfile resolves 1.4.5)
- **Micro-Kernel:** **Cordis v4** (`cordis@4.0.0-rc.15`, pinned exact — no `^`)
- **Packaging:** Cross-platform single-file binary via `bun build --compile` (`darwin-arm64`, `darwin-x64`, `linux-x64`, `linux-x64-musl` for Alpine/OpenShift AI, `linux-arm64`, `windows-x64`)
- **Runtime Extensibility:** Even inside a compiled single-file binary, external `.ts` plugins (`~/.dev-shell-harness/ext/*.ts`, `.dsh/ext/*.ts`), Markdown skills/commands/agents, and stdio MCP servers load dynamically at runtime without recompilation.

### Core Philosophy: **"Everything is a plugin."**
- The core (`src/core/`) is strictly isolated and contains **zero I/O**.
- Every concrete capability — config filesystem, session logging, terminal UI, themes, Tab autocomplete, LLM providers, model router, context pipeline steps, tools, permissions, agent loop, REPL, memory, vision, MCP bridge, watchers, local web server, and web dashboard — is a Cordis plugin/service that cleanly hot-unloads via `ctx.effect`.

---

## 2. High-Level Architecture

```text
                        ┌──────────────────────────────────────────────┐
                        │              src/index.ts                    │
                        │  CLI arg parser · bootstrap · plugin catalog │
                        └──────────────────────┬───────────────────────┘
                                               │
            ┌──────────────────────────────────┴──────────────────────────────────┐
            ▼                                                                     ▼
┌───────────────────────┐                                            ┌──────────────────────────┐
│   src/core/ (PURE)    │                                            │     src/plugins/         │
│  ZERO fs/http/stdin   │                                            │  All concrete I/O & UI   │
├───────────────────────┤                                            ├──────────────────────────┤
│ types.ts              │                                            │ config-fs.ts             │
│ config.ts (interface) │◄── implemented by ─────────────────────────┤  (ConfigFs, SessionFs,   │
│ session.ts (interface)│                                            │   TmpFs + trust.json)    │
│ tmp.ts (interface)    │                                            │ ui.ts, ui-themes.ts,     │
│ secrets.ts            │                                            │  ui-completer.ts         │
│ registry.ts (tools)   │                                            │ llm/* (ollama, bifrost,  │
│ commands.ts           │                                            │  openrouter, compat,     │
│ agents.ts             │                                            │  router, vision)         │
│ plugins.ts            │                                            │ context/* (env-info,     │
│ llm.ts                │                                            │  instructions, masker,   │
└───────────────────────┘                                            │  truncate, prune, state, │
                                                                     │  compact-summary)        │
                                                                     │ context-manager.ts       │
                                                                     │ permissions.ts (req.)    │
                                                                     │ tools-base.ts            │
                                                                     │ agent-loop.ts (req.)     │
                                                                     │ repl.ts (req.)           │
                                                                     │ memory.ts, identity.ts   │
                                                                     │ loaders/* (skills, ext,  │
                                                                     │  md-agents, md-commands, │
                                                                     │  mcp)                    │
                                                                     │ store.ts, notify.ts,     │
                                                                     │  web.ts, watch.ts,       │
                                                                     │  dashboard.ts            │
                                                                     └──────────────────────────┘
```

### Repository Layout
```text
dev-shell-harness/
├── src/
│   ├── index.ts                 # CLI entry, parseArgs(), bootstrap(), builtin catalog & profiles
│   ├── core/                    # STRICTLY ISOLATED: interfaces & registries only (0 fs/net/stdin)
│   ├── plugins/                 # All built-in plugins & services
│   │   ├── llm/                 # Providers + lib/openai-wire.ts (stateless helper, not a plugin)
│   │   ├── context/             # Prompt sections & pipeline steps
│   │   └── loaders/             # skills.ts, md-agents.ts, md-commands.ts, ext.ts, mcp.ts
│   └── types/                   # Local .d.ts shims (marked-terminal)
├── examples/                    # Standalone runtime external plugins (zero cordis/src imports)
│   ├── git-info.ts              # Header widget + dynamic prompt section + /git
│   ├── grafana-watch.ts         # Watcher + notify + identity + web dashboard + tools
│   └── my-tasks.ts              # Local Web App + SSE + JSON store + /tasks CLI + AI tools
├── test/                        # bun:test suites, mock providers and a compiled-binary smoke test
├── docs/                        # Full design specs, decision log, plugin-api, tech-notes
├── AGENTS.md                    # Mandatory rules for agents working on this repo
├── README.md                    # Overview, commands, build targets, directory map
├── tutorial.md                  # End-user guide & copy-paste extension recipes
├── plugin-dev-prompt.md         # Vibecoding prompt template for writing new plugins
└── project_definition.md        # This file
```

---

## 3. Core Isolation & Verified Cordis v4 Patterns

Every engineer/agent modifying this codebase **must** respect these verified rules (recorded in `docs/tech-notes.md`):

1. **`src/core/` isolation invariant:** Never import `node:fs`, `node:child_process`, `node:http`, `fetch`, or `process.stdin` inside `src/core/`. Concrete I/O lives in `src/plugins/`.
2. **Use `ctx.use(...)`, never `ctx.plugin(...)`** (deprecated in Cordis v4).
3. **`this.ctx` vs `this.ownCtx` inside Cordis `Service` classes (CRITICAL):**
   - Inside a `Service` method, `this.ctx` is dynamically bound to the **calling plugin's** context. Use `this.ctx.fiber.name` to identify the caller and `this.ctx.effect(...)` so resources auto-dispose when the caller disables!
   - Accessing the service's **own** injected dependencies via `this.ctx.<dep>` throws `cannot get property "<dep>" without inject` if the caller didn't also inject `<dep>`. Always save `private readonly ownCtx = ctx` in the service constructor and use `this.ownCtx.<dep>` for the service's own dependencies!
4. **Ambient `const enum FiberState`:** Under `verbatimModuleSyntax`, importing Cordis's `FiberState` causes TS2748. Use numeric constants (`ACTIVE = 2, FAILED = 3, DISPOSED = 4`) as in `src/core/plugins.ts`.
5. **Service proxy identity:** `ctx.context` returns a caller-bound proxy on read, so `opts.store === ctx.context` is unreliable; `RunOptions` uses an explicit `isMainSession?: boolean` flag.
6. **Hot-unload guarantee:** Every registration (`tools`, `commands`, `agents`, `web.route`, `web.sse`, `watch`, `ui.registerHeaderWidget`, `ui.registerTheme`, `ui.registerCompleter`, `context.registerPromptSection`, `context.use`) binds to `ctx.effect` so `/plugins off <name>` leaves zero dangling state.

---

## 4. Key Subsystems & Design Decisions

### 4.1 Three-Layer Authorization (`D-05`, `D-06`, `D-15`, `D-63`, `D-72`)
1. **Profile** (`--profile`, e.g. `default`, `review`): Startup boundary deciding which plugins load and the outer `ToolPolicy` (`tags`, `allow`, `deny`). Tools outside profile policy are invisible to the model and rejected on `invoke`.
2. **Mode** (`primary` agent: `plan` vs `build`, toggled via `/mode` or `Shift+Tab`): Runtime active prompt + tool subset + model preference; conversation history is preserved across mode switches.
3. **Permissions Gate (`permissions.ts`, required, fail-closed `D-63`):** Cannot be disabled via `/plugins off`. If missing, `ToolRegistry.invoke` rejects every tool whose tags are not strictly `['read']` (even with `-p --yes`). Evaluation order:
   `deny` → `tmp` writes (`ctx.tmp.contains`) → `autoApproveTags` (`['read', 'agent', 'memory']`) → `allow` → `--yes` → non-interactive reject → interactive prompt (`[E]vet / [h]ayır / [o]turum boyunca`).
   Unattended shell approval (`autoApproveTags`, `allow`, session allow) applies only to a single-line command made of literal words (letters, digits and `_./:@%+=, -`). Anything else (operators, quotes, `$`, redirections, newlines) always reaches the user or `--yes`; `deny` still applies. The broad default patterns (`git status*`, `ls*`, …) accept only a fixed set of options. Read and search `deny` rules apply to both the requested path and its resolved target (`D-72`).

### 4.2 LLM Providers, Router & Privacy (`D-34`, `D-46`, `D-55`, `D-61`)
- **Providers:** `ollama` (native `/api/chat` NDJSON, caps `num_ctx` at `defaultNumCtx`), `bifrost` (OpenAI SSE via `llm/lib/openai-wire.ts`), `openrouter`, `openai-compat` (multiple named endpoints).
- **Capability routing:** Application code never hardcodes model names; it specifies `needs`, `prefer`, and `require`.
- **Strict `require: ['local']` (`D-55`, `D-61`):** `ModelInfo.local` is provider-assigned only. `ollama` marks models local only when `baseUrl` is loopback AND discovery does not indicate a cloud/remote model. `bifrost`/`openai-compat` require explicit global `localModels: [...]`. Manual `local` tags in `router.json` are stripped with a warning.
- **Fault tolerance:** Pre-stream 429/5xx retries + automatic fallback to another matching model. Mid-stream disconnect does **not** retry; partial assistant text is preserved with `[bağlantı kesildi]` and incomplete tool calls are dropped.

### 4.3 Context Engineering Pipeline & Session Durability (`D-09`–`D-12`, `D-47`–`D-49`, `D-56`, `D-59`, `D-73`)
- **Prompt Caching:** Static prompt sections (`env-info`, `instructions`, `skills`, `memory`) stay stable in the system prompt. Dynamic sections (`<state>` via `state-injector`) attach to the initiating user message once per turn.
- **4 Pipeline Stages:**
  - `prompt`: prompt sections build the system prompt (`static`) and the `<state>` block (`dynamic`).
  - `tool-result`: `secret-masker` → `truncate` (writes full output to `ctx.tmp`, returns head+tail summary).
  - `prepare` (view-only, never mutates `history`): `prune` (shrinks old tool outputs), `state-injector`, `vision` (image bridge / pruning).
  - `overflow` (mutates history with undo): `compact-summary` + `/compact undo`. Summary requests are split into chunks that fit the model window.
- **Token estimate:** Routing and the compaction threshold count the system prompt and tool schemas, not only history; the request view is rebuilt when the model changes (`D-73`).
- **Append-Only Session Log (`~/.dev-shell-harness/sessions/<id>/log.jsonl`):**
  - `tool-start` is `fsync`ed to disk **before** `tool.execute()` runs; `tool-end` is `fsync`ed after `tool-result` processing.
  - `dsh --resume [id]` replays the log, repairs truncated trailing lines (copying corrupt tail to `log.tail-*.bad`), handles `/clear` and `compact-undo` entries, and injects "interrupted / unknown result" for unfinished tool calls.

### 4.4 Agent Loop & Subagents (`D-08`, `D-14`, `D-30`, `D-62`, `D-75`–`D-84`)
- Single `ctx.agent.runLoop(options)` serves both main session (`isMainSession: true`, `store = ctx.context`) and subagents (isolated in-memory `MessageStore`).
- Tool calls execute sequentially by default; **contiguous read-only calls, and separately contiguous `task` calls, run in parallel** (D-80); post-processing and results keep the original `tool_call` order.
- Each turn keeps a ledger (`TurnState`: tool records, workspace fingerprint, changed files, stuck score). Plugins add turn hooks via `ctx.agent.registerTurnHook` (`beforeTool`, `afterTool`, `beforeFinish`). Harness-written user messages carry `origin: 'harness'` and never count as turn starts (D-76).
- Built-in hook plugins: `loop-guard` notes proven identical repeats and does not run the third one (D-77, D-85); `completion-gate` nudges once when source files changed without a passing check (D-78); `task-state` appends a view-only `<task-state>` block when stuck, after compaction, or on long turns (`mode: 'stuck'` default to preserve KV cache, D-79, D-85). Optional, off by default: escalation to another model when stuck (D-83) and an automatic `reviewer` subagent pass (D-78, D-82).
- Tool results sent to the model are English and actionable (corrected paths, closest lines, exit code first); the terminal shows a Turkish `display` line (D-75).
- Subagent tools are limited by the profile, active primary mode, caller’s tool set and subagent policy (D-67).
- Subagents can also be exposed as direct tools (`expose: 'tool' | 'both'`).

### 4.5 Global vs Project Config, Trust & Instructions (`D-04`, `D-26`, `D-57`, `D-60`, `D-66`)
- **Single Path Authority:** `src/plugins/config-fs.ts` (`ConfigFsService`) resolves:
  - Global root: `options.globalDir` → `process.env.DEV_SHELL_HOME` → `~/.dev-shell-harness`
  - Project root: `<workspace>/.dsh` (exposed via `ctx.config.paths.project` **only when trusted**)
- **Per-plugin config:** `ctx.config.load(name, defaults)` merges `defaults ← global ← approved project` (auto-creating global defaults on first run).
- **Project Trust (`trust.json`):** Every `.dsh/plugins/*.json` and `.dsh/ext/*.ts` in a workspace is SHA-256 hashed; changes show a unified diff and require re-approval. Config and extension entry files are rechecked when loaded. The loader executes the verified source. Non-interactive `-p` mode fails closed.
- **Secrets (`D-40`, `D-52`):** `identity.json` is strictly global-only. All secrets register in `ctx.secrets` and are masked in conversation history and outgoing messages, and across tool outputs, session logs, `tmp/`, `store`, `memory`, REPL `history`, and Dashboard reads.
- **Instructions (`D-66`):** `instructions.ts` loads global `~/.dev-shell-harness/AGENTS.md` first, then `<workspace>/AGENTS.md` (or fallback `CLAUDE.md`), using `mtimeMs` caching so edits apply on the next turn without restart.

### 4.6 Shared Local Web Server, Store, Watchers & Dashboard (`D-44`, `D-45`, `D-65`, `D-74`)
- **`ctx.web` (`web.ts`):** Single lazy `127.0.0.1:4545` HTTP server (falls back to ephemeral port if busy). Enforces startup auth token (`?t=` → `HttpOnly; SameSite=Strict` cookie), local `Host` check, and local `Origin` check on mutating methods. Supports exact-path routes (`METHOD /<plugin>/<subPath>` — no `:id` path params; use query/body), SSE (`ctx.web.sse`), `ready()`, and `listPages()` for auto-discovery.
  - Every response carries a `Content-Security-Policy`, `nosniff` and `no-referrer`. The server adds a per-response nonce to every `<script` tag in HTML responses, so inline event handlers, `javascript:` URLs, `eval` and external resources do not run (`D-74`). Request bodies are capped by `web.json` → `maxBodyBytes` (1 MiB; `413` above it).
- **`ctx.store` (`store.ts`):** Atomic temp+rename JSON persistence under `~/.dev-shell-harness/data/<plugin>/` with automatic secret masking.
- **`ctx.watch` + `ctx.notify`:** Managed background intervals (mode-independent, overlap-safe, backoff) and turn-deferred notifications with cooldown dedup.
- **`dashboard` (`dashboard.ts`, `/dashboard [open|url]`):** Optional built-in Web Control Plane at `/dashboard/` for toggling plugins, switching mode/theme/model, editing `AGENTS.md` (global + project), validated JSON editing of `plugins/*.json`, CRUD for `skills`/`commands`/`agents`/`ext`, inspecting tools/models, and launching sibling plugin web apps (`my-tasks`, `grafana-watch`, etc.). Never exposes `identity.json` or `trust.json`; paths containing symbolic links under the managed root are rejected.

### 4.7 Terminal UI (`D-16`, `D-64`)
- Pure streaming ANSI (chalk + marked + marked-terminal + cli-highlight) — **no fullscreen TUI** (guaranteed compatibility with macOS Terminal, SSH, Linux, and OpenShift AI `oc rsh`).
- `ctx.ui` is the **sole owner of `process.stdin`**.
- Pluggable themes (`ui-themes.ts`: `default`, `tokyo-night`, `nord`, `dracula`, `gruvbox`, `sunset`, `high-contrast`, `mono`), Tab autocomplete (`ui-completer.ts`), and masked `~/.dev-shell-harness/history`.

---

## 5. Extension Mechanisms (No Recompilation Needed)

| Extension | Location (Global / Project) | Notes |
|---|---|---|
| **External Plugin** | `ext/<name>.ts` | Standalone default export `{ name, inject, apply(ctx) }`; **no `cordis` or `src/` imports**; hot-unloadable |
| **Skill** | `skills/<name>/SKILL.md` (+ `skills.json` `extraDirs`) | Only name+desc in prompt; body loads on demand via `skill` tool; live `/skills` CLI CRUD |
| **Slash Command** | `commands/<name>.md` | Supports `$ARGUMENTS`, optional `agent:` mode switch or `subagent:` isolated run |
| **Agent / Mode** | `agents/<name>.md` | YAML frontmatter (`mode: primary \| subagent \| all`, `tools`, `prefer`, `needs`, `expose`) |
| **MCP Server** | `plugins/mcp.json` | Zero-dep JSON-RPC 2.0 stdio client; supports tool images (`D-38`) and `/mcp restart` |

---

## 6. Commands & Workflow for AI Agents

```sh
# Install dependencies (includes Bun 1.4.5 devDependency)
npm install

# Typecheck (must exit 0)
npm run typecheck
# or directly: ./node_modules/.bin/bun ./node_modules/typescript/bin/tsc --noEmit

# Run the full test suite
npm test
# or directly: ./node_modules/.bin/bun test

# Run in dev mode with isolated DEV_SHELL_HOME (NEVER touch user's real ~/.dev-shell-harness!)
DEV_SHELL_HOME=/tmp/dsh-dev npm run dev -- --model=qwen2.5:7b

# Compile single-file binaries
npm run build:darwin-arm64
npm run build:linux-x64
npm run build:linux-x64-musl
npm run build:windows-x64
npm run build:all
npm run smoke:binary -- dist/dsh-darwin-arm64
```

### Coding Rules
The rules are kept only in [`AGENTS.md`](AGENTS.md) (work by phase, decisions before code, no placeholders, docs updated in the same change, tests never touch the real `~/.dev-shell-harness`, cross-platform paths and shells, Turkish UI text with English code comments and prompts, web plugin tests). Read them there; this file does not repeat them so the two cannot drift apart.

### Further Reading
- Behavioral rules: [`AGENTS.md`](AGENTS.md)
- Decision log: [`docs/decisions.md`](docs/decisions.md)
- Complete service & hook signatures: [`docs/plugin-api.md`](docs/plugin-api.md)
- Verified library behaviors (Cordis, Bun, Ollama, OpenRouter): [`docs/tech-notes.md`](docs/tech-notes.md)
- Practical user guide: [`tutorial.md`](tutorial.md)
- Vibecoding plugin prompt template: [`plugin-dev-prompt.md`](plugin-dev-prompt.md)
