import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { Context } from 'cordis'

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

function renderDashboardHtml(): string {
  return `<!doctype html>
<html lang="tr">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>dsh · Kontrol Paneli</title>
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
      <h1>dsh <span class="tag">Dashboard</span></h1>
      <div class="sub" id="brandWorkspace">Yükleniyor...</div>
    </div>
    <button type="button" class="nav-btn active" data-tab="overview">Genel Bakış</button>
    <button type="button" class="nav-btn" data-tab="instructions">AGENTS.md <span class="nav-count" id="cntInstr">0</span></button>
    <button type="button" class="nav-btn" data-tab="plugins">Plugins <span class="nav-count" id="cntPlugins">0</span></button>
    <button type="button" class="nav-btn" data-tab="config">Ayarlar (JSON) <span class="nav-count" id="cntConfigs">0</span></button>
    <button type="button" class="nav-btn" data-tab="skill">Skills <span class="nav-count" id="cntSkills">0</span></button>
    <button type="button" class="nav-btn" data-tab="command">Commands <span class="nav-count" id="cntCommands">0</span></button>
    <button type="button" class="nav-btn" data-tab="agent">Agents <span class="nav-count" id="cntAgents">0</span></button>
    <button type="button" class="nav-btn" data-tab="ext">Harici Ext (.ts) <span class="nav-count" id="cntExts">0</span></button>
    <button type="button" class="nav-btn" data-tab="tools">Tools &amp; Models <span class="nav-count" id="cntTools">0</span></button>

    <div class="nav-section">Eklenti Web Uygulamaları</div>
    <div id="pluginAppsList"><div class="note">Yok</div></div>
  </aside>

  <main>
    <div class="topbar">
      <h2 id="viewTitle">Genel Bakış</h2>
      <div style="display:flex;gap:8px;">
        <button type="button" class="btn" id="refreshBtn">Yenile</button>
      </div>
    </div>
    <div id="content"></div>
  </main>

  <div class="toast" id="toast"></div>

  <script>
    let overview = null;
    let filesByCat = { config: [], skill: [], command: [], agent: [], ext: [] };
    let instructionsData = null;
    let activeTab = 'overview';
    let selectedFile = null; // { scope, category, name, absPath }
    let editorContent = '';
    let searchTerm = '';

    const TAB_TITLES = {
      overview: 'Genel Bakış',
      instructions: 'AGENTS.md (dsh Talimatları)',
      plugins: 'Eklentiler (Plugins)',
      config: 'Eklenti Ayarları (plugins/*.json)',
      skill: 'Skills (skills/*/SKILL.md)',
      command: 'Markdown Komutları (commands/*.md)',
      agent: 'Agents & Modlar (agents/*.md)',
      ext: 'Harici Eklentiler (ext/*.ts)',
      tools: 'Araçlar & LLM Modelleri',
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
        return '---\\nname: ' + name + '\\ndescription: ' + name + ' kullanım rehberi\\n---\\n\\n# ' + name + '\\n\\n1. İlk adımı buraya yaz.\\n';
      }
      if (category === 'command') {
        return '---\\ndescription: /' + name + ' şablon komutu\\nusage: /' + name + ' <argüman>\\n---\\n\\nŞu konuyu incele: $ARGUMENTS\\n';
      }
      if (category === 'agent') {
        return '---\\ndescription: ' + name + ' uzman alt-ajanı\\nmode: subagent\\ntools: { tags: [read] }\\nprefer: [reasoning]\\n---\\n\\nYou are a focused specialist. Inspect files and report clearly in the user language.\\n';
      }
      return 'export default {\\n  name: ' + JSON.stringify(name) + ',\\n  inject: [\\'commands\\', \\'ui\\'],\\n  apply(ctx: any) {\\n    ctx.commands.register({\\n      name: ' + JSON.stringify(name) + ',\\n      description: \\'Özel eklenti komutu\\',\\n      run() {\\n        ctx.ui.success(\\'Çalışıyor!\\')\\n      },\\n    })\\n  },\\n}\\n';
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
        appsWrap.appendChild(el('div', { className: 'note', text: 'Başka aktif web eklentisi yok' }));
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
        toast('Dosya açılamadı: ' + err.message, true);
      }
    }

    function renderOverview(root) {
      const activePlugins = overview.plugins.filter((p) => p.state === 'active').length;
      const stats = el('section', { className: 'stats' }, [
        el('div', { className: 'stat' }, [el('div', { className: 'label', text: 'Aktif Eklenti' }), el('div', { className: 'val', text: activePlugins + ' / ' + overview.plugins.length })]),
        el('div', { className: 'stat' }, [el('div', { className: 'label', text: 'Araçlar (Tools)' }), el('div', { className: 'val', text: String(overview.tools.length) })]),
        el('div', { className: 'stat' }, [el('div', { className: 'label', text: 'Komutlar' }), el('div', { className: 'val', text: String(overview.commands.length) })]),
        el('div', { className: 'stat' }, [el('div', { className: 'label', text: 'Skills' }), el('div', { className: 'val', text: String(filesByCat.skill.length) })]),
        el('div', { className: 'stat' }, [el('div', { className: 'label', text: 'Modeller' }), el('div', { className: 'val', text: String(overview.models.length) })]),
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
          toast('Mod değiştirildi: ' + modeSel.value);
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
          toast('Tema kaydedildi: ' + themeSel.value);
          await refreshAll();
        } catch (err) {
          toast(err.message, true);
        }
      });

      const modelSel = el('select');
      modelSel.appendChild(el('option', { value: '', text: 'Otomatik (router seçer)' }));
      for (const m of overview.models) {
        const opt = el('option', { value: m.id, text: m.id + ' (' + m.provider + ')' });
        if (m.id === overview.pinnedModel) opt.selected = true;
        modelSel.appendChild(opt);
      }
      modelSel.addEventListener('change', async () => {
        try {
          await api('model', 'POST', { model: modelSel.value || '' });
          toast(modelSel.value ? ('Model sabitlendi: ' + modelSel.value) : 'Otomatik model seçimi aktif');
          await refreshAll();
        } catch (err) {
          toast(err.message, true);
        }
      });

      root.appendChild(
        el('section', { className: 'card' }, [
          el('h3', { text: 'Hızlı Kontroller' }),
          el('div', { className: 'controls-grid' }, [
            el('div', { className: 'field' }, [el('label', { text: 'Aktif Çalışma Modu' }), modeSel]),
            el('div', { className: 'field' }, [el('label', { text: 'Terminal Teması (kalıcı)' }), themeSel]),
            el('div', { className: 'field' }, [el('label', { text: 'Sabitlenen Model' }), modelSel]),
          ]),
        ]),
      );

      const pathsBody = [
        'Global DEV_SHELL_HOME: ' + overview.paths.global,
        'Workspace: ' + overview.paths.workspace,
        'Proje .dsh/: ' + (overview.paths.project ? (overview.paths.project + ' (güvenilir)') : 'Yok veya güvenilmiyor'),
      ].join('\\n');
      root.appendChild(
        el('section', { className: 'card' }, [
          el('h3', { text: 'Ortam & Güvenlik' }),
          el('pre', { style: 'margin:0;white-space:pre-wrap;font-size:0.84rem;color:var(--muted);', text: pathsBody }),
          el('div', { className: 'note', text: 'Güvenlik kuralı (D-40 / D-65): identity.json gizli değerleri bu panele asla açılmaz; düzenleme yalnızca plugins, skills, commands, agents ve ext dizinleriyle sınırlıdır.' }),
        ]),
      );
    }

    function renderPlugins(root) {
      const search = el('input', {
        className: 'search-bar',
        type: 'search',
        placeholder: 'Eklenti ara...',
        value: searchTerm,
        onInput: (ev) => { searchTerm = ev.target.value; render(); },
      });

      const q = searchTerm.trim().toLowerCase();
      const rows = overview.plugins.filter((p) => !q || p.name.toLowerCase().includes(q) || p.source.includes(q));

      const tbody = el('tbody');
      for (const p of rows) {
        const stateCls = p.state === 'active' ? 'b-ok' : p.state === 'failed' ? 'b-err' : 'b-muted';
        const stateText = p.state === 'active' ? 'aktif' : p.state === 'failed' ? 'hatalı' : 'kapalı';

        const actions = [];
        if (!p.required) {
          actions.push(
            el('button', {
              type: 'button',
              className: 'btn btn-sm ' + (p.state === 'active' ? 'btn-danger' : 'btn-ok'),
              text: p.state === 'active' ? 'Kapat' : 'Aç',
              onClick: async () => {
                try {
                  await api('plugins/toggle', 'POST', { name: p.name, enable: p.state !== 'active' });
                  toast(p.name + (p.state === 'active' ? ' kapatıldı' : ' açıldı'));
                  await refreshAll();
                } catch (err) {
                  toast(err.message, true);
                }
              },
            }),
          );
        } else {
          actions.push(el('span', { className: 'badge b-info', text: 'zorunlu' }));
        }

        const hasCfg = filesByCat.config.find((c) => c.name === p.name);
        if (hasCfg) {
          actions.push(
            el('button', {
              type: 'button',
              className: 'btn btn-sm',
              style: 'margin-left:6px;',
              text: 'Ayar',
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
              el('thead', {}, [el('tr', {}, [el('th', { text: 'Ad' }), el('th', { text: 'Kaynak' }), el('th', { text: 'Durum' }), el('th', { text: 'İşlem' })])]),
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

      const nameInput = el('input', { type: 'text', placeholder: 'Yeni ad (örn. my-item)' });
      const scopeSel = el('select');
      scopeSel.appendChild(el('option', { value: 'global', text: 'global (~/.dev-shell-harness)' }));
      if (overview.paths.project) {
        scopeSel.appendChild(el('option', { value: 'project', text: 'project (.dsh)' }));
      }
      const createBtn = el('button', {
        type: 'button',
        className: 'btn btn-primary btn-sm',
        text: '+ Yeni',
        onClick: async () => {
          const name = nameInput.value.trim();
          if (!name) { toast('Önce bir ad yazın.', true); return; }
          const tpl = defaultTemplate(category, name);
          try {
            const res = await api('file', 'PUT', { scope: scopeSel.value, category, name, content: tpl });
            toast('Oluşturuldu: ' + name);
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
        el('h3', { text: 'Dosyalar (' + items.length + ')' }),
        el('div', { className: 'new-form' }, [nameInput, scopeSel, createBtn]),
      ]);

      const listWrap = el('div', { className: 'file-list' });
      if (items.length === 0) {
        listWrap.appendChild(el('div', { className: 'empty', text: 'Bu kategoride henüz dosya yok.' }));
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
        editorCol.appendChild(el('div', { className: 'empty', text: 'Düzenlemek için soldan bir dosya seçin veya yeni oluşturun.' }));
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
              text: 'JSON Formatla',
              onClick: () => {
                try {
                  const formatted = JSON.stringify(JSON.parse(textarea.value), null, 2) + '\\n';
                  textarea.value = formatted;
                  editorContent = formatted;
                  toast('JSON geçerli ve formatlandı');
                } catch (err) {
                  toast('Geçersiz JSON: ' + err.message, true);
                }
              },
            }),
          );
        }

        btns.push(
          el('button', {
            type: 'button',
            className: 'btn btn-primary btn-sm',
            text: category === 'skill' ? 'Kaydet & Yenile' : 'Kaydet',
            onClick: async () => {
              try {
                const res = await api('file', 'PUT', {
                  scope: selectedFile.scope,
                  category: selectedFile.category,
                  name: selectedFile.name,
                  content: textarea.value,
                });
                toast(res.message || 'Kaydedildi');
                await refreshAll();
              } catch (err) {
                toast('Kaydedilemedi: ' + err.message, true);
              }
            },
          }),
        );

        btns.push(
          el('button', {
            type: 'button',
            className: 'btn btn-danger btn-sm',
            text: 'Sil',
            onClick: async () => {
              try {
                const q = 'file?scope=' + encodeURIComponent(selectedFile.scope)
                  + '&category=' + encodeURIComponent(selectedFile.category)
                  + '&name=' + encodeURIComponent(selectedFile.name);
                await api(q, 'DELETE');
                toast('Silindi: ' + selectedFile.name);
                selectedFile = null;
                editorContent = '';
                await refreshAll();
              } catch (err) {
                toast('Silinemedi: ' + err.message, true);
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
          config: 'JSON doğrulaması yapılır ve atomik olarak kaydedilir. Bazı eklenti ayarları için ilgili eklentiyi Plugins sekmesinden kapatıp açabilirsin.',
          skill: 'Kaydettiğinde /skills reload otomatik çalışır ve modelin skill aracı anında güncellenir.',
          command: 'Markdown komut değişiklikleri bir sonraki açılışta veya md-commands eklentisi yeniden açıldığında uygulanır.',
          agent: 'Agent değişiklikleri bir sonraki açılışta veya md-agents eklentisi yeniden açıldığında uygulanır.',
          ext: 'Harici .ts eklentilerindeki değişiklikler dsh yeniden başlatıldığında yüklenir.',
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
          el('h3', { text: 'Aktif Araçlar (' + overview.tools.length + ')' }),
          el('div', { className: 'table-wrap' }, [
            el('table', {}, [
              el('thead', {}, [el('tr', {}, [el('th', { text: 'Araç' }), el('th', { text: 'Etiketler' }), el('th', { text: 'Açıklama' })])]),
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
          el('h3', { text: 'Aktif Slash Komutları (' + overview.commands.length + ')' }),
          el('div', { className: 'table-wrap' }, [
            el('table', {}, [
              el('thead', {}, [el('tr', {}, [el('th', { text: 'Komut' }), el('th', { text: 'Alias' }), el('th', { text: 'Açıklama' })])]),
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
            el('td', {}, [el('strong', { text: m.id }), isPinned ? el('span', { className: 'badge b-ok', style: 'margin-left:6px;', text: 'sabit' }) : null]),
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
                text: isPinned ? 'Kaldır' : 'Sabitle',
                onClick: async () => {
                  try {
                    await api('model', 'POST', { model: isPinned ? '' : m.id });
                    toast(isPinned ? 'Sabitleme kaldırıldı' : ('Sabitlendi: ' + m.id));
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
          el('h3', { text: 'Keşfedilen LLM Modelleri (' + overview.models.length + ')' }),
          overview.models.length === 0
            ? el('div', { className: 'empty', text: 'Katalogda model yok.' })
            : el('div', { className: 'table-wrap' }, [
                el('table', {}, [
                  el('thead', {}, [el('tr', {}, [el('th', { text: 'Model' }), el('th', { text: 'Sağlayıcı' }), el('th', { text: 'Context' }), el('th', { text: 'Yetenekler' }), el('th', { text: 'İşlem' })])]),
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

      const globalTemplate = [
        '# dsh Global Talimatları (~/.dev-shell-harness/AGENTS.md)',
        '',
        'Bu dosya dsh\\'ı çalıştırdığın tüm projelerde system prompt\\'a otomatik eklenir.',
        '',
        '## Genel Tercihler',
        '- Yanıtları kısa, net ve Türkçe ver.',
        '- Değişiklik yapmadan önce ilgili dosyaları oku ve ardından test/tip kontrolü çalıştır.',
        '- Gizli bilgileri (API anahtarı, şifre, token) asla dosyalara veya çıktılara yazma.',
        '',
      ].join('\\n');

      const buildCard = (targetKey, title, subtitle, info, tpl) => {
        const ta = el('textarea', { className: 'code-editor', style: 'min-height:240px;' });
        ta.value = info.content || '';

        const statusBadge = el('span', {
          className: 'badge ' + (info.exists ? 'b-ok' : 'b-muted'),
          text: info.exists ? 'aktif' : 'henüz yok',
        });

        const btns = [];
        if (!info.exists && tpl) {
          btns.push(
            el('button', {
              type: 'button',
              className: 'btn btn-sm',
              text: 'Şablon Doldur',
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
                toast(res.message || 'Kaydedildi');
                await refreshAll();
              } catch (err) {
                toast('Kaydedilemedi: ' + err.message, true);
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
          'Global dsh Talimatları (~/.dev-shell-harness/AGENTS.md)',
          'Tüm projelerde dsh\\'ın genel davranışını yönetir. Kaydedildiğinde bir sonraki turda otomatik devreye girer.',
          data.global,
          globalTemplate,
        ),
      );

      root.appendChild(
        buildCard(
          'project',
          'Proje Talimatları (' + (data.project.filename || 'AGENTS.md') + ')',
          'Yalnızca bu çalışma alanı için geçerlidir. Global talimatların ardından system prompt\\'a eklenir.',
          data.project,
          '# Proje Talimatları\\n\\n- Proje mimarisi ve çalışma kurallarını buraya yaz.\\n',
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
      refreshAll().then(() => toast('Yenilendi')).catch((err) => toast(err.message, true));
    });

    refreshAll().catch((err) => toast('Yükleme hatası: ' + err.message, true));
  </script>
</body>
</html>`
}

/**
 * Built-in optional Web Control Plane plugin (`src/plugins/dashboard.ts`, D-65).
 * Mounted on the shared `ctx.web` server under `/dashboard/`.
 * Security boundaries:
 * - Strictly jailed to `plugins/`, `skills/`, `commands/`, `agents/`, and `ext/` under
 *   global `~/.dev-shell-harness/` (and trusted project `.dsh/`).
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
        return { ok: false, status: 403, error: 'Proje .dsh/ klasörü mevcut değil veya güvenilir işaretli değil.' }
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
          error: `Geçersiz dosya adı: "${rawName}". Sadece harf, rakam, '.', '_' ve '-' kullanın.`,
        }
      }

      if (category === 'config' && FORBIDDEN_CONFIG_NAMES.has(cleanName.toLowerCase())) {
        return {
          ok: false,
          status: 403,
          error: `"${cleanName}" dosyası güvenlik politikası gereği web panelinden erişilemez.`,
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
        return { ok: false, status: 403, error: 'Yol güvenlik sınırı dışında.' }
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
      return new Response(renderDashboardHtml(), {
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
          description: a.description,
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
        tools: ctx.tools.list().map((t) => ({
          name: t.name,
          description: t.description,
          tags: t.tags,
        })),
        commands: ctx.commands.list().map((c) => ({
          name: c.name,
          aliases: c.aliases ?? [],
          usage: c.usage ?? '',
          description: c.description,
        })),
        agents: ctx.agents.list().map((a) => ({
          name: a.name,
          mode: a.mode,
          description: a.description,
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
        return jsonResponse({ error: 'Geçersiz scope veya category parametresi.' }, 400)
      }
      const target = resolveTargetFile(scope, category, name)
      if (!target.ok) {
        return jsonResponse({ error: target.error }, target.status)
      }
      if (!fs.existsSync(target.absPath)) {
        return jsonResponse({ error: 'Dosya bulunamadı.' }, 404)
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
          return jsonResponse({ error: 'Geçersiz scope veya category.' }, 400)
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
            return jsonResponse({ error: `Geçersiz JSON: ${msg}` }, 400)
          }
        }

        atomicWriteFile(target.absPath, finalContent)

        let message = `Kaydedildi: ${target.relPath}`
        if (category === 'skill' && ctx.commands.get('skills')) {
          await ctx.commands.execute('/skills reload', { cwd: ctx.config.paths.workspace })
          message = `Skill kaydedildi ve canlı yenilendi: ${target.normalizedName}`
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
        return jsonResponse({ error: 'Geçersiz scope veya category.' }, 400)
      }
      const target = resolveTargetFile(scope, category, name)
      if (!target.ok) {
        return jsonResponse({ error: target.error }, target.status)
      }
      if (!fs.existsSync(target.absPath)) {
        return jsonResponse({ error: 'Dosya bulunamadı.' }, 404)
      }

      if (category === 'skill') {
        const skillDir = path.dirname(target.absPath)
        if (!isInsideDir(target.categoryDir, skillDir)) {
          return jsonResponse({ error: 'Yol güvenlik sınırı dışında.' }, 403)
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
        return jsonResponse({ error: 'Talimat dosyası yolu güvenlik sınırı dışında.' }, 403)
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
        return jsonResponse({ error: 'Talimat dosyası yolu güvenlik sınırı dışında.' }, 403)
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
          return jsonResponse({ error: 'Geçersiz hedef: yalnızca global veya project olabilir.' }, 400)
        }

        let filePath: string
        let label: string
        if (target === 'global') {
          filePath = path.join(ctx.config.paths.global, 'AGENTS.md')
          label = 'Global AGENTS.md'
        } else {
          const workspace = ctx.config.paths.workspace
          const projAgents = path.join(workspace, 'AGENTS.md')
          const projClaude = path.join(workspace, 'CLAUDE.md')
          if (!fs.existsSync(projAgents) && fs.existsSync(projClaude)) {
            filePath = projClaude
            label = 'Proje CLAUDE.md'
          } else {
            filePath = projAgents
            label = 'Proje AGENTS.md'
          }
        }

        if (!isManagedPath(scopeAnchor(target), filePath)) {
          return jsonResponse({ error: 'Talimat dosyası yolu güvenlik sınırı dışında.' }, 403)
        }
        atomicWriteFile(filePath, content)
        return jsonResponse({
          ok: true,
          path: filePath,
          message: `${label} kaydedildi (bir sonraki turda otomatik geçerli olur).`,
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
        if (!name) return jsonResponse({ error: 'Eklenti adı gerekli.' }, 400)
        if (name === 'dashboard' && !enable) {
          return jsonResponse(
            { error: 'Dashboard kendini web arayüzünden kapatamaz; terminalde `/plugins off dashboard` kullanın.' },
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
        if (!mode) return jsonResponse({ error: 'Mod adı gerekli.' }, 400)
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
        if (!theme) return jsonResponse({ error: 'Tema adı gerekli.' }, 400)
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
          return jsonResponse({ error: `Model katalogda bulunamadı: ${model}` }, 404)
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
      description: 'Yerel web kontrol panelini gösterir veya tarayıcıda açar',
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
            ctx.ui.success(`Kontrol paneli tarayıcıda açıldı: ${dashUrl}`)
          } else {
            ctx.ui.info(`Kontrol paneli URL: ${dashUrl}`)
          }
          return
        }

        const otherPages = ctx.web.listPages().filter((p) => p.plugin !== 'dashboard')
        const lines = [
          `Kontrol paneli: ${dashUrl}`,
          `Tarayıcıda açmak için: /dashboard open`,
        ]
        if (otherPages.length > 0) {
          lines.push('')
          lines.push('Diğer eklenti web sayfaları:')
          for (const p of otherPages) {
            lines.push(`  • ${p.plugin}: ${p.url}`)
          }
        }
        ctx.ui.panel('dsh Dashboard', lines.join('\n'))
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
