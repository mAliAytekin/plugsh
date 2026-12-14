# `dsh` Usage & Extensibility Guide (`en_tutorial.md`)

This guide helps you use the **`dsh`** coding agent in day-to-day engineering work and easily add your own **skills**, **commands**, **agents**, **MCP servers**, and **plugins** — **without recompiling the binary**.

---

## 1. Quick Start

```sh
# Start in development mode
npm run dev

# Start with a specific model (e.g., local Ollama)
npm run dev -- --model=qwen2.5:7b

# Start using the compiled single binary
./dist/dsh-darwin-arm64 --model=qwen2.5:7b
```

Use `DEV_SHELL_HOME` to experiment in a clean sandbox without touching your real `~/.dev-shell-harness` folder:

```sh
DEV_SHELL_HOME=/tmp/dsh-demo ./dist/dsh-darwin-arm64 --model=qwen2.5:7b
```

### Building the Single Binary

Bun does not need to be installed globally; it ships as an npm `devDependency`. First-time setup:

```sh
npm install
```

Verify before compiling (recommended):

```sh
npm run typecheck     # tsc --noEmit
npm test              # bun test
```

Compile for your target platform (output goes to `dist/`):

| Command | Target | Output |
|---|---|---|
| `npm run build:darwin-arm64` | macOS Apple Silicon (M1/M2/M3…) | `dist/dsh-darwin-arm64` |
| `npm run build:darwin-x64` | macOS Intel | `dist/dsh-darwin-x64` |
| `npm run build:linux-x64` | Linux x64 (glibc: RHEL, Ubuntu, standard OpenShift images) | `dist/dsh-linux-x64` |
| `npm run build:linux-x64-musl` | Linux x64 (musl: Alpine / minimal containers, requires `libstdc++`) | `dist/dsh-linux-x64-musl` |
| `npm run build:linux-arm64` | Linux arm64 | `dist/dsh-linux-arm64` |
| `npm run build:windows-x64` | Windows x64 | `dist/dsh-windows-x64.exe` |
| `npm run build:all` | All six targets | `dist/*` |

All targets run the same Bun compile command with different `--target` flags:

```sh
npx bun build src/index.ts --compile --target=bun-darwin-arm64 --outfile dist/dsh-darwin-arm64
```

> [!NOTE]
> Cross-compilation is supported: you can build Linux/Windows binaries directly from macOS. The first cross-compile downloads the target Bun runtime (requires internet); subsequent builds use the local cache.

### Deploying to Linux / OpenShift AI Servers

```sh
npm run build:linux-x64        # Standard Linux servers (glibc)
npm run build:linux-x64-musl   # Alpine / minimal OpenShift container images

scp dist/dsh-linux-x64 user@server:~/bin/dsh
ssh user@server 'chmod +x ~/bin/dsh && ~/bin/dsh --version'
```

Neither Node nor Bun needs to be installed on the remote server. External plugins (`~/.dev-shell-harness/ext/*.ts`), skills, and commands still load dynamically at runtime without recompiling.

### Running `dsh` from Anywhere (macOS)

```sh
mkdir -p ~/.local/bin
ln -sf "$PWD/dist/dsh-darwin-arm64" ~/.local/bin/dsh
# If not in PATH: echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zshrc && source ~/.zshrc
dsh
```

Because it is a symlink, rebuilding automatically updates the `dsh` command everywhere.

---

## 2. All Concepts Overview

`dsh`'s core philosophy is **"Everything is a plugin."** All extension points below are discovered from two directories, where **project definitions override global ones** with the same name *(project `.dsh/` files require trust approval on first launch)*:

- **Global:** `~/.dev-shell-harness/` *(or `$DEV_SHELL_HOME/`)*
- **Project-local:** `<project-root>/.dsh/`

| Concept | Triggered By | Defined At | CLI Command | When to Define / Use |
|---|---|---|---|---|
| **Plugin** | Startup / user | **External:** `ext/<name>.ts`<br>**Built-in:** `src/plugins/` | `/plugins`<br>`/plugins on\|off <name>` | Anything requiring real TypeScript code: custom tools, web UIs, DB/API integrations, themes, watchers, header widgets. Carries all other primitives. |
| **Tool** | Model (inside agent loop) | `ctx.tools.register(...)` in a plugin<br>*(built-ins: `src/plugins/tools-base.ts`)* | `/tools` | Short, deterministic, single-step actions: read/edit files, DB queries, API calls, task CRUD. Result goes directly into the main conversation. |
| **MCP Server** | Model (like normal tools) | `plugins/mcp.json` | `/mcp`<br>`/mcp restart <name>` | Connect existing stdio MCP servers (GitHub, Jira, Postgres, Playwright, etc.) without writing plugin code. |
| **Agent (Primary = Mode)** | User | Built-in (`plan`, `build`) or<br>`agents/<name>.md` (`mode: primary`)<br>or `ctx.agents.register` | `/mode [name]`<br>**Shift+Tab** | Switch how the main conversation operates (prompt + tool subset + model preference), e.g., read-only `plan` → full `build` → `security-audit`. |
| **Agent (Subagent)** | Model (`task` tool, parallel) or `/cmd` (`subagent:`) | `agents/<name>.md` (`mode: subagent`)<br>or `ctx.agents.register` | *(Invoked via `task` or `subagent:` in `commands/*.md`)* | Multi-step, multi-file work that would bloat the main context (PR review, large codebase exploration, test debugging). Runs in an isolated store and returns only a concise report. |
| **Skill** | Model (on-demand via `skill` tool) | `skills/<name>/SKILL.md`<br>or `plugins/skills.json` (`extraDirs`) | `/skills [list\|new\|add\|show\|remove\|reload]` | Non-executable **knowledge / checklists / standards**: deployment checklists, SQL style guides, OpenShift runbooks. Only name + one-line description sits in the prompt; body loads on demand. |
| **Command** | User (`/<name>`) | **Code-free:** `commands/<name>.md`<br>**Code:** `ctx.commands.register` | `/help` + `/<name>` | One-word shortcuts for recurring workflows: prompt templates (`/pr-summary`), subagent launchers (`/review`), or TypeScript utilities (`/tasks`, `/theme`, `/clear`). |
| **Watcher** | Timer (background) | `ctx.watch.register(...)` in a plugin<br>*(example: `examples/grafana-watch.ts`)* | `/watch [pause\|off\|on]` | Periodic background checks + notifications + local web dashboards (Grafana alerts, CI/CD status, queue lag). Independent of mode switches. |
| **Memory** | User or model (`memory_save`) | `memory.md` (global + project) | `/memory [show\|delete]`<br>`/remember <note>` | Short personal or project preferences remembered across sessions ("run tests with bun"). Never stores secrets. |
| **Identity & Secrets** | Plugins (`ctx.identity`, `ctx.secrets`) | **Global-only:** `~/.dev-shell-harness/identity.json` | `/whoami` | Corporate email, usercode, DB passwords, API tokens. Automatically masked so secrets never leak to models, logs, history, or `tmp` files. |

---

## 3. Quick Decision Guide: Which One Should I Build?

1. **"I only want to teach rules, standards, or a runbook"** → **Skill** (`skills/<name>/SKILL.md` or `/skills new`)
2. **"I want a one-word shortcut for a long prompt I type often"** → **Command** (`commands/<name>.md`)
3. **"Don't bloat the main chat; let a specialist read 30 files and return a summary"** → **Subagent** (`agents/<name>.md`)
4. **"The model needs external DB/API access, a local Web UI, JSON storage, or a watcher"** → **Plugin** (`ext/<name>.ts`)
5. **"A ready-made MCP server already exists"** → **MCP** (`plugins/mcp.json`)

---

## 4. Folder Layout

### Runtime (`~/.dev-shell-harness/` and `<project>/.dsh/`)

```text
~/.dev-shell-harness/           # Global (or $DEV_SHELL_HOME)
├── ext/                        # External TypeScript/JS plugins (*.ts)
│   └── my-tasks.ts
├── skills/                     # Skill directories
│   └── openshift-deploy/
│       └── SKILL.md
├── agents/                     # Code-free agent/mode definitions (*.md)
│   └── reviewer.md
├── commands/                   # Code-free slash commands (*.md)
│   └── pr-summary.md
├── plugins/                    # Per-plugin JSON configs
│   ├── harness.json
│   ├── router.json
│   ├── ollama.json
│   ├── permissions.json
│   ├── mcp.json
│   ├── skills.json
│   └── ui.json
├── data/                       # ctx.store plugin data (e.g., data/my-tasks/tasks.json)
├── sessions/                   # Append-only log.jsonl session logs (for --resume)
├── identity.json               # Global-only identity & secrets
├── AGENTS.md                   # Global instructions applied across all projects (D-66)
├── memory.md                   # Global persistent memory
└── history                     # Secret-masked REPL command history
```

### Source Code (For Built-in Plugin Development)

- `src/core/`: Pure interfaces and in-memory registries only (zero I/O, isolated micro-kernel).
- `src/plugins/`: All built-in plugins (`tools-base.ts`, `llm/*`, `context/*`, `loaders/*`, `ui*.ts`, `web.ts`, `store.ts`, `watch.ts`, `permissions.ts`, `agent-loop.ts`, `repl.ts`).
- `src/index.ts`: Built-in plugin catalog (`buildBuiltinCatalog`) and default profile (`DEFAULT_PROFILE_PLUGINS`).
- `examples/`: Ready-to-copy external plugin examples (`git-info.ts`, `my-tasks.ts`, `grafana-watch.ts`).

---

## 5. Step-by-Step Examples

### A. Adding & Managing Skills

Create and reload skills right inside the CLI (no restart needed):

```text
/skills new openshift-deploy --desc "Safe OpenShift AI deployment steps"
/skills show openshift-deploy
/skills add ~/team-skills          # Links a multi-skill folder into extraDirs
/skills add ./my-notes.md          # Imports a single .md file as a skill
/skills reload                     # Live-reloads after editing files
/skills remove openshift-deploy
```

Example `~/.dev-shell-harness/skills/openshift-deploy/SKILL.md`:

```markdown
---
name: openshift-deploy
description: Safe deployment steps for an OpenShift AI cluster
---
# OpenShift Deploy Guide
1. Verify the active namespace with `oc project` first.
2. Never run `apply` without reviewing dry-run output.
3. Check pod logs immediately after rollout finishes.
```

---

### B. Code-Free Slash Commands (`commands/<name>.md`)

#### 1) Template command (sends a prompt to the main conversation)

File: `~/.dev-shell-harness/commands/pr-summary.md` → Usage: `/pr-summary main`

```markdown
---
description: Generates a concise PR summary against the given branch
usage: /pr-summary <branch>
aliases: [pr]
agent: plan
---
Inspect the current git diff against `$ARGUMENTS` and write a concise PR summary.
```

#### 2) Subagent launcher command (runs in an isolated context)

File: `~/.dev-shell-harness/commands/review.md` → Usage: `/review src/plugins/`

```markdown
---
description: Reviews code using the reviewer subagent
subagent: reviewer
---
Review these files for bugs, security risks, and readability: $ARGUMENTS
```

---

### C. Defining a Custom Agent / Subagent (`agents/<name>.md`)

File: `~/.dev-shell-harness/agents/reviewer.md`

```markdown
---
description: Read-only code reviewer inspecting diffs and files
mode: subagent
tools: { tags: [read] }
prefer: [reasoning]
maxSteps: 12
---
You are a strict code reviewer. Inspect files using read-only tools and report concrete bugs, security risks, and maintainability issues with file paths and line numbers. Respond in the user's language.
```

- `mode: subagent`: Callable by the model via `task` (multiple `task` calls run in parallel) or triggered by a command like `/review`.
- `mode: primary`: Added to `/mode <name>` and the `Shift+Tab` mode cycle.
- `expose: tool` (or `both`): Also registers the subagent as its own standalone tool alongside `task`.

---

### D. Writing an External Plugin (`ext/<name>.ts`)

**No binary rebuild required.** Drop the file into `~/.dev-shell-harness/ext/<name>.ts` (global) or `.dsh/ext/<name>.ts` (project).

#### Minimal Plugin Template

```ts
export default {
  name: 'hello-plugin',
  inject: ['tools', 'commands', 'ui'],
  apply(ctx: any) {
    ctx.tools.register({
      name: 'hello_check',
      description: 'Sample readiness check tool',
      parameters: {
        type: 'object',
        properties: { target: { type: 'string' } },
        required: ['target'],
      },
      tags: ['read'],
      execute({ target }: { target: string }) {
        return `${target} is ready.`
      },
    })

    ctx.commands.register({
      name: 'hello',
      description: 'Greeting command',
      run(args: string) {
        ctx.ui.success(`Hello ${args || 'dsh'}!`)
      },
    })
  },
}
```

#### Built-in Services Available via `inject`

*(See `docs/plugin-api.md` for full TypeScript signatures.)*

| Service | What It Provides |
|---|---|
| `tools` | Register model tools (`ctx.tools.register`) |
| `commands` | Register `/slash` commands (`ctx.commands.register`) |
| `ui` | Panels, themes, header widgets, `Tab` completion, `readLine`/`confirm`/`choose` |
| `web` | Single shared local server (`127.0.0.1:4545`), token + CSP nonce protection, live SSE (`ctx.web.route`, `ctx.web.sse`, `ctx.web.url`) |
| `store` | Atomic per-plugin JSON store (`~/.dev-shell-harness/data/<plugin>/`, `ctx.store.get`/`set`/`delete`) |
| `config` | Auto-loads/creates `~/.dev-shell-harness/plugins/<plugin>.json` (`ctx.config.load`, `ctx.config.save`) |
| `watch` / `notify` | Periodic background jobs and smart cooldown/deferred notifications |
| `identity` / `secrets` | Read global `~/.dev-shell-harness/identity.json` fields and automatically mask secrets everywhere |
| `context` / `agents` | Register prompt sections (`static`/`dynamic`), pipeline stages, or custom agents |

> **Important:** All registrations clean up automatically via `ctx.effect`; running `/plugins off <name>` immediately removes the plugin's tools, commands, web routes, and watchers.

---

### E. Web App + JSON Example: `my-tasks`

The included example `examples/my-tasks.ts` demonstrates combining a **Web App + SSE + JSON + CLI + AI tools** in a single external plugin:

```sh
mkdir -p ~/.dev-shell-harness/ext
cp examples/my-tasks.ts ~/.dev-shell-harness/ext/my-tasks.ts
```

Once `dsh` starts:
- `/tasks open` → opens the local Web App (`http://127.0.0.1:4545/my-tasks/?t=...`).
- `/tasks add OpenShift deploy test --high --tags openshift` → adds a task from CLI and live-updates open browser tabs over SSE.
- `/tasks start T-1`, `/tasks done T-1`, `/tasks delete T-1` → updates/deletes tasks with `Tab` ID completion.
- Asking the model *"add a high-priority 'Check logs' task"* invokes the `tasks_add` tool.
- Data is persisted to `~/.dev-shell-harness/data/my-tasks/tasks.json`.
- When running on a remote server, forward the local port over SSH:
  ```sh
  ssh -L 4545:127.0.0.1:4545 user@server
  ```

---

### F. Connecting an MCP Server (`plugins/mcp.json`)

Expose all tools from an external stdio MCP server without writing code via `~/.dev-shell-harness/plugins/mcp.json` (or `.dsh/plugins/mcp.json`):

```json
{
  "servers": {
    "github": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-github"],
      "env": { "GITHUB_TOKEN": "${env:GITHUB_TOKEN}" },
      "tags": ["read", "net"]
    }
  }
}
```

Inspect status or restart anytime with `/mcp` and `/mcp restart github`.

---

## 6. Frequently Used Slash Commands

| Command | Action |
|---|---|
| `/help` | List all active commands |
| `/mode [plan \| build]` | Show or switch active mode (**Shift+Tab** for quick toggle) |
| `/model [id \| auto]` | List model catalog or pin/unpin a model |
| `/theme [name [--save] \| preview]` | Switch terminal color theme instantly (`tokyo-night`, `nord`, `dracula`, `gruvbox`, `sunset`, `high-contrast`, `mono`) |
| `/dashboard [open \| url]` | Open the local web dashboard (plugin toggle, JSON config, skill/command/agent/ext editor, and links to plugin web UIs) |
| `/skills [list \| new \| add \| show \| remove \| reload]` | Manage on-demand skills |
| `/plugins [on \| off <name>]` | Enable or hot-unload plugins at runtime |
| `/tools` · `/mcp` · `/watch` | Manage tools, MCP servers, and background watchers |
| `/context [pipeline \| dump]` · `/compact [undo]` | Token breakdown, pipeline inspection, and history compaction |
| `/memory` · `/remember <note>` | Persistent memory notes |
| `/clear` · `/clear screen` | Clear screen + history (`/clear screen` keeps history) |
| `/sessions` · `/retry` · `/tmp` · `/whoami` · `/trust` · `/exit` | Session, identity, and project trust management |
