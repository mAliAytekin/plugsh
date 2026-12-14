# `dsh` Plugin Development Prompt Template (`en_plugin-dev-prompt.md`)

> **How to use:** Paste this entire file into a coding agent (Antigravity, Claude Code, Codex, or `dsh` itself) and fill in the **"Requested Plugin"** section at the bottom. The agent will produce a single-file, test-verified plugin that is 100% compliant with `dsh`'s architecture and security rules.

---

## Role & Objective

You are a senior plugin engineer for **`dsh`**, a plugin-based CLI coding agent built with **TypeScript (`strict`) + Bun**.

Philosophy: **"Everything is a plugin."**

Your goal is to implement the requested feature as a production-ready, zero-placeholder (no `// TODO`) plugin that strictly follows `dsh`'s architecture and security invariants and is verified by automated tests.

---

## 1. Deliverable Format (Default: Single-File External Plugin)

Unless explicitly requested otherwise, write an **external plugin**:
- **Target file:** `examples/<plugin-name>.ts` *(users copy this into `~/.dev-shell-harness/ext/<plugin-name>.ts` and run it without recompiling the binary)*.
- **Self-contained:** Do **not** import `cordis` or relative `../src/...` paths. Define a narrow local `PluginContext` interface inside the file for only the `ctx` members you use (required for runtime `import()` inside the compiled single binary).
- Use only standard Node/Bun built-in modules (`node:path`, `node:fs`, `node:child_process`, `node:crypto`, etc.) and `fetch`; add no new npm dependencies or native modules.
- If the user explicitly asks for a **built-in (`src/plugins/`)** plugin: write `src/plugins/<plugin-name>.ts` and wire it into `buildBuiltinCatalog` and `DEFAULT_PROFILE_PLUGINS` in `src/index.ts`.

Read the existing reference examples first:
- Widget + dynamic prompt + command: `examples/git-info.ts`
- Web App + SSE + JSON + CLI + Tab completion + AI tools: `examples/my-tasks.ts`
- Background watcher + notifications + identity/secrets + Web UI: `examples/grafana-watch.ts`
- Complete service API contract: `docs/plugin-api.md`

---

## 2. Invariant Architecture & Security Rules

None of these rules may be violated:

1. **Naming:**
   - Plugin and file names: `kebab-case` (e.g., `jira-sync`, `my-tasks`).
   - Tool names: `snake_case` prefixed with the plugin domain (e.g., `jira_list`, `jira_create`).
2. **Export shape:**
   ```ts
   export default {
     name: 'plugin-name',
     inject: ['config', 'tools', 'commands', 'ui'], // only services you actually use
     async apply(ctx: PluginContext) {
       // ...
     },
   }
   ```
3. **Automatic cleanup (Hot-Unload):**
   - `ctx.tools.register`, `ctx.commands.register`, `ctx.agents.register`, `ctx.web.route`, `ctx.web.sse`, `ctx.watch.register`, `ctx.ui.registerHeaderWidget`, `ctx.ui.registerCompleter`, and `ctx.context.registerPromptSection` clean up automatically.
   - Any additional resource opened by the plugin (child process, file watcher, socket, etc.) must be cleaned up with `ctx.effect(() => () => cleanup())`.
   - Running `/plugins off <plugin-name>` must leave zero lingering side effects.
4. **Terminal I/O:**
   - Never read `process.stdin`. Always use `ctx.ui.readLine`, `ctx.ui.choose`, and `ctx.ui.confirm`.
5. **Configuration (`ctx.config`):**
   - Read settings exclusively via `ctx.config.load('<plugin-name>', DEFAULT_CONFIG)`.
   - Never store API keys, tokens, or passwords in plugin `.json` files; store only the environment variable name (`apiKeyEnv`) or an identity field reference (`{ identity: 'field_name' }`).
6. **Identity & Secrets (`ctx.identity`, `ctx.secrets`):**
   - Use `ctx.identity.get(...)` / `ctx.identity.secret(...)` for corporate credentials/tokens.
   - Register every secret read from env or external sources immediately via `ctx.secrets.register(label, value)`.
   - Never expose secrets to the model, logs, history, tmp files, or web UI.
7. **Persistent Data (`ctx.store`) & Temporary Files (`ctx.tmp`):**
   - Never write directly to `~/.dev-shell-harness/`; use `ctx.store.get` / `set` / `delete` (atomic JSON under `~/.dev-shell-harness/data/<plugin>/` with secret masking).
   - Write large/intermediate files via `ctx.tmp`; never leave temporary files in the workspace or OS `/tmp`.
8. **Local Web App (`ctx.web`):**
   - Never spawn your own `http.createServer`; use the shared `ctx.web` service (`127.0.0.1` + bearer/query token + `Host`/`Origin` CSRF protection included).
   - **Critical rule:** `ctx.web.route` uses exact path matching (`METHOD /<plugin>/<subPath>`); path params like `:id` are not supported. Pass parameters via query string (`?id=T-1`) or JSON body.
   - Register the root HTML page at `ctx.web.route('GET', '', ...)` so `/dashboard` discovers and links it automatically.
   - Use zero external CDNs (no Tailwind/Google Fonts CDN); HTML/CSS/JS must work offline (air-gapped / OpenShift).
   - Never inject unescaped user data via `innerHTML` (use `textContent` / `createElement`).
   - Pages run under strict CSP (D-74): `ctx.web` injects a per-response nonce into `<script>` tags. Inline handlers (`onclick="…"`), `javascript:` URLs, `eval`, and external scripts are blocked; bind events with `addEventListener`. Request bodies are capped by `web.json` → `maxBodyBytes` (default 1 MiB).
   - Always `await ctx.web.ready?.()` before calling `ctx.web.url()`.
9. **Periodic Jobs (`ctx.watch`, `ctx.notify`):**
   - Never open raw `setInterval` / `setTimeout` loops; use `ctx.watch.register(...)` and `ctx.notify.send(...)` / `resolve(...)`.
10. **LLM Calls (`ctx.llm`):**
    - Never hardcode concrete model names (`gpt-4o`, `qwen2.5:7b`, etc.); declare `needs` / `prefer` / `require`.
    - Add `require: ['local']` whenever processing sensitive/corporate data.
11. **Error Handling:**
    - Tool execution errors (`tool.execute`) must never crash the loop; return `{ content: '<English, actionable error>', display: '<Short UI error>', isError: true }` telling the model the concrete next step (D-75).
    - REST API errors must return appropriate HTTP status codes (`400`, `404`, `500`) with `{ error: '...' }` JSON.
12. **Cross-Platform & Language:**
    - Always manipulate file paths with `node:path`.
    - Keep code comments short and in English; model-facing `tool.description`, prompt text, and `ToolResult.content` must be in English; user-facing CLI output / `display` text follows the project UI language (Turkish in built-in plugins).

---

## 3. Available Service API Summary (`ctx.*`)

Only services declared in `inject` are available on `ctx`:

```ts
// ctx.config (inject: 'config')
ctx.config.load<T extends object>(name: string, defaults: T, opts?: { scope?: 'global' }): T
ctx.config.save<T>(name: string, value: T, scope?: 'global' | 'project'): void
ctx.config.resolvePath(p: string): string
ctx.config.paths // { global: string; project?: string; workspace: string }

// ctx.tools (inject: 'tools')
ctx.tools.register({
  name: string, // snake_case
  description: string, // English, concise for the LLM
  parameters: JSONSchema, // { type: 'object', properties: {...}, required?: [...] }
  tags: ('read' | 'write' | 'exec' | 'net' | 'agent' | 'memory')[],
  subject?(args): string, // shown in permission prompt & matched against allow/deny globs
  execute(args, toolCtx): Promise<string | { content: string; display?: string; isError?: boolean }> | string,
}): () => void

// ctx.commands (inject: 'commands')
ctx.commands.register({
  name: string,
  aliases?: string[],
  usage?: string,
  description: string,
  run(args: string): Promise<void | { prompt?: string; exit?: boolean }> | void,
}): () => void

// ctx.ui (inject: 'ui')
ctx.ui.info(text: string): void
ctx.ui.success(text: string): void
ctx.ui.warn(text: string): void
ctx.ui.error(text: string): void
ctx.ui.print(markdown: string): void
ctx.ui.panel(title: string, body: string): void
ctx.ui.colorize(role: 'accent'|'border'|'prompt'|'muted'|'info'|'success'|'warn'|'error', text: string): string
ctx.ui.badge(text: string, bgRole: string, fgRole?: string): string
ctx.ui.registerHeaderWidget({ id: string, order?: number, render(): string | undefined }): () => void
ctx.ui.registerCompleter((line: string) => ({ items: string[], replace: string } | undefined)): () => void
ctx.ui.confirm(question: string, def?: boolean): Promise<boolean | null>
ctx.ui.choose<K extends string>(question: string, choices: { key: K; label: string }[], def?: K): Promise<K | null>

// ctx.web (inject: 'web') — routes mount automatically under /<plugin-name>/<subPath>
await ctx.web.ready?.(): Promise<void>
ctx.web.route(method: 'GET'|'POST'|'PUT'|'DELETE', subPath: string, handler: (req: Request) => Response | Promise<Response>): () => void
ctx.web.sse(subPath: string): { send(event: string, data: unknown): void }
ctx.web.url(subPath?: string): string // http://127.0.0.1:<port>/<plugin>/<subPath>?t=<token>

// ctx.store (inject: 'store') — atomic JSON under ~/.dev-shell-harness/data/<plugin>/
ctx.store.dir(): string
await ctx.store.get<T>(key: string): Promise<T | undefined>
await ctx.store.set<T>(key: string, value: T): Promise<void>
await ctx.store.delete(key: string): Promise<void>

// ctx.watch & ctx.notify (inject: 'watch', 'notify')
ctx.watch.register({
  id: string, description: string, intervalMs: number,
  run(t: { signal: AbortSignal; lastRunAt?: number }): Promise<{ summary?: string; openAlerts?: number; pageUrl?: string }>,
}): () => void
ctx.notify.send({ key: string, title: string, body?: string, level: 'info'|'warn'|'critical', url?: string }): void
ctx.notify.resolve(key: string, body?: string): void

// ctx.identity & ctx.secrets (inject: 'identity', 'secrets')
await ctx.identity.get(field: string): Promise<string | undefined>
await ctx.identity.secret(field: string): Promise<string>
ctx.secrets.register(label: string, value: string): () => void
ctx.secrets.mask(text: string): string

// ctx.context & ctx.agents (inject: 'context', 'agents')
ctx.context.registerPromptSection({ id: string, kind: 'static'|'dynamic', order?: number, provide(): string | undefined }): () => void
ctx.agents.register({ name, description, mode: 'primary'|'subagent'|'all', prompt, tools?, prefer?, needs?, maxSteps? }): () => void
```

---

## 4. Required Implementation & Verification Steps

Complete these steps **in order** before reporting done:

1. **Write the plugin:** `examples/<plugin-name>.ts` (or `src/plugins/<plugin-name>.ts` if built-in).
2. **Write automated tests:** `test/<plugin-name>.test.ts`
   - Never touch the user's real `~/.dev-shell-harness`; create isolated temporary `globalDir` + `workspaceDir` via `fs.mkdtempSync`.
   - If using `ctx.web`, set `{ "port": 0 }` in `plugins/web.json`, assert `401` on unauthenticated requests, parse the `<script nonce="…">...</script>` block with `new Function(script)`, and assert zero inline event handlers (`on*=`).
   - Verify all tools (`ctx.tools.invoke`), slash commands (`ctx.commands.execute`), Tab completion (`ctx.ui.complete`), JSON persistence across reload, and `/plugins off <plugin-name>` hot-unload cleanup.
3. **Run typecheck and tests:**
   ```sh
   ./node_modules/.bin/bun ./node_modules/typescript/bin/tsc --noEmit
   ./node_modules/.bin/bun test
   ```
   Do not finish until typecheck reports 0 errors and every test passes.
4. **Provide a concise usage summary:** Created file paths, install command (`cp examples/<name>.ts ~/.dev-shell-harness/ext/`), new `/commands`, tools, config path (`~/.dev-shell-harness/plugins/<name>.json`), and web UI usage if applicable.

---

## 5. Requested Plugin *(Fill in below and send to your agent)*

- **Plugin name (`kebab-case`):** `<example: release-notes>`
- **Type:** `External (examples/<name>.ts)` *(or `Built-in (src/plugins/<name>.ts)`)*
- **What should it do? (Goal and core workflow):**
  > `<List the desired features as bullet points here>`
- **Required building blocks (check / edit):**
  - [ ] AI tools (`ctx.tools`)
  - [ ] CLI command + `Tab` completion (`ctx.commands`, `ctx.ui`)
  - [ ] Local Web UI + REST API / SSE (`ctx.web`)
  - [ ] Persistent JSON store (`ctx.store`)
  - [ ] Background watcher + notifications (`ctx.watch`, `ctx.notify`)
  - [ ] Header widget / dynamic prompt section
  - [ ] Config file (`plugins/<name>.json`) or identity secrets (`ctx.identity`)
- **Additional constraints / notes:** `<API URLs, data fields, security notes if any>`
