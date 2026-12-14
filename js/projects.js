/* Flow: Projects (Project management). One list for the whole company, kept in the inbox (docs/inbox-projects.gs): how many projects are ongoing,
   each one's status, next meeting and remarks, its tasks and its timeline. Four ways to look at them: List, Board (drag a card to change its status),
   Table (click a column to sort) and My tasks. The ideas come from CRMs like Twenty; the code is Flow's own.
   Project managers (ticked on the Flow Admin site; everyone at first) add and change projects and tasks; the people on a project see it, add notes and
   tick their own tasks; nobody else sees it. Nothing is kept on the device. Pure parts work in Node for testing. */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api; else root.Projects = api;
})(typeof self !== 'undefined' ? self : globalThis, function (root) {
  'use strict';

  const STATUS = ['Planning', 'In progress', 'On hold', 'Done'];
  const TONE = { 'In progress': 'ok', 'On hold': 'warn' };
  const HOUR = 36e5, DAY = 864e5;
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const fmtDay = (ms) => new Date(ms).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
  const fmtWhen = (ms) => `${fmtDay(ms)}, ${new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
  // a meeting still counts as "next" for an hour after it starts
  const ahead = (p, t) => p.status !== 'Done' && p.meeting && p.meeting >= t - HOUR;
  const openTasks = (p) => (p.tasks || []).filter((x) => !x.done);

  /* list -> { ongoing (all but Done), counts: { status: n }, next: the ongoing project with the soonest meeting still to come, or null } */
  function summary(list, now) {
    const t = now == null ? Date.now() : now, counts = {};
    STATUS.forEach((s) => { counts[s] = 0; });
    list.forEach((p) => { counts[p.status] = (counts[p.status] || 0) + 1; });
    const next = list.filter((p) => ahead(p, t)).sort((a, b) => a.meeting - b.meeting)[0] || null;
    return { ongoing: list.length - counts.Done, counts, next };
  }
  /* the list's order: a meeting coming up (soonest first), then the other ongoing ones (last changed first), then Done */
  function order(list, now) {
    const t = now == null ? Date.now() : now, rank = (p) => (p.status === 'Done' ? 2 : ahead(p, t) ? 0 : 1);
    return list.slice().sort((a, b) => rank(a) - rank(b) || (rank(a) === 0 ? a.meeting - b.meeting : (b.updated || 0) - (a.updated || 0)));
  }
  const meetingText = (p, now) => (!p.meeting ? 'No meeting set' : ahead(p, now == null ? Date.now() : now) ? `Next meeting ${fmtWhen(p.meeting)}` : `Last meeting ${fmtWhen(p.meeting)}`);

  /* the Table view: sort by a column; empty values always last */
  const SORT = {
    name: (p) => (p.name || '').toLowerCase(), client: (p) => (p.client || '').toLowerCase() || null, status: (p) => STATUS.indexOf(p.status),
    meeting: (p) => p.meeting || null, tasks: (p) => openTasks(p).length, updated: (p) => p.updated || null,
  };
  function sortRows(list, key, dir) {
    const f = SORT[key] || SORT.name;
    return list.slice().sort((a, b) => {
      const x = f(a), y = f(b);
      if (x === y) return 0; if (x === null) return 1; if (y === null) return -1;
      return (x < y ? -1 : 1) * (dir < 0 ? -1 : 1);
    });
  }
  /* My tasks: the open tasks given to me, soonest due first (no due date last) -> [{ task, project }] */
  function myTasks(list, me) {
    const out = [];
    list.forEach((p) => openTasks(p).forEach((task) => { if (task.who === me) out.push({ task, project: p }); }));
    return out.sort((a, b) => (a.task.due || '9999').localeCompare(b.task.due || '9999') || a.project.name.localeCompare(b.project.name));
  }
  /* '2026-12-20' -> { text, late } relative to today */
  function dueText(due, now) {
    if (!due) return { text: '', late: false };
    const d = new Date(due + 'T00:00:00'), today = new Date(now == null ? Date.now() : now); today.setHours(0, 0, 0, 0);
    const n = Math.round((d - today) / DAY), day = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
    return n < 0 ? { text: `Late, was due ${day}`, late: true } : { text: n === 0 ? 'Due today' : n === 1 ? 'Due tomorrow' : `Due ${day}`, late: false };
  }
  /* one timeline entry in words (who and when are shown beside it) */
  const list_ = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);
  function logText(e, nameOf) {
    const n = nameOf || ((x) => x);
    switch (e.k) {
      case 'created': return 'created the project';
      case 'status': return `moved it from ${e.from} to ${e.to}`;
      case 'meeting': return !e.to ? 'removed the meeting' : e.from ? `moved the meeting to ${fmtWhen(e.to)}` : `set a meeting for ${fmtWhen(e.to)}`;
      case 'people': {
        const a = e.added && e.added.length ? `added ${list_(e.added.map(n))} to the project` : '';
        return [a, e.removed && e.removed.length ? `took ${list_(e.removed.map(n))} off ${a ? 'it' : 'the project'}` : ''].filter(Boolean).join(' and ');
      }
      case 'edit': return `changed the ${list_(e.fields || [])}`;
      case 'task': return { added: `added a task: ${e.title}${e.who ? ` (for ${n(e.who)})` : ''}`, done: `finished a task: ${e.title}`, reopened: `reopened a task: ${e.title}`, removed: `removed a task: ${e.title}` }[e.what] || 'changed a task';
      case 'note': return e.text || '';
      default: return 'made a change';
    }
  }

  const pure = { STATUS, summary, order, meetingText, sortRows, myTasks, dueText, logText };
  if (!root.document) return pure;

  /* ================= in the browser ================= */
  const doc = root.document, view = doc.getElementById('viewProjects');
  const VIEWS = { list: 'List', board: 'Board', table: 'Table', tasks: 'My tasks' };
  let kept = ''; try { kept = root.localStorage.getItem('pj-view') || ''; } catch (e) { /* no storage */ }
  const S = { data: null, err: '', owner: null, filter: 'all', query: '', view: VIEWS[kept] ? kept : 'list', sort: { key: 'meeting', dir: 1 }, screen: 'all', id: null };
  const user = () => root.Auth.get() || {};
  const $ = (s) => view.querySelector(s);
  const say = (m) => (root.Tip ? root.Tip.toast(m, 'warn') : root.alert(m));
  const ok = (m) => { if (root.Tip) root.Tip.toast(m, 'ok'); };
  const errText = (e) => { const t = String((e && e.message) || e); return t.charAt(0).toUpperCase() + t.slice(1); };
  const newId = (k) => `${k}-${root.crypto.randomUUID()}`;
  async function call(body) {
    const u = user(), api = root.FlowDashApi ? root.FlowDashApi() : '';
    if (!u.token || !api) throw new Error('Sign in with your Flow account to see the projects.');
    return root.Accounts.sync(api, u.token, body);          // a signed-in call to the inbox, the same plumbing as the sync
  }
  /* every change goes to the inbox, which answers with the whole list again */
  async function act(body, done, buttons) {
    (buttons || []).forEach((b) => { b.disabled = true; });
    try { S.data = await call(body); render(); if (done) ok(done); return true; }
    catch (e) { say(errText(e)); (buttons || []).forEach((b) => { b.disabled = false; }); return false; }
  }
  const nameOf = (email) => { const p = ((S.data && S.data.people) || []).find((x) => x.email === email); return (p && p.name) || email; };
  const project = (id) => S.data && S.data.projects.find((p) => p.id === id);
  const pill = (p) => `<span class="status ${TONE[p.status] || ''}">${esc(p.status)}</span>`;
  const open = (id) => { S.screen = 'project'; S.id = id; render(); root.scrollTo(0, 0); };
  const back = () => { S.screen = 'all'; S.id = null; render(); root.scrollTo(0, 0); };
  const details = (p) => ({ id: p.id, name: p.name, client: p.client, status: p.status, meeting: p.meeting, remarks: p.remarks, people: p.people });

  function render() {
    if (!S.data) {
      view.innerHTML = `<section class="card"><h2>Projects</h2>${S.err ? `<p class="note warn">${esc(S.err)}</p><div class="cd-actions"><button class="ghost" type="button" id="pjRetry">Try again</button></div>` : '<div class="cd-spin" role="status" aria-label="Loading projects"></div>'}</section>`;
      if ($('#pjRetry')) $('#pjRetry').onclick = load;
      return;
    }
    if (S.screen === 'project' && project(S.id)) return page(project(S.id));
    S.screen = 'all';
    main();
  }

  /* ---------- all projects: the numbers, the view switch, then the chosen view ---------- */
  function main() {
    const d = S.data, sum = summary(d.projects), mine = myTasks(d.projects, d.me), n = (s) => (s === 'all' ? d.projects.length : sum.counts[s]);
    const nb = (ms) => fmtWhen(ms).split(', ').map((x) => x.replace(/\s/g, ' ')).join(', ');          // the date and the time may go on two lines, each stays whole
    view.innerHTML = `<section class="card"><h2>Projects</h2>
      <div class="hb-metrics">
        <div class="hb-metric"><span>Ongoing</span><b>${sum.ongoing}</b></div>
        <button type="button" class="hb-metric pj-next"${sum.next ? '' : ' disabled'}><span>Next meeting</span>${sum.next ? `<b>${esc(nb(sum.next.meeting))}</b><small>${esc(sum.next.name)}</small>` : '<b>None set</b>'}</button>
      </div>
      <div class="pj-bar"><div class="pj-views" role="tablist" aria-label="View">${Object.entries(VIEWS).map(([k, label]) => `<button type="button" role="tab" data-v="${k}" aria-selected="${S.view === k}">${label}${k === 'tasks' && mine.length ? ` <b>${mine.length}</b>` : ''}</button>`).join('')}</div>
        ${d.canEdit ? '<button class="primary" type="button" id="pjNew">New project</button>' : ''}</div>
      ${S.view !== 'tasks' && d.projects.length ? `${S.view === 'board' ? '' : `<div class="pj-filter" role="group" aria-label="Show projects">${['all'].concat(STATUS).map((s) => `<button type="button" class="ghost${S.filter === s ? ' cd-on' : ''}" data-f="${esc(s)}" aria-pressed="${S.filter === s}">${s === 'all' ? 'All' : esc(s)} <b>${n(s)}</b></button>`).join('')}</div>`}
        <input type="search" id="pjSearch" placeholder="Search project, client, remarks" aria-label="Search projects" value="${esc(S.query)}">` : ''}
      <div id="pjBody"></div></section>`;
    if ($('#pjNew')) $('#pjNew').onclick = () => edit(null);
    if (sum.next) $('.pj-next').onclick = () => open(sum.next.id);
    view.querySelectorAll('.pj-views button').forEach((b) => { b.onclick = () => { S.view = b.dataset.v; try { root.localStorage.setItem('pj-view', S.view); } catch (e) { /* no storage */ } render(); }; });
    view.querySelectorAll('.pj-filter button').forEach((b) => { b.onclick = () => { S.filter = b.dataset.f; render(); }; });
    if ($('#pjSearch')) $('#pjSearch').oninput = (e) => { S.query = e.target.value; body(); };
    body();
  }
  const shown = () => {
    const q = S.query.toLowerCase();
    return S.data.projects.filter((p) => (S.view === 'board' || S.filter === 'all' || p.status === S.filter) && [p.name, p.client, p.remarks].join(' ').toLowerCase().includes(q));
  };
  function body() {
    const el = $('#pjBody'), d = S.data;
    if (S.view === 'tasks') return tasksView(el);
    if (!d.projects.length) {
      el.innerHTML = `<div class="empty-state"><b>No projects yet</b><span>${d.canEdit ? 'Add the first one with New project.' : 'When a project manager adds you to a project, it shows here.'}</span></div>`;
      return;
    }
    ({ list: listView, board: boardView, table: tableView }[S.view] || listView)(el, shown());
    el.querySelectorAll('[data-id]').forEach((b) => { b.addEventListener('click', () => open(b.dataset.id)); });
  }
  const none = '<p class="muted">No project matches.</p>';
  const taskCount = (p) => { const all = (p.tasks || []).length, left = openTasks(p).length; return all ? `${left} of ${all} task${all === 1 ? '' : 's'} open` : ''; };

  function listView(el, list) {
    el.innerHTML = `<div class="cd-list">${order(list).map((p) => `<button type="button" class="cd-row" data-id="${esc(p.id)}"><span class="cd-who">
      <b>${esc(p.name)}${p.client ? ` <em>(${esc(p.client)})</em>` : ''}</b><span>${esc([meetingText(p), taskCount(p)].filter(Boolean).join(' · '))}</span>${p.remarks ? `<span class="pj-rem">${esc(p.remarks)}</span>` : ''}${pill(p)}</span></button>`).join('') || none}</div>`;
  }

  /* Board: one column a status. A project manager drags a card to another column to change its status (on a phone: open it and pick the status) */
  function boardView(el, list) {
    const can = S.data.canEdit;
    el.innerHTML = `<div class="pj-board">${STATUS.map((s) => { const cards = order(list.filter((p) => p.status === s)); return `<div class="pj-col" data-status="${esc(s)}"><h3>${pill({ status: s })}<b>${cards.length}</b></h3>
      <div class="pj-cards">${cards.map((p) => { const late = openTasks(p).some((x) => dueText(x.due).late); return `<button type="button" class="pj-card" data-id="${esc(p.id)}"${can ? ' draggable="true"' : ''}>
        <b>${esc(p.name)}</b>${p.client ? `<span>${esc(p.client)}</span>` : ''}${ahead(p, Date.now()) ? `<span>${esc(fmtWhen(p.meeting))}</span>` : ''}
        ${taskCount(p) ? `<small class="${late ? 'pj-late' : ''}">${esc(taskCount(p))}${late ? ' · late' : ''}</small>` : ''}</button>`; }).join('') || '<p class="pj-empty">Nothing here</p>'}</div></div>`; }).join('')}</div>`;
    if (!can) return;
    el.querySelectorAll('.pj-card').forEach((c) => {
      c.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/plain', c.dataset.id); e.dataTransfer.effectAllowed = 'move'; c.classList.add('pj-dragging'); });
      c.addEventListener('dragend', () => c.classList.remove('pj-dragging'));
    });
    el.querySelectorAll('.pj-col').forEach((col) => {
      col.addEventListener('dragover', (e) => { e.preventDefault(); col.classList.add('pj-over'); });
      col.addEventListener('dragleave', (e) => { if (!col.contains(e.relatedTarget)) col.classList.remove('pj-over'); });
      col.addEventListener('drop', (e) => {
        e.preventDefault(); col.classList.remove('pj-over');
        const p = project(e.dataTransfer.getData('text/plain')), to = col.dataset.status;
        if (!p || p.status === to) return;
        const from = p.status; p.status = to; body();                                   // moved at once; put back if the inbox says no
        act({ action: 'projectSave', project: details(p) }, `${p.name}: ${to}`).then((done) => { if (!done) { p.status = from; render(); } });
      });
    });
  }

  /* Table: every project in rows; click a column name to sort by it, again to turn the order round */
  function tableView(el, list) {
    const cols = [['name', 'Project'], ['client', 'Client'], ['status', 'Status'], ['meeting', 'Next meeting'], ['tasks', 'Open tasks'], ['updated', 'Last changed']];
    const { key, dir } = S.sort;
    el.innerHTML = list.length ? `<div class="pj-tablewrap"><table class="pj-table"><thead><tr>${cols.map(([k, label]) => `<th scope="col" aria-sort="${k === key ? (dir > 0 ? 'ascending' : 'descending') : 'none'}"><button type="button" data-sort="${k}">${label}<span aria-hidden="true">${k === key ? (dir > 0 ? ' ↑' : ' ↓') : ''}</span></button></th>`).join('')}<th scope="col">People</th></tr></thead>
      <tbody>${sortRows(list, key, dir).map((p) => `<tr data-id="${esc(p.id)}" tabindex="0"><th scope="row">${esc(p.name)}</th><td>${esc(p.client)}</td><td>${pill(p)}</td>
        <td>${p.meeting ? esc(fmtWhen(p.meeting)) : ''}</td><td>${openTasks(p).length || ''}</td><td>${p.updated ? `${esc(fmtDay(p.updated))}<small>${esc(nameOf(p.updatedBy))}</small>` : ''}</td>
        <td>${esc((p.people || []).map(nameOf).join(', '))}</td></tr>`).join('')}</tbody></table></div>` : none;
    el.querySelectorAll('[data-sort]').forEach((b) => { b.onclick = () => { S.sort = { key: b.dataset.sort, dir: S.sort.key === b.dataset.sort ? -S.sort.dir : 1 }; body(); }; });
    el.querySelectorAll('tr[data-id]').forEach((r) => { r.addEventListener('keydown', (e) => { if (e.key === 'Enter') open(r.dataset.id); }); });
  }

  /* My tasks: everything given to me, across the projects, soonest first */
  const taskRow = (t, p, showProject) => {
    const can = S.data.canEdit || t.who === S.data.me, due = dueText(t.due);
    return `<li class="pj-task${t.done ? ' pj-done' : ''}"><label><input type="checkbox" data-task="${esc(t.id)}" data-p="${esc(p.id)}"${t.done ? ' checked' : ''}${can ? '' : ' disabled'}><span>${esc(t.title)}</span></label>
      <small>${[showProject ? `<button type="button" class="link" data-id="${esc(p.id)}">${esc(p.name)}</button>` : '', t.who && !showProject ? esc(nameOf(t.who)) : '', due.text && !t.done ? `<span class="${due.late ? 'pj-late' : ''}">${esc(due.text)}</span>` : ''].filter(Boolean).join(' · ')}</small>
      ${S.data.canEdit && !showProject ? `<button type="button" class="pj-x" data-del="${esc(t.id)}" aria-label="Remove task ${esc(t.title)}">×</button>` : ''}</li>`;
  };
  function wireTicks(el) {
    el.querySelectorAll('[data-task]').forEach((c) => {
      c.onchange = () => act({ action: 'projectTask', id: c.dataset.p, op: c.checked ? 'done' : 'undone', taskId: c.dataset.task }, c.checked ? 'Task done.' : '').then((done) => { if (!done) c.checked = !c.checked; });
    });
  }
  function tasksView(el) {
    const mine = myTasks(S.data.projects, S.data.me);
    el.innerHTML = mine.length ? `<ul class="pj-tasks">${mine.map(({ task, project: p }) => taskRow(task, p, true)).join('')}</ul>`
      : '<div class="empty-state"><b>No open tasks for you</b><span>Tasks a project manager gives you show here.</span></div>';
    wireTicks(el);
    el.querySelectorAll('button[data-id]').forEach((b) => { b.onclick = () => open(b.dataset.id); });
  }

  /* ---------- one project: details, tasks, timeline ---------- */
  function page(p) {
    const d = S.data, can = d.canEdit, tasks = p.tasks || [], left = openTasks(p).length;
    const row = (k, v, wide) => `<div class="cd-info${wide ? ' cd-wide' : ''}"><span class="cd-k">${k}</span><span class="cd-v">${v || '<span class="cd-none">Not added</span>'}</span></div>`;
    const people = d.people.filter((x) => (p.people || []).includes(x.email));
    view.innerHTML = `<section class="card pj-page"><h2><button class="cd-backbtn" type="button" id="pjBack" aria-label="Back to all projects" title="All projects"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg></button><span>${esc(p.name)}</span></h2>
      ${p.client ? `<p class="muted cd-sub">${esc(p.client)}</p>` : ''}
      <div class="cd-form cd-view">
        ${row('Status', can ? `<select id="pjStatus" aria-label="Status">${STATUS.map((s) => `<option${s === p.status ? ' selected' : ''}>${esc(s)}</option>`).join('')}</select>` : pill(p))}
        ${row('Meeting', p.meeting ? esc(meetingText(p)) : '')}
        ${row('People', esc(people.map((x) => x.name || x.email).join(', ')), true)}
        ${row('Remarks', p.remarks ? `<span class="cd-notes">${esc(p.remarks)}</span>` : '', true)}
      </div>
      ${can ? '<div class="cd-actions"><button class="ghost" type="button" id="pjEdit">Edit details</button><button class="link cd-del" type="button" id="pjDel">Delete project</button></div>' : ''}

      <h3 class="cd-h3">Tasks${tasks.length ? ` <span class="muted">${left} open</span>` : ''}</h3>
      ${tasks.length ? `<ul class="pj-tasks">${tasks.slice().sort((a, b) => a.done - b.done).map((t) => taskRow(t, p, false)).join('')}</ul>` : '<p class="muted">No tasks yet.</p>'}
      ${can ? `<form class="pj-addtask" id="pjAddTask"><input type="text" name="title" placeholder="What needs doing" aria-label="New task" autocomplete="off" required>
        <select name="who" aria-label="For"><option value="">For anyone</option>${d.people.map((x) => `<option value="${esc(x.email)}">${esc(x.name || x.email)}</option>`).join('')}</select>
        <input type="date" name="due" aria-label="Due date"><button class="ghost" type="submit">Add task</button></form>` : ''}

      <h3 class="cd-h3">Timeline</h3>
      <form class="pj-note" id="pjNote"><textarea name="text" rows="2" placeholder="Add a note: a call, a decision, what is next" aria-label="New note"></textarea><button class="primary" type="submit">Add note</button></form>
      <ol class="cd-act pj-tl">${(p.log || []).slice().reverse().map((e) => `<li class="${e.k === 'note' ? 'pj-noteitem' : ''}"><span class="cd-actt">${esc(nameOf(e.by))} · ${esc(fmtWhen(e.t))}</span><span${e.k === 'note' ? ' class="cd-notes"' : ''}>${esc(logText(e, nameOf))}</span></li>`).join('') || '<li><span class="muted">Nothing yet.</span></li>'}</ol>
    </section>`;
    $('#pjBack').onclick = back;
    wireTicks(view);
    view.querySelectorAll('[data-del]').forEach((b) => { b.onclick = () => act({ action: 'projectTask', id: p.id, op: 'remove', taskId: b.dataset.del }, 'Task removed.', [b]); });
    $('#pjNote').onsubmit = (e) => {
      e.preventDefault(); const f = e.target, text = f.text.value.trim();
      if (!text) return say('Write the note first.');
      act({ action: 'projectNote', id: p.id, text }, 'Note added.', [f.querySelector('button')]);
    };
    if (!can) return;
    $('#pjStatus').onchange = (e) => act({ action: 'projectSave', project: Object.assign(details(p), { status: e.target.value }) }, `Status: ${e.target.value}`, [e.target]);
    $('#pjEdit').onclick = () => edit(p);
    $('#pjDel').onclick = () => { if (root.confirm(`Delete ${p.name}? Its tasks and timeline go too, for everyone. This cannot be undone.`)) act({ action: 'projectDelete', id: p.id }, 'Project deleted.').then((done) => { if (done) back(); }); };
    $('#pjAddTask').onsubmit = (e) => {
      e.preventDefault(); const f = e.target;
      act({ action: 'projectTask', id: p.id, op: 'add', task: { id: newId('t'), title: f.title.value.trim(), who: f.who.value, due: f.due.value } }, 'Task added.', [f.querySelector('button')])
        .then((done) => { if (done) { const t = $('#pjAddTask'); if (t) t.title.focus(); } });
    };
  }

  /* the details in a pop-up (project managers): p = null makes a new project */
  function edit(p) {
    const iso = (ms) => new Date(ms - new Date(ms).getTimezoneOffset() * 6e4).toISOString();
    const v = p || { status: 'Planning', people: [] }, on = new Set(v.people || []);
    const people = S.data.people.slice().sort((a, b) => (a.name || a.email).localeCompare(b.name || b.email));
    const dlg = root.Cards.dialog(p ? 'Edit project' : 'New project', `<form class="cd-form cd-dlgbody" id="pjForm">
      <label class="f cd-wide">Project name<input type="text" name="name" required autocomplete="off" value="${esc(v.name)}"></label>
      <label class="f">Client<input type="text" name="client" autocomplete="off" value="${esc(v.client)}"></label>
      <label class="f">Status<select name="status">${STATUS.map((s) => `<option${s === v.status ? ' selected' : ''}>${esc(s)}</option>`).join('')}</select></label>
      <label class="f">Next meeting date<input type="date" name="date" value="${v.meeting ? iso(v.meeting).slice(0, 10) : ''}"></label>
      <label class="f">Time<input type="time" name="time" value="${v.meeting ? iso(v.meeting).slice(11, 16) : ''}"></label>
      <label class="f cd-wide">Remarks<textarea name="remarks" rows="3" placeholder="Where it stands, in a line or two">${esc(v.remarks)}</textarea></label>
      <fieldset class="cd-wide pj-people"><legend>People on this project <small>(they can see it)</small></legend>
        ${people.map((x) => `<label><input type="checkbox" name="people" value="${esc(x.email)}"${on.has(x.email) ? ' checked' : ''}> ${esc(x.name || x.email)}</label>`).join('')}</fieldset>
      <div class="cd-actions cd-wide"><button class="primary">Save</button><button class="ghost" type="button" id="pjCancel">Cancel</button></div></form>`);
    const f = dlg.querySelector('#pjForm');
    dlg.querySelector('#pjCancel').onclick = () => dlg.close();
    f.onsubmit = async (e) => {
      e.preventDefault();
      const date = f.date.value, time = f.time.value;
      if (!!date !== !!time) return say('Give the meeting both a date and a time, or leave both empty.');
      const id = p ? p.id : newId('p');
      const done = await act({ action: 'projectSave', project: { id, name: f.name.value.trim(), client: f.client.value.trim(), status: f.status.value,
        meeting: date ? new Date(`${date}T${time}`).getTime() : null, remarks: f.remarks.value.trim(), people: Array.from(f.querySelectorAll('[name=people]:checked'), (c) => c.value) } },
      'Project saved.', Array.from(f.querySelectorAll('button')));
      if (done) { dlg.close(); open(id); }
    };
  }

  async function load() {
    S.err = ''; if (!S.data) render();
    try { S.data = await call({ action: 'projects' }); } catch (e) { S.err = errText(e); if (S.data) say(S.err); }          // a failed refresh keeps the list already showing
    render();
  }
  function show() {
    if (S.owner !== user().email) { S.owner = user().email; S.data = null; S.filter = 'all'; S.query = ''; S.screen = 'all'; S.id = null; }
    load();
  }

  return Object.assign({ show }, pure);
});
