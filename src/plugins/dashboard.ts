import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { Context } from 'cordis'
import { lt, resolveText, t } from '../core/i18n.ts'
import { BUILTIN_MESSAGES } from '../core/locales/index.ts'

type FileScope = 'global' | 'project'
type FileCategory = 'config' | 'skill' | 'command' | 'agent' | 'ext'

interface ManagedFileEntry {
  scope: FileScope
  category: FileCategory
  name: string
  relPath: string
  absPath: string
  size: number
  updatedAt: number
}

const VALID_ITEM_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/
const VALID_CATEGORIES = new Set<FileCategory>(['config', 'skill', 'command', 'agent', 'ext'])
const FORBIDDEN_CONFIG_NAMES = new Set(['identity', 'trust'])
const DASHBOARD_SUBCOMMANDS = ['open', 'url'] as const

function isValidCategory(v: unknown): v is FileCategory {
  return typeof v === 'string' && VALID_CATEGORIES.has(v as FileCategory)
}

function isValidScope(v: unknown): v is FileScope {
  return v === 'global' || v === 'project'
}

function isValidItemName(name: string): boolean {
  if (!name || name === '.' || name === '..') return false
  if (name.includes('/') || name.includes('\\') || name.includes('..')) return false
  return VALID_ITEM_NAME.test(name)
}

function isInsideDir(rootDir: string, candidatePath: string): boolean {
  const rel = path.relative(path.resolve(rootDir), path.resolve(candidatePath))
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

// Walk from the configured root, including missing leaves and dangling links.
function isManagedPath(root: string, candidate: string): boolean {
  if (!isInsideDir(root, candidate)) return false
  let current = root
  try {
    for (const segment of path.relative(root, candidate).split(path.sep)) {
      current = path.join(current, segment)
      if (fs.lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) return false
    }
    return true
  } catch {
    return false
  }
}

function atomicWriteFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.${crypto.randomBytes(4).toString('hex')}.tmp`
  fs.writeFileSync(tmpPath, content, { encoding: 'utf8', flag: 'wx' })
  fs.renameSync(tmpPath, filePath)
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  })
}

function openInBrowser(url: string): boolean {
  try {
    let cmd: string
    let args: string[]
    if (process.platform === 'darwin') {
      cmd = 'open'
      args = [url]
    } else if (process.platform === 'win32') {
      cmd = 'cmd'
      args = ['/c', 'start', '', url]
    } else {
      cmd = 'xdg-open'
      args = [url]
    }
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore' })
    child.unref()
    return true
  } catch {
    return false
  }
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** `dash.*` messages for the page script, safe to embed in a `<script>` block (D-94). */
function dashboardMessagesJson(ctx: Context): string {
  const out: Record<string, string> = {}
  for (const key of Object.keys(BUILTIN_MESSAGES)) {
    if (key.startsWith('dash.')) out[key] = t(ctx, key)
  }
  return JSON.stringify(out)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

function renderDashboardHtml(ctx: Context): string {
  const h = (key: string) => escapeHtml(t(ctx, key))
  const locale = escapeHtml(ctx.get('i18n')?.locale ?? 'tr')
  return `<!doctype html>
<html lang="${locale}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>plugsh · Kontrol Paneli</title>
  <style>
    :root {
      --bg: #0b1120;
      --sidebar: #111827;
      --surface: #1e293b;
      --surface-2: #273549;
      --border: #334155;
      --text: #f1f5f9;
      --muted: #94a3b8;
      --accent: #38bdf8;
      --accent-strong: #0284c7;
      --ok: #22c55e;
      --warn: #f59e0b;
      --danger: #ef4444;
      --radius: 12px;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
      background: var(--bg);
      color: var(--text);
      display: flex;
      min-height: 100vh;
    }
    aside {
      width: 240px;
      flex-shrink: 0;
      background: var(--sidebar);
      border-right: 1px solid var(--border);
      padding: 20px 14px;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .brand {
      padding: 4px 10px 16px;
      border-bottom: 1px solid var(--border);
      margin-bottom: 10px;
    }
    .brand h1 {
      margin: 0;
      font-size: 1.2rem;
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .brand .tag {
      font-size: 0.7rem;
      font-weight: 700;
      padding: 2px 8px;
      border-radius: 999px;
      background: rgba(56, 189, 248, 0.16);
      color: var(--accent);
      border: 1px solid rgba(56, 189, 248, 0.35);
    }
    .brand .sub {
      margin-top: 6px;
      font-size: 0.74rem;
      color: var(--muted);
      word-break: break-all;
    }
    .nav-btn {
      width: 100%;
      text-align: left;
      background: transparent;
      color: var(--muted);
      border: 1px solid transparent;
      border-radius: 9px;
      padding: 9px 12px;
      font: inherit;
      font-size: 0.88rem;
      font-weight: 600;
      cursor: pointer;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .nav-btn:hover { background: var(--surface); color: var(--text); }
    .nav-btn.active {
      background: rgba(2, 132, 199, 0.22);
      color: #fff;
      border-color: rgba(56, 189, 248, 0.45);
    }
    .nav-count {
      font-size: 0.74rem;
      padding: 1px 7px;
      border-radius: 999px;
      background: var(--surface-2);
      color: var(--muted);
    }
    .nav-section {
      margin-top: 14px;
      padding: 8px 10px 4px;
      font-size: 0.7rem;
      text-transform: uppercase;
      letter-spacing: 0.08em;
      color: var(--muted);
    }
    .app-link {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 8px 12px;
      border-radius: 9px;
      color: var(--accent);
      text-decoration: none;
      font-size: 0.85rem;
      font-weight: 600;
      background: rgba(56, 189, 248, 0.08);
      border: 1px solid rgba(56, 189, 248, 0.22);
      margin-bottom: 6px;
    }
    .app-link:hover { background: rgba(56, 189, 248, 0.16); }
    main {
      flex: 1;
      padding: 24px 28px 48px;
      min-width: 0;
      max-width: 1280px;
    }
    .topbar {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      margin-bottom: 20px;
    }
    .topbar h2 { margin: 0; font-size: 1.35rem; }
    .btn {
      font: inherit;
      font-size: 0.84rem;
      font-weight: 600;
      border: none;
      border-radius: 8px;
      padding: 8px 13px;
      cursor: pointer;
      color: var(--text);
      background: var(--surface-2);
      border: 1px solid var(--border);
    }
    .btn:hover { opacity: 0.92; }
    .btn-primary { background: var(--accent-strong); border-color: var(--accent); color: #fff; }
    .btn-ok { background: rgba(34, 197, 94, 0.16); border-color: rgba(34, 197, 94, 0.4); color: #86efac; }
    .btn-danger { background: rgba(239, 68, 68, 0.16); border-color: rgba(239, 68, 68, 0.4); color: #fca5a5; }
    .btn-sm { padding: 5px 9px; font-size: 0.78rem; }
    .stats {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
      gap: 12px;
      margin-bottom: 20px;
    }
    .stat {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 14px 16px;
    }
    .stat .label { font-size: 0.76rem; color: var(--muted); }
    .stat .val { font-size: 1.55rem; font-weight: 700; margin-top: 2px; }
    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 18px;
      margin-bottom: 18px;
    }
    .card h3 {
      margin: 0 0 12px;
      font-size: 0.92rem;
      color: var(--muted);
      text-transform: uppercase;
      letter-spacing: 0.05em;
    }
    .controls-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
      gap: 14px;
    }
    .field label {
      display: block;
      font-size: 0.78rem;
      color: var(--muted);
      margin-bottom: 6px;
    }
    input, select, textarea {
      font: inherit;
      color: var(--text);
      background: var(--bg);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 8px 11px;
      width: 100%;
      outline: none;
    }
    input:focus, select:focus, textarea:focus { border-color: var(--accent); }
    .table-wrap { overflow-x: auto; }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 0.86rem;
    }
    th, td {
      text-align: left;
      padding: 10px 10px;
      border-bottom: 1px solid var(--border);
      vertical-align: middle;
    }
    th { font-size: 0.74rem; text-transform: uppercase; color: var(--muted); letter-spacing: 0.05em; }
    .badge {
      display: inline-block;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 0.74rem;
      font-weight: 600;
      margin-right: 4px;
    }
    .b-ok { background: rgba(34, 197, 94, 0.16); color: #86efac; }
    .b-warn { background: rgba(245, 158, 11, 0.16); color: #fcd34d; }
    .b-err { background: rgba(239, 68, 68, 0.16); color: #fca5a5; }
    .b-info { background: rgba(56, 189, 248, 0.16); color: #7dd3fc; }
    .b-muted { background: var(--surface-2); color: var(--muted); }
    .split {
      display: grid;
      grid-template-columns: 290px 1fr;
      gap: 16px;
      align-items: start;
    }
    @media (max-width: 900px) {
      body { flex-direction: column; }
      aside { width: 100%; border-right: none; border-bottom: 1px solid var(--border); }
      .split { grid-template-columns: 1fr; }
    }
    .file-list {
      display: flex;
      flex-direction: column;
      gap: 6px;
      max-height: 620px;
      overflow-y: auto;
    }
    .file-item {
      text-align: left;
      background: var(--bg);
      border: 1px solid var(--border);
      border-radius: 9px;
      padding: 9px 11px;
      cursor: pointer;
      color: var(--text);
      font: inherit;
    }
    .file-item:hover { border-color: var(--accent); }
    .file-item.active { border-color: var(--accent); background: rgba(2, 132, 199, 0.16); }
    .file-item .fname { font-weight: 600; font-size: 0.88rem; }
    .file-item .fmeta { font-size: 0.72rem; color: var(--muted); margin-top: 2px; }
    .editor-bar {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      margin-bottom: 10px;
    }
    .editor-path {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 0.78rem;
      color: var(--accent);
      word-break: break-all;
    }
    textarea.code-editor {
      min-height: 440px;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 0.84rem;
      line-height: 1.5;
      tab-size: 2;
      resize: vertical;
    }
    .new-form {
      display: flex;
      gap: 8px;
      margin-bottom: 12px;
      flex-wrap: wrap;
    }
    .new-form input { flex: 1; min-width: 140px; }
    .new-form select { width: auto; min-width: 105px; }
    .search-bar { margin-bottom: 12px; max-width: 360px; }
    .toast {
      position: fixed;
      right: 22px;
      bottom: 22px;
      background: var(--surface-2);
      border: 1px solid var(--accent);
      color: var(--text);
      padding: 10px 15px;
      border-radius: 10px;
      font-size: 0.85rem;
      display: none;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
      z-index: 99;
    }
    .toast.err { border-color: var(--danger); color: #fecaca; }
    .empty { color: var(--muted); font-size: 0.88rem; padding: 20px 6px; }
    .note {
      font-size: 0.78rem;
      color: var(--muted);
      margin-top: 8px;
    }
  </style>
</head>
<body>
  <aside>
    <div class="brand">
      <h1>plugsh <span class="tag">Dashboard</span></h1>
      <div class="sub" id="brandWorkspace">${h('dash.loading')}</div>
    </div>
    <button type="button" class="nav-btn active" data-tab="overview">${h('dash.nav.overview')}</button>
    <button type="button" class="nav-btn" data-tab="instructions">AGENTS.md <span class="nav-count" id="cntInstr">0</span></button>
    <button type="button" class="nav-btn" data-tab="plugins">${h('dash.nav.plugins')} <span class="nav-count" id="cntPlugins">0</span></button>
    <button type="button" class="nav-btn" data-tab="config">${h('dash.nav.config')} <span class="nav-count" id="cntConfigs">0</span></button>
    <button type="button" class="nav-btn" data-tab="skill">${h('dash.nav.skills')} <span class="nav-count" id="cntSkills">0</span></button>
    <button type="button" class="nav-btn" data-tab="command">${h('dash.nav.commands')} <span class="nav-count" id="cntCommands">0</span></button>
    <button type="button" class="nav-btn" data-tab="agent">${h('dash.nav.agents')} <span class="nav-count" id="cntAgents">0</span></button>
    <button type="button" class="nav-btn" data-tab="ext">${h('dash.nav.ext')} <span class="nav-count" id="cntExts">0</span></button>
    <button type="button" class="nav-btn" data-tab="tools">${h('dash.nav.tools')} <span class="nav-count" id="cntTools">0</span></button>

    <div class="nav-section">${h('dash.nav.apps')}</div>
    <div id="pluginAppsList"><div class="note">${h('dash.none')}</div></div>
  </aside>

  <main>
    <div class="topbar">
      <h2 id="viewTitle">${h('dash.nav.overview')}</h2>
      <div style="display:flex;gap:8px;">
        <button type="button" class="btn" id="refreshBtn">${h('dash.refresh')}</button>
      </div>
    </div>
    <div id="content"></div>
  </main>

  <div class="toast" id="toast"></div>

  <script>
    const I18N = ${dashboardMessagesJson(ctx)};
    function tr(key, vars) {
      let s = Object.prototype.hasOwnProperty.call(I18N, key) ? I18N[key] : key;
      if (vars) {
        s = s.replace(/\\{([a-zA-Z0-9_.-]+)\\}/g, (m, n) => (vars[n] === undefined ? m : String(vars[n])));
      }
      return s;
    }
    let overview = null;
    let filesByCat = { config: [], skill: [], command: [], agent: [], ext: [] };
    let instructionsData = null;
    let activeTab = 'overview';
    let selectedFile = null; // { scope, category, name, absPath }
    let editorContent = '';
    let searchTerm = '';

    const TAB_TITLES = {
      overview: tr('dash.nav.overview'),
      instructions: tr('dash.title.instructions'),
      plugins: tr('dash.title.plugins'),
      config: tr('dash.title.config'),
      skill: tr('dash.title.skill'),
      command: tr('dash.title.command'),
      agent: tr('dash.title.agent'),
      ext: tr('dash.title.ext'),
      tools: tr('dash.title.tools'),
    };

    function toast(msg, isErr = false) {
      const el = document.getElementById('toast');
      el.textContent = msg;
      el.className = 'toast' + (isErr ? ' err' : '');
      el.style.display = 'block';
      clearTimeout(window.__t);
      window.__t = setTimeout(() => { el.style.display = 'none'; }, 2800);
    }

    async function api(pathSuffix, method = 'GET', body = null) {
      const res = await fetch('/dashboard/api/' + pathSuffix, {
        method,
        headers: body ? { 'content-type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
      return data;
    }

    function el(tag, attrs = {}, children = []) {
      const node = document.createElement(tag);
      for (const [k, v] of Object.entries(attrs)) {
        if (k === 'className') node.className = v;
        else if (k === 'text') node.textContent = v;
        else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
        else if (v !== undefined && v !== null) node.setAttribute(k, String(v));
      }
      for (const ch of Array.isArray(children) ? children : [children]) {
        if (ch === null || ch === undefined) continue;
        node.appendChild(typeof ch === 'string' ? document.createTextNode(ch) : ch);
      }
      return node;
    }

    function defaultTemplate(category, name) {
      if (category === 'config') return '{\\n  \\n}\\n';
      if (category === 'skill') {
        return '---\\nname: ' + name + '\\ndescription: ' + tr('dash.tpl.skill_desc', { name }) + '\\n---\\n\\n# ' + name + '\\n\\n1. ' + tr('dash.tpl.skill_step') + '\\n';
      }
      if (category === 'command') {
        return '---\\ndescription: ' + tr('dash.tpl.command_desc', { name }) + '\\nusage: /' + name + ' ' + tr('dash.tpl.command_arg') + '\\n---\\n\\n' + tr('dash.tpl.command_body') + ' $ARGUMENTS\\n';
      }
      if (category === 'agent') {
        return '---\\ndescription: ' + tr('dash.tpl.agent_desc', { name }) + '\\nmode: subagent\\ntools: { tags: [read] }\\nprefer: [reasoning]\\n---\\n\\nYou are a focused specialist. Inspect files and report clearly in the user language.\\n';
      }
      return 'export default {\\n  name: ' + JSON.stringify(name) + ',\\n  inject: [\\'commands\\', \\'ui\\'],\\n  apply(ctx: any) {\\n    ctx.commands.register({\\n      name: ' + JSON.stringify(name) + ',\\n      description: ' + JSON.stringify(tr('dash.tpl.ext_desc')) + ',\\n      run() {\\n        ctx.ui.success(' + JSON.stringify(tr('dash.tpl.ext_ok')) + ')\\n      },\\n    })\\n  },\\n}\\n';
    }

    async function refreshAll() {
      const [ov, fl, instr] = await Promise.all([api('overview'), api('files'), api('instructions')]);
      overview = ov;
      filesByCat = fl.grouped || { config: [], skill: [], command: [], agent: [], ext: [] };
      instructionsData = instr;

      document.getElementById('brandWorkspace').textContent = ov.paths.workspace;
      const activeInstrCount = (instr?.global?.exists ? 1 : 0) + (instr?.project?.exists ? 1 : 0);
      document.getElementById('cntInstr').textContent = String(activeInstrCount);
      document.getElementById('cntPlugins').textContent = String(ov.plugins.length);
      document.getElementById('cntConfigs').textContent = String(filesByCat.config.length);
      document.getElementById('cntSkills').textContent = String(filesByCat.skill.length);
      document.getElementById('cntCommands').textContent = String(filesByCat.command.length);
      document.getElementById('cntAgents').textContent = String(filesByCat.agent.length);
      document.getElementById('cntExts').textContent = String(filesByCat.ext.length);
      document.getElementById('cntTools').textContent = String(ov.tools.length);

      const appsWrap = document.getElementById('pluginAppsList');
      appsWrap.replaceChildren();
      if (!ov.pages || ov.pages.length === 0) {
        appsWrap.appendChild(el('div', { className: 'note', text: tr('dash.apps.none') }));
      } else {
        for (const p of ov.pages) {
          appsWrap.appendChild(
            el('a', { className: 'app-link', href: p.url, target: '_blank', rel: 'noopener' }, [
              el('span', { text: p.plugin }),
              el('span', { text: '↗' }),
            ]),
          );
        }
      }

      render();
    }

    async function openFile(item) {
      try {
        const q = 'file?scope=' + encodeURIComponent(item.scope)
          + '&category=' + encodeURIComponent(item.category)
          + '&name=' + encodeURIComponent(item.name);
        const data = await api(q);
        selectedFile = item;
        editorContent = data.content || '';
        render();
      } catch (err) {
        toast(tr('dash.toast.open_failed', { error: err.message }), true);
      }
    }

    function renderOverview(root) {
      const activePlugins = overview.plugins.filter((p) => p.state === 'active').length;
      const stats = el('section', { className: 'stats' }, [
        el('div', { className: 'stat' }, [el('div', { className: 'label', text: tr('dash.stat.plugins') }), el('div', { className: 'val', text: activePlugins + ' / ' + overview.plugins.length })]),
        el('div', { className: 'stat' }, [el('div', { className: 'label', text: tr('dash.stat.tools') }), el('div', { className: 'val', text: String(overview.tools.length) })]),
        el('div', { className: 'stat' }, [el('div', { className: 'label', text: tr('dash.stat.commands') }), el('div', { className: 'val', text: String(overview.commands.length) })]),
        el('div', { className: 'stat' }, [el('div', { className: 'label', text: tr('dash.nav.skills') }), el('div', { className: 'val', text: String(filesByCat.skill.length) })]),
        el('div', { className: 'stat' }, [el('div', { className: 'label', text: tr('dash.stat.models') }), el('div', { className: 'val', text: String(overview.models.length) })]),
      ]);
      root.appendChild(stats);

      const modeSel = el('select');
      for (const m of overview.modes) {
        const opt = el('option', { value: m.name, text: m.name + ' — ' + m.description });
        if (m.name === overview.activeMode) opt.selected = true;
        modeSel.appendChild(opt);
      }
      modeSel.addEventListener('change', async () => {
        try {
          await api('mode', 'POST', { mode: modeSel.value });
          toast(tr('dash.toast.mode', { mode: modeSel.value }));
          await refreshAll();
        } catch (err) {
          toast(err.message, true);
        }
      });

      const themeSel = el('select');
      for (const t of overview.themes) {
        const opt = el('option', { value: t, text: t });
        if (t === overview.activeTheme) opt.selected = true;
        themeSel.appendChild(opt);
      }
      themeSel.addEventListener('change', async () => {
        try {
          await api('theme', 'POST', { theme: themeSel.value, save: true });
          toast(tr('dash.toast.theme', { theme: themeSel.value }));
          await refreshAll();
        } catch (err) {
          toast(err.message, true);
        }
      });

      const modelSel = el('select');
      modelSel.appendChild(el('option', { value: '', text: tr('dash.model.auto') }));
      for (const m of overview.models) {
        const opt = el('option', { value: m.id, text: m.id + ' (' + m.provider + ')' });
        if (m.id === overview.pinnedModel) opt.selected = true;
        modelSel.appendChild(opt);
      }
      modelSel.addEventListener('change', async () => {
        try {
          await api('model', 'POST', { model: modelSel.value || '' });
          toast(modelSel.value ? tr('dash.toast.pinned', { model: modelSel.value }) : tr('dash.toast.auto_model'));
          await refreshAll();
        } catch (err) {
          toast(err.message, true);
        }
      });

      root.appendChild(
        el('section', { className: 'card' }, [
          el('h3', { text: tr('dash.quick') }),
          el('div', { className: 'controls-grid' }, [
            el('div', { className: 'field' }, [el('label', { text: tr('dash.field.mode') }), modeSel]),
            el('div', { className: 'field' }, [el('label', { text: tr('dash.field.theme') }), themeSel]),
            el('div', { className: 'field' }, [el('label', { text: tr('dash.field.model') }), modelSel]),
          ]),
        ]),
      );

      const pathsBody = [
        'Global PLUGSH_HOME: ' + overview.paths.global,
        'Workspace: ' + overview.paths.workspace,
        tr('dash.paths.project', {
          value: overview.paths.project
            ? tr('dash.paths.project_trusted', { path: overview.paths.project })
            : tr('dash.paths.project_none'),
        }),
      ].join('\\n');
      root.appendChild(
        el('section', { className: 'card' }, [
          el('h3', { text: tr('dash.env') }),
          el('pre', { style: 'margin:0;white-space:pre-wrap;font-size:0.84rem;color:var(--muted);', text: pathsBody }),
          el('div', { className: 'note', text: tr('dash.security_note') }),
        ]),
      );
    }

    function renderPlugins(root) {
      const search = el('input', {
        className: 'search-bar',
        type: 'search',
        placeholder: tr('dash.plugins.search'),
        value: searchTerm,
        onInput: (ev) => { searchTerm = ev.target.value; render(); },
      });

      const q = searchTerm.trim().toLowerCase();
      const rows = overview.plugins.filter((p) => !q || p.name.toLowerCase().includes(q) || p.source.includes(q));

      const tbody = el('tbody');
      for (const p of rows) {
        const stateCls = p.state === 'active' ? 'b-ok' : p.state === 'failed' ? 'b-err' : 'b-muted';
        const stateText = p.state === 'active' ? tr('dash.state.active') : p.state === 'failed' ? tr('dash.state.failed') : tr('dash.state.disabled');

        const actions = [];
        if (!p.required) {
          actions.push(
            el('button', {
              type: 'button',
              className: 'btn btn-sm ' + (p.state === 'active' ? 'btn-danger' : 'btn-ok'),
              text: p.state === 'active' ? tr('dash.plugins.disable') : tr('dash.plugins.enable'),
              onClick: async () => {
                try {
                  await api('plugins/toggle', 'POST', { name: p.name, enable: p.state !== 'active' });
                  toast(tr(p.state === 'active' ? 'dash.toast.plugin_disabled' : 'dash.toast.plugin_enabled', { name: p.name }));
                  await refreshAll();
                } catch (err) {
                  toast(err.message, true);
                }
              },
            }),
          );
        } else {
          actions.push(el('span', { className: 'badge b-info', text: tr('dash.plugins.required') }));
        }

        const hasCfg = filesByCat.config.find((c) => c.name === p.name);
        if (hasCfg) {
          actions.push(
            el('button', {
              type: 'button',
              className: 'btn btn-sm',
              style: 'margin-left:6px;',
              text: tr('dash.plugins.settings'),
              onClick: async () => {
                activeTab = 'config';
                updateNavActive();
                await openFile(hasCfg);
              },
            }),
          );
        }

        const tr = el('tr', {}, [
          el('td', {}, [el('strong', { text: p.name }), p.error ? el('div', { className: 'note', style: 'color:#fca5a5;', text: p.error }) : null]),
          el('td', {}, [el('span', { className: 'badge ' + (p.source === 'ext' ? 'b-warn' : 'b-muted'), text: p.source })]),
          el('td', {}, [el('span', { className: 'badge ' + stateCls, text: stateText })]),
          el('td', {}, actions),
        ]);
        tbody.appendChild(tr);
      }

      root.appendChild(
        el('section', { className: 'card' }, [
          search,
          el('div', { className: 'table-wrap' }, [
            el('table', {}, [
              el('thead', {}, [el('tr', {}, [el('th', { text: tr('dash.col.name') }), el('th', { text: tr('dash.col.source') }), el('th', { text: tr('dash.col.state') }), el('th', { text: tr('dash.col.action') })])]),
              tbody,
            ]),
          ]),
        ]),
      );
    }

    function renderFileManager(root, category) {
      const items = filesByCat[category] || [];
      if (selectedFile && selectedFile.category !== category) {
        selectedFile = null;
        editorContent = '';
      }

      const nameInput = el('input', { type: 'text', placeholder: tr('dash.files.new_name') });
      const scopeSel = el('select');
      scopeSel.appendChild(el('option', { value: 'global', text: 'global (~/.plugsh)' }));
      if (overview.paths.project) {
        scopeSel.appendChild(el('option', { value: 'project', text: 'project (.plugsh)' }));
      }
      const createBtn = el('button', {
        type: 'button',
        className: 'btn btn-primary btn-sm',
        text: '+ ' + tr('dash.files.new'),
        onClick: async () => {
          const name = nameInput.value.trim();
          if (!name) { toast(tr('dash.toast.name_first'), true); return; }
          const tpl = defaultTemplate(category, name);
          try {
            const res = await api('file', 'PUT', { scope: scopeSel.value, category, name, content: tpl });
            toast(tr('dash.toast.created', { name }));
            await refreshAll();
            const created = (filesByCat[category] || []).find((f) => f.name === name && f.scope === scopeSel.value);
            if (created) await openFile(created);
            else if (res.file) await openFile(res.file);
          } catch (err) {
            toast(err.message, true);
          }
        },
      });

      const listCol = el('div', { className: 'card' }, [
        el('h3', { text: tr('dash.files.title', { count: items.length }) }),
        el('div', { className: 'new-form' }, [nameInput, scopeSel, createBtn]),
      ]);

      const listWrap = el('div', { className: 'file-list' });
      if (items.length === 0) {
        listWrap.appendChild(el('div', { className: 'empty', text: tr('dash.files.empty') }));
      } else {
        for (const item of items) {
          const isSel = selectedFile && selectedFile.absPath === item.absPath;
          listWrap.appendChild(
            el('button', {
              type: 'button',
              className: 'file-item' + (isSel ? ' active' : ''),
              onClick: () => openFile(item),
            }, [
              el('div', { className: 'fname', text: item.name }),
              el('div', { className: 'fmeta', text: '[' + item.scope + '] ' + item.relPath }),
            ]),
          );
        }
      }
      listCol.appendChild(listWrap);

      const editorCol = el('div', { className: 'card' });
      if (!selectedFile) {
        editorCol.appendChild(el('div', { className: 'empty', text: tr('dash.files.pick') }));
      } else {
        const textarea = el('textarea', { className: 'code-editor' });
        textarea.value = editorContent;
        textarea.addEventListener('input', () => { editorContent = textarea.value; });

        const btns = [];
        if (category === 'config') {
          btns.push(
            el('button', {
              type: 'button',
              className: 'btn btn-sm',
              text: tr('dash.files.format_json'),
              onClick: () => {
                try {
                  const formatted = JSON.stringify(JSON.parse(textarea.value), null, 2) + '\\n';
                  textarea.value = formatted;
                  editorContent = formatted;
                  toast(tr('dash.toast.json_ok'));
                } catch (err) {
                  toast(tr('dash.toast.json_bad', { error: err.message }), true);
                }
              },
            }),
          );
        }

        btns.push(
          el('button', {
            type: 'button',
            className: 'btn btn-primary btn-sm',
            text: category === 'skill' ? tr('dash.save_reload') : tr('dash.save'),
            onClick: async () => {
              try {
                const res = await api('file', 'PUT', {
                  scope: selectedFile.scope,
                  category: selectedFile.category,
                  name: selectedFile.name,
                  content: textarea.value,
                });
                toast(res.message || tr('dash.toast.saved'));
                await refreshAll();
              } catch (err) {
                toast(tr('dash.toast.save_failed', { error: err.message }), true);
              }
            },
          }),
        );

        btns.push(
          el('button', {
            type: 'button',
            className: 'btn btn-danger btn-sm',
            text: tr('dash.delete'),
            onClick: async () => {
              try {
                const q = 'file?scope=' + encodeURIComponent(selectedFile.scope)
                  + '&category=' + encodeURIComponent(selectedFile.category)
                  + '&name=' + encodeURIComponent(selectedFile.name);
                await api(q, 'DELETE');
                toast(tr('dash.toast.deleted', { name: selectedFile.name }));
                selectedFile = null;
                editorContent = '';
                await refreshAll();
              } catch (err) {
                toast(tr('dash.toast.delete_failed', { error: err.message }), true);
              }
            },
          }),
        );

        editorCol.appendChild(
          el('div', { className: 'editor-bar' }, [
            el('span', { className: 'editor-path', text: selectedFile.absPath }),
            el('div', { style: 'display:flex;gap:6px;' }, btns),
          ]),
        );
        editorCol.appendChild(textarea);

        const hintMap = {
          config: tr('dash.hint.config'),
          skill: tr('dash.hint.skill'),
          command: tr('dash.hint.command'),
          agent: tr('dash.hint.agent'),
          ext: tr('dash.hint.ext'),
        };
        editorCol.appendChild(el('div', { className: 'note', text: hintMap[category] || '' }));
      }

      root.appendChild(el('div', { className: 'split' }, [listCol, editorCol]));
    }

    function renderToolsAndModels(root) {
      const toolRows = el('tbody');
      for (const t of overview.tools) {
        toolRows.appendChild(
          el('tr', {}, [
            el('td', {}, [el('code', { text: t.name })]),
            el('td', {}, t.tags.map((tg) => el('span', { className: 'badge b-info', text: tg }))),
            el('td', { text: t.description }),
          ]),
        );
      }

      root.appendChild(
        el('section', { className: 'card' }, [
          el('h3', { text: tr('dash.tools.title', { count: overview.tools.length }) }),
          el('div', { className: 'table-wrap' }, [
            el('table', {}, [
              el('thead', {}, [el('tr', {}, [el('th', { text: tr('dash.col.tool') }), el('th', { text: tr('dash.col.tags') }), el('th', { text: tr('dash.col.description') })])]),
              toolRows,
            ]),
          ]),
        ]),
      );

      const cmdRows = el('tbody');
      for (const c of overview.commands) {
        cmdRows.appendChild(
          el('tr', {}, [
            el('td', {}, [el('code', { text: '/' + c.name })]),
            el('td', { text: (c.aliases || []).map((a) => '/' + a).join(', ') || '-' }),
            el('td', { text: c.description }),
          ]),
        );
      }
      root.appendChild(
        el('section', { className: 'card' }, [
          el('h3', { text: tr('dash.commands.title', { count: overview.commands.length }) }),
          el('div', { className: 'table-wrap' }, [
            el('table', {}, [
              el('thead', {}, [el('tr', {}, [el('th', { text: tr('dash.col.command') }), el('th', { text: tr('dash.col.alias') }), el('th', { text: tr('dash.col.description') })])]),
              cmdRows,
            ]),
          ]),
        ]),
      );

      const modelRows = el('tbody');
      for (const m of overview.models) {
        const isPinned = overview.pinnedModel === m.id;
        modelRows.appendChild(
          el('tr', {}, [
            el('td', {}, [el('strong', { text: m.id }), isPinned ? el('span', { className: 'badge b-ok', style: 'margin-left:6px;', text: tr('dash.models.pinned_badge') }) : null]),
            el('td', { text: m.provider }),
            el('td', { text: Math.round(m.context / 1000) + 'k' }),
            el('td', {}, [
              ...(m.caps || []).map((c) => el('span', { className: 'badge b-info', text: c })),
              m.local ? el('span', { className: 'badge b-ok', text: 'local' }) : null,
            ]),
            el('td', {}, [
              el('button', {
                type: 'button',
                className: 'btn btn-sm',
                text: isPinned ? tr('dash.models.unpin') : tr('dash.models.pin'),
                onClick: async () => {
                  try {
                    await api('model', 'POST', { model: isPinned ? '' : m.id });
                    toast(isPinned ? tr('dash.toast.unpinned') : tr('dash.toast.pinned', { model: m.id }));
                    await refreshAll();
                  } catch (err) {
                    toast(err.message, true);
                  }
                },
              }),
            ]),
          ]),
        );
      }
      root.appendChild(
        el('section', { className: 'card' }, [
          el('h3', { text: tr('dash.models.title', { count: overview.models.length }) }),
          overview.models.length === 0
            ? el('div', { className: 'empty', text: tr('dash.models.empty') })
            : el('div', { className: 'table-wrap' }, [
                el('table', {}, [
                  el('thead', {}, [el('tr', {}, [el('th', { text: tr('dash.col.model') }), el('th', { text: tr('dash.col.provider') }), el('th', { text: tr('dash.col.context') }), el('th', { text: tr('dash.col.caps') }), el('th', { text: tr('dash.col.action') })])]),
                  modelRows,
                ]),
              ]),
        ]),
      );
    }

    function renderInstructions(root) {
      const data = instructionsData || {
        global: { exists: false, path: '', content: '' },
        project: { exists: false, filename: 'AGENTS.md', path: '', content: '' },
      };

      const globalTemplate = tr('dash.tpl.global_instructions');

      const buildCard = (targetKey, title, subtitle, info, tpl) => {
        const ta = el('textarea', { className: 'code-editor', style: 'min-height:240px;' });
        ta.value = info.content || '';

        const statusBadge = el('span', {
          className: 'badge ' + (info.exists ? 'b-ok' : 'b-muted'),
          text: info.exists ? tr('dash.state.active') : tr('dash.instr.missing'),
        });

        const btns = [];
        if (!info.exists && tpl) {
          btns.push(
            el('button', {
              type: 'button',
              className: 'btn btn-sm',
              text: tr('dash.instr.fill'),
              onClick: () => { ta.value = tpl; },
            }),
          );
        }
        btns.push(
          el('button', {
            type: 'button',
            className: 'btn btn-primary btn-sm',
            text: 'Kaydet',
            onClick: async () => {
              try {
                const res = await api('instructions', 'PUT', { target: targetKey, content: ta.value });
                toast(res.message || tr('dash.toast.saved'));
                await refreshAll();
              } catch (err) {
                toast(tr('dash.toast.save_failed', { error: err.message }), true);
              }
            },
          }),
        );

        return el('section', { className: 'card' }, [
          el('div', { className: 'editor-bar' }, [
            el('div', {}, [
              el('h3', { style: 'margin:0 0 4px;', text: title }),
              el('span', { className: 'editor-path', text: info.path || '' }),
            ]),
            el('div', { style: 'display:flex;align-items:center;gap:8px;' }, [statusBadge, ...btns]),
          ]),
          el('div', { className: 'note', style: 'margin:0 0 10px;', text: subtitle }),
          ta,
        ]);
      };

      root.appendChild(
        buildCard(
          'global',
          tr('dash.instr.global_title'),
          tr('dash.instr.global_sub'),
          data.global,
          globalTemplate,
        ),
      );

      root.appendChild(
        buildCard(
          'project',
          tr('dash.instr.project_title', { file: data.project.filename || 'AGENTS.md' }),
          tr('dash.instr.project_sub'),
          data.project,
          tr('dash.tpl.project_instructions'),
        ),
      );
    }

    function updateNavActive() {
      for (const btn of document.querySelectorAll('.nav-btn')) {
        btn.classList.toggle('active', btn.dataset.tab === activeTab);
      }
      document.getElementById('viewTitle').textContent = TAB_TITLES[activeTab] || activeTab;
    }

    function render() {
      updateNavActive();
      const root = document.getElementById('content');
      root.replaceChildren();
      if (!overview) return;

      if (activeTab === 'overview') renderOverview(root);
      else if (activeTab === 'instructions') renderInstructions(root);
      else if (activeTab === 'plugins') renderPlugins(root);
      else if (activeTab === 'tools') renderToolsAndModels(root);
      else renderFileManager(root, activeTab);
    }

    for (const btn of document.querySelectorAll('.nav-btn')) {
      btn.addEventListener('click', () => {
        activeTab = btn.dataset.tab;
        selectedFile = null;
        editorContent = '';
        render();
      });
    }

    document.getElementById('refreshBtn').addEventListener('click', () => {
      refreshAll().then(() => toast(tr('dash.toast.refreshed'))).catch((err) => toast(err.message, true));
    });

    refreshAll().catch((err) => toast(tr('dash.toast.load_failed', { error: err.message }), true));
  </script>
</body>
</html>`
}

/**
 * Built-in optional Web Control Plane plugin (`src/plugins/dashboard.ts`, D-65).
 * Mounted on the shared `ctx.web` server under `/dashboard/`.
 * Security boundaries:
 * - Strictly jailed to `plugins/`, `skills/`, `commands/`, `agents/`, and `ext/` under
 *   global `~/.plugsh/` (and trusted project `.plugsh/`).
 * - Never exposes `identity.json` or `trust.json`; masks registered secrets on read.
 * - Validates JSON before atomically saving `plugins/*.json`.
 */
export const dashboardPlugin = {
  name: 'dashboard',
  inject: ['config', 'plugins', 'tools', 'commands', 'agents', 'llm', 'ui', 'web', 'secrets'] as const,
  apply(ctx: Context) {
    const resolveScopeRoot = (scope: FileScope): string | undefined => {
      if (scope === 'global') return ctx.config.paths.global
      return ctx.config.projectTrusted ? ctx.config.paths.project : undefined
    }

    const scopeAnchor = (scope: FileScope) =>
      scope === 'global' ? ctx.config.paths.global : ctx.config.paths.workspace

    const resolveCategoryDir = (rootDir: string, category: FileCategory): string => {
      switch (category) {
        case 'config':
          return path.join(rootDir, 'plugins')
        case 'skill':
          return path.join(rootDir, 'skills')
        case 'command':
          return path.join(rootDir, 'commands')
        case 'agent':
          return path.join(rootDir, 'agents')
        case 'ext':
          return path.join(rootDir, 'ext')
      }
    }

    const resolveTargetFile = (
      scope: FileScope,
      category: FileCategory,
      rawName: string,
    ): { ok: true; absPath: string; relPath: string; categoryDir: string; normalizedName: string } | { ok: false; status: number; error: string } => {
      const rootDir = resolveScopeRoot(scope)
      if (!rootDir) {
        return { ok: false, status: 403, error: t(ctx, 'dash.err.project_untrusted') }
      }

      const trimmed = rawName.trim()
      const cleanName =
        category === 'config' && trimmed.endsWith('.json')
          ? trimmed.slice(0, -5)
          : (category === 'command' || category === 'agent') && trimmed.endsWith('.md')
            ? trimmed.slice(0, -3)
            : category === 'ext' && (trimmed.endsWith('.ts') || trimmed.endsWith('.js'))
              ? trimmed.slice(0, -3)
              : trimmed

      if (!isValidItemName(cleanName)) {
        return {
          ok: false,
          status: 400,
          error: t(ctx, 'dash.err.bad_name', { name: rawName }),
        }
      }

      if (category === 'config' && FORBIDDEN_CONFIG_NAMES.has(cleanName.toLowerCase())) {
        return {
          ok: false,
          status: 403,
          error: t(ctx, 'dash.err.forbidden_file', { name: cleanName }),
        }
      }

      const categoryDir = resolveCategoryDir(rootDir, category)
      let absPath: string
      let relPath: string
      if (category === 'config') {
        absPath = path.resolve(categoryDir, `${cleanName}.json`)
        relPath = path.join('plugins', `${cleanName}.json`)
      } else if (category === 'skill') {
        absPath = path.resolve(categoryDir, cleanName, 'SKILL.md')
        relPath = path.join('skills', cleanName, 'SKILL.md')
      } else if (category === 'command') {
        absPath = path.resolve(categoryDir, `${cleanName}.md`)
        relPath = path.join('commands', `${cleanName}.md`)
      } else if (category === 'agent') {
        absPath = path.resolve(categoryDir, `${cleanName}.md`)
        relPath = path.join('agents', `${cleanName}.md`)
      } else {
        const extSuffix = trimmed.endsWith('.js') ? '.js' : '.ts'
        absPath = path.resolve(categoryDir, `${cleanName}${extSuffix}`)
        relPath = path.join('ext', `${cleanName}${extSuffix}`)
      }

      if (!isManagedPath(scopeAnchor(scope), absPath)) {
        return { ok: false, status: 403, error: t(ctx, 'dash.err.outside') }
      }

      return { ok: true, absPath, relPath, categoryDir, normalizedName: cleanName }
    }

    const listManagedFiles = (): Record<FileCategory, ManagedFileEntry[]> => {
      const grouped: Record<FileCategory, ManagedFileEntry[]> = {
        config: [],
        skill: [],
        command: [],
        agent: [],
        ext: [],
      }

      const scopes: FileScope[] = ctx.config.projectTrusted && ctx.config.paths.project
        ? ['global', 'project']
        : ['global']

      for (const scope of scopes) {
        const rootDir = resolveScopeRoot(scope)
        if (!rootDir || !fs.existsSync(rootDir)) continue

        const anchor = scopeAnchor(scope)

        // plugins/*.json
        const pluginsDir = path.join(rootDir, 'plugins')
        if (isManagedPath(anchor, pluginsDir) && fs.existsSync(pluginsDir)) {
          for (const entry of fs.readdirSync(pluginsDir).sort()) {
            if (!entry.endsWith('.json')) continue
            const name = entry.slice(0, -5)
            if (FORBIDDEN_CONFIG_NAMES.has(name.toLowerCase())) continue
            const abs = path.join(pluginsDir, entry)
            try {
              if (!isManagedPath(anchor, abs)) continue
              const st = fs.statSync(abs)
              if (!st.isFile()) continue
              grouped.config.push({
                scope,
                category: 'config',
                name,
                relPath: path.join('plugins', entry),
                absPath: abs,
                size: st.size,
                updatedAt: st.mtimeMs,
              })
            } catch {
              // Skip unreadable file
            }
          }
        }

        // skills/*/SKILL.md
        const skillsDir = path.join(rootDir, 'skills')
        if (isManagedPath(anchor, skillsDir) && fs.existsSync(skillsDir)) {
          for (const dirent of fs.readdirSync(skillsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
            if (!dirent.isDirectory()) continue
            const abs = path.join(skillsDir, dirent.name, 'SKILL.md')
            if (!fs.existsSync(abs)) continue
            try {
              if (!isManagedPath(anchor, abs)) continue
              const st = fs.statSync(abs)
              grouped.skill.push({
                scope,
                category: 'skill',
                name: dirent.name,
                relPath: path.join('skills', dirent.name, 'SKILL.md'),
                absPath: abs,
                size: st.size,
                updatedAt: st.mtimeMs,
              })
            } catch {
              // Skip
            }
          }
        }

        // commands/*.md & agents/*.md
        for (const [cat, sub] of [['command', 'commands'], ['agent', 'agents']] as const) {
          const dir = path.join(rootDir, sub)
          if (!isManagedPath(anchor, dir) || !fs.existsSync(dir)) continue
          for (const entry of fs.readdirSync(dir).sort()) {
            if (!entry.endsWith('.md')) continue
            const abs = path.join(dir, entry)
            try {
              if (!isManagedPath(anchor, abs)) continue
              const st = fs.statSync(abs)
              if (!st.isFile()) continue
              grouped[cat].push({
                scope,
                category: cat,
                name: entry.slice(0, -3),
                relPath: path.join(sub, entry),
                absPath: abs,
                size: st.size,
                updatedAt: st.mtimeMs,
              })
            } catch {
              // Skip
            }
          }
        }

        // ext/*.ts | *.js
        const extDir = path.join(rootDir, 'ext')
        if (isManagedPath(anchor, extDir) && fs.existsSync(extDir)) {
          for (const entry of fs.readdirSync(extDir).sort()) {
            if (!entry.endsWith('.ts') && !entry.endsWith('.js')) continue
            const abs = path.join(extDir, entry)
            try {
              if (!isManagedPath(anchor, abs)) continue
              const st = fs.statSync(abs)
              if (!st.isFile()) continue
              grouped.ext.push({
                scope,
                category: 'ext',
                name: entry.slice(0, -3),
                relPath: path.join('ext', entry),
                absPath: abs,
                size: st.size,
                updatedAt: st.mtimeMs,
              })
            } catch {
              // Skip
            }
          }
        }
      }

      return grouped
    }

    // --- Routes under `/dashboard/...` ---
    ctx.web.route('GET', '', () => {
      return new Response(renderDashboardHtml(ctx), {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      })
    })

    ctx.web.route('GET', 'api/overview', () => {
      const pages = ctx.web.listPages().filter((p) => p.plugin !== 'dashboard')
      return jsonResponse({
        paths: {
          global: ctx.config.paths.global,
          project: ctx.config.paths.project,
          workspace: ctx.config.paths.workspace,
          projectTrusted: ctx.config.projectTrusted,
        },
        activeMode: ctx.agents.active,
        modes: ctx.agents.list('primary').map((a) => ({
          name: a.name,
          description: resolveText(a.description),
        })),
        activeTheme: ctx.ui.activeTheme,
        themes: ctx.ui.listThemes(),
        pinnedModel: ctx.llm.pinned ?? '',
        models: ctx.llm.models().map((m) => ({
          id: m.id,
          provider: m.provider,
          model: m.model,
          context: m.context,
          caps: m.caps,
          tags: m.tags ?? [],
          local: Boolean(m.local),
        })),
        plugins: ctx.plugins.list(),
        tools: ctx.tools.list().map((tool) => ({
          name: tool.name,
          description: tool.description,
          tags: tool.tags,
        })),
        commands: ctx.commands.list().map((c) => ({
          name: c.name,
          aliases: c.aliases ?? [],
          usage: resolveText(c.usage),
          description: resolveText(c.description),
        })),
        agents: ctx.agents.list().map((a) => ({
          name: a.name,
          mode: a.mode,
          description: resolveText(a.description),
          prefer: a.prefer ?? [],
          needs: a.needs ?? [],
        })),
        pages,
      })
    })

    ctx.web.route('GET', 'api/files', () => {
      return jsonResponse({ grouped: listManagedFiles() })
    })

    ctx.web.route('GET', 'api/file', (req) => {
      const url = new URL(req.url)
      const scope = url.searchParams.get('scope') ?? 'global'
      const category = url.searchParams.get('category') ?? ''
      const name = url.searchParams.get('name') ?? ''

      if (!isValidScope(scope) || !isValidCategory(category)) {
        return jsonResponse({ error: t(ctx, 'dash.err.bad_scope') }, 400)
      }
      const target = resolveTargetFile(scope, category, name)
      if (!target.ok) {
        return jsonResponse({ error: target.error }, target.status)
      }
      if (!fs.existsSync(target.absPath)) {
        return jsonResponse({ error: t(ctx, 'dash.err.not_found') }, 404)
      }
      const raw = fs.readFileSync(target.absPath, 'utf8')
      return jsonResponse({
        scope,
        category,
        name: target.normalizedName,
        absPath: target.absPath,
        relPath: target.relPath,
        content: ctx.secrets.mask(raw),
      })
    })

    ctx.web.route('PUT', 'api/file', async (req) => {
      try {
        const body = (await req.json()) as Record<string, unknown>
        const scope = body.scope ?? 'global'
        const category = body.category
        const name = typeof body.name === 'string' ? body.name : ''
        const content = typeof body.content === 'string' ? body.content : ''

        if (!isValidScope(scope) || !isValidCategory(category)) {
          return jsonResponse({ error: t(ctx, 'dash.err.bad_scope') }, 400)
        }
        const target = resolveTargetFile(scope, category, name)
        if (!target.ok) {
          return jsonResponse({ error: target.error }, target.status)
        }

        let finalContent = content
        if (category === 'config') {
          try {
            const parsed = JSON.parse(content)
            finalContent = `${JSON.stringify(parsed, null, 2)}\n`
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err)
            return jsonResponse({ error: t(ctx, 'dash.err.bad_json', { error: msg }) }, 400)
          }
        }

        atomicWriteFile(target.absPath, finalContent)

        let message = t(ctx, 'dash.msg.saved', { path: target.relPath })
        if (category === 'skill' && ctx.commands.get('skills')) {
          await ctx.commands.execute('/skills reload', { cwd: ctx.config.paths.workspace })
          message = t(ctx, 'dash.msg.skill_saved', { name: target.normalizedName })
        }

        const st = fs.statSync(target.absPath)
        return jsonResponse({
          ok: true,
          message,
          file: {
            scope,
            category,
            name: target.normalizedName,
            relPath: target.relPath,
            absPath: target.absPath,
            size: st.size,
            updatedAt: st.mtimeMs,
          },
        })
      } catch (err) {
        return jsonResponse({ error: err instanceof Error ? err.message : String(err) }, 400)
      }
    })

    ctx.web.route('DELETE', 'api/file', async (req) => {
      const url = new URL(req.url)
      const scope = url.searchParams.get('scope') ?? 'global'
      const category = url.searchParams.get('category') ?? ''
      const name = url.searchParams.get('name') ?? ''

      if (!isValidScope(scope) || !isValidCategory(category)) {
        return jsonResponse({ error: t(ctx, 'dash.err.bad_scope') }, 400)
      }
      const target = resolveTargetFile(scope, category, name)
      if (!target.ok) {
        return jsonResponse({ error: target.error }, target.status)
      }
      if (!fs.existsSync(target.absPath)) {
        return jsonResponse({ error: t(ctx, 'dash.err.not_found') }, 404)
      }

      if (category === 'skill') {
        const skillDir = path.dirname(target.absPath)
        if (!isInsideDir(target.categoryDir, skillDir)) {
          return jsonResponse({ error: t(ctx, 'dash.err.outside') }, 403)
        }
        fs.rmSync(skillDir, { recursive: true, force: true })
        if (ctx.commands.get('skills')) {
          await ctx.commands.execute('/skills reload', { cwd: ctx.config.paths.workspace })
        }
      } else {
        fs.unlinkSync(target.absPath)
      }

      return jsonResponse({ ok: true, deleted: target.relPath })
    })

    ctx.web.route('GET', 'api/instructions', () => {
      const globalPath = path.join(ctx.config.paths.global, 'AGENTS.md')
      if (!isManagedPath(ctx.config.paths.global, globalPath)) {
        return jsonResponse({ error: t(ctx, 'dash.err.instr_outside') }, 403)
      }
      const globalExists = fs.existsSync(globalPath) && fs.statSync(globalPath).isFile()
      const globalContent = globalExists ? ctx.secrets.mask(fs.readFileSync(globalPath, 'utf8')) : ''

      const workspace = ctx.config.paths.workspace
      const projAgents = path.join(workspace, 'AGENTS.md')
      const projClaude = path.join(workspace, 'CLAUDE.md')
      let projPath = projAgents
      let projFilename = 'AGENTS.md'
      let projExists = false
      if (!isManagedPath(workspace, projAgents) ||
          (!fs.existsSync(projAgents) && !isManagedPath(workspace, projClaude))) {
        return jsonResponse({ error: t(ctx, 'dash.err.instr_outside') }, 403)
      }
      if (fs.existsSync(projAgents) && fs.statSync(projAgents).isFile()) {
        projPath = projAgents
        projFilename = 'AGENTS.md'
        projExists = true
      } else if (fs.existsSync(projClaude) && fs.statSync(projClaude).isFile()) {
        projPath = projClaude
        projFilename = 'CLAUDE.md'
        projExists = true
      }
      const projContent = projExists ? ctx.secrets.mask(fs.readFileSync(projPath, 'utf8')) : ''

      return jsonResponse({
        global: { exists: globalExists, path: globalPath, content: globalContent },
        project: { exists: projExists, filename: projFilename, path: projPath, content: projContent },
      })
    })

    ctx.web.route('PUT', 'api/instructions', async (req) => {
      try {
        const body = (await req.json()) as { target?: unknown; content?: unknown }
        const target = body.target
        const content = typeof body.content === 'string' ? body.content : ''
        if (target !== 'global' && target !== 'project') {
          return jsonResponse({ error: t(ctx, 'dash.err.bad_target') }, 400)
        }

        let filePath: string
        let label: string
        if (target === 'global') {
          filePath = path.join(ctx.config.paths.global, 'AGENTS.md')
          label = t(ctx, 'dash.label.global_agents')
        } else {
          const workspace = ctx.config.paths.workspace
          const projAgents = path.join(workspace, 'AGENTS.md')
          const projClaude = path.join(workspace, 'CLAUDE.md')
          if (!fs.existsSync(projAgents) && fs.existsSync(projClaude)) {
            filePath = projClaude
            label = t(ctx, 'dash.label.project_claude')
          } else {
            filePath = projAgents
            label = t(ctx, 'dash.label.project_agents')
          }
        }

        if (!isManagedPath(scopeAnchor(target), filePath)) {
          return jsonResponse({ error: t(ctx, 'dash.err.instr_outside') }, 403)
        }
        atomicWriteFile(filePath, content)
        return jsonResponse({
          ok: true,
          path: filePath,
          message: t(ctx, 'dash.msg.instr_saved', { label }),
        })
      } catch (err) {
        return jsonResponse({ error: err instanceof Error ? err.message : String(err) }, 400)
      }
    })

    ctx.web.route('POST', 'api/plugins/toggle', async (req) => {
      try {
        const body = (await req.json()) as { name?: unknown; enable?: unknown }
        const name = typeof body.name === 'string' ? body.name.trim() : ''
        const enable = Boolean(body.enable)
        if (!name) return jsonResponse({ error: t(ctx, 'dash.err.plugin_required') }, 400)
        if (name === 'dashboard' && !enable) {
          return jsonResponse(
            { error: t(ctx, 'dash.err.self_disable') },
            400,
          )
        }
        if (enable) await ctx.plugins.enable(name)
        else await ctx.plugins.disable(name)
        return jsonResponse({ ok: true, name, enable })
      } catch (err) {
        return jsonResponse({ error: err instanceof Error ? err.message : String(err) }, 400)
      }
    })

    ctx.web.route('POST', 'api/mode', async (req) => {
      try {
        const body = (await req.json()) as { mode?: unknown }
        const mode = typeof body.mode === 'string' ? body.mode.trim() : ''
        if (!mode) return jsonResponse({ error: t(ctx, 'dash.err.mode_required') }, 400)
        ctx.agents.setActive(mode)
        return jsonResponse({ ok: true, mode })
      } catch (err) {
        return jsonResponse({ error: err instanceof Error ? err.message : String(err) }, 400)
      }
    })

    ctx.web.route('POST', 'api/theme', async (req) => {
      try {
        const body = (await req.json()) as { theme?: unknown; save?: unknown }
        const theme = typeof body.theme === 'string' ? body.theme.trim() : ''
        if (!theme) return jsonResponse({ error: t(ctx, 'dash.err.theme_required') }, 400)
        ctx.ui.setTheme(theme, { save: Boolean(body.save) })
        return jsonResponse({ ok: true, theme })
      } catch (err) {
        return jsonResponse({ error: err instanceof Error ? err.message : String(err) }, 400)
      }
    })

    ctx.web.route('POST', 'api/model', async (req) => {
      try {
        const body = (await req.json()) as { model?: unknown }
        const model = typeof body.model === 'string' ? body.model.trim() : ''
        if (!model) {
          ctx.llm.pin(undefined)
          return jsonResponse({ ok: true, pinned: '' })
        }
        const exists = ctx.llm.models().some((m) => m.id === model)
        if (!exists) {
          return jsonResponse({ error: t(ctx, 'llm.model_not_found', { model }) }, 404)
        }
        ctx.llm.pin(model)
        return jsonResponse({ ok: true, pinned: model })
      } catch (err) {
        return jsonResponse({ error: err instanceof Error ? err.message : String(err) }, 400)
      }
    })

    // --- CLI Command `/dashboard` (aliases `/dash`, `/web`) ---
    ctx.commands.register({
      name: 'dashboard',
      aliases: ['dash', 'web'],
      usage: '[open | url]',
      description: lt(ctx, 'dash.cmd.desc'),
      async run(args) {
        await ctx.web.ready()
        const dashUrl = ctx.web.url()
        const sub = args.trim().toLowerCase()

        if (sub === 'url') {
          ctx.ui.info(`Dashboard: ${dashUrl}`)
          return
        }

        if (sub === 'open') {
          const opened = openInBrowser(dashUrl)
          if (opened) {
            ctx.ui.success(t(ctx, 'dash.cmd.opened', { url: dashUrl }))
          } else {
            ctx.ui.info(t(ctx, 'dash.cmd.url', { url: dashUrl }))
          }
          return
        }

        const otherPages = ctx.web.listPages().filter((p) => p.plugin !== 'dashboard')
        const lines = [
          t(ctx, 'dash.cmd.panel', { url: dashUrl }),
          t(ctx, 'dash.cmd.open_hint'),
        ]
        if (otherPages.length > 0) {
          lines.push('')
          lines.push(t(ctx, 'dash.cmd.other_pages'))
          for (const p of otherPages) {
            lines.push(`  • ${p.plugin}: ${p.url}`)
          }
        }
        ctx.ui.panel('plugsh Dashboard', lines.join('\n'))
      },
    })

    // --- Tab Completion ---
    ctx.ui.registerCompleter((line) => {
      const m = line.match(/^\/(dashboard|dash|web)\s+([^\s]*)$/)
      if (!m) return undefined
      const prefix = m[2] ?? ''
      const items = DASHBOARD_SUBCOMMANDS.filter((s) => s.startsWith(prefix))
      return items.length > 0 ? { items: [...items], replace: prefix } : undefined
    })
  },
}

export default dashboardPlugin
