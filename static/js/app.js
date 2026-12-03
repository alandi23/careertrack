/* CareerTrack frontend – a small single-page app in plain JavaScript.
 *
 * How it works (good to explain in interviews):
 *  1. Flask serves ONE html page. All data lives in the database and is fetched
 *     from the REST API with fetch().
 *  2. A tiny hash router (#dashboard, #applications ...) decides which view
 *     function renders into #view.
 *  3. After any change (create / update / delete) we call refresh(), which
 *     re-fetches from the server – the database is always the source of truth.
 *
 * Sections:  Helpers → API → UI utilities → Reminders → Views → Modals → Actions → Init
 */
(() => {
'use strict';

const { statuses: STATUSES, types: TYPES, sources: SOURCES } = window.CT;

/* ───────────────────────── Helpers ───────────────────────── */
const $ = (sel, root = document) => root.querySelector(sel);
const slug = (s) => s.toLowerCase().replace(/\s+/g, '-');
const icons = () => window.lucide && window.lucide.createIcons();

// Escape user text before putting it in innerHTML (prevents XSS).
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const fmt = (iso) => iso
  ? new Date(iso + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
  : '—';

const todayISO = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};

const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const pill = (s) => `<span class="pill st-${slug(s)}">${esc(s)}</span>`;
const options = (list, selected) => list.map((o) => `<option ${o === selected ? 'selected' : ''}>${esc(o)}</option>`).join('');

function dueText(a) {
  const n = a.days_left;
  if (n < 0) return `Overdue by ${Math.abs(n)} day${n === -1 ? '' : 's'}`;
  if (n === 0) return 'Due today';
  if (n === 1) return 'Due tomorrow';
  return `Due in ${n} days`;
}

// Deadline cell: the date, plus a coloured badge when urgent / overdue.
function deadlineCell(a) {
  if (!a.deadline) return '<span class="muted">—</span>';
  const badge = (a.urgency === 'overdue' || a.urgency === 'urgent')
    ? `<div><span class="dl dl-${a.urgency}"><i data-lucide="${a.urgency === 'overdue' ? 'alert-circle' : 'clock'}"></i>${dueText(a)}</span></div>` : '';
  return `<div>${fmt(a.deadline)}</div>${badge}`;
}

/* ───────────────────────── API ───────────────────────── */
async function api(url, { method = 'GET', body } = {}) {
  const opts = { method, headers: {} };
  if (body instanceof FormData) opts.body = body;
  else if (body) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
  let res;
  try { res = await fetch(url, opts); }
  catch { throw { error: 'Cannot reach the server. Check that Flask is still running.' }; }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw data.error ? data : { error: `Request failed (${res.status}).` };
  return data;
}

/* ───────────────────────── UI utilities ───────────────────────── */
function toast(msg, type = 'success') {
  const icon = { success: 'check-circle', error: 'x-circle', warn: 'alert-triangle' }[type];
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = `<i data-lucide="${icon}"></i><span>${esc(msg)}</span>`;
  $('#toasts').appendChild(el);
  icons();
  setTimeout(() => el.remove(), 4800);
}

function openModal(html, small = false) {
  $('#modalCard').className = 'modal-card' + (small ? ' sm' : '');
  $('#modalCard').innerHTML = html;
  $('#modal').hidden = false;
  document.body.style.overflow = 'hidden';
  icons();
}
function closeModal() { $('#modal').hidden = true; document.body.style.overflow = ''; }

const emptyState = ({ icon, title, text, actions = '' }) => `
  <div class="empty"><div class="ico"><i data-lucide="${icon}"></i></div>
  <h3>${title}</h3><p>${text}</p>${actions}</div>`;

const errorState = (err) => `<div class="card">${emptyState({
  icon: 'wifi-off', title: 'Something went wrong', text: esc(err.error || 'Unexpected error.'),
  actions: '<button class="btn primary" data-act="retry">Try again</button>' })}</div>`;

const addButtons = `<button class="btn primary" data-act="add"><i data-lucide="plus"></i>Add application</button>
  <button class="btn" data-act="import" style="margin-left:8px"><i data-lucide="upload"></i>Import CSV</button>`;

/* ───────────────────────── Deadline reminders ───────────────────────── */
let reminders = [];           // overdue + due within 7 days (from /api/deadlines)
const urgentOnes = () => reminders.filter((r) => r.urgency === 'overdue' || r.urgency === 'urgent');

async function loadReminders() {
  try { reminders = await api('/api/deadlines'); } catch { reminders = []; }
  renderBell();
  const n = urgentOnes().length;
  let seen = false;
  try { seen = sessionStorage.getItem('ct-reminded') === '1'; } catch { /* storage blocked */ }
  if (n && !seen) {            // show the pop-up reminder once per browser session
    toast(`${n} deadline${n > 1 ? 's need' : ' needs'} your attention. Check the bell icon.`, 'warn');
    try { sessionStorage.setItem('ct-reminded', '1'); } catch { /* ignore */ }
  }
}

function renderBell() {
  const n = urgentOnes().length;
  $('#bellBadge').hidden = !n;
  $('#bellBadge').textContent = n;
  const rows = reminders.map((a) => `
    <div class="list-row" data-act="view" data-id="${a.id}">
      <div class="l-main"><div class="l-title">${esc(a.company)}</div><div class="l-sub">${esc(a.role)}</div></div>
      <span class="dl dl-${a.urgency === 'overdue' ? 'overdue' : 'urgent'}">${dueText(a)}</span>
    </div>`).join('');
  $('#bellMenu').innerHTML = `<h3>Deadline reminders</h3>` +
    (rows || '<div class="empty-sm">You\'re all caught up. No deadlines this week.</div>');
}
const closeBell = () => { $('#bellMenu').hidden = true; };

/* ───────────────────────── Router ───────────────────────── */
const VIEWS = {
  dashboard: { title: 'Dashboard', render: renderDashboard },
  applications: { title: 'Applications', render: renderApplications },
  kanban: { title: 'Kanban board', render: renderKanban },
  calendar: { title: 'Interview calendar', render: renderCalendar },
};
let current = 'dashboard';
let charts = [];

function route() {
  const name = location.hash.slice(1);
  current = VIEWS[name] ? name : 'dashboard';
  document.querySelectorAll('.nav a').forEach((a) => a.classList.toggle('active', a.dataset.view === current));
  $('#pageTitle').textContent = VIEWS[current].title;
  closeSidebar();
  $('#view').innerHTML = '<div class="loading">Loading…</div>';
  draw();
}
function draw() {
  charts.forEach((c) => c.destroy()); charts = [];
  VIEWS[current].render().then(icons).catch((err) => { $('#view').innerHTML = errorState(err); icons(); });
}
// Called after every create/update/delete so every screen reflects the database.
function refresh() { draw(); loadReminders(); }

/* ───────────────────────── View: Dashboard ───────────────────────── */
const STATUS_COLORS = {
  'Not Applied': '#9aa0ba', 'Applied': '#3b82f6', 'Shortlisted': '#8b5cf6',
  'Interview Scheduled': '#f59e0b', 'Selected': '#10b981', 'Rejected': '#ef4444', 'On Hold': '#b8a77a' };

async function renderDashboard() {
  const [d, apps] = await Promise.all([api('/api/dashboard'), api('/api/applications')]);
  await loadReminders();
  if (d.total === 0) {
    $('#view').innerHTML = `<div class="card">${emptyState({
      icon: 'rocket', title: 'Start tracking your applications',
      text: 'Add your first internship or placement application, or import a CSV from your old spreadsheet.',
      actions: addButtons })}</div>`;
    return;
  }

  const s = d.by_status;
  const cards = [
    ['Total applications', d.total, 'briefcase', 'hero'],
    ['Applied', s['Applied'], 'send', 'st-applied'],
    ['Shortlisted', s['Shortlisted'], 'list-checks', 'st-shortlisted'],
    ['Interview scheduled', s['Interview Scheduled'], 'calendar-check', 'st-interview-scheduled'],
    ['Selected', s['Selected'], 'trophy', 'st-selected'],
    ['Rejected', s['Rejected'], 'circle-x', 'st-rejected'],
    ['Upcoming deadlines', d.upcoming_deadlines, 'clock', 'st-interview-scheduled'],
  ].map(([label, n, ic, cls]) => `
    <div class="card stat ${cls === 'hero' ? 'hero' : ''}">
      <div class="stat-top"><span class="stat-ico ${cls === 'hero' ? '' : cls}"><i data-lucide="${ic}"></i></span>${label}</div>
      <div class="stat-n">${n}</div>
    </div>`).join('');

  const overdue = reminders.filter((r) => r.urgency === 'overdue').length;
  const urgent = reminders.filter((r) => r.urgency === 'urgent').length;
  let banner = '';
  if (overdue || urgent) {
    const parts = [];
    if (overdue) parts.push(`${overdue} past deadline`);
    if (urgent) parts.push(`${urgent} due within 3 days`);
    banner = `<div class="alert ${overdue ? 'red' : 'amber'}"><i data-lucide="${overdue ? 'alert-circle' : 'clock'}"></i>
      <div class="grow"><strong>Deadlines need attention:</strong> ${parts.join(' and ')}.</div>
      <button class="btn sm" data-act="bell">Review</button></div>`;
  }

  const dlRows = d.deadlines.map((a) => `
    <div class="list-row" data-act="view" data-id="${a.id}">
      <div class="l-main"><div class="l-title">${esc(a.company)}</div><div class="l-sub">${esc(a.role)} · ${fmt(a.deadline)}</div></div>
      ${a.urgency === 'ok' ? `<span class="muted">${dueText(a)}</span>` : `<span class="dl dl-${a.urgency}">${dueText(a)}</span>`}
    </div>`).join('') || '<div class="empty-sm">No deadlines in the next 7 days.</div>';

  const today = todayISO();
  const interviews = apps.filter((a) => a.interview_date && a.interview_date >= today)
    .sort((a, b) => a.interview_date.localeCompare(b.interview_date)).slice(0, 6);
  const ivRows = interviews.map((a) => `
    <div class="list-row" data-act="view" data-id="${a.id}">
      <div class="l-main"><div class="l-title">${esc(a.company)}</div><div class="l-sub">${esc(a.role)}</div></div>
      <span class="pill st-interview-scheduled">${fmt(a.interview_date)}</span>
    </div>`).join('') || '<div class="empty-sm">No interviews scheduled.</div>';

  $('#view').innerHTML = `
    ${banner}
    <div class="stats">${cards}</div>
    <div class="grid-3">
      <div class="card"><div class="card-h"><h2>Status distribution</h2></div><div class="card-b"><div class="chart-box"><canvas id="cStatus"></canvas></div></div></div>
      <div class="card"><div class="card-h"><h2>Monthly applications</h2></div><div class="card-b"><div class="chart-box"><canvas id="cMonthly"></canvas></div></div></div>
      <div class="card"><div class="card-h"><h2>On-campus vs off-campus</h2></div><div class="card-b"><div class="chart-box"><canvas id="cSource"></canvas></div></div></div>
    </div>
    <div class="grid-2">
      <div class="card"><div class="card-h"><h2>Upcoming deadlines</h2></div><div class="card-b">${dlRows}</div></div>
      <div class="card"><div class="card-h"><h2>Upcoming interviews</h2></div><div class="card-b">${ivRows}</div></div>
    </div>`;

  Chart.defaults.font.family = '"Plus Jakarta Sans", system-ui, sans-serif';
  Chart.defaults.color = '#6b6f8d';
  const legend = { position: 'bottom', labels: { boxWidth: 9, usePointStyle: true, padding: 14 } };

  charts.push(new Chart($('#cStatus'), {
    type: 'doughnut',
    data: { labels: STATUSES, datasets: [{ data: STATUSES.map((k) => s[k]), backgroundColor: STATUSES.map((k) => STATUS_COLORS[k]), borderWidth: 2, borderColor: '#fff' }] },
    options: { maintainAspectRatio: false, cutout: '64%', plugins: { legend } } }));

  charts.push(new Chart($('#cMonthly'), {
    type: 'bar',
    data: { labels: d.monthly.map((m) => m.label), datasets: [{ label: 'Applications', data: d.monthly.map((m) => m.count), backgroundColor: '#6d5ff0', borderRadius: 6, maxBarThickness: 34 }] },
    options: { maintainAspectRatio: false, plugins: { legend: { display: false } },
      scales: { y: { beginAtZero: true, ticks: { precision: 0 }, grid: { color: '#eef0f6' } }, x: { grid: { display: false } } } } }));

  charts.push(new Chart($('#cSource'), {
    type: 'doughnut',
    data: { labels: SOURCES, datasets: [{ data: SOURCES.map((k) => d.by_source[k]), backgroundColor: ['#4f46e5', '#c4b5fd'], borderWidth: 2, borderColor: '#fff' }] },
    options: { maintainAspectRatio: false, cutout: '64%', plugins: { legend } } }));
}

/* ───────────────────────── View: Applications ───────────────────────── */
// Filter state lives outside the render function so it survives refreshes.
const F = { q: '', status: '', type: '', source: '', sort: 'created_at:desc' };

async function renderApplications() {
  const sorts = [['created_at:desc', 'Recently added'], ['applied_date:desc', 'Application date (newest)'],
    ['applied_date:asc', 'Application date (oldest)'], ['deadline:asc', 'Deadline (soonest)'],
    ['deadline:desc', 'Deadline (latest)'], ['company:asc', 'Company A–Z']];
  $('#view').innerHTML = `
    <div class="toolbar">
      <div class="search"><i data-lucide="search"></i><input id="q" type="search" placeholder="Search company or role" value="${esc(F.q)}" aria-label="Search"></div>
      <select id="fStatus" aria-label="Filter by status"><option value="">All statuses</option>${options(STATUSES, F.status)}</select>
      <select id="fType" aria-label="Filter by type"><option value="">All types</option>${options(TYPES, F.type)}</select>
      <select id="fSource" aria-label="Filter by source"><option value="">All sources</option>${options(SOURCES, F.source)}</select>
      <select id="fSort" aria-label="Sort">${sorts.map(([v, l]) => `<option value="${v}" ${v === F.sort ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <button class="btn" data-act="import"><i data-lucide="upload"></i>Import</button>
      <button class="btn" data-act="export"><i data-lucide="download"></i>Export</button>
    </div>
    <div class="card"><div class="table-wrap" id="tableBox"></div><div class="count" id="count"></div></div>`;

  $('#q').addEventListener('input', debounce((e) => { F.q = e.target.value; loadTable(); }, 250));
  [['#fStatus', 'status'], ['#fType', 'type'], ['#fSource', 'source'], ['#fSort', 'sort']]
    .forEach(([sel, key]) => $(sel).addEventListener('change', (e) => { F[key] = e.target.value; loadTable(); }));
  await loadTable();
}

async function loadTable() {
  const [sort, order] = F.sort.split(':');
  const qs = new URLSearchParams({ q: F.q, status: F.status, type: F.type, source: F.source, sort, order });
  let rows;
  try { rows = await api('/api/applications?' + qs); }
  catch (err) { $('#tableBox').innerHTML = emptyState({ icon: 'wifi-off', title: 'Could not load applications', text: esc(err.error) }); icons(); return; }

  const filtered = F.q || F.status || F.type || F.source;
  $('#count').textContent = `${rows.length} application${rows.length === 1 ? '' : 's'}`;
  if (!rows.length) {
    $('#tableBox').innerHTML = filtered
      ? emptyState({ icon: 'search-x', title: 'No matching applications', text: 'Try a different search or clear your filters.', actions: '<button class="btn" data-act="clear-filters">Clear filters</button>' })
      : emptyState({ icon: 'inbox', title: 'No applications yet', text: 'Add your first application or import your existing spreadsheet.', actions: addButtons });
    icons(); return;
  }
  $('#tableBox').innerHTML = `<table><thead><tr>
      <th>Company</th><th>Role</th><th>Applied on</th><th>Deadline</th><th>Type</th><th>Source</th><th>Status</th><th style="text-align:right">Actions</th>
    </tr></thead><tbody>${rows.map((a) => `
      <tr class="${a.urgency === 'overdue' ? 'row-overdue' : a.urgency === 'urgent' ? 'row-urgent' : ''}">
        <td><div class="co" data-act="view" data-id="${a.id}">${esc(a.company)}</div><div class="muted" style="font-size:12.5px">${esc(a.location || '')}</div></td>
        <td>${esc(a.role)}</td>
        <td>${fmt(a.applied_date)}</td>
        <td>${deadlineCell(a)}</td>
        <td>${esc(a.app_type)}</td>
        <td>${esc(a.source)}</td>
        <td>${pill(a.status)}</td>
        <td><div class="actions">
          <button class="icon-btn plain" title="View" aria-label="View ${esc(a.company)}" data-act="view" data-id="${a.id}"><i data-lucide="eye"></i></button>
          <button class="icon-btn plain" title="Edit" aria-label="Edit ${esc(a.company)}" data-act="edit" data-id="${a.id}"><i data-lucide="pencil"></i></button>
          <button class="icon-btn plain del" title="Delete" aria-label="Delete ${esc(a.company)}" data-act="delete" data-id="${a.id}" data-name="${esc(a.company)}"><i data-lucide="trash-2"></i></button>
        </div></td>
      </tr>`).join('')}</tbody></table>`;
  icons();
}

/* ───────────────────────── View: Kanban ───────────────────────── */
async function renderKanban() {
  const apps = await api('/api/applications?sort=deadline&order=asc');
  if (!apps.length) { $('#view').innerHTML = `<div class="card">${emptyState({ icon: 'columns-3', title: 'Your board is empty', text: 'Add an application to see it here. Drag cards between columns to update their status.', actions: addButtons })}</div>`; return; }
  $('#view').innerHTML = `<div class="board">${STATUSES.map((st) => {
    const items = apps.filter((a) => a.status === st);
    return `<div class="col" data-status="${esc(st)}">
      <div class="col-h">${pill(st)}<span class="n">${items.length}</span></div>
      ${items.map((a) => `
        <div class="k-card" draggable="true" data-act="view" data-id="${a.id}">
          <div class="t">${esc(a.company)}</div><div class="s">${esc(a.role)}</div>
          <div class="k-meta"><span class="tag">${esc(a.app_type)}</span><span class="tag">${esc(a.source)}</span>
            ${a.urgency === 'overdue' || a.urgency === 'urgent' ? `<span class="dl dl-${a.urgency}"><i data-lucide="clock"></i>${dueText(a)}</span>` : (a.deadline ? `<span>${fmt(a.deadline)}</span>` : '')}</div>
        </div>`).join('') || '<div class="empty-sm" style="padding:12px">Drop here</div>'}
    </div>`; }).join('')}</div>`;

  // Drag & drop uses the browser's native HTML5 API: dragstart → dragover → drop.
  document.querySelectorAll('.k-card').forEach((card) => {
    card.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/plain', card.dataset.id); card.classList.add('dragging'); });
    card.addEventListener('dragend', () => card.classList.remove('dragging'));
  });
  document.querySelectorAll('.col').forEach((col) => {
    col.addEventListener('dragover', (e) => { e.preventDefault(); col.classList.add('over'); });
    col.addEventListener('dragleave', () => col.classList.remove('over'));
    col.addEventListener('drop', async (e) => {
      e.preventDefault(); col.classList.remove('over');
      const id = e.dataTransfer.getData('text/plain');
      const target = col.dataset.status;
      const moved = apps.find((a) => String(a.id) === id);
      if (!moved || moved.status === target) return;
      try {
        await api(`/api/applications/${id}`, { method: 'PATCH', body: { status: target } });
        toast(`${moved.company} moved to ${target}`);
        refresh();
      } catch (err) { toast(err.error, 'error'); }
    });
  });
}

/* ───────────────────────── View: Calendar ───────────────────────── */
let calMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1);

async function renderCalendar() {
  const apps = (await api('/api/applications')).filter((a) => a.interview_date);
  const y = calMonth.getFullYear(), m = calMonth.getMonth();
  const start = new Date(y, m, 1 - new Date(y, m, 1).getDay());   // back up to Sunday
  const today = todayISO();
  let cells = '';
  for (let i = 0; i < 42; i++) {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const evs = apps.filter((a) => a.interview_date === iso);
    cells += `<div class="day ${d.getMonth() !== m ? 'other' : ''} ${iso === today ? 'today' : ''}">
      <div class="num">${d.getDate()}</div>
      ${evs.slice(0, 2).map((a) => `<button class="ev" data-act="view" data-id="${a.id}" title="${esc(a.company)} – ${esc(a.role)}">${esc(a.company)}</button>`).join('')}
      ${evs.length > 2 ? `<div class="more">+${evs.length - 2} more</div>` : ''}</div>`;
  }
  const label = calMonth.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
  $('#view').innerHTML = `
    <div class="cal-head"><h2>${label}</h2>
      <button class="btn sm" data-act="cal-today">Today</button>
      <button class="icon-btn" data-act="cal-prev" aria-label="Previous month"><i data-lucide="chevron-left"></i></button>
      <button class="icon-btn" data-act="cal-next" aria-label="Next month"><i data-lucide="chevron-right"></i></button></div>
    <div class="card"><div class="cal">${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((n) => `<div class="dow">${n}</div>`).join('')}${cells}</div></div>
    ${apps.length ? '' : '<p class="muted" style="margin-top:14px">No interview dates yet. Add an interview date to any application and it will appear here.</p>'}`;
}

/* ───────────────────────── Modal: add / edit form ───────────────────────── */
function openForm(app = null) {
  const v = (k) => esc(app?.[k] ?? '');
  const select = (name, list, label) => `
    <div class="field" data-field="${name}"><label for="f-${name}">${label}</label>
    <select id="f-${name}" name="${name}">${!app ? '<option value="" selected disabled>Select…</option>' : ''}${options(list, app?.[name])}</select><div class="err"></div></div>`;
  const input = (name, label, type = 'text', extra = '', full = false, optional = false) => `
    <div class="field ${full ? 'full' : ''}" data-field="${name}"><label for="f-${name}">${label}${optional ? ' <span class="opt">(optional)</span>' : ''}</label>
    <input id="f-${name}" name="${name}" type="${type}" value="${v(name)}" ${extra}><div class="err"></div></div>`;

  openModal(`
    <form id="appForm" novalidate>
      <div class="m-h"><h2>${app ? 'Edit application' : 'Add application'}</h2>
        <button type="button" class="icon-btn plain" data-act="close" aria-label="Close"><i data-lucide="x"></i></button></div>
      <div class="m-b"><div class="form-grid">
        ${input('company', 'Company name', 'text', 'maxlength="120" placeholder="e.g. Microsoft"')}
        ${input('role', 'Role / position', 'text', 'maxlength="120" placeholder="e.g. SDE Intern"')}
        ${input('link', 'Company website / application link', 'text', 'placeholder="https://company.com/careers"', true, true)}
        ${select('app_type', TYPES, 'Application type')}
        ${select('source', SOURCES, 'Opportunity source')}
        ${input('location', 'Location', 'text', 'placeholder="e.g. Pune or Remote"', false, true)}
        ${input('package', 'Package / stipend', 'text', 'placeholder="e.g. ₹50,000 / month"', false, true)}
        ${input('applied_date', 'Application date', 'date', '', false, true)}
        ${input('deadline', 'Application deadline', 'date', '', false, true)}
        <div class="field" data-field="status"><label for="f-status">Status</label>
          <select id="f-status" name="status">${options(STATUSES, app?.status || 'Not Applied')}</select><div class="err"></div></div>
        ${input('interview_date', 'Interview date', 'date', '', false, true)}
        <div class="field full" data-field="notes"><label for="f-notes">Notes <span class="opt">(optional)</span></label>
          <textarea id="f-notes" name="notes" maxlength="5000" placeholder="Referral contact, preparation topics, anything useful">${v('notes')}</textarea><div class="err"></div></div>
      </div></div>
      <div class="m-f"><button type="button" class="btn" data-act="close">Cancel</button>
        <button type="submit" class="btn primary" id="saveBtn">${app ? 'Save changes' : 'Add application'}</button></div>
    </form>`);

  $('#appForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const data = Object.fromEntries(new FormData(form).entries());
    const errs = validateClient(data);
    showErrors(form, errs);
    if (Object.keys(errs).length) { form.querySelector('.invalid input, .invalid select')?.focus(); return; }
    const btn = $('#saveBtn'); btn.disabled = true;
    try {
      await api(app ? `/api/applications/${app.id}` : '/api/applications', { method: app ? 'PUT' : 'POST', body: data });
      closeModal();
      toast(app ? 'Changes saved' : 'Application added');
      refresh();
    } catch (err) {
      if (err.fields) showErrors(form, err.fields); else toast(err.error, 'error');
      btn.disabled = false;
    }
  });
  $('#f-company').focus();
}

// Client-side checks give instant feedback; the server repeats them (never trust the browser alone).
function validateClient(d) {
  const e = {};
  if (!d.company?.trim()) e.company = 'Enter the company name.';
  if (!d.role?.trim()) e.role = 'Enter the role or position.';
  if (!d.app_type) e.app_type = 'Choose an application type.';
  if (!d.source) e.source = 'Choose on-campus or off-campus.';
  if (d.link?.trim() && !d.link.includes('.')) e.link = 'Enter a valid URL, e.g. https://company.com/careers';
  if (d.applied_date && d.deadline && d.deadline < d.applied_date) e.deadline = 'Deadline cannot be earlier than the application date.';
  return e;
}
function showErrors(form, errs) {
  form.querySelectorAll('.field').forEach((f) => {
    const msg = errs[f.dataset.field];
    f.classList.toggle('invalid', !!msg);
    f.querySelector('.err').textContent = msg || '';
  });
}

/* ───────────────────────── Modal: details ───────────────────────── */
async function openDetail(id) {
  closeBell();
  let a;
  try { a = await api(`/api/applications/${id}`); } catch (err) { toast(err.error, 'error'); refresh(); return; }
  const dt = (label, value, full = false) => `<div class="${full ? 'full' : ''}"><dt>${label}</dt><dd>${value || '—'}</dd></div>`;
  const link = a.link ? `<a href="${esc(a.link)}" target="_blank" rel="noopener noreferrer">${esc(a.link.replace(/^https?:\/\//, ''))}</a>` : '';
  openModal(`
    <div class="m-h"><div><h2>${esc(a.company)}</h2><div class="muted">${esc(a.role)}</div></div>
      <div style="display:flex;gap:10px;align-items:center">${pill(a.status)}
      <button class="icon-btn plain" data-act="close" aria-label="Close"><i data-lucide="x"></i></button></div></div>
    <div class="m-b">
      <dl class="detail-grid">
        ${dt('Application type', esc(a.app_type))}${dt('Source', esc(a.source))}
        ${dt('Location', esc(a.location))}${dt('Package / stipend', esc(a.package))}
        ${dt('Application date', a.applied_date ? fmt(a.applied_date) : '')}
        ${dt('Deadline', a.deadline ? deadlineCell(a) : '')}
        ${dt('Link', link, true)}
        <div class="full"><dt>Notes</dt><dd>${a.notes ? `<div class="notes-box">${esc(a.notes)}</div>` : '—'}</dd></div>
      </dl>
      <form class="panel" id="progressForm">
        <h3>Update progress</h3>
        <div class="form-grid">
          <div class="field"><label for="d-status">Status</label><select id="d-status">${options(STATUSES, a.status)}</select></div>
          <div class="field"><label for="d-interview">Interview date</label><input id="d-interview" type="date" value="${esc(a.interview_date || '')}"></div>
          <div class="field full"><label for="d-notes">Interview notes</label>
            <textarea id="d-notes" maxlength="5000" placeholder="Questions asked, feedback, next steps">${esc(a.interview_notes || '')}</textarea></div>
        </div>
        <div style="margin-top:12px;text-align:right"><button class="btn primary" type="submit" id="progressBtn">Save update</button></div>
      </form>
    </div>
    <div class="m-f">
      <button class="btn danger" data-act="delete" data-id="${a.id}" data-name="${esc(a.company)}"><i data-lucide="trash-2"></i>Delete</button>
      <span class="spacer"></span>
      <button class="btn" data-act="edit" data-id="${a.id}"><i data-lucide="pencil"></i>Edit details</button>
      <button class="btn" data-act="close">Close</button>
    </div>`);

  $('#progressForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('#progressBtn'); btn.disabled = true;
    try {
      await api(`/api/applications/${a.id}`, { method: 'PATCH', body: {
        status: $('#d-status').value, interview_date: $('#d-interview').value, interview_notes: $('#d-notes').value } });
      toast('Progress updated');
      refresh();
      openDetail(a.id);                       // re-open so the header and pill show the new status
    } catch (err) { toast(err.fields ? Object.values(err.fields)[0] : err.error, 'error'); btn.disabled = false; }
  });
}

/* ───────────────────────── Modal: confirm delete ───────────────────────── */
function confirmDelete(id, name) {
  openModal(`
    <div class="confirm"><div class="ico"><i data-lucide="trash-2"></i></div>
      <h2>Delete ${esc(name)}?</h2><p>This permanently removes the application and its notes. You can't undo this.</p></div>
    <div class="m-f" style="background:none;border:0;justify-content:center;padding-bottom:22px">
      <button class="btn" data-act="close">Keep it</button>
      <button class="btn danger" id="confirmDel">Delete application</button></div>`, true);
  $('#confirmDel').addEventListener('click', async (e) => {
    e.target.disabled = true;
    try { await api(`/api/applications/${id}`, { method: 'DELETE' }); closeModal(); toast('Application deleted'); refresh(); }
    catch (err) { toast(err.error, 'error'); closeModal(); refresh(); }
  });
}

/* ───────────────────────── CSV import ───────────────────────── */
async function importCsv(file) {
  const fd = new FormData(); fd.append('file', file);
  try {
    const r = await api('/api/import', { method: 'POST', body: fd });
    refresh();
    if (r.skipped) {
      const list = r.problems.map((p) => `<li>Row ${p.row}: ${esc(Object.values(p.errors).join(' '))}</li>`).join('');
      openModal(`<div class="m-h"><h2>Import finished</h2><button class="icon-btn plain" data-act="close" aria-label="Close"><i data-lucide="x"></i></button></div>
        <div class="m-b"><p><strong>${r.imported}</strong> imported, <strong>${r.skipped}</strong> skipped because of errors.</p>
        <ul class="problems">${list}</ul></div><div class="m-f"><button class="btn primary" data-act="close">Done</button></div>`, true);
    } else toast(`Imported ${r.imported} application${r.imported === 1 ? '' : 's'}`);
  } catch (err) { toast(err.error, 'error'); }
}

/* ───────────────────────── Click actions (event delegation) ───────────────────────── */
// One listener handles every button that has a data-act attribute.
const ACTIONS = {
  add: () => openForm(),
  view: (el) => openDetail(el.dataset.id),
  edit: async (el) => { try { openForm(await api(`/api/applications/${el.dataset.id}`)); } catch (e) { toast(e.error, 'error'); } },
  delete: (el) => confirmDelete(el.dataset.id, el.dataset.name),
  close: closeModal,
  retry: draw,
  import: () => $('#importFile').click(),
  export: () => { window.location.href = '/api/export'; },
  bell: () => { $('#bellMenu').hidden = !$('#bellMenu').hidden; },
  'clear-filters': () => { Object.assign(F, { q: '', status: '', type: '', source: '' }); draw(); },
  'cal-prev': () => { calMonth = new Date(calMonth.getFullYear(), calMonth.getMonth() - 1, 1); draw(); },
  'cal-next': () => { calMonth = new Date(calMonth.getFullYear(), calMonth.getMonth() + 1, 1); draw(); },
  'cal-today': () => { const n = new Date(); calMonth = new Date(n.getFullYear(), n.getMonth(), 1); draw(); },
};

document.addEventListener('click', (e) => {
  if (!e.target.closest('.bell-wrap')) closeBell();
  const el = e.target.closest('[data-act]');
  if (el && ACTIONS[el.dataset.act]) ACTIONS[el.dataset.act](el, e);
});

/* ───────────────────────── Init ───────────────────────── */
const closeSidebar = () => { $('#sidebar').classList.remove('open'); $('#overlay').classList.remove('show'); };
$('#menuBtn').addEventListener('click', () => { $('#sidebar').classList.add('open'); $('#overlay').classList.add('show'); });
$('#overlay').addEventListener('click', closeSidebar);
$('#addBtn').addEventListener('click', () => openForm());
$('#bellBtn').addEventListener('click', () => ACTIONS.bell());
$('#modal').addEventListener('mousedown', (e) => { if (e.target.id === 'modal') closeModal(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeModal(); closeBell(); } });
$('#importFile').addEventListener('change', (e) => { if (e.target.files[0]) importCsv(e.target.files[0]); e.target.value = ''; });
window.addEventListener('hashchange', route);

icons();
route();
loadReminders();
})();
