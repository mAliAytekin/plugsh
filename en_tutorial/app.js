(() => {
  'use strict';

  /* =========================================================================
   * 1. Theme Toggle, Scroll Progress & Active Nav
   * ========================================================================= */
  const root = document.documentElement;
  const themeBtn = document.getElementById('themeToggle');
  const savedTheme = localStorage.getItem('dsh-tutorial-theme');
  if (savedTheme === 'light' || savedTheme === 'dark') {
    root.setAttribute('data-theme', savedTheme);
  }
  const syncThemeBtn = () => {
    const isLight = root.getAttribute('data-theme') === 'light';
    themeBtn.textContent = isLight ? '☾ Dark' : '☀︎ Light';
  };
  syncThemeBtn();
  themeBtn.addEventListener('click', () => {
    const next = root.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
    root.setAttribute('data-theme', next);
    localStorage.setItem('dsh-tutorial-theme', next);
    syncThemeBtn();
  });

  const progressBar = document.getElementById('progressBar');
  window.addEventListener('scroll', () => {
    const h = document.documentElement;
    const max = h.scrollHeight - h.clientHeight;
    const pct = max > 0 ? Math.min(100, Math.max(0, (h.scrollTop / max) * 100)) : 0;
    progressBar.style.width = `${pct.toFixed(1)}%`;
  }, { passive: true });

  const navLinks = Array.from(document.querySelectorAll('.nav-link'));
  const observedIds = ['overview', 'concepts', 'loop', 'context', 'extend', 'commands', 'compare', 'quiz'];
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting) {
        const id = entry.target.id;
        navLinks.forEach((a) => {
          a.classList.toggle('active', a.getAttribute('href') === `#${id}`);
        });
      }
    }
  }, { rootMargin: '-20% 0px -65% 0px' });
  observedIds.forEach((id) => {
    const el = document.getElementById(id);
    if (el) observer.observe(el);
  });

  /* =========================================================================
   * 2. Architecture Layer & Service Inspector
   * ========================================================================= */
  const ARCH_DATA = {
    bootstrap: {
      title: 'Layer 4 · Bootstrap & CLI',
      file: 'src/index.ts',
      desc: 'Single entry point. Parses CLI flags, verifies project trust, boots the isolated core, and enables profile plugins in deterministic order.',
      points: [
        'Before project trust is granted, only global ~/.dev-shell-harness/harness.json is read; once trusted, project profile overrides apply.',
        'Model discovery runs in the background without blocking startup (compiled -p cold start: 76.4 ms).',
        'On exit (both -p single-shot and interactive REPL), the root Cordis fiber disposes cleanly to run all plugin cleanups.',
      ],
    },
    parseArgs: {
      title: 'CLI Argument Parser (parseArgs)',
      file: 'src/index.ts · parseArgs()',
      desc: 'Handles --profile, --mode, --model, --cwd, -p / --prompt=, --yes, and --resume flags.',
      points: [
        'Use --prompt="$PROMPT" safely when instructions might start with a leading dash ("- ").',
        '--model=<id> bypasses capability routing and pins a specific catalog model.',
        'Unknown profile names fail fast with a list of available profiles.',
      ],
    },
    projectTrust: {
      title: 'Project Trust & SHA-256 Hash Approval (D-26, D-57, D-60)',
      file: 'src/plugins/config-fs.ts · setProjectTrust()',
      desc: 'When ./.dsh exists in the workspace, project configs, MCP servers, and .dsh/ext/*.ts plugins stay inactive until explicitly approved.',
      points: [
        'External project plugins (.dsh/ext/*.ts) store an approved SHA-256 digest; any file modification triggers re-approval.',
        'identity.json is strictly global-only (~/.dev-shell-harness/identity.json) and can never be overridden by a repository.',
        'Run /trust revoke at any time to revoke workspace trust.',
      ],
    },
    bootOrder: {
      title: '8-Step Deterministic Boot Sequence',
      file: 'docs/architecture.md',
      desc: 'Eliminates startup race conditions between core services, trust checks, providers, and loaders.',
      points: [
        '1) parseArgs → 2) new Context() + secrets + config-fs → 3) global harness.json profile.',
        '4) plugins, tools, commands, agents → 5) ui + project trust + session/tmp/llm.',
        '6) Profile plugins (identity → providers → router → agent-loop → loaders) → 7) --resume replay → 8) -p or REPL.',
      ],
    },
    plugins: {
      title: 'Layer 3 · Plugins & Dynamic Loaders',
      file: 'src/plugins/** + .dsh/ext/*.ts',
      desc: 'All real execution — LLM HTTP providers, base file/shell tools, permissions, agent loop, UI, watchers, MCP, and markdown loaders — lives here.',
      points: [
        'Each plugin is a Cordis Fiber; if one non-critical plugin fails, it is reported while healthy plugins keep running.',
        'Any non-required plugin can be hot-unloaded via /plugins off <name> and re-enabled via /plugins on <name>.',
        'Loop behaviors (loop-guard, completion-gate) never modify the loop body; they attach via ctx.agent.registerTurnHook.',
      ],
    },
    agentLoop: {
      title: 'Agent Loop Service (agent-loop)',
      file: 'src/plugins/agent-loop.ts · ctx.agent',
      desc: 'Powers both the main session and isolated subagents through the same runLoop() engine; registers built-in build and plan modes.',
      points: [
        'Calls llm.route() once per turn and pins the chosen model for the whole turn (D-48).',
        'Executes consecutive read-only or task tool calls in parallel via Promise.all while recording results in original call order (D-80).',
        'Recovers automatically from finishReason=length output truncation with up to 2 harness nudges (D-86).',
      ],
    },
    turnHooks: {
      title: 'Turn Hooks: loop-guard & completion-gate',
      file: 'src/plugins/agent/loop-guard.ts · completion-gate.ts',
      desc: 'Independent plugins that prevent infinite retries and unverified early stops without polluting agent-loop.',
      points: [
        'loop-guard (D-77/D-88): skips repeated calls when workspace fingerprint is unchanged; breaks 3 consecutive skips with tools: undefined.',
        'completion-gate (D-78): nudges up to twice via beforeFinish when source files changed without a passing verification check.',
        'Every intervention logs { t: "note", kind } to log.jsonl for transparent observability and benchmarking.',
      ],
    },
    contextPlugins: {
      title: 'Context Engineering Pipeline (context/*)',
      file: 'src/plugins/context/*.ts · ctx.context',
      desc: 'Transforms tool results, builds cache-safe request views, and handles overflow compaction without mutating raw history.',
      points: [
        'tool-result: secret-masker (order 5) → truncate (head+tail preserved, full raw output saved to ctx.tmp).',
        'prepare: prune (summarizes old large outputs) → state-injector → task-state (appended to trailing tool message only when stuck, D-89).',
        'overflow: compact-summary produces a task-oriented summary tagged origin: "harness" (D-81/D-85).',
      ],
    },
    permissions: {
      title: 'Fail-Closed Permission Gate (permissions)',
      file: 'src/plugins/permissions.ts (D-63)',
      desc: 'Mandatory plugin that cannot be disabled with /plugins off. Evaluates a 7-step rule chain on every tool call.',
      points: [
        'Fail-closed safety: if permissions fails to load, every tool not exclusively tagged read is rejected even under -p --yes.',
        'write_file/edit_file inside session ctx.tmp auto-approve after strict realpath containment verification (D-41).',
        'Shell auto-approval applies only to simple commands; chained commands (&&, |, ;) always fall back to interactive approval (D-72).',
      ],
    },
    toolsBase: {
      title: 'Base File & Shell Tools (tools-base)',
      file: 'src/plugins/tools-base.ts',
      desc: 'Registers shell, read_file, write_file, edit_file, list_dir, grep, and find_files.',
      points: [
        'Tool errors never throw uncaught exceptions; they return isError: true with actionable English guidance telling the model the next step (D-75).',
        'EPERM/EACCES/EROFS write errors explicitly point the model to workspace relative paths and ctx.tmp.root (D-86).',
        'Model receives English content while terminal UI shows concise display text.',
      ],
    },
    llmProviders: {
      title: 'LLM Providers & Capability Router',
      file: 'src/plugins/llm/{ollama,bifrost,openai-compat,openrouter,router,vision}.ts',
      desc: 'Each provider is an isolated plugin; OpenAI-compatible endpoints share openai-wire.ts.',
      points: [
        'Code never names a concrete model; it declares needs: ["tools"], prefer: ["reasoning"], or require: ["local"].',
        'Thinking models preserve, mask, and round-trip reasoning_content across multi-turn tool calls (D-87).',
        'API keys never live in config JSON; only env var names (apiKeyEnv) are stored, and loaded keys register with ctx.secrets.',
      ],
    },
    loaders: {
      title: 'Dynamic Loaders (loaders/*)',
      file: 'src/plugins/loaders/{ext,skills,md-agents,md-commands,mcp}.ts',
      desc: 'Discovers user and project extensions under .dsh/ at runtime.',
      points: [
        'ext.ts dynamically imports .dsh/ext/*.ts even inside a compiled single-file binary.',
        'skills.ts indexes SKILL.md metadata into the system prompt and loads bodies on demand via the skill tool.',
        'mcp.ts bridges stdio MCP servers so external tools inherit full permissions, masking, and truncation.',
      ],
    },
    watchers: {
      title: 'Background Watchers & Shared Local Web (D-44, D-45)',
      file: 'src/plugins/{watch,web,notify,store,dashboard}.ts',
      desc: 'Plugins never open raw setInterval loops or HTTP servers; they share managed core services.',
      points: [
        'ctx.watch skips overlapping ticks, applies error backoff, and exposes /watch pause|off|on.',
        'ctx.web serves all plugin UIs on 127.0.0.1 with bearer/query token, Host/Origin CSRF checks, and per-response CSP script nonces (D-74).',
        'ctx.notify defers terminal alerts during an active agent turn and supports cooldown deduplication + quiet hours.',
      ],
    },
    core: {
      title: 'Layer 2 · Isolated Pure Core (src/core/)',
      file: 'src/core/*.ts',
      desc: 'Contains strictly TypeScript interfaces, abstract service contracts, and in-memory registries. Zero I/O allowed.',
      points: [
        'No node:fs, node:child_process, fetch/HTTP, terminal I/O, or agent loop may enter src/core/.',
        'Enables sub-millisecond deterministic unit testing without disk or network dependencies.',
        'Disk implementations live in config-fs.ts; network implementations live in plugins/llm/*.ts.',
      ],
    },
    coreTools: {
      title: 'ToolRegistry (ctx.tools)',
      file: 'src/core/registry.ts',
      desc: 'Tool registration, profile ∩ mode policy filtering, JSON schema validation, and the invoke pipeline.',
      points: [
        'Policy rule: all tags must match, allow list restricts if present, and deny always takes precedence.',
        'invoke pipeline: policy → schema validation → permission gate → tool:before → execute → tool:after.',
        'Every registration uses ctx.effect so disabling a plugin drops its tools automatically.',
      ],
    },
    coreLlm: {
      title: 'LLMService (ctx.llm)',
      file: 'src/core/llm.ts',
      desc: 'Provider registry, unified model catalog, router hook, stream assembly, and pre-stream retry/timeout handling.',
      points: [
        'Retries 5xx and 429 up to twice with backoff before any stream event arrives; never retries mid-stream disconnects.',
        'waitForDiscoveryIfNeeded cleans up its timeout with clearTimeout + unref() (no 3s exit hang).',
        'require: ["local"] trusts only provider-verified local flags; forged router.json entries cannot spoof it.',
      ],
    },
    coreSecrets: {
      title: 'SecretRegistry (ctx.secrets · D-52)',
      file: 'src/core/secrets.ts',
      desc: 'In-memory secret registry masking all registered values across messages, tool outputs, logs, and files (~488 MB/s).',
      points: [
        'Populated by LLM providers, identity.json secret fields, and MCP secretEnv values.',
        'Automatically applied before writing log.jsonl, ctx.tmp, ctx.store, and REPL history.',
        'Ignores values shorter than 4 characters to prevent false-positive redactions.',
      ],
    },
    coreSession: {
      title: 'Config, Tmp & Session Contracts',
      file: 'src/core/{config,tmp,session}.ts → plugins/config-fs.ts',
      desc: 'Layered config merging, session-scoped temp workspace (ctx.tmp), and append-only session journal (ctx.session).',
      points: [
        'Config precedence: defaults ← ~/.dev-shell-harness ← ./.dsh (deep-merged objects, replaced arrays).',
        'ctx.tmp prevents plugins from littering the workspace or OS /tmp directory (D-41).',
        'ctx.session.append({ sync: true }) durably fsyncs tool-start and tool-end entries (D-47).',
      ],
    },
    corePlugins: {
      title: 'PluginManager, AgentRegistry & CommandRegistry',
      file: 'src/core/{plugins,agents,commands}.ts',
      desc: 'Plugin catalog & hot toggle, primary/subagent registry, and slash command dispatcher.',
      points: [
        'PluginManager always mounts plugins onto the root Context, decoupled from whichever plugin ran the command.',
        'Never touches Cordis private fields; tracks status via internal/status events.',
        'Primary agents define working modes (plan/build); subagents run in isolated memory stores (explorer/reviewer/test-investigator).',
      ],
    },
    cordis: {
      title: 'Layer 1 · Cordis v4 Micro-Kernel',
      file: 'node_modules/cordis',
      desc: 'Provides dependency injection (inject), hierarchical Fiber lifecycles, and automatic resource disposal (effect).',
      points: [
        'Uses Cordis v4 ctx.use(plugin) instead of legacy ctx.plugin.',
        'Inside a Service, this.ctx is caller-scoped to the plugin invoking the method.',
        'Disposing a plugin fiber automatically tears down every tool, command, watcher, and web route it registered.',
      ],
    },
    cordisEffect: {
      title: 'Leak-Free Hot-Unload via ctx.effect()',
      file: 'Cordis v4 Fiber Lifecycle',
      desc: 'Every registration API wraps add/remove inside this.ctx.effect(() => { add(); return () => remove(); }).',
      points: [
        'Any plugin creating its own timer, child process, or file watcher wraps cleanup inside ctx.effect().',
        '/plugins off <name> disposes all registered effects in reverse order.',
        'No module-level global state ensures /plugins off → /plugins on reloads cleanly.',
      ],
    },
    cordisInject: {
      title: 'inject Declarations & Shared Services (D-42)',
      file: 'Cordis Service & inject: [...] as const',
      desc: 'A plugin\'s apply(ctx) executes only once all declared services are active.',
      points: [
        'Shared resources (e.g., databases) live in one provider service; consumer plugins simply inject: ["db"].',
        'Credentials and connection pools stay encapsulated in the provider; consumers never see secrets.',
        'In Cordis v4, inject is a flat array of service names: inject: ["tools", "config", "tmp"] as const.',
      ],
    },
  };

  const archInspector = document.getElementById('archInspector');
  const renderArchInspector = (key) => {
    const item = ARCH_DATA[key] || ARCH_DATA.bootstrap;
    archInspector.innerHTML = `
      <h3 style="margin-top:0;margin-bottom:4px;">${item.title}</h3>
      <div class="inspector-file">${item.file}</div>
      <p style="margin:0 0 8px;font-size:14px;color:var(--text-muted);">${item.desc}</p>
      <ul>${item.points.map((p) => `<li>${p}</li>`).join('')}</ul>
    `;
  };
  renderArchInspector('bootstrap');

  const archStack = document.getElementById('archStack');
  archStack.addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    const layer = e.target.closest('.arch-layer');
    if (chip) {
      e.stopPropagation();
      archStack.querySelectorAll('.chip').forEach((c) => c.classList.remove('active'));
      archStack.querySelectorAll('.arch-layer').forEach((l) => l.classList.remove('selected'));
      chip.classList.add('active');
      if (layer) layer.classList.add('selected');
      renderArchInspector(chip.dataset.service);
      return;
    }
    if (layer) {
      archStack.querySelectorAll('.chip').forEach((c) => c.classList.remove('active'));
      archStack.querySelectorAll('.arch-layer').forEach((l) => l.classList.remove('selected'));
      layer.classList.add('selected');
      renderArchInspector(layer.dataset.layer);
    }
  });

  /* =========================================================================
   * 3. Decision Wizard ("Which One Should I Build?")
   * ========================================================================= */
  const WIZARD_MAP = {
    skill: {
      title: 'Create a Skill (SKILL.md)',
      path: '~/.dev-shell-harness/skills/<name>/SKILL.md   or   ./.dsh/skills/<name>/SKILL.md',
      why: 'Only the name and a one-line summary sit in the system prompt; the model calls the skill tool to load full instructions only when needed. Quick scaffold: /skills new <name>.',
    },
    tool: {
      title: 'Register a Tool inside an External Plugin (ctx.tools.register)',
      path: '~/.dev-shell-harness/ext/<name>.ts   or   ./.dsh/ext/<name>.ts',
      why: 'Best for fast, deterministic operations with concise outputs. Tag it accurately (read/write/exec/network) so permissions and D-80 parallel reads work automatically.',
    },
    subagent: {
      title: 'Define a Markdown Subagent (mode: subagent)',
      path: '~/.dev-shell-harness/agents/<name>.md   or   ./.dsh/agents/<name>.md',
      why: 'Runs in an isolated memory store (e.g., reading 30 files) and returns only a concise report to the main conversation. Callable in parallel via the task tool.',
    },
    cmd: {
      title: 'Write a Markdown Command (.dsh/commands/<name>.md)',
      path: '~/.dev-shell-harness/commands/<name>.md   or   ./.dsh/commands/<name>.md',
      why: 'Expands $ARGUMENTS when the user runs /<name> args. Adding subagent: reviewer in frontmatter launches that subagent directly in an isolated context.',
    },
    watcher: {
      title: 'Build a Watcher Plugin (ctx.watch + ctx.notify + ctx.web)',
      path: '~/.dev-shell-harness/ext/<name>.ts',
      why: 'Runs periodically outside the agent loop (D-44). Switching between plan and build modes does not affect it; manage anytime via /watch pause|off|on.',
    },
    plugin: {
      title: 'Build a Full External TypeScript Plugin (.dsh/ext/<name>.ts)',
      path: '~/.dev-shell-harness/ext/<name>.ts   or   ./.dsh/ext/<name>.ts',
      why: 'Bundles custom tools, slash commands, header widgets, local web routes, and typed config (ctx.config.load) in one file with leak-free /plugins off hot-unload.',
    },
    mcp: {
      title: 'Register an MCP Server (mcp.json)',
      path: '~/.dev-shell-harness/plugins/mcp.json   or   ./.dsh/plugins/mcp.json',
      why: 'Bridges external stdio MCP server tools directly into ctx.tools with full permission checks, secret masking (secretEnv), and output truncation.',
    },
  };

  const wizSelect = document.getElementById('wizNeed');
  const wizResult = document.getElementById('wizardResult');
  const renderWizard = () => {
    const w = WIZARD_MAP[wizSelect.value];
    wizResult.innerHTML = `
      <div style="font-weight:700;font-size:15px;margin-bottom:4px;">→ Recommendation: ${w.title}</div>
      <div style="font-family:var(--font-mono);font-size:12px;margin-bottom:8px;">${w.path}</div>
      <div style="font-size:13.5px;">${w.why}</div>
    `;
  };
  wizSelect.addEventListener('change', renderWizard);
  renderWizard();

  /* =========================================================================
   * 4. Permissions & 3-Layer Authority Simulator
   * ========================================================================= */
  const PERM_CALLS = {
    read_src: { name: 'read_file', subject: 'src/index.ts', tags: ['read'], deny: false, tmpWrite: false, allowRule: false },
    read_ssh: { name: 'read_file', subject: '~/.ssh/id_rsa', tags: ['read'], deny: true, denyReason: 'Matched deny rule: read_file:*/.ssh/*', tmpWrite: false, allowRule: false },
    write_tmp: { name: 'write_file', subject: '~/.dev-shell-harness/sessions/.../tmp/a.py', tags: ['write'], deny: false, tmpWrite: true, allowRule: false },
    edit_src: { name: 'edit_file', subject: 'src/app.ts', tags: ['write'], deny: false, tmpWrite: false, allowRule: false },
    shell_git: { name: 'shell', subject: 'git status', tags: ['exec'], deny: false, tmpWrite: false, allowRule: true },
    shell_pipe: { name: 'shell', subject: 'git status && rm -rf /tmp/x', tags: ['exec'], deny: false, tmpWrite: false, allowRule: false, compound: true },
    task_exp: { name: 'task', subject: 'explorer', tags: ['agent'], deny: false, tmpWrite: false, allowRule: false },
  };

  const permProfile = document.getElementById('permProfile');
  const permMode = document.getElementById('permMode');
  const permCall = document.getElementById('permCall');
  const permModeRun = document.getElementById('permModeRun');
  const permSteps = document.getElementById('permSteps');

  const evaluatePerm = () => {
    const prof = permProfile.value;
    const mode = permMode.value;
    const call = PERM_CALLS[permCall.value];
    const run = permModeRun.value;

    const allRead = call.tags.every((t) => t === 'read');
    const autoTags = ['read', 'agent', 'memory'];
    const allAutoTag = call.tags.every((t) => autoTags.includes(t));

    const profOk = prof === 'default' || allRead;
    const s1 = profOk
      ? { cls: 'pass', badge: 'PASS', msg: `<code>${prof}</code> profile allows tags <code>[${call.tags.join(', ')}]</code>.` }
      : { cls: 'block', badge: 'BLOCKED', msg: `<code>review</code> profile only allows <code>tags: [read]</code>. This tool is never even exposed to the model!` };

    let s2;
    if (!profOk) {
      s2 = { cls: 'block', badge: 'SKIPPED', msg: 'Blocked at the profile boundary before reaching mode filtering.' };
    } else if (mode === 'plan' && !allRead && !call.tags.includes('agent')) {
      s2 = { cls: 'block', badge: 'BLOCKED', msg: '<code>plan</code> mode is read-only; write and shell tools are hidden.' };
    } else {
      s2 = { cls: 'pass', badge: 'PASS', msg: `<code>${mode}</code> mode permits <code>${call.name}</code>.` };
    }

    let s3;
    if (!profOk || s2.cls === 'block') {
      s3 = { cls: 'block', badge: 'NOT REACHED', msg: 'Eliminated by an earlier authority layer.' };
    } else if (call.deny) {
      s3 = { cls: 'block', badge: '1. DENY → REJECT', msg: `${call.denyReason}. Returns <code>isError: true</code> to the model without crashing the loop.` };
    } else if (call.tmpWrite) {
      s3 = { cls: 'pass', badge: '2. TMP → ALLOW', msg: '<code>ctx.tmp.contains(realpath)</code> is true and <code>autoApproveTmpWrites</code> is enabled (D-41).' };
    } else if (allAutoTag) {
      s3 = { cls: 'pass', badge: '3. AUTO-TAG → ALLOW', msg: `All tool tags (<code>${call.tags.join(', ')}</code>) belong to <code>autoApproveTags</code>.` };
    } else if (call.allowRule) {
      s3 = { cls: 'pass', badge: '4. ALLOW → ALLOW', msg: 'Simple shell command (no chains/pipes) matched default <code>shell:git status</code> allow rule (D-72).' };
    } else if (run === 'yes') {
      s3 = { cls: 'pass', badge: '5. --YES → ALLOW', msg: `${call.compound ? 'Compound shell bypassed allow rules, but ' : ''}<code>--yes</code> flag approved execution.` };
    } else if (run === 'noninteractive') {
      s3 = { cls: 'block', badge: '6. HEADLESS → REJECT', msg: 'Cannot prompt interactively ("add to allow list or pass --yes").' };
    } else {
      s3 = { cls: 'ask', badge: '7. PROMPT USER', msg: `${call.compound ? 'Compound shell commands bypass allow rules (D-72)! ' : ''}Opens confirmation panel: <strong>[Y]es / [n]o / [s]ession allow</strong>.` };
    }

    permSteps.innerHTML = [
      { title: 'Layer 1 · Profile Policy', ...s1 },
      { title: 'Layer 2 · Active Mode', ...s2 },
      { title: 'Layer 3 · Permission Gate (D-63)', ...s3 },
    ].map((st) => `
      <div class="perm-stage ${st.cls}">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:6px;">
          <strong>${st.title}</strong>
          <span class="pill">${st.badge}</span>
        </div>
        <div>${st.msg}</div>
      </div>
    `).join('');
  };

  [permProfile, permMode, permCall, permModeRun].forEach((el) => el.addEventListener('change', evaluatePerm));
  evaluatePerm();

  /* =========================================================================
   * 5. Interactive Agent Loop (runLoop) Simulator
   * ========================================================================= */
  const PSEUDO_LINES = [
    '01  system ← buildStaticSystemPrompt(agent)',
    '02  model  ← llm.route(needs, prefer, estTokens)   // fixed for entire turn',
    '03  ledger ← new TurnLedger(workspace)             // epoch = 0, stuck = 0',
    '04  FOR step = 1 TO maxSteps:',
    '05    view ← prepareContextView(history, ledger)   // prune → vision → task-state',
    '06    resp ← llm.chat(model, system, view, forcedFinal ? NONE : tools)',
    '07    IF resp.toolCalls IS EMPTY:',
    '08      IF finishReason=="length": nudge("output-truncated") → CONTINUE',
    '09      IF !forcedFinal AND (nudge ← hooks.beforeFinish(ledger)): CONTINUE',
    '10      RETURN Done(resp.text)',
    '11    batches ← groupToolCalls(resp.toolCalls)     // read[] & task[] parallel (D-80)',
    '12    FOR batch IN batches:',
    '13      IF ans ← hooks.beforeTool(call, ledger): SKIP(isError=true)  // loop-guard',
    '14      ELSE: logSync("tool-start") → raw ← tools.invoke(call)',
    '15      processed ← secretMask(truncate(raw))      // full output to ctx.tmp',
    '16      changed   ← detectWorkspaceChanges(ledger) // file change → epoch++',
    '17      processed ← hooks.afterTool(record, ledger)// repeat / loop-break check',
    '18      logSync("tool-end") → history.append(toolMsg)',
    '19    IF ledger.finalAnswerRequested: forcedFinal ← true → nudge("loop-break")',
  ];

  const SCENARIOS = {
    healthy: [
      {
        lines: [1, 2, 3],
        stepEpoch: '0 / 0',
        stuck: 0,
        cache: '—',
        changed: 'none',
        tools: 'all (read, write, exec, task)',
        narration: '<strong>Turn Initialization:</strong> Static system prompt is assembled, <code>llm.route()</code> picks the model once for the whole turn, and <code>TurnLedger</code> snapshots the initial workspace fingerprint (<code>epoch = 0</code>).',
        logs: [{ cls: 'ok', txt: '{"t":"session","mode":"build","model":"deepseek-flash"}' }],
      },
      {
        lines: [4, 5, 6],
        stepEpoch: '1 / 0',
        stuck: 0,
        cache: '0% (first req)',
        changed: 'none',
        tools: 'all',
        narration: '<strong>Step 1 — Model Call:</strong> Because this is a healthy early step, <code>&lt;task-state&gt;</code> is omitted (D-85/D-89). The model emits two read-only calls: <code>[read_file, grep]</code>.',
        logs: [{ cls: 'tool', txt: 'LLM → tool_calls: [read_file("src/auth.ts"), grep("verifyToken")]' }],
      },
      {
        lines: [11, 12, 14, 15, 18],
        stepEpoch: '1 / 0',
        stuck: 0,
        cache: '0%',
        changed: 'none',
        tools: 'all',
        narration: '<strong>Parallel Read Batch (D-80):</strong> Both calls are tagged exclusively <code>read</code>, so they execute concurrently via <code>Promise.all</code>; results and <code>tool-end</code> entries still commit deterministically in original call order.',
        logs: [
          { cls: 'tool', txt: '{"t":"tool-start","tool":"read_file","sync":true}' },
          { cls: 'tool', txt: '{"t":"tool-start","tool":"grep","sync":true}' },
          { cls: 'ok', txt: '{"t":"tool-end","tool":"read_file"} · {"t":"tool-end","tool":"grep"}' },
        ],
      },
      {
        lines: [5, 6, 14, 16, 18],
        stepEpoch: '2 / 1',
        stuck: 0,
        cache: '94.2%',
        changed: 'src/auth.ts',
        tools: 'all',
        narration: '<strong>Step 2 — Focused Edit:</strong> Model calls <code>edit_file("src/auth.ts")</code>. Prefix is untouched → <strong>94.2% KV cache hit</strong>. Workspace fingerprint detects the modification → <code>epoch: 0 → 1</code>.',
        logs: [
          { cls: 'tool', txt: '{"t":"tool-start","tool":"edit_file","args":"src/auth.ts"}' },
          { cls: 'ok', txt: '{"t":"tool-end","tool":"edit_file","changed":["src/auth.ts"],"epoch":1}' },
        ],
      },
      {
        lines: [5, 6, 14, 15, 18],
        stepEpoch: '3 / 1',
        stuck: 0,
        cache: '97.6%',
        changed: 'src/auth.ts',
        tools: 'all',
        narration: '<strong>Step 3 — Verification:</strong> Model runs <code>shell("bun test")</code>, tests pass (<code>exit 0</code>). <code>TurnLedger</code> records a passing check after the latest edit.',
        logs: [
          { cls: 'tool', txt: '{"t":"tool-start","tool":"shell","args":"bun test"}' },
          { cls: 'ok', txt: '{"t":"tool-end","tool":"shell","exit":0,"summary":"12 pass"}' },
        ],
      },
      {
        lines: [7, 9, 10],
        stepEpoch: '4 / 1',
        stuck: 0,
        cache: '98.5%',
        changed: 'src/auth.ts',
        tools: 'all',
        narration: '<strong>Step 4 — Clean Finish:</strong> Model responds without tool calls. <code>completion-gate.beforeFinish</code> sees a passing post-edit check and lets the turn finish cleanly → <code>Done</code>!',
        logs: [{ cls: 'ok', txt: '{"t":"message","role":"assistant","text":"Fixed and verified (12 tests pass)."}' }],
      },
    ],
    loopguard: [
      {
        lines: [4, 6, 14, 17, 18],
        stepEpoch: '2 / 0',
        stuck: 1,
        cache: '95.1%',
        changed: 'none',
        tools: 'all',
        narration: '<strong>Repeat Detection (D-77):</strong> Model re-ran the same failing <code>shell("pytest")</code> without modifying any file (<code>epoch=0</code>). <code>loop-guard.afterTool</code> attaches a repeat warning and increments <code>stuck = 1</code>.',
        logs: [
          { cls: 'err', txt: '{"t":"tool-end","tool":"shell","isError":true,"output":"0.008s FAILED"}' },
          { cls: 'note', txt: '{"t":"note","kind":"repeat","step":2,"detail":"shell pytest"}' },
        ],
      },
      {
        lines: [13, 17, 18],
        stepEpoch: '3 / 0',
        stuck: 2,
        cache: '96.8%',
        changed: 'none',
        tools: 'all',
        narration: '<strong>Noise-Tolerant Skip on 3rd Call (D-88):</strong> Even if test output differed by 1 ms (<code>0.008s</code> vs <code>0.007s</code>), <code>beforeTool</code> short-circuits the call without running it and returns <code>isError: true</code>.',
        logs: [
          { cls: 'note', txt: '{"t":"note","kind":"skip","step":3,"detail":"skipped without running"}' },
          { cls: 'err', txt: '{"t":"tool-end","tool":"shell","skipped":true,"isError":true}' },
        ],
      },
      {
        lines: [13, 17, 19],
        stepEpoch: '5 / 0',
        stuck: 4,
        cache: '97.9%',
        changed: 'none',
        tools: 'NONE (loop-break active!)',
        narration: '<strong>3 Consecutive Skips → <code>loop-break</code> (D-88):</strong> After 3 skipped calls in a row with no real tool execution, <code>loop-guard</code> invokes <code>turn.requestFinalAnswer()</code> and sets <code>forcedFinal = true</code>.',
        logs: [
          { cls: 'note', txt: '{"t":"note","kind":"loop-break","step":5,"detail":"maxConsecutiveSkips=3"}' },
          { cls: 'note', txt: 'harness user msg: "Stop repeating; summarize current findings"' },
        ],
      },
      {
        lines: [6, 7, 10],
        stepEpoch: '6 / 0',
        stuck: 4,
        cache: '98.2%',
        changed: 'none',
        tools: 'NONE (tools: undefined)',
        narration: '<strong>Forced Clean Summary:</strong> Next request sends <code>tools: undefined</code>, forcing the model to summarize its current findings and exit cleanly (zero infinite loops!).',
        logs: [{ cls: 'ok', txt: 'RETURN Done("Summary of findings and blockers...")' }],
      },
    ],
    gate: [
      {
        lines: [4, 6, 14, 16, 18],
        stepEpoch: '2 / 1',
        stuck: 0,
        cache: '95.4%',
        changed: 'src/parser.ts',
        tools: 'all',
        narration: '<strong>Source Edited, No Tests Run:</strong> Model edits <code>src/parser.ts</code> (<code>epoch = 1</code>) and tries to finish immediately without running any check.',
        logs: [{ cls: 'ok', txt: '{"t":"tool-end","tool":"edit_file","changed":["src/parser.ts"]}' }],
      },
      {
        lines: [7, 9],
        stepEpoch: '3 / 1',
        stuck: 0,
        cache: '96.9%',
        changed: 'src/parser.ts',
        tools: 'all',
        narration: '<strong><code>completion-gate.beforeFinish</code> Fires (D-78):</strong> Detects modified source code with no subsequent check command and appends an <code>origin: "harness"</code> nudge.',
        logs: [
          { cls: 'note', txt: '{"t":"note","kind":"verification-missing","step":3}' },
          { cls: 'note', txt: 'harness user msg: "You modified src/parser.ts without running checks..."' },
        ],
      },
      {
        lines: [6, 14, 18],
        stepEpoch: '4 / 1',
        stuck: 0,
        cache: '97.5%',
        changed: 'src/parser.ts',
        tools: 'all',
        narration: '<strong>Verification Runs:</strong> Prompted by the gate, the model executes <code>shell("npm test")</code>, catches a real typo, fixes it, and re-runs until green.',
        logs: [{ cls: 'ok', txt: '{"t":"tool-end","tool":"shell","args":"npm test","exit":0}' }],
      },
      {
        lines: [7, 9, 10],
        stepEpoch: '5 / 1',
        stuck: 0,
        cache: '98.4%',
        changed: 'src/parser.ts',
        tools: 'all',
        narration: '<strong>Gate Passes → Done:</strong> A passing check now follows the latest edit; <code>beforeFinish</code> approves and the turn concludes.',
        logs: [{ cls: 'ok', txt: 'RETURN Done("Updated src/parser.ts and verified with npm test.")' }],
      },
    ],
    kvcache: [
      {
        lines: [5, 6],
        stepEpoch: '8 / 2',
        stuck: 0,
        cache: '98.1%',
        changed: 'src/a.ts, src/b.ts',
        tools: 'all',
        narration: '<strong>Zero Overhead on Healthy Steps (D-85/D-89):</strong> While <code>stuck === 0</code> and <code>compactions === 0</code>, <code>task-state</code> injects nothing — keeping the prompt prefix 100% intact.',
        logs: [{ cls: 'ok', txt: 'prepare(): task-state skipped (healthy turn) → KV Cache Hit 98.1%' }],
      },
      {
        lines: [13, 17],
        stepEpoch: '9 / 2',
        stuck: 1,
        cache: '98.3%',
        changed: 'src/a.ts, src/b.ts',
        tools: 'all',
        narration: '<strong>Stuck Signal Triggered (<code>stuck = 1</code>):</strong> <code>loop-guard</code> catches a repeat. On the next step, <code>&lt;task-state&gt;</code> will inject a compact status summary.',
        logs: [{ cls: 'note', txt: '{"t":"note","kind":"repeat","step":9} → stuck=1' }],
      },
      {
        lines: [5, 6],
        stepEpoch: '10 / 2',
        stuck: 1,
        cache: '98.6%',
        changed: 'src/a.ts, src/b.ts',
        tools: 'all',
        narration: '<strong><code>D-89</code> Critical Fix:</strong> Instead of appending a synthetic <code>role: "user"</code> message, <code>&lt;task-state&gt;</code> attaches to the end of the <strong>trailing <code>role: "tool"</code> message</strong>. Thinking models (DeepSeek, Nemotron, Qwen3) preserve all prior <code>reasoning_content</code> blocks → <strong>98.6% KV cache hit!</strong>',
        logs: [
          { cls: 'ok', txt: 'prepare(): <task-state> appended to trailing role="tool" message' },
          { cls: 'ok', txt: 'DeepSeek usage: prompt=48,200 · cached=47,525 (98.6% hit!)' },
        ],
      },
    ],
  };

  let curScenario = 'healthy';
  let curIdx = 0;
  let playTimer = null;

  const pseudoBox = document.getElementById('pseudoBox');
  const simNarration = document.getElementById('simNarration');
  const simStepEpoch = document.getElementById('simStepEpoch');
  const simStuck = document.getElementById('simStuck');
  const simCache = document.getElementById('simCache');
  const simChanged = document.getElementById('simChanged');
  const simTools = document.getElementById('simTools');
  const simLogs = document.getElementById('simLogs');
  const simPrev = document.getElementById('simPrev');
  const simNext = document.getElementById('simNext');
  const simPlay = document.getElementById('simPlay');
  const simReset = document.getElementById('simReset');

  const stopAutoPlay = () => {
    if (playTimer) {
      clearInterval(playTimer);
      playTimer = null;
      simPlay.textContent = '▶ Play';
    }
  };

  const renderSim = () => {
    const steps = SCENARIOS[curScenario];
    const st = steps[curIdx];
    pseudoBox.innerHTML = PSEUDO_LINES.map((line, i) => {
      const active = st.lines.includes(i + 1) ? ' active' : '';
      return `<div class="pseudo-line${active}">${line.replace(/</g, '&lt;')}</div>`;
    }).join('');
    simNarration.innerHTML = `<div style="font-size:11px;font-family:var(--font-mono);color:var(--accent);margin-bottom:4px;">STEP ${curIdx + 1} / ${steps.length}</div>${st.narration}`;
    simStepEpoch.textContent = st.stepEpoch;
    simStuck.textContent = String(st.stuck);
    simCache.textContent = st.cache;
    simChanged.textContent = st.changed;
    simTools.textContent = st.tools;

    const allLogs = [];
    for (let k = 0; k <= curIdx; k++) {
      for (const l of steps[k].logs) allLogs.push(l);
    }
    simLogs.innerHTML = allLogs.map((l) => `<div class="log-item ${l.cls}">${l.txt.replace(/</g, '&lt;')}</div>`).join('');
    simLogs.scrollTop = simLogs.scrollHeight;

    simPrev.disabled = curIdx === 0;
    simNext.disabled = curIdx === steps.length - 1;
  };

  document.getElementById('scenarioBtns').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-scenario]');
    if (!btn) return;
    stopAutoPlay();
    curScenario = btn.dataset.scenario;
    curIdx = 0;
    document.querySelectorAll('#scenarioBtns button').forEach((b) => b.classList.toggle('active', b === btn));
    renderSim();
  });

  simPrev.addEventListener('click', () => {
    stopAutoPlay();
    if (curIdx > 0) { curIdx -= 1; renderSim(); }
  });
  simNext.addEventListener('click', () => {
    stopAutoPlay();
    if (curIdx < SCENARIOS[curScenario].length - 1) { curIdx += 1; renderSim(); }
  });
  simReset.addEventListener('click', () => {
    stopAutoPlay();
    curIdx = 0;
    renderSim();
  });
  simPlay.addEventListener('click', () => {
    if (playTimer) {
      stopAutoPlay();
      return;
    }
    if (curIdx >= SCENARIOS[curScenario].length - 1) curIdx = 0;
    renderSim();
    simPlay.textContent = '⏸ Pause';
    playTimer = setInterval(() => {
      if (curIdx < SCENARIOS[curScenario].length - 1) {
        curIdx += 1;
        renderSim();
      } else {
        stopAutoPlay();
      }
    }, 1800);
  });
  renderSim();

  /* =========================================================================
   * 6. KV Cache Before vs After (D-89) Visualizer
   * ========================================================================= */
  const kvBtnAfter = document.getElementById('kvBtnAfter');
  const kvBtnBefore = document.getElementById('kvBtnBefore');
  const kvBadge = document.getElementById('kvBadge');
  const kvExplanation = document.getElementById('kvExplanation');
  const kvStream = document.getElementById('kvStream');

  const renderKv = (mode) => {
    kvBtnAfter.classList.toggle('active', mode === 'after');
    kvBtnBefore.classList.toggle('active', mode === 'before');
    if (mode === 'after') {
      kvBadge.className = 'pill green';
      kvBadge.textContent = 'KV Cache Hit: 98.5% · 0 resets';
      kvExplanation.innerHTML = '<strong>Current dsh (D-89):</strong> <code>&lt;task-state&gt;</code> attaches to the end of the <strong>trailing <code>tool</code> message</strong> instead of opening a new <code>user</code> turn. Every prior <code>reasoning_content</code> block stays byte-identical!';
      kvStream.innerHTML = `
        <div class="msg-block cached"><span><strong>system</strong> · Static prompt + tool schemas + env-info</span><span class="pill green">CACHE HIT</span></div>
        <div class="msg-block cached"><span><strong>user</strong> · Task instruction + frozen <code>&lt;state&gt;</code></span><span class="pill green">CACHE HIT</span></div>
        <div class="msg-block cached"><span><strong>assistant</strong> · <code>reasoning_content</code> + <code>tool_calls</code> (Steps 1..11)</span><span class="pill green">CACHE HIT (preserved)</span></div>
        <div class="msg-block tail"><span><strong>tool</strong> · Latest tool output + <code>&lt;task-state&gt;</code> (appended to tail)</span><span class="pill blue">Only new tail computed</span></div>
      `;
    } else {
      kvBadge.className = 'pill red';
      kvBadge.textContent = 'KV Cache: 19,008 → 0 (Reset!)';
      kvExplanation.innerHTML = '<strong>Old Approach:</strong> Appending a synthetic <code>role: "user"</code> message at step 12 causes Jinja chat templates on thinking models (DeepSeek, Nemotron, Qwen3) to strip all prior <code>reasoning_content</code> blocks, breaking the prefix and resetting KV cache to 0!';
      kvStream.innerHTML = `
        <div class="msg-block cached"><span><strong>system</strong> · Static prompt + tool schemas</span><span class="pill green">CACHE HIT</span></div>
        <div class="msg-block cached"><span><strong>user</strong> · Task instruction</span><span class="pill green">CACHE HIT</span></div>
        <div class="msg-block miss"><span><strong>assistant</strong> · <s><code>reasoning_content</code></s> STRIPPED by chat template!</span><span class="pill red">PREFIX BROKEN · CACHE MISS</span></div>
        <div class="msg-block miss"><span><strong>user (synthetic!)</strong> · <code>&lt;task-state&gt;</code> started a new user turn</span><span class="pill red">FULL CONTEXT RECOMPUTED</span></div>
      `;
    }
  };
  kvBtnAfter.addEventListener('click', () => renderKv('after'));
  kvBtnBefore.addEventListener('click', () => renderKv('before'));
  renderKv('after');

  /* =========================================================================
   * 7. Extension Scaffold Generator
   * ========================================================================= */
  let curExt = 'plugin';
  const extName = document.getElementById('extName');
  const extDesc = document.getElementById('extDesc');
  const extMetaNote = document.getElementById('extMetaNote');
  const extFilePath = document.getElementById('extFilePath');
  const extCode = document.getElementById('extCode');
  const copyExtBtn = document.getElementById('copyExtBtn');

  const safeSlug = (s) => (s || 'my-ext').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'my-ext';
  const safeSnake = (s) => safeSlug(s).replace(/-/g, '_');

  const buildExtTemplate = (kind, rawName, rawDesc) => {
    const slug = safeSlug(rawName);
    const snake = safeSnake(rawName);
    const desc = (rawDesc || 'Custom dsh extension').replace(/"/g, '\\"');

    if (kind === 'plugin') {
      return {
        path: `~/.dev-shell-harness/ext/${slug}.ts   (or project-local: ./.dsh/ext/${slug}.ts)`,
        note: '<strong>External TypeScript Plugin:</strong> Loads dynamically even inside a compiled single binary. All registrations clean up via <code>ctx.effect</code>; <code>/plugins off ' + slug + '</code> hot-unloads cleanly.',
        code: `import type { Context } from 'cordis'

export default {
  name: '${slug}',
  inject: ['tools', 'commands', 'config', 'ui'] as const,
  apply(ctx: Context) {
    // 1) Per-plugin config: defaults <- ~/.dev-shell-harness <- ./.dsh
    const cfg = ctx.config.load('${slug}', {
      maxItems: 10,
    })

    // 2) Model-callable tool (snake_case)
    ctx.tools.register({
      name: '${snake}_check',
      description: '${desc}',
      parameters: {
        type: 'object',
        properties: {
          target: { type: 'string', description: 'Relative path to inspect' },
        },
        required: ['target'],
      },
      tags: ['read'], // Read-only: auto-approved & D-80 parallel eligible
      subject: (args) => String(args.target ?? ''),
      async execute(args) {
        const full = ctx.config.resolvePath(String(args.target))
        return {
          content: \`Inspected \${full} (limit=\${cfg.maxItems})\`,
          display: \`Inspected: \${args.target}\`,
        }
      },
    })

    // 3) User slash command
    ctx.commands.register({
      name: '${slug}',
      description: '${desc}',
      run: () => {
        ctx.ui.success(\`[${slug}] active (maxItems=\${cfg.maxItems})\`)
      },
    })
  },
}`,
      };
    }

    if (kind === 'skill') {
      return {
        path: `~/.dev-shell-harness/skills/${slug}/SKILL.md   (quick scaffold: /skills new ${slug})`,
        note: '<strong>On-Demand Skill:</strong> Only the name and one-line description appear in the initial system prompt. When relevant, the model calls <code>skill("${slug}")</code> to read the full body.',
        code: `---
name: ${slug}
description: ${desc}
---

# ${slug}

This guide is loaded by the model only when matching tasks occur.

## Steps
1. Inspect existing files first with \`list_dir\` and \`grep\`.
2. Apply minimal, focused changes using \`edit_file\`.
3. Run project tests and remove any temporary workspace files before finishing.

## Checklist
- No secrets or credentials written to files.
- Unrelated files left untouched.`,
      };
    }

    if (kind === 'agent') {
      return {
        path: `~/.dev-shell-harness/agents/${slug}.md   (or project-local: ./.dsh/agents/${slug}.md)`,
        note: '<strong>Markdown Subagent:</strong> Executes in an isolated memory store and returns only a concise report to the main session. Callable via <code>task(agent: "${slug}", prompt: "...")</code>.',
        code: `---
description: ${desc}
mode: subagent
tools: { tags: [read, exec] }
prefer: [fast]
maxSteps: 15
---

You are the \`${slug}\` specialist subagent.
Inspect the repository thoroughly without modifying any files.
Return a concise, structured report with exact \`path:line\` references
and concrete next actions for the main agent.`,
      };
    }

    if (kind === 'command') {
      return {
        path: `~/.dev-shell-harness/commands/${slug}.md   (usage: /${slug} <args>)`,
        note: '<strong>Markdown Command:</strong> Expands <code>$ARGUMENTS</code> with the user\'s input. Setting <code>subagent:</code> launches that subagent in an isolated context instead of the main chat.',
        code: `---
description: ${desc}
usage: <target-path-or-topic>
subagent: reviewer
---

Inspect the requested scope and report findings as \`file:line\`:
$ARGUMENTS`,
      };
    }

    if (kind === 'mcp') {
      return {
        path: `~/.dev-shell-harness/plugins/mcp.json   (or project-local: ./.dsh/plugins/mcp.json)`,
        note: '<strong>MCP Stdio Bridge:</strong> External server tools inherit full <code>dsh</code> permissions, <code>secret-masker</code>, and output truncation. <code>secretEnv</code> values are masked automatically.',
        code: `{
  "servers": {
    "${slug}": {
      "command": "npx",
      "args": ["-y", "@example/${slug}-mcp"],
      "env": {
        "LOG_LEVEL": "warn"
      },
      "secretEnv": {
        "API_TOKEN": "MY_SERVICE_TOKEN"
      }
    }
  }
}`,
      };
    }

    return {
      path: `~/.dev-shell-harness/ext/${slug}-watch.ts`,
      note: '<strong>Watcher &amp; Local Web Plugin (D-44, D-45, D-74):</strong> Never spawns raw <code>setInterval</code> or HTTP servers; uses shared <code>ctx.watch</code>, <code>ctx.web</code> (automatic CSP nonce + token), and <code>ctx.notify</code>.',
      code: `import type { Context } from 'cordis'

export default {
  name: '${slug}-watch',
  inject: ['watch', 'web', 'notify', 'store'] as const,
  apply(ctx: Context) {
    // 1) Periodic background job (overlap-safe + error backoff)
    ctx.watch.register({
      id: '${slug}',
      intervalMs: 60_000,
      async tick() {
        const prev = (await ctx.store.get<number>('count')) ?? 0
        const next = prev + 1
        await ctx.store.set('count', next)
        if (next % 10 === 0) {
          ctx.notify.send({
            key: '${slug}-milestone',
            title: '${slug}',
            body: \`Check count reached: \${next}\`,
          })
        }
      },
    })

    // 2) Local web route (127.0.0.1 + token + CSP nonce auto-injected)
    ctx.web.route('GET', '/${slug}', async () => ({
      html: \`<h1>${slug}</h1><p>${desc}</p>\`,
    }))
  },
}`,
    };
  };

  const renderExt = () => {
    const tpl = buildExtTemplate(curExt, extName.value, extDesc.value);
    extMetaNote.innerHTML = tpl.note;
    extFilePath.textContent = tpl.path;
    extCode.textContent = tpl.code;
  };

  document.getElementById('extTabs').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-ext]');
    if (!btn) return;
    curExt = btn.dataset.ext;
    document.querySelectorAll('#extTabs button').forEach((b) => b.classList.toggle('active', b === btn));
    renderExt();
  });
  extName.addEventListener('input', renderExt);
  extDesc.addEventListener('input', renderExt);
  copyExtBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(extCode.textContent);
      copyExtBtn.textContent = '✓ Copied';
      setTimeout(() => { copyExtBtn.textContent = 'Copy'; }, 1500);
    } catch {
      copyExtBtn.textContent = 'Select & copy';
    }
  });
  renderExt();

  /* =========================================================================
   * 8. Searchable CLI & 21 Slash Commands Reference
   * ========================================================================= */
  const COMMANDS = [
    { cmd: 'dsh -p "..." / --prompt="..."', cat: 'cli', desc: 'Runs in single-shot (non-interactive) mode and returns an exit code.' },
    { cmd: 'dsh --yes (-y)', cat: 'cli', desc: 'Auto-approves non-denied tool calls (fail-closed permissions plugin is still required).' },
    { cmd: 'dsh --profile=<name>', cat: 'cli', desc: 'Selects startup profile and hard tool policy boundary (e.g., default, review).' },
    { cmd: 'dsh --mode=<plan|build>', cat: 'cli', desc: 'Sets initial primary working mode (default: harness.json → defaultMode).' },
    { cmd: 'dsh --model=<id>', cat: 'cli', desc: 'Pins a specific catalog model instead of capability routing.' },
    { cmd: 'dsh --resume [session-id]', cat: 'cli', desc: 'Restores a saved session from log.jsonl and repairs interrupted calls.' },
    { cmd: 'dsh --cwd=<dir>', cat: 'cli', desc: 'Sets the workspace root directory.' },
    { cmd: '/context [pipeline | dump]', cat: 'session', desc: 'Displays token breakdown, pipeline stages, or dumps the last request to disk.' },
    { cmd: '/compact [focus | undo]', cat: 'session', desc: 'Generates a task-oriented history summary (D-81) or undoes the last compaction.' },
    { cmd: '/sessions', cat: 'session', desc: 'Lists saved sessions for the current workspace.' },
    { cmd: '/tmp', cat: 'session', desc: 'Prints the isolated session temporary directory path (ctx.tmp.root).' },
    { cmd: '/retry', cat: 'session', desc: 'Retries the last failed or Ctrl+C interrupted user turn.' },
    { cmd: '/clear [screen]', cat: 'session', desc: 'Clears screen and conversation history (/clear screen keeps history).' },
    { cmd: '/exit', cat: 'session', desc: 'Exits the session cleanly and runs all plugin disposals.' },
    { cmd: '/mode [name]', cat: 'control', desc: 'Shows or switches active working mode (plan/build; shortcut: Shift+Tab).' },
    { cmd: '/model [id | auto]', cat: 'control', desc: 'Lists catalog models, pins a model, or returns to automatic capability routing.' },
    { cmd: '/plugins [on <name> | off <name>]', cat: 'control', desc: 'Lists plugins; enables or hot-unloads plugins at runtime.' },
    { cmd: '/trust [revoke]', cat: 'control', desc: 'Shows project trust status or revokes trust for ./.dsh.' },
    { cmd: '/theme [name [--save] | preview]', cat: 'control', desc: 'Switches terminal color palette (tokyo-night, nord, dracula, gruvbox, etc.).' },
    { cmd: '/watch [pause|off|on <id>]', cat: 'control', desc: 'Lists, pauses, disables, or re-enables background watchers.' },
    { cmd: '/dashboard [open | url]', cat: 'control', desc: 'Prints or opens the local token-protected web control panel.' },
    { cmd: '/skills [list|new|add|show|remove|reload]', cat: 'tools', desc: 'Manages, scaffolds, imports, inspects, and live-reloads SKILL.md collections.' },
    { cmd: '/tools', cat: 'tools', desc: 'Lists tools exposed under the active profile ∩ mode intersection.' },
    { cmd: '/memory [show|delete <name>]', cat: 'tools', desc: 'Lists, inspects, or deletes persistent memory notes.' },
    { cmd: '/remember <text>', cat: 'tools', desc: 'Instructs the model to persist a note into cross-session memory.' },
    { cmd: '/mcp [restart <name>]', cat: 'tools', desc: 'Shows connected stdio MCP server status or restarts a server.' },
    { cmd: '/whoami', cat: 'tools', desc: 'Displays global identity.json fields with all secret values masked.' },
    { cmd: '/help', cat: 'tools', desc: 'Lists all available slash commands and descriptions.' },
  ];

  const CAT_LABELS = {
    cli: { text: 'CLI', cls: 'blue' },
    session: { text: 'Session', cls: 'purple' },
    control: { text: 'Control', cls: 'amber' },
    tools: { text: 'Tools/Skills', cls: 'green' },
  };

  let curCat = 'all';
  const cmdSearch = document.getElementById('cmdSearch');
  const cmdTableBody = document.getElementById('cmdTableBody');

  const renderCommands = () => {
    const q = cmdSearch.value.trim().toLowerCase();
    const filtered = COMMANDS.filter((c) => {
      if (curCat !== 'all' && c.cat !== curCat) return false;
      if (!q) return true;
      return c.cmd.toLowerCase().includes(q) || c.desc.toLowerCase().includes(q);
    });
    if (filtered.length === 0) {
      cmdTableBody.innerHTML = '<tr><td colspan="3" style="color:var(--text-dim);text-align:center;">No matching commands found.</td></tr>';
      return;
    }
    cmdTableBody.innerHTML = filtered.map((c) => {
      const cat = CAT_LABELS[c.cat];
      return `<tr>
        <td><code>${c.cmd.replace(/</g, '&lt;')}</code></td>
        <td><span class="pill ${cat.cls}">${cat.text}</span></td>
        <td>${c.desc}</td>
      </tr>`;
    }).join('');
  };

  document.getElementById('cmdCats').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-cat]');
    if (!btn) return;
    curCat = btn.dataset.cat;
    document.querySelectorAll('#cmdCats button').forEach((b) => b.classList.toggle('active', b === btn));
    renderCommands();
  });
  cmdSearch.addEventListener('input', renderCommands);
  renderCommands();

  /* =========================================================================
   * 9. Terminal-Bench 2.1 Bar Chart
   * ========================================================================= */
  const BENCH_DATA = [
    { name: 'Codex CLI', pct: 82.0, label: '73 / 89 (82.0%)', cls: '' },
    { name: 'Apache Maka', pct: 77.5, label: '69 / 89 (77.5%)', cls: '' },
    { name: 'Pi', pct: 74.2, label: '66 / 89 (74.2%)', cls: '' },
    { name: 'dsh (this repo)', pct: 73.03, label: '65 / 89 (73.03%)', cls: 'dsh' },
    { name: 'DeepSeek reference', pct: 73.0, label: '65 / 89 (73.0%)', cls: 'muted' },
    { name: 'OpenCode', pct: 65.2, label: '58 / 89 (65.2%)', cls: 'muted' },
  ];

  document.getElementById('benchBars').innerHTML = BENCH_DATA.map((b) => `
    <div class="bar-row">
      <div style="font-weight:${b.cls === 'dsh' ? '800' : '600'};color:${b.cls === 'dsh' ? 'var(--green)' : 'var(--text)'};">${b.name}</div>
      <div class="bar-track">
        <div class="bar-fill ${b.cls}" style="width:${b.pct}%;">${b.cls === 'dsh' ? '98.51% KV Cache Hit' : ''}</div>
      </div>
      <div style="font-family:var(--font-mono);font-size:12.5px;text-align:right;">${b.label}</div>
    </div>
  `).join('');

  /* =========================================================================
   * 10. Interactive Comprehension Quiz
   * ========================================================================= */
  const QUIZ = [
    {
      q: '1. Which architectural invariant strictly applies to src/core/?',
      opts: [
        'It may perform HTTP requests, just not disk I/O.',
        'It contains zero node:fs, child_process, HTTP, terminal I/O, or agent loop — strictly interfaces and in-memory registries.',
        'It only houses the OpenAI provider.',
      ],
      ans: 1,
      exp: 'Correct! src/core/ is 100% I/O-free. Disk access lives in config-fs.ts, HTTP lives in plugins/llm/*, and terminal I/O lives in ui.ts.',
    },
    {
      q: '2. Why does D-89 append <task-state> to the trailing tool message instead of a new user message?',
      opts: [
        'To save a few lines of code.',
        'Because a synthetic user message causes thinking-model chat templates to strip prior reasoning_content and reset KV cache to 0.',
        'Because tool messages are hidden from logs.',
      ],
      ans: 1,
      exp: 'Correct! Chat templates on DeepSeek/Nemotron/Qwen3 drop earlier reasoning_content across a new user boundary, breaking the KV prefix. Attaching to the trailing tool message delivered 98.51% cache hit.',
    },
    {
      q: '3. You want an automated audit that reads 30 files without bloating the main conversation context. What should you define?',
      opts: [
        'A regular read Tool',
        'A Subagent (.dsh/agents/*.md) running in an isolated memory store',
        'A background Watcher plugin',
      ],
      ans: 1,
      exp: 'Correct! Subagents operate in a dedicated isolated message store; the 30 intermediate file reads never enter the main session, only the concise final report.',
    },
    {
      q: '4. What happens if the permissions plugin fails to load and the user launches dsh -p --yes? (D-63)',
      opts: [
        'All tools execute because --yes was passed.',
        'Fail-closed activates: every tool not exclusively tagged read (write, exec, network) is rejected without running.',
        'Permissions checks are silently skipped.',
      ],
      ans: 1,
      exp: 'Correct! permissions is mandatory and fail-closed. Without a loaded gate, ToolRegistry blocks all mutating/exec/network tools even under -p --yes.',
    },
    {
      q: '5. What does loop-guard do after skipping the same repeated call 3 times in a row (maxConsecutiveSkips)? (D-88)',
      opts: [
        'Throws an uncaught exception and crashes dsh.',
        'Logs loop-break and sends the next request with tools: undefined, forcing a clean final summary from current evidence.',
        'Clears the entire conversation history.',
      ],
      ans: 1,
      exp: 'Correct! This breaks fixed-point skip loops cleanly so the model produces a grounded summary instead of burning steps.',
    },
  ];

  const quizContainer = document.getElementById('quizContainer');
  const quizScoreEl = document.getElementById('quizScore');
  const quizResetBtn = document.getElementById('quizReset');
  let quizAnswers = new Map();

  const renderQuiz = () => {
    let correct = 0;
    quizAnswers.forEach((choice, qi) => {
      if (choice === QUIZ[qi].ans) correct += 1;
    });
    quizScoreEl.textContent = `Score: ${correct} / ${QUIZ.length}`;

    quizContainer.innerHTML = QUIZ.map((item, qi) => {
      const picked = quizAnswers.get(qi);
      const answered = picked !== undefined;
      return `
        <div class="quiz-q">
          <div style="font-weight:700;">${item.q}</div>
          <div class="quiz-opts">
            ${item.opts.map((opt, oi) => {
              let cls = 'quiz-opt';
              if (answered) {
                if (oi === item.ans) cls += ' correct';
                else if (oi === picked) cls += ' wrong';
              }
              return `<button class="${cls}" type="button" data-q="${qi}" data-o="${oi}" ${answered ? 'disabled' : ''}>${opt}</button>`;
            }).join('')}
          </div>
          <div class="quiz-exp ${answered ? 'show' : ''}">${item.exp}</div>
        </div>
      `;
    }).join('');
  };

  quizContainer.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-q]');
    if (!btn) return;
    const qi = Number(btn.dataset.q);
    const oi = Number(btn.dataset.o);
    if (!quizAnswers.has(qi)) {
      quizAnswers.set(qi, oi);
      renderQuiz();
    }
  });
  quizResetBtn.addEventListener('click', () => {
    quizAnswers = new Map();
    renderQuiz();
  });
  renderQuiz();
})();
