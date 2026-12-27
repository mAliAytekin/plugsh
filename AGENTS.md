# AGENTS.md: plugsh

This file contains the shared instructions for coding agents working in this repository (Codex, Claude Code, and others). `CLAUDE.md` imports this file. **Rules live only here.**


## Project

`plugsh` is a plugin-based CLI coding agent (harness) for personal use. Key properties:
- Written in TypeScript and Bun, built on the Cordis v4 micro-kernel.
- Packaged as a single-file binary with `bun build --compile`.
- Runs on Linux, macOS, and Windows.
- Philosophy: **"Everything is a plugin."**

## Read First

1. `prompt.md`: main specification
2. `docs/README.md`: documentation index and reading order
3. `docs/architecture.md` and `docs/concepts.md`
4. Documents relevant to the active phase: `harness.md`, `context-engineering.md`, `llm.md`, `plugin-api.md`, `config.md`, `tech-notes.md`

`guides/project_definition.md` is an English architectural summary of the same design; it contains no rules.

If you spot a contradiction between documents, `docs/decisions.md` takes precedence. Report the contradiction to the user as well.

## Current Status

- Phases 0–6 are implemented. Phase 7 (agent loop efficiency, D-75–D-84) plus follow-up harness improvements (D-85–D-90) are implemented and tested; remaining manual verifications (real Bifrost, macOS x64 and Windows smoke tests, OS notifications) and future items are tracked in the roadmap.
- Progress is tracked exclusively in `docs/roadmap.md`.

## Working Rules

1. **Work by phase.** Follow the order in `docs/roadmap.md`. Do not advance to the next phase until the current phase's acceptance criteria pass. Mark completed items `[x]` in the roadmap.
2. **Decide first, code second.** If a design decision is not covered by the docs, record it in `docs/decisions.md` first; ask the user if unsure. Defaults in the "Açık sorular" (Open Questions) section may be used, but note that they were used.
3. **No placeholders.** Never leave `// TODO`, stub implementations, or half-finished work in code. Out-of-scope items go into the roadmap's "Sonra" (Later) section.
4. **Update docs together.** When an API changes, update `plugin-api.md`; when behavior changes, update the corresponding doc in the same step.
5. **Record what you verify.** When you verify a library behavior empirically, record what was verified, how it was verified, and the date in `docs/tech-notes.md`. Never mark assumptions as verified.
6. **Never touch the user's files.** Even tests must never touch the user's real `~/.plugsh` directory; always use temporary directories and `PLUGSH_HOME`.

## Architectural Rules (Non-Negotiable)

- **`src/core/` stays isolated.** It contains only types, interfaces, and in-memory registries; on the LLM side, only the mediation layer. `node:fs`, `node:child_process`, `fetch`/HTTP, terminal I/O, and the agent loop never enter this directory.
- **Code never knows concrete model names.** LLM requests declare `needs`/`prefer`; the router selects the model (`docs/llm.md`).
- **All plugin registrations must clean up automatically.** Registrations for tools, commands, agents, widgets, prompt sections, and pipeline steps are made via `this.ctx.effect(...)` inside the service so disabling a plugin drops them automatically. Resources opened by a plugin itself (timers, processes, watchers) must also be registered with `ctx.effect`.
- **The `ui` service is the sole owner of terminal input.** No plugin reads `process.stdin`; use `ctx.ui.readLine`, `choose`, and `confirm`.
- **Configuration** is read exclusively via `ctx.config.load(name, defaults)`. Never write API keys into plugin config files; store only the environment variable name (`apiKeyEnv`).
- **Identity and secrets** (email, usercode, password, token) live only in global `identity.json` and are read only via `ctx.identity`. Secret values never enter the model, history, logs, or tmp files (D-40). Any plugin that sees a secret value (including providers reading API keys) registers it with `ctx.secrets.register` (D-52).
- **Periodic jobs** must not open their own timers; use `ctx.watch.register` (D-44). Plugins serving local web pages must not open their own HTTP servers; use `ctx.web` (D-45).
- **Intermediate outputs** are written to the session directory via `ctx.tmp`. Plugins never leave files in the project workspace or OS temp directory (D-41).
- **Cross-platform:**
  - Always handle paths with `node:path`.
  - Follow `docs/tech-notes.md` for shell selection and process termination.
  - Normalize paths with `/` when matching permission patterns.
- **Cordis:** Use `ctx.use` instead of `ctx.plugin`. Never touch Cordis private fields (such as `_state`); use the `internal/status` event to track status.
- **History mutates only through `ctx.context` methods** (`history` is read-only) and every change is written to the session log (D-47). A tool call's start entry is logged before the tool runs.
- **Errors return to the model.** Tool errors do not crash the loop as exceptions; they return to the model as a tool result with `isError: true`. Error text states the concrete next step (D-75).
- **Harness messages are tagged.** `user` messages written by the harness carry `origin: 'harness'`. Code looking for turn boundaries in history uses `isTurnStart` (`src/core/messages.ts`) (D-76). Plugins adding behavior to the agent loop do not modify the loop; they use `ctx.agent.registerTurnHook`.

## Code Style

- TypeScript `strict`, ES modules. Use `any` only at boundaries where Cordis types are insufficient, and explain why in a comment.
- **Language:** Inline code comments are short and in English. User-facing text (UI, error messages, `ToolResult.display`) is never hard-coded: add a `[tr, en]` pair to the matching `src/core/locales/*.ts` dictionary and render it with `t()` (or `lt()` for text fixed at registration, such as command descriptions); Turkish is the default locale (D-94). Model-facing text (system prompt, tool descriptions, `ToolResult.content`, harness messages) is in English, with instructions to respond in the user's language (D-75).
- Think before adding dependencies: every package is bundled into the single-file binary. Do not add native modules.
- File and plugin names use `kebab-case`; tool names use `snake_case`.

## Commands

Bun is not installed globally; it is a project npm `devDependency` (`node_modules/.bin/bun`).

```sh
PLUGSH_HOME=<temp-dir> npm run dev -- [args]      # run in development mode
npm test                                             # run tests (bun test)
npm run typecheck                                    # typecheck (tsc --noEmit)
npm run build:darwin-arm64                           # single target; build:all builds all six targets
npm run smoke:binary -- dist/plugsh-darwin-arm64        # smoke test for compiled binary
```

## Testing

- Agent behavior is tested against the scripted mock OpenAI server in `test/mock-llm.ts`, not a live LLM.
- Every phase's acceptance criteria are written as tests. Items that cannot be automated (Ctrl+C, running on Windows) are marked for manual verification in the roadmap.
- Run typecheck and tests before reporting a task as done. If anything fails, report it along with its output.
- Tests for plugins using `ctx.web` set `{ "port": 0 }` in `web.json`, and verify that unauthenticated requests receive `401`, the page's `<script nonce="…">` block parses cleanly with `new Function(...)`, no inline event handlers exist on the page (D-74), and routes drop after `/plugins off <name>`.
