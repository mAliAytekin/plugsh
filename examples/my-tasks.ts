import { spawn } from 'node:child_process'
import path from 'node:path'

type TaskStatus = 'todo' | 'in_progress' | 'done'
type TaskPriority = 'low' | 'medium' | 'high'

interface TaskItem {
  id: string
  title: string
  description: string
  status: TaskStatus
  priority: TaskPriority
  tags: string[]
  dueDate?: string
  createdAt: number
  updatedAt: number
}

interface TasksStoreData {
  version: 1
  nextSeq: number
  tasks: TaskItem[]
}

interface MyTasksContext {
  store: {
    dir(): string
    get<T>(key: string): Promise<T | undefined>
    set<T>(key: string, value: T): Promise<void>
  }
  web: {
    ready?(): Promise<void>
    route(
      method: 'GET' | 'POST' | 'PUT' | 'DELETE',
      path: string,
      handler: (req: Request) => Response | Promise<Response>,
    ): () => void
    sse(path: string): { send(event: string, data: unknown): void }
    url(path?: string): string
  }
  tools: {
    register(tool: {
      name: string
      description: string
      parameters: Record<string, unknown>
      tags: string[]
      subject?(args: Record<string, unknown>): string
      execute(args: Record<string, unknown>): Promise<string | { content: string; isError?: boolean }> | string
    }): () => void
  }
  commands: {
    register(cmd: {
      name: string
      aliases?: string[]
      description: string
      usage?: string
      run(args: string): Promise<void> | void
    }): () => void
  }
  ui: {
    info(text: string): void
    success(text: string): void
    warn(text: string): void
    error(text: string): void
    panel(title: string, body: string): void
    colorize(role: string, text: string): string
    registerHeaderWidget(w: { id: string; order?: number; render(): string | undefined }): () => void
    registerCompleter(
      fn: (line: string) => { items: string[]; replace: string } | undefined,
    ): () => void
  }
}

const VALID_STATUSES: TaskStatus[] = ['todo', 'in_progress', 'done']
const VALID_PRIORITIES: TaskPriority[] = ['low', 'medium', 'high']
const STATUS_LABELS: Record<TaskStatus, string> = {
  todo: 'Yapılacak',
  in_progress: 'Devam Ediyor',
  done: 'Tamamlandı',
}
const PRIORITY_LABELS: Record<TaskPriority, string> = {
  low: 'Düşük',
  medium: 'Orta',
  high: 'Yüksek',
}
const SUBCOMMANDS = ['list', 'open', 'url', 'add', 'start', 'done', 'todo', 'delete'] as const

function isStatus(v: unknown): v is TaskStatus {
  return typeof v === 'string' && VALID_STATUSES.includes(v as TaskStatus)
}

function isPriority(v: unknown): v is TaskPriority {
  return typeof v === 'string' && VALID_PRIORITIES.includes(v as TaskPriority)
}

function normalizeTags(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw
      .map((item) => String(item).trim())
      .filter(Boolean)
      .slice(0, 12)
  }
  if (typeof raw === 'string') {
    return raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 12)
  }
  return []
}

function normalizeTaskId(input: string): string {
  const trimmed = input.trim().toUpperCase()
  if (/^\d+$/.test(trimmed)) return `T-${trimmed}`
  return trimmed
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

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  })
}

function renderWebAppHtml(storagePath: string): string {
  const escapedStoragePath = storagePath
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')

  return `<!doctype html>
<html lang="tr">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>plugsh · My Tasks</title>
  <style>
    :root {
      --bg: #0f172a;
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
      line-height: 1.5;
    }
    .container {
      max-width: 980px;
      margin: 0 auto;
      padding: 28px 20px 64px;
    }
    header {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      margin-bottom: 22px;
    }
    .title-group h1 {
      margin: 0;
      font-size: 1.5rem;
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .pill {
      font-size: 0.72rem;
      font-weight: 700;
      letter-spacing: 0.04em;
      padding: 3px 9px;
      border-radius: 999px;
      background: rgba(56, 189, 248, 0.16);
      color: var(--accent);
      border: 1px solid rgba(56, 189, 248, 0.35);
    }
    .live-badge {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 0.8rem;
      color: var(--muted);
    }
    .dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: var(--ok);
      box-shadow: 0 0 8px var(--ok);
    }
    .dot.offline { background: var(--warn); box-shadow: none; }
    .storage-note {
      font-size: 0.76rem;
      color: var(--muted);
      margin-top: 4px;
      word-break: break-all;
    }
    .stats {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 12px;
      margin-bottom: 22px;
    }
    @media (max-width: 680px) {
      .stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    }
    .stat-card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 14px 16px;
    }
    .stat-card .label { font-size: 0.78rem; color: var(--muted); }
    .stat-card .value { font-size: 1.6rem; font-weight: 700; margin-top: 2px; }
    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 18px;
      margin-bottom: 20px;
    }
    .card h2 {
      margin: 0 0 12px;
      font-size: 0.96rem;
      color: var(--muted);
      text-transform: uppercase;
      letter-spacing: 0.05em;
    }
    form.add-form {
      display: grid;
      grid-template-columns: 1fr 140px 150px;
      gap: 10px;
    }
    @media (max-width: 720px) {
      form.add-form { grid-template-columns: 1fr; }
    }
    .full-row { grid-column: 1 / -1; }
    input, textarea, select, button {
      font: inherit;
      color: var(--text);
    }
    input, textarea, select {
      background: var(--bg);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 9px 12px;
      outline: none;
    }
    input:focus, textarea:focus, select:focus {
      border-color: var(--accent);
    }
    textarea { resize: vertical; min-height: 54px; }
    .form-footer {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      align-items: center;
      justify-content: space-between;
    }
    .form-footer input { flex: 1; min-width: 180px; }
    button {
      border: none;
      border-radius: 8px;
      padding: 9px 15px;
      cursor: pointer;
      font-weight: 600;
      transition: opacity 0.15s, background 0.15s;
    }
    button:hover { opacity: 0.9; }
    .btn-primary { background: var(--accent-strong); color: #fff; }
    .btn-ghost { background: var(--surface-2); color: var(--text); border: 1px solid var(--border); }
    .btn-danger { background: rgba(239, 68, 68, 0.16); color: #fca5a5; border: 1px solid rgba(239, 68, 68, 0.35); }
    .btn-sm { padding: 5px 10px; font-size: 0.8rem; }
    .toolbar {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 14px;
    }
    .tabs {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .tab {
      background: var(--surface-2);
      color: var(--muted);
      border: 1px solid var(--border);
      padding: 6px 12px;
      border-radius: 999px;
      font-size: 0.82rem;
    }
    .tab.active {
      background: var(--accent-strong);
      color: #fff;
      border-color: var(--accent);
    }
    .search-group {
      display: flex;
      gap: 8px;
      flex: 1;
      max-width: 380px;
    }
    .search-group input { flex: 1; min-width: 140px; }
    .task-list {
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .task-item {
      background: var(--bg);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 14px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .task-item.done { opacity: 0.68; }
    .task-top {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-start;
      justify-content: space-between;
      gap: 10px;
    }
    .task-title-wrap {
      display: flex;
      align-items: center;
      gap: 9px;
      flex: 1;
      min-width: 220px;
    }
    .task-id {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 0.78rem;
      color: var(--accent);
      background: rgba(56, 189, 248, 0.12);
      padding: 2px 7px;
      border-radius: 6px;
    }
    .task-title {
      font-weight: 600;
      font-size: 1rem;
    }
    .task-item.done .task-title { text-decoration: line-through; }
    .task-desc {
      margin: 0;
      font-size: 0.88rem;
      color: var(--muted);
      white-space: pre-wrap;
    }
    .task-meta {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      font-size: 0.76rem;
    }
    .badge {
      padding: 2px 8px;
      border-radius: 999px;
      font-weight: 600;
    }
    .prio-high { background: rgba(239, 68, 68, 0.18); color: #fca5a5; }
    .prio-medium { background: rgba(245, 158, 11, 0.18); color: #fcd34d; }
    .prio-low { background: rgba(34, 197, 94, 0.18); color: #86efac; }
    .tag {
      background: var(--surface-2);
      color: var(--muted);
      padding: 2px 8px;
      border-radius: 6px;
    }
    .task-actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
    }
    .task-actions select {
      padding: 5px 8px;
      font-size: 0.8rem;
    }
    .empty {
      text-align: center;
      padding: 36px 16px;
      color: var(--muted);
      border: 1px dashed var(--border);
      border-radius: 10px;
    }
    .edit-box {
      display: grid;
      grid-template-columns: 1fr 130px 140px;
      gap: 8px;
      margin-top: 6px;
      padding-top: 10px;
      border-top: 1px solid var(--border);
    }
    @media (max-width: 720px) {
      .edit-box { grid-template-columns: 1fr; }
    }
    .toast {
      position: fixed;
      right: 20px;
      bottom: 20px;
      background: var(--surface-2);
      border: 1px solid var(--accent);
      color: var(--text);
      padding: 10px 14px;
      border-radius: 10px;
      font-size: 0.85rem;
      display: none;
      box-shadow: 0 10px 30px rgba(0,0,0,0.4);
    }
  </style>
</head>
<body>
  <div class="container">
    <header>
      <div class="title-group">
        <h1>My Tasks <span class="pill">plugsh plugin</span></h1>
        <div class="storage-note">JSON deposu: <code>${escapedStoragePath}</code></div>
      </div>
      <div class="live-badge">
        <span class="dot" id="liveDot"></span>
        <span id="liveText">Canlı bağlı</span>
      </div>
    </header>

    <section class="stats">
      <div class="stat-card"><div class="label">Toplam</div><div class="value" id="statTotal">0</div></div>
      <div class="stat-card"><div class="label">Yapılacak</div><div class="value" id="statTodo">0</div></div>
      <div class="stat-card"><div class="label">Devam Ediyor</div><div class="value" id="statProgress">0</div></div>
      <div class="stat-card"><div class="label">Tamamlandı</div><div class="value" id="statDone">0</div></div>
    </section>

    <section class="card">
      <h2>Yeni Görev Ekle</h2>
      <form class="add-form" id="addForm">
        <input id="newTitle" type="text" placeholder="Görev başlığı (örn. OpenShift deployment testini yap)" required />
        <select id="newPriority" title="Öncelik">
          <option value="high">Yüksek öncelik</option>
          <option value="medium" selected>Orta öncelik</option>
          <option value="low">Düşük öncelik</option>
        </select>
        <input id="newDue" type="date" title="Son tarih" />
        <textarea id="newDesc" class="full-row" placeholder="Açıklama / notlar (isteğe bağlı)"></textarea>
        <div class="form-footer full-row">
          <input id="newTags" type="text" placeholder="Etiketler (virgülle, örn. openshift, backend)" />
          <button class="btn-primary" type="submit">+ Görev Ekle</button>
        </div>
      </form>
    </section>

    <section class="card">
      <div class="toolbar">
        <div class="tabs" id="statusTabs">
          <button type="button" class="tab active" data-status="all">Tümü</button>
          <button type="button" class="tab" data-status="todo">Yapılacak</button>
          <button type="button" class="tab" data-status="in_progress">Devam Ediyor</button>
          <button type="button" class="tab" data-status="done">Tamamlandı</button>
        </div>
        <div class="search-group">
          <input id="searchInput" type="search" placeholder="Ara..." />
          <select id="priorityFilter">
            <option value="all">Tüm öncelikler</option>
            <option value="high">Yüksek</option>
            <option value="medium">Orta</option>
            <option value="low">Düşük</option>
          </select>
        </div>
      </div>
      <div id="taskList" class="task-list"></div>
    </section>
  </div>

  <div class="toast" id="toast"></div>

  <script>
    let allTasks = [];
    let filterStatus = 'all';
    let filterPriority = 'all';
    let searchQuery = '';
    let editingId = null;

    const STATUS_LABELS = { todo: 'Yapılacak', in_progress: 'Devam Ediyor', done: 'Tamamlandı' };
    const PRIO_LABELS = { low: 'Düşük', medium: 'Orta', high: 'Yüksek' };

    function showToast(msg) {
      const el = document.getElementById('toast');
      el.textContent = msg;
      el.style.display = 'block';
      clearTimeout(window.__toastTimer);
      window.__toastTimer = setTimeout(() => { el.style.display = 'none'; }, 2400);
    }

    async function api(method, payload, query = '') {
      const res = await fetch('/my-tasks/api/tasks' + query, {
        method,
        headers: payload ? { 'content-type': 'application/json' } : undefined,
        body: payload ? JSON.stringify(payload) : undefined,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || ('HTTP ' + res.status));
      }
      return data;
    }

    async function loadTasks() {
      const data = await api('GET');
      allTasks = Array.isArray(data.tasks) ? data.tasks : [];
      render();
    }

    function updateStats() {
      const counts = { total: allTasks.length, todo: 0, in_progress: 0, done: 0 };
      for (const t of allTasks) {
        if (counts[t.status] !== undefined) counts[t.status]++;
      }
      document.getElementById('statTotal').textContent = String(counts.total);
      document.getElementById('statTodo').textContent = String(counts.todo);
      document.getElementById('statProgress').textContent = String(counts.in_progress);
      document.getElementById('statDone').textContent = String(counts.done);
    }

    function createEl(tag, className, text) {
      const el = document.createElement(tag);
      if (className) el.className = className;
      if (text !== undefined) el.textContent = text;
      return el;
    }

    function render() {
      updateStats();
      const container = document.getElementById('taskList');
      container.replaceChildren();

      const q = searchQuery.trim().toLowerCase();
      const filtered = allTasks.filter((t) => {
        if (filterStatus !== 'all' && t.status !== filterStatus) return false;
        if (filterPriority !== 'all' && t.priority !== filterPriority) return false;
        if (q) {
          const hay = (t.id + ' ' + t.title + ' ' + (t.description || '') + ' ' + (t.tags || []).join(' ')).toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });

      if (filtered.length === 0) {
        container.appendChild(createEl('div', 'empty', 'Gösterilecek görev yok.'));
        return;
      }

      for (const task of filtered) {
        const item = createEl('article', 'task-item' + (task.status === 'done' ? ' done' : ''));

        const top = createEl('div', 'task-top');
        const titleWrap = createEl('div', 'task-title-wrap');

        const chk = document.createElement('input');
        chk.type = 'checkbox';
        chk.checked = task.status === 'done';
        chk.title = 'Tamamlandı olarak işaretle';
        chk.addEventListener('change', async () => {
          try {
            await api('PUT', { id: task.id, status: chk.checked ? 'done' : 'todo' });
            showToast(task.id + ' güncellendi');
          } catch (err) {
            showToast('Hata: ' + err.message);
          }
        });

        titleWrap.appendChild(chk);
        titleWrap.appendChild(createEl('span', 'task-id', task.id));
        titleWrap.appendChild(createEl('span', 'task-title', task.title));

        const actions = createEl('div', 'task-actions');
        const statusSel = document.createElement('select');
        for (const st of ['todo', 'in_progress', 'done']) {
          const opt = document.createElement('option');
          opt.value = st;
          opt.textContent = STATUS_LABELS[st];
          if (task.status === st) opt.selected = true;
          statusSel.appendChild(opt);
        }
        statusSel.addEventListener('change', async () => {
          try {
            await api('PUT', { id: task.id, status: statusSel.value });
            showToast(task.id + ' → ' + STATUS_LABELS[statusSel.value]);
          } catch (err) {
            showToast('Hata: ' + err.message);
          }
        });

        const editBtn = createEl('button', 'btn-ghost btn-sm', editingId === task.id ? 'Kapat' : 'Düzenle');
        editBtn.type = 'button';
        editBtn.addEventListener('click', () => {
          editingId = editingId === task.id ? null : task.id;
          render();
        });

        const delBtn = createEl('button', 'btn-danger btn-sm', 'Sil');
        delBtn.type = 'button';
        delBtn.addEventListener('click', async () => {
          try {
            await api('DELETE', null, '?id=' + encodeURIComponent(task.id));
            showToast(task.id + ' silindi');
          } catch (err) {
            showToast('Hata: ' + err.message);
          }
        });

        actions.appendChild(statusSel);
        actions.appendChild(editBtn);
        actions.appendChild(delBtn);

        top.appendChild(titleWrap);
        top.appendChild(actions);
        item.appendChild(top);

        if (task.description) {
          item.appendChild(createEl('p', 'task-desc', task.description));
        }

        const meta = createEl('div', 'task-meta');
        meta.appendChild(createEl('span', 'badge prio-' + task.priority, PRIO_LABELS[task.priority] || task.priority));
        if (task.dueDate) {
          meta.appendChild(createEl('span', 'tag', 'Son tarih: ' + task.dueDate));
        }
        for (const tag of task.tags || []) {
          meta.appendChild(createEl('span', 'tag', '#' + tag));
        }
        item.appendChild(meta);

        if (editingId === task.id) {
          const editForm = createEl('form', 'edit-box');
          const eTitle = document.createElement('input');
          eTitle.value = task.title;
          eTitle.required = true;

          const ePrio = document.createElement('select');
          for (const pr of ['high', 'medium', 'low']) {
            const opt = document.createElement('option');
            opt.value = pr;
            opt.textContent = PRIO_LABELS[pr];
            if (task.priority === pr) opt.selected = true;
            ePrio.appendChild(opt);
          }

          const eDue = document.createElement('input');
          eDue.type = 'date';
          eDue.value = task.dueDate || '';

          const eDesc = document.createElement('textarea');
          eDesc.className = 'full-row';
          eDesc.value = task.description || '';
          eDesc.placeholder = 'Açıklama';

          const eFooter = createEl('div', 'form-footer full-row');
          const eTags = document.createElement('input');
          eTags.value = (task.tags || []).join(', ');
          eTags.placeholder = 'Etiketler (virgülle)';

          const saveBtn = createEl('button', 'btn-primary btn-sm', 'Kaydet');
          saveBtn.type = 'submit';
          eFooter.appendChild(eTags);
          eFooter.appendChild(saveBtn);

          editForm.appendChild(eTitle);
          editForm.appendChild(ePrio);
          editForm.appendChild(eDue);
          editForm.appendChild(eDesc);
          editForm.appendChild(eFooter);

          editForm.addEventListener('submit', async (ev) => {
            ev.preventDefault();
            try {
              await api('PUT', {
                id: task.id,
                title: eTitle.value.trim(),
                description: eDesc.value.trim(),
                priority: ePrio.value,
                dueDate: eDue.value || '',
                tags: eTags.value,
              });
              editingId = null;
              showToast(task.id + ' kaydedildi');
            } catch (err) {
              showToast('Hata: ' + err.message);
            }
          });

          item.appendChild(editForm);
        }

        container.appendChild(item);
      }
    }

    document.getElementById('addForm').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const titleEl = document.getElementById('newTitle');
      const descEl = document.getElementById('newDesc');
      const prioEl = document.getElementById('newPriority');
      const dueEl = document.getElementById('newDue');
      const tagsEl = document.getElementById('newTags');
      try {
        const res = await api('POST', {
          title: titleEl.value.trim(),
          description: descEl.value.trim(),
          priority: prioEl.value,
          dueDate: dueEl.value || undefined,
          tags: tagsEl.value,
        });
        titleEl.value = '';
        descEl.value = '';
        dueEl.value = '';
        tagsEl.value = '';
        showToast((res.task?.id || 'Görev') + ' eklendi');
      } catch (err) {
        showToast('Hata: ' + err.message);
      }
    });

    document.getElementById('statusTabs').addEventListener('click', (ev) => {
      const btn = ev.target.closest('button[data-status]');
      if (!btn) return;
      filterStatus = btn.dataset.status;
      for (const b of document.querySelectorAll('#statusTabs .tab')) {
        b.classList.toggle('active', b === btn);
      }
      render();
    });

    document.getElementById('priorityFilter').addEventListener('change', (ev) => {
      filterPriority = ev.target.value;
      render();
    });

    document.getElementById('searchInput').addEventListener('input', (ev) => {
      searchQuery = ev.target.value;
      render();
    });

    // Real-time sync via SSE (reflects CLI /tasks and AI tool updates immediately)
    const es = new EventSource('/my-tasks/events');
    es.addEventListener('tasks', (ev) => {
      try {
        const payload = JSON.parse(ev.data);
        if (Array.isArray(payload.tasks)) {
          allTasks = payload.tasks;
          render();
        }
      } catch {}
    });
    es.onopen = () => {
      document.getElementById('liveDot').classList.remove('offline');
      document.getElementById('liveText').textContent = 'Canlı bağlı';
    };
    es.onerror = () => {
      document.getElementById('liveDot').classList.add('offline');
      document.getElementById('liveText').textContent = 'Yeniden bağlanıyor...';
    };

    loadTasks().catch((err) => showToast('Yükleme hatası: ' + err.message));
  </script>
</body>
</html>`
}

/**
 * External plugin `my-tasks` (`.plugsh/ext/my-tasks.ts`).
 * Provides a local Web App + REST API + real-time SSE (`ctx.web`),
 * atomic JSON persistence (`ctx.store`), CLI `/tasks` command + Tab completion,
 * header widget, and AI agent tools (`tasks_list`, `tasks_add`, `tasks_update`, `tasks_delete`).
 */
export default {
  name: 'my-tasks',
  inject: ['store', 'web', 'tools', 'commands', 'ui'],
  async apply(ctx: MyTasksContext) {
    let state: TasksStoreData = { version: 1, nextSeq: 1, tasks: [] }
    let writeChain: Promise<void> = Promise.resolve()

    const loaded = await ctx.store.get<TasksStoreData>('tasks')
    if (loaded && Array.isArray(loaded.tasks)) {
      const maxNum = loaded.tasks.reduce((acc, t) => {
        const m = /^T-(\d+)$/.exec(t.id)
        return m ? Math.max(acc, Number(m[1])) : acc
      }, 0)
      state = {
        version: 1,
        nextSeq: Math.max(loaded.nextSeq || 1, maxNum + 1),
        tasks: loaded.tasks,
      }
    }

    const sse = ctx.web.sse('events')

    const persist = async (): Promise<void> => {
      const snapshot: TasksStoreData = {
        version: 1,
        nextSeq: state.nextSeq,
        tasks: [...state.tasks],
      }
      writeChain = writeChain.then(() => ctx.store.set('tasks', snapshot))
      await writeChain
      sse.send('tasks', { tasks: state.tasks })
    }

    const addTask = async (input: {
      title: string
      description?: string
      priority?: unknown
      status?: unknown
      tags?: unknown
      dueDate?: string
    }): Promise<TaskItem> => {
      const title = input.title.trim()
      if (!title) {
        throw new Error('Görev başlığı boş olamaz.')
      }
      const now = Date.now()
      const task: TaskItem = {
        id: `T-${state.nextSeq++}`,
        title,
        description: (input.description ?? '').trim(),
        status: isStatus(input.status) ? input.status : 'todo',
        priority: isPriority(input.priority) ? input.priority : 'medium',
        tags: normalizeTags(input.tags),
        ...(input.dueDate && input.dueDate.trim() ? { dueDate: input.dueDate.trim() } : {}),
        createdAt: now,
        updatedAt: now,
      }
      state.tasks.unshift(task)
      await persist()
      return task
    }

    const updateTask = async (input: {
      id: string
      title?: string
      description?: string
      status?: unknown
      priority?: unknown
      tags?: unknown
      dueDate?: string
    }): Promise<TaskItem> => {
      const targetId = normalizeTaskId(input.id)
      const task = state.tasks.find((t) => t.id === targetId)
      if (!task) {
        throw new Error(`Görev bulunamadı: ${targetId}`)
      }
      if (typeof input.title === 'string') {
        const trimmed = input.title.trim()
        if (!trimmed) throw new Error('Görev başlığı boş olamaz.')
        task.title = trimmed
      }
      if (typeof input.description === 'string') {
        task.description = input.description.trim()
      }
      if (input.status !== undefined) {
        if (!isStatus(input.status)) {
          throw new Error(`Geçersiz durum: ${String(input.status)} (todo | in_progress | done)`)
        }
        task.status = input.status
      }
      if (input.priority !== undefined) {
        if (!isPriority(input.priority)) {
          throw new Error(`Geçersiz öncelik: ${String(input.priority)} (low | medium | high)`)
        }
        task.priority = input.priority
      }
      if (input.tags !== undefined) {
        task.tags = normalizeTags(input.tags)
      }
      if (input.dueDate !== undefined) {
        const trimmedDue = input.dueDate.trim()
        if (trimmedDue) task.dueDate = trimmedDue
        else delete task.dueDate
      }
      task.updatedAt = Date.now()
      await persist()
      return task
    }

    const deleteTask = async (rawId: string): Promise<TaskItem> => {
      const targetId = normalizeTaskId(rawId)
      const idx = state.tasks.findIndex((t) => t.id === targetId)
      if (idx === -1) {
        throw new Error(`Görev bulunamadı: ${targetId}`)
      }
      const [removed] = state.tasks.splice(idx, 1)
      await persist()
      return removed!
    }

    const filterTasks = (opts?: { status?: string; priority?: string; query?: string }): TaskItem[] => {
      const q = opts?.query?.trim().toLowerCase() ?? ''
      return state.tasks.filter((t) => {
        if (opts?.status && opts.status !== 'all' && t.status !== opts.status) return false
        if (opts?.priority && opts.priority !== 'all' && t.priority !== opts.priority) return false
        if (q) {
          const hay = `${t.id} ${t.title} ${t.description} ${t.tags.join(' ')}`.toLowerCase()
          if (!hay.includes(q)) return false
        }
        return true
      })
    }

    const storageFile = path.join(ctx.store.dir(), 'tasks.json')

    // --- Local Web App & REST API (`ctx.web`) ---
    ctx.web.route('GET', '', () => {
      return new Response(renderWebAppHtml(storageFile), {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      })
    })

    ctx.web.route('GET', 'api/tasks', (req) => {
      const url = new URL(req.url)
      const tasks = filterTasks({
        status: url.searchParams.get('status') ?? undefined,
        priority: url.searchParams.get('priority') ?? undefined,
        query: url.searchParams.get('q') ?? undefined,
      })
      return jsonResponse({ tasks })
    })

    ctx.web.route('POST', 'api/tasks', async (req) => {
      try {
        const body = (await req.json()) as Record<string, unknown>
        const task = await addTask({
          title: typeof body.title === 'string' ? body.title : '',
          description: typeof body.description === 'string' ? body.description : '',
          priority: body.priority,
          status: body.status,
          tags: body.tags,
          dueDate: typeof body.dueDate === 'string' ? body.dueDate : undefined,
        })
        return jsonResponse({ task }, 201)
      } catch (err) {
        return jsonResponse({ error: err instanceof Error ? err.message : String(err) }, 400)
      }
    })

    ctx.web.route('PUT', 'api/tasks', async (req) => {
      try {
        const body = (await req.json()) as Record<string, unknown>
        const task = await updateTask({
          id: typeof body.id === 'string' ? body.id : '',
          title: typeof body.title === 'string' ? body.title : undefined,
          description: typeof body.description === 'string' ? body.description : undefined,
          status: body.status,
          priority: body.priority,
          tags: body.tags,
          dueDate: typeof body.dueDate === 'string' ? body.dueDate : undefined,
        })
        return jsonResponse({ task })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        const code = msg.startsWith('Görev bulunamadı') ? 404 : 400
        return jsonResponse({ error: msg }, code)
      }
    })

    ctx.web.route('DELETE', 'api/tasks', async (req) => {
      try {
        const url = new URL(req.url)
        let id = url.searchParams.get('id') ?? ''
        if (!id) {
          const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
          if (typeof body.id === 'string') id = body.id
        }
        if (!id) {
          return jsonResponse({ error: 'Silinecek görev id değeri gerekli.' }, 400)
        }
        const removed = await deleteTask(id)
        return jsonResponse({ deleted: removed })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        const code = msg.startsWith('Görev bulunamadı') ? 404 : 400
        return jsonResponse({ error: msg }, code)
      }
    })

    // --- Header Widget ---
    ctx.ui.registerHeaderWidget({
      id: 'my-tasks',
      order: 35,
      render() {
        const openCount = state.tasks.filter((t) => t.status !== 'done').length
        if (openCount === 0) return undefined
        return ctx.ui.colorize('accent', `tasks:${openCount}`)
      },
    })

    // --- AI Agent Tools ---
    ctx.tools.register({
      name: 'tasks_list',
      description: 'List or filter tasks in the my-tasks tracker (stored in JSON).',
      parameters: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['all', 'todo', 'in_progress', 'done'] },
          priority: { type: 'string', enum: ['all', 'low', 'medium', 'high'] },
          query: { type: 'string', description: 'Optional text filter' },
        },
      },
      tags: ['read'],
      subject: () => 'my-tasks',
      execute(args) {
        const tasks = filterTasks({
          status: typeof args.status === 'string' ? args.status : undefined,
          priority: typeof args.priority === 'string' ? args.priority : undefined,
          query: typeof args.query === 'string' ? args.query : undefined,
        })
        if (tasks.length === 0) return 'Eşleşen görev yok.'
        return tasks
          .map((t) => {
            const tags = t.tags.length > 0 ? ` [${t.tags.join(', ')}]` : ''
            const due = t.dueDate ? ` (son: ${t.dueDate})` : ''
            const desc = t.description ? `\n  Not: ${t.description}` : ''
            return `${t.id} | ${STATUS_LABELS[t.status]} | ${PRIORITY_LABELS[t.priority]} | ${t.title}${due}${tags}${desc}`
          })
          .join('\n')
      },
    })

    ctx.tools.register({
      name: 'tasks_add',
      description: 'Create a new task in my-tasks.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Task title' },
          description: { type: 'string', description: 'Optional notes/details' },
          priority: { type: 'string', enum: ['low', 'medium', 'high'] },
          tags: { type: 'array', items: { type: 'string' } },
          dueDate: { type: 'string', description: 'Optional due date (YYYY-MM-DD)' },
        },
        required: ['title'],
      },
      tags: ['write'],
      subject: (args) => String(args.title ?? ''),
      async execute(args) {
        const task = await addTask({
          title: typeof args.title === 'string' ? args.title : '',
          description: typeof args.description === 'string' ? args.description : '',
          priority: args.priority,
          tags: args.tags,
          dueDate: typeof args.dueDate === 'string' ? args.dueDate : undefined,
        })
        return `Görev eklendi: ${task.id} — ${task.title} (${PRIORITY_LABELS[task.priority]})`
      },
    })

    ctx.tools.register({
      name: 'tasks_update',
      description: 'Update an existing task in my-tasks (status, title, description, priority, tags, dueDate).',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Task ID (e.g. T-1)' },
          title: { type: 'string' },
          description: { type: 'string' },
          status: { type: 'string', enum: ['todo', 'in_progress', 'done'] },
          priority: { type: 'string', enum: ['low', 'medium', 'high'] },
          tags: { type: 'array', items: { type: 'string' } },
          dueDate: { type: 'string' },
        },
        required: ['id'],
      },
      tags: ['write'],
      subject: (args) => String(args.id ?? ''),
      async execute(args) {
        const task = await updateTask({
          id: typeof args.id === 'string' ? args.id : '',
          title: typeof args.title === 'string' ? args.title : undefined,
          description: typeof args.description === 'string' ? args.description : undefined,
          status: args.status,
          priority: args.priority,
          tags: args.tags,
          dueDate: typeof args.dueDate === 'string' ? args.dueDate : undefined,
        })
        return `Görev güncellendi: ${task.id} | ${STATUS_LABELS[task.status]} | ${task.title}`
      },
    })

    ctx.tools.register({
      name: 'tasks_delete',
      description: 'Delete a task by ID from my-tasks.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Task ID (e.g. T-1)' },
        },
        required: ['id'],
      },
      tags: ['write'],
      subject: (args) => String(args.id ?? ''),
      async execute(args) {
        const removed = await deleteTask(typeof args.id === 'string' ? args.id : '')
        return `Görev silindi: ${removed.id} — ${removed.title}`
      },
    })

    // --- CLI Slash Command `/tasks` (alias `/task`) ---
    ctx.commands.register({
      name: 'tasks',
      aliases: ['task'],
      description: 'My Tasks görev yöneticisi ve yerel web arayüzü',
      usage: '/tasks [open | url | add <başlık> [--high|--low] [--tags a,b] [--due YYYY-MM-DD] | start <id> | done <id> | todo <id> | delete <id>]',
      async run(rawArgs) {
        await ctx.web.ready?.()
        const appUrl = ctx.web.url()
        const trimmed = rawArgs.trim()
        const [subRaw, ...rest] = trimmed ? trimmed.split(/\s+/) : []
        const sub = (subRaw ?? '').toLowerCase()

        if (!sub || sub === 'list') {
          if (state.tasks.length === 0) {
            ctx.ui.panel(
              'My Tasks',
              `Henüz görev yok.\nWeb arayüzü: ${appUrl}\nHızlı ekle: /tasks add İlk görevim --high`,
            )
            return
          }
          const lines = state.tasks.map((t) => {
            const icon = t.status === 'done' ? '✓' : t.status === 'in_progress' ? '▶' : '○'
            const role = t.status === 'done' ? 'success' : t.status === 'in_progress' ? 'warn' : 'info'
            const prioTag = `[${PRIORITY_LABELS[t.priority]}]`
            const due = t.dueDate ? ` (son: ${t.dueDate})` : ''
            return `${ctx.ui.colorize(role, icon)} ${ctx.ui.colorize('accent', t.id)} ${prioTag} ${t.title}${due}`
          })
          lines.push('')
          lines.push(`Web arayüzü: ${appUrl}`)
          lines.push(`JSON: ${storageFile}`)
          ctx.ui.panel(`My Tasks (${state.tasks.length})`, lines.join('\n'))
          return
        }

        if (sub === 'url') {
          ctx.ui.info(`My Tasks Web App: ${appUrl}`)
          return
        }

        if (sub === 'open') {
          const opened = openInBrowser(appUrl)
          if (opened) {
            ctx.ui.success(`Tarayıcıda açıldı: ${appUrl}`)
          } else {
            ctx.ui.info(`Tarayıcıda açmak için URL: ${appUrl}`)
          }
          return
        }

        if (sub === 'add') {
          let priority: TaskPriority = 'medium'
          let tags = ''
          let dueDate: string | undefined
          const titleParts: string[] = []

          for (let i = 0; i < rest.length; i++) {
            const tok = rest[i]!
            if (tok === '--high') priority = 'high'
            else if (tok === '--medium') priority = 'medium'
            else if (tok === '--low') priority = 'low'
            else if (tok === '--tags') {
              tags = rest[i + 1] ?? ''
              i++
            } else if (tok.startsWith('--tags=')) {
              tags = tok.slice('--tags='.length)
            } else if (tok === '--due') {
              dueDate = rest[i + 1]
              i++
            } else if (tok.startsWith('--due=')) {
              dueDate = tok.slice('--due='.length)
            } else {
              titleParts.push(tok)
            }
          }

          const title = titleParts.join(' ').trim()
          if (!title) {
            ctx.ui.warn('Kullanım: /tasks add <başlık> [--high|--medium|--low] [--tags a,b] [--due YYYY-MM-DD]')
            return
          }
          const task = await addTask({ title, priority, tags, dueDate })
          ctx.ui.success(`Görev eklendi: ${task.id} — ${task.title}`)
          return
        }

        if (sub === 'done' || sub === 'start' || sub === 'todo') {
          const id = rest[0]
          if (!id) {
            ctx.ui.warn(`Kullanım: /tasks ${sub} <id>`)
            return
          }
          const status: TaskStatus = sub === 'start' ? 'in_progress' : sub
          try {
            const task = await updateTask({ id, status })
            ctx.ui.success(`${task.id} → ${STATUS_LABELS[task.status]} (${task.title})`)
          } catch (err) {
            ctx.ui.error(err instanceof Error ? err.message : String(err))
          }
          return
        }

        if (sub === 'delete' || sub === 'rm') {
          const id = rest[0]
          if (!id) {
            ctx.ui.warn('Kullanım: /tasks delete <id>')
            return
          }
          try {
            const removed = await deleteTask(id)
            ctx.ui.success(`Görev silindi: ${removed.id} — ${removed.title}`)
          } catch (err) {
            ctx.ui.error(err instanceof Error ? err.message : String(err))
          }
          return
        }

        ctx.ui.warn(
          `Bilinmeyen alt komut: "${sub}". Kullanım: /tasks [list | open | url | add | start | done | todo | delete]`,
        )
      },
    })

    // --- Tab Completion ---
    ctx.ui.registerCompleter((line) => {
      const subMatch = line.match(/^\/tasks?\s+([^\s]*)$/)
      if (subMatch) {
        const prefix = subMatch[1] ?? ''
        const items = SUBCOMMANDS.filter((s) => s.startsWith(prefix))
        return items.length > 0 ? { items: [...items], replace: prefix } : undefined
      }

      const idMatch = line.match(/^\/tasks?\s+(start|done|todo|delete|rm)\s+([^\s]*)$/)
      if (idMatch) {
        const prefix = (idMatch[2] ?? '').toUpperCase()
        const items = state.tasks
          .map((t) => t.id)
          .filter((id) => id.startsWith(prefix))
        return items.length > 0 ? { items, replace: idMatch[2] ?? '' } : undefined
      }

      return undefined
    })
  },
}
