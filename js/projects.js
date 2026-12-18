/* Flow: Projects (Project management). One list for the whole company, kept in the inbox (docs/inbox-projects.gs) and the same on every device.
   Two ways to look at them: List and Board. A project has remarks (written down while talking to the client), tasks (title, description, checklist, who, due date,
   comments and issues) and its next meeting, which comes from Appointments.
   WFC project managers make and rename projects and choose the people; everyone on a project, freelancers too, moves it on the board and works on its tasks and
   remarks; the activity log is for WFC only. The inbox checks all of this; the page only leaves out what would be refused.
   Every change shows at once and is sent behind the screen (Shared.live). Pure parts work in Node for testing. */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api; else root.Projects = api;
})(typeof self !== 'undefined' ? self : globalThis, function (root) {
  'use strict';

  const STATUS = ['Planning', 'In progress', 'On hold', 'Done'];
  const TONE = { 'In progress': 'ok', 'On hold': 'warn' };
  const TASK = ['To do', 'Doing', 'Done'];
  const HOUR = 36e5, DAY = 864e5;
  const fmtDay = (ms) => new Date(ms).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
  const fmtWhen = (ms) => `${fmtDay(ms)}, ${new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
  const openTasks = (p) => p.tasks.filter((x) => x.status !== 'Done');

  /* the meetings still to come, soonest first -> [{ id (the appointment), when, title }]. One counts for an hour after it starts.
     p.meeting is a date typed in by hand, from before appointments did this */
  function meetings(p, now) {
    const t = now == null ? Date.now() : now;
    return Object.entries(p.meetings || {}).map(([id, m]) => ({ id, when: m.when, title: m.title })).concat(p.meeting ? [{ id: '', when: p.meeting, title: '' }] : [])
      .filter((m) => p.status !== 'Done' && m.when >= t - HOUR).sort((a, b) => a.when - b.when);
  }
  const next = (p, now) => meetings(p, now)[0] || null;

  /* list -> { ongoing (all but Done), counts: { status: n }, next: the ongoing project with the soonest meeting, or null } */
  function summary(list, now) {
    const counts = {};
    STATUS.forEach((s) => { counts[s] = 0; });
    list.forEach((p) => { counts[p.status] = (counts[p.status] || 0) + 1; });
    return { ongoing: list.length - counts.Done, counts, next: list.filter((p) => next(p, now)).sort((a, b) => next(a, now).when - next(b, now).when)[0] || null };
  }
  /* the list's order: a meeting coming up (soonest first), then the other ongoing ones (last changed first), then Done */
  function order(list, now) {
    const rank = (p) => (p.status === 'Done' ? 2 : next(p, now) ? 0 : 1);
    return list.slice().sort((a, b) => rank(a) - rank(b) || (rank(a) === 0 ? next(a, now).when - next(b, now).when : (b.updated || 0) - (a.updated || 0)));
  }
  /* '2026-12-20' -> { text, late } relative to today */
  function dueText(due, now) {
    if (!due) return { text: '', late: false };
    const d = new Date(due + 'T00:00:00'), today = new Date(now == null ? Date.now() : now); today.setHours(0, 0, 0, 0);
    const n = Math.round((d - today) / DAY), day = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
    return n < 0 ? { text: `Late, was due ${day}`, late: true } : { text: n === 0 ? 'Due today' : n === 1 ? 'Due tomorrow' : `Due ${day}`, late: false };
  }
  /* a task's comments -> { n, fresh: written by others since I last read them, issues: raised and not solved } */
  function alerts(t, me) {
    const since = (t.seen && t.seen[me]) || 0;
    return { n: t.talk.length, fresh: t.talk.filter((c) => c.by !== me && c.t > since).length, issues: t.talk.filter((c) => c.issue && !c.solved).length };
  }
  const total = (p, me) => p.tasks.reduce((s, t) => { const a = alerts(t, me); return { fresh: s.fresh + a.fresh, issues: s.issues + a.issues }; }, { fresh: 0, issues: 0 });
  const involved = (p, me) => p.people.includes(me) || p.createdBy === me;

  /* one change, done on this device the same way the inbox does it (docs/inbox-projects.gs). d = the inbox's answer, op = the request */
  function apply(d, op) {
    const me = d.me, at = op.at || Date.now(), without = (list, id) => list.filter((x) => x.id !== id);
    if (op.action === 'projectDelete') return Object.assign({}, d, { projects: without(d.projects, op.id) });
    const id = op.project ? op.project.id : op.id, was = d.projects.find((p) => p.id === id);
    if (!was && !op.make) return d;
    const p = Object.assign({ name: '', client: '', status: STATUS[0], people: [], tasks: [], notes: [], meetings: {}, created: at, createdBy: me }, was);
    const started = () => { if (p.status === 'Planning' || p.status === 'On hold') p.status = 'In progress'; };
    if (op.action === 'projectSave') Object.assign(p, op.project);
    else if (op.action === 'projectMove') p.status = op.status;
    else if (op.action === 'projectNote') p.notes = op.drop ? without(p.notes, op.drop) : without(p.notes, op.note.id).concat({ id: op.note.id, t: at, by: me, text: op.note.text });
    else if (op.op === 'add') {
      const x = op.task;
      p.tasks = without(p.tasks, x.id).concat(Object.assign({ title: '', notes: '', list: [], who: '', due: '', status: TASK[0], doneAt: 0, talk: [], seen: {}, by: me, created: at }, x, { whoBy: x.who ? me : '', got: !x.who || x.who === me }));
    } else if (op.op === 'remove') p.tasks = without(p.tasks, op.taskId);
    else {
      p.tasks = p.tasks.map((t) => {
        if (t.id !== (op.taskId || op.task.id)) return t;
        if (op.op === 'set') {
          const n = Object.assign({}, t, op.task);
          if (n.who !== t.who) Object.assign(n, { whoBy: me, got: n.who === me || !n.who });
          if (n.status !== t.status) { n.doneAt = n.status === 'Done' ? at : 0; if (n.status !== TASK[0]) started(); }
          return n;
        }
        if (op.op === 'item') {
          const it = op.item, have = t.list.find((o) => o.id === it.id);
          if (it.done && !(have && have.done)) started();
          return Object.assign({}, t, { list: it.drop ? without(t.list, it.id) : have ? t.list.map((o) => (o === have ? Object.assign({}, o, it) : o)) : t.list.concat(Object.assign({ text: '', done: false }, it)) });
        }
        if (op.op === 'say') return Object.assign({}, t, { talk: without(t.talk, op.say.id).concat({ id: op.say.id, t: at, by: me, text: op.say.text, issue: !!op.say.issue, solved: false }), seen: Object.assign({}, t.seen, { [me]: at }) });
        if (op.op === 'solve') return Object.assign({}, t, { talk: t.talk.map((c) => (c.id === op.sayId ? Object.assign({}, c, { solved: !!op.solved }) : c)) });
        if (op.op === 'seen') return Object.assign({}, t, { seen: Object.assign({}, t.seen, { [me]: Math.max(at, ...t.talk.map((c) => c.t)) }) });          // whatever this device's clock says, everything here is read
        return op.op === 'got' ? Object.assign({}, t, { got: true }) : t;
      });
    }
    if (op.op !== 'seen' && op.op !== 'got') Object.assign(p, { updated: at, updatedBy: me });
    return Object.assign({}, d, { projects: was ? d.projects.map((o) => (o === was ? p : o)) : d.projects.concat(p) });
  }

  /* what others did since the last list, on the projects I am part of -> [{ pid, tid?, talk?, text }] */
  function news(before, d, nameOf) {
    const me = d.me, n = nameOf || ((e) => e), out = [];
    d.projects.filter((p) => involved(p, me)).forEach((p) => {
      const was = before.projects.find((o) => o.id === p.id);
      if (p.people.includes(me) && !(was && was.people.includes(me)) && p.updatedBy !== me) out.push({ pid: p.id, text: `${n(p.updatedBy)} added you to a project: ${p.name}` });
      // someone finished the last open task: WFC hears it as one line about the project, not one per task
      const allDone = !d.free && was && p.tasks.length > 0 && !openTasks(p).length && openTasks(was).length > 0 && p.updatedBy !== me;
      p.tasks.forEach((t) => {
        const old = was && was.tasks.find((o) => o.id === t.id), since = (t.seen && t.seen[me]) || 0;
        const said = t.talk.filter((c) => c.by !== me && c.t > since && !(old && old.talk.some((o) => o.id === c.id))).pop();
        if (t.who === me && t.whoBy !== me && !t.got && !(old && old.who === me)) out.push({ pid: p.id, tid: t.id, text: `${n(t.whoBy)} gave you a task: ${t.title}` });
        if (said) out.push({ pid: p.id, tid: t.id, talk: 1, text: `${n(said.by)} ${said.issue ? 'raised an issue' : 'commented'} on ${t.title}` });
        if (old && t.status === 'Done' && old.status !== 'Done' && p.updatedBy !== me && !allDone) out.push({ pid: p.id, tid: t.id, text: `Task finished: ${t.title}` });
      });
      if (allDone) out.push({ pid: p.id, text: `Every task is done: ${p.name}` });
    });
    return out;
  }

  /* one line of the activity log in words (who and when are shown beside it) */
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
      case 'task': return { added: `added a task: ${e.title}${e.who ? ` (for ${n(e.who)})` : ''}`, started: `started a task: ${e.title}`, done: `finished a task: ${e.title}`, reopened: `reopened a task: ${e.title}`,
        removed: `removed a task: ${e.title}`, ticked: `ticked: ${e.title}`, issue: `raised an issue on: ${e.title}`, solved: `solved an issue on: ${e.title}` }[e.what] || 'changed a task';
      default: return 'made a change';
    }
  }

  /* ---------- Suggest tasks: Claude turns the remarks into tasks ----------
     aiBody is the question (sent with PlanB: the person's own key, or the company connection, exactly like receipts); aiTasks reads the answer.
     Both are pure for testing; the screen around them is suggestSheet below. */
  function aiBody(p, model, notes) {          // notes: only these remarks (one, from its Turn into tasks link); left out = the latest twelve
    const open = p.tasks.filter((t) => t.status !== 'Done').map((t) => `- ${t.title}`);
    return { model, max_tokens: 1500, output_config: { effort: 'low' },
      system: 'You help a Malaysian company turn a project\'s remarks (notes written down after talking to the client) into tasks. Answer with ONLY a JSON array, no other text: [{"title": "what needs doing, short, starting with a verb", "notes": "one plain sentence with the details that matter, or \\"\\"", "list": ["up to 5 short checklist steps, only when the remarks name real steps"]}]. At most 6 tasks. Only what the remarks ask for; never invent work. Never repeat a task the project already has. No dates and no names of people.',
      messages: [{ role: 'user', content: `Project: ${p.name}${p.client ? ` (client: ${p.client})` : ''}\n${open.length ? `Tasks it already has:\n${open.join('\n')}\n` : ''}Remarks, oldest first:\n${(notes || p.notes.slice(-12)).map((x) => `- ${x.text}`).join('\n')}` }] };
  }
  /* the reply text -> [{ title, notes, list: [text] }]; drops what has no title or the project already has. max: how many at most (the To-do list allows more) */
  function aiTasks(raw, p, max) {
    const s = String(raw || ''), a = s.indexOf('['), b = s.lastIndexOf(']');
    if (a < 0 || b <= a) return [];
    let arr; try { arr = JSON.parse(s.slice(a, b + 1)); } catch (e) { return []; }
    if (!Array.isArray(arr)) return [];
    const clean = (v, max) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
    const had = p.tasks.map((t) => String(t.title).trim().toLowerCase()), out = [];
    arr.forEach((o) => {
      const title = clean(o && o.title, 200);
      if (!title || had.includes(title.toLowerCase())) return;
      had.push(title.toLowerCase());
      out.push({ title, notes: clean(o.notes, 1000), list: (Array.isArray(o.list) ? o.list : []).map((x) => clean(x, 300)).filter(Boolean).slice(0, 5) });
    });
    return out.slice(0, max || 6);
  }

  const pure = { STATUS, meetings, summary, order, dueText, alerts, apply, news, logText, aiBody, aiTasks };
  if (!root.document) return pure;

  /* ================= in the browser ================= */
  const doc = root.document, view = doc.getElementById('viewProjects');
  const { esc, say, ok, errText, call, kept, keep, face, tag, pick, ticked, notice, swap } = root.Shared;
  let lastView = ''; try { lastView = root.localStorage.getItem('pj-view') || ''; } catch (e) { /* no storage */ }
  const was_ = root.history.state;
  const U = { view: lastView === 'board' ? 'board' : 'list', id: (was_ && was_.pj) || null, want: null, query: '', drag: '', sheet: null, more: new Set() };          // more: long remarks shown whole; id: the open project; kept in the browser history, so Back and refresh do what people expect
  const L = root.Shared.live({ name: 'pm2', action: 'projects', stamp: 'proj', apply, show: () => changed(), refused,
    news(before, d) {
      if (!before) return;
      const n = news(before, d, nameOf);
      if (n.length > 3) notice(`${n.length} updates in your projects`, () => root.Hub.go('pm/projects'));          // back after a while: one line, not a pile
      else n.forEach((x) => notice(x.text, () => (x.tid ? (x.talk ? talk : task)(x.pid, x.tid) : go(x.pid))));
    } });
  /* the list, with the meetings I made or am invited to as Appointments has them now: a new, moved or cancelled one shows here at once */
  function data() {
    const d = L.own().data, mine = d ? root.Appts.forProjects() : [];
    if (!mine.length) return d;
    return Object.assign({}, d, { projects: d.projects.map((p) => {
      const here = mine.filter((a) => a.project === p.id); if (!here.length) return p;
      const m = Object.assign({}, p.meetings); here.forEach((a) => { if (a.cancelled) delete m[a.id]; else m[a.id] = { when: a.when, title: a.title }; });
      return Object.assign({}, p, { meetings: m });
    }) });
  }
  const send = (op) => L.send(op);
  const $ = (s) => view.querySelector(s);
  const newId = (k) => `${k}-${root.crypto.randomUUID()}`;
  const person = (email) => ((data() || {}).people || []).find((x) => x.email === email);
  const nameOf = (email) => { const p = person(email); return (p && p.name) || email; };
  const project = (id) => data() && data().projects.find((p) => p.id === id);
  const taskOf = (pid, tid) => { const p = project(pid); return p && p.tasks.find((t) => t.id === tid); };
  const many = (d) => d.projects.length > 5;          // a short list needs no search
  const pill = (s) => `<span class="status ${TONE[s] || ''}">${esc(s)}</span>`;
  const bubble = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-8l-5 4v-4H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z"/></svg>';
  const calendar = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>';
  const building = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 21V5a1 1 0 0 1 1-1h8a1 1 0 0 1 1 1v16M15 10h3a1 1 0 0 1 1 1v10M3 21h18M8.5 8h3M8.5 12h3M8.5 16h3"/></svg>';
  const dots = '<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden="true"><circle cx="12" cy="5" r="1.9"/><circle cx="12" cy="12" r="1.9"/><circle cx="12" cy="19" r="1.9"/></svg>';
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

  /* anything changed, here or on another device: the open screen, the open pop-up, the count in the menu, Home and the To-do list (my project tasks are on it) */
  function changed() {
    const d = data();
    root.Shared.badge('pm/projects', d ? d.projects.filter((p) => involved(p, d.me)).reduce((s, p) => s + total(p, d.me).fresh, 0) : 0);
    if (!view.hidden) render();
    if (U.sheet) U.sheet();
    if (root.Todos) root.Todos.refresh();
    if (root.Hub) root.Hub.refreshHome();
  }
  function refused(op) {          // the words are not lost
    const box = op.action === 'projectNote' && op.note ? $('#pjNote textarea') : null;
    if (box && !box.value) { box.value = op.note.text; grow(box); }
  }
  /* one project, from anywhere in Flow */
  function go(id) {
    if (view.hidden) { U.want = id; root.Hub.go('pm/projects'); return; }
    root.history.pushState({ pj: id }, ''); U.id = id; render(); root.scrollTo(0, 0);
  }
  function back() { const st = root.history.state; if (st && st.pj) root.history.back(); else { U.id = null; render(); } root.scrollTo(0, 0); }
  root.addEventListener('popstate', (e) => { U.id = (e.state && e.state.pj) || null; if (!view.hidden) render(); });
  root.addEventListener('flow-again', () => { if (!view.hidden && U.id) { U.id = null; root.history.replaceState(null, ''); } });          // Projects was tapped in the menu while in a project: the list

  function render() {
    if (U.drag) return;
    const d = data();
    if (!d) {
      view.innerHTML = `<section class="card"><h2>Projects</h2>${L.S.err ? `<p class="note warn">${esc(L.S.err)}</p><div class="cd-actions"><button class="ghost" type="button" data-a="retry">Try again</button></div>` : '<div class="cd-spin" role="status" aria-label="Loading projects"></div>'}</section>`;
      return;
    }
    const p = U.id && project(U.id);
    if (p) page(p); else { U.id = null; main(d); }
  }

  /* ---------- all projects: List or Board ---------- */
  function main(d) {
    if (!$('#pjBody')) {
      view.innerHTML = `<section class="card"><h2>Projects</h2><div id="pjTop"></div>
        <div class="pj-bar"><div class="pj-views" role="tablist" aria-label="View"><button type="button" role="tab" data-a="view" data-v="list">List</button><button type="button" role="tab" data-a="view" data-v="board">Board</button></div>
          ${d.canEdit ? '<button class="primary" type="button" data-a="new">New project</button>' : ''}</div>
        <input type="search" id="pjSearch" placeholder="Search project or client" aria-label="Search projects" value="${esc(U.query)}"><div id="pjBody"></div></section>`;
      $('#pjSearch').oninput = (e) => { U.query = e.target.value; body(); };
    }
    $('#pjSearch').hidden = !many(d);
    view.querySelectorAll('[data-v]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.v === U.view)));
    const sum = summary(d.projects), when = sum.next && fmtWhen(next(sum.next).when).split(', ').map((x) => esc(x).replace(/ /g, '&nbsp;')).join(', ');          // the date and the time may go on two lines, each stays whole
    swap($('#pjTop'), d.projects.length ? `<div class="hb-metrics"><div class="hb-metric"><span>Ongoing</span><b>${sum.ongoing}</b></div>
      <button type="button" class="hb-metric pj-next"${sum.next ? ` data-a="open" data-id="${esc(sum.next.id)}"` : ' disabled'}><span>Next meeting</span>${sum.next ? `<b>${when}</b><small>${esc(sum.next.name)}</small>` : '<b>None set</b>'}</button></div>` : '');
    body();
  }
  const hot = (p) => { const a = total(p, data().me); return `${a.fresh ? `<span class="pj-hot">${plural(a.fresh, 'new comment')}</span>` : ''}${a.issues ? `<span class="pj-hot">${plural(a.issues, 'open issue')}</span>` : ''}`; };
  const facts = (p) => { const m = next(p), left = openTasks(p); return [m && fmtWhen(m.when), left.length && `${plural(left.length, 'task')} open${left.some((t) => dueText(t.due).late) ? ', some late' : ''}`].filter(Boolean).join(' · '); };
  function body() {
    const d = data(), q = many(d) ? U.query.toLowerCase() : '', list = order(d.projects.filter((p) => `${p.name} ${p.client}`.toLowerCase().includes(q)));
    swap($('#pjBody'), !d.projects.length ? `<div class="empty-state"><b>No projects yet</b><span>${d.canEdit ? 'Add the first one with New project.' : 'When WFC adds you to a project, it shows here.'}</span></div>`
      : U.view === 'board' ? board(list) : `<div class="cd-list">${list.map((p) => `<button type="button" class="cd-row" data-a="open" data-id="${esc(p.id)}" data-k="row-${esc(p.id)}"><span class="cd-who">
        <b>${esc(p.name)}${p.client ? ` <em>(${esc(p.client)})</em>` : ''}</b>${facts(p) ? `<span>${esc(facts(p))}</span>` : ''}<span class="pj-tags">${pill(p.status)}${hot(p)}</span></span></button>`).join('') || '<p class="muted">No project matches.</p>'}</div>`);
  }

  /* Board: one column a status, for everyone on the project. Drag a card on a computer; Move works everywhere */
  const board = (list) => `<div class="pj-board">${STATUS.map((s) => { const cards = list.filter((p) => p.status === s); return `<section class="pj-col" data-status="${s}" aria-label="${s}"><h3>${pill(s)}<b>${cards.length}</b></h3>
    <ul class="pj-cards">${cards.map((p) => `<li class="pj-card" draggable="true" data-id="${esc(p.id)}"><button type="button" class="pj-copen" data-a="open" data-id="${esc(p.id)}" data-k="open-${esc(p.id)}"><b>${esc(p.name)}</b>${p.client ? `<span>${esc(p.client)}</span>` : ''}${facts(p) ? `<small>${esc(facts(p))}</small>` : ''}</button>
      <div class="pj-cfoot">${hot(p)}<button type="button" class="link" data-a="move" data-id="${esc(p.id)}" data-k="move-${esc(p.id)}" aria-label="Move ${esc(p.name)} to another column">Move</button></div></li>`).join('') || '<li class="pj-empty">Nothing here</li>'}</ul></section>`; }).join('')}</div>`;
  function move(p, status) { if (p.status !== status) { send({ action: 'projectMove', id: p.id, status }); ok(`${p.name}: ${status}`); } }
  {
    const col = (e) => e.target.closest('.pj-col'), clear = () => view.querySelectorAll('.pj-over').forEach((c) => c.classList.remove('pj-over'));
    view.addEventListener('dragstart', (e) => { const c = e.target.closest('.pj-card'); if (!c) return; U.drag = c.dataset.id; e.dataTransfer.setData('text/plain', U.drag); e.dataTransfer.effectAllowed = 'move'; c.classList.add('pj-dragging'); });
    view.addEventListener('dragover', (e) => { const c = col(e); if (!U.drag || !c) return; e.preventDefault(); if (!c.classList.contains('pj-over')) { clear(); c.classList.add('pj-over'); } });
    view.addEventListener('drop', (e) => { const c = col(e), p = project(U.drag); if (!U.drag || !c) return; e.preventDefault(); U.drag = ''; if (p) move(p, c.dataset.status); });
    view.addEventListener('dragend', (e) => { U.drag = ''; clear(); if (e.target.classList) e.target.classList.remove('pj-dragging'); if (!view.hidden) render(); });
  }

  /* ---------- one project ---------- */
  function page(p) {
    const d = data();
    if (!$('.pj-page') || $('.pj-page').dataset.p !== p.id) {          // the boxes are made once, so a change from someone else never disturbs what is being typed
      view.innerHTML = `<section class="card pj-page" data-p="${esc(p.id)}">
        <div class="pj-head"><button class="cd-backbtn" type="button" data-a="back" aria-label="Back to all projects" title="All projects"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg></button>
          <div class="pj-title"><h2 id="pjName"></h2><div class="pj-sub" id="pjSub"></div></div>
          ${d.free ? '' : `<div class="pj-more"><button type="button" class="cd-dots" data-a="menu" aria-haspopup="menu" aria-expanded="false" aria-label="More for this project">${dots}</button><div class="cd-menu" role="menu" hidden>
            ${d.canEdit ? '<button type="button" role="menuitem" data-a="edit">Edit details</button>' : ''}
            <button type="button" role="menuitem" data-a="log">Activity log</button>${d.canEdit ? '<button type="button" role="menuitem" class="cd-del" data-a="delete">Delete project</button>' : ''}</div></div>`}</div>
        <div id="pjMeet"></div><div class="pj-chips" id="pjPeople"></div>
        <div class="pj-cols">
          <section aria-labelledby="pjRh"><h3 class="cd-h3" id="pjRh">Remarks</h3>
            <form id="pjNote"><textarea name="text" rows="2" maxlength="5000" placeholder="What the client said, what was decided" aria-label="New remark"></textarea><button class="primary" type="submit">Add remark</button></form><div id="pjNotes"></div></section>
          <section aria-labelledby="pjTh"><h3 class="cd-h3" id="pjTh">Tasks</h3>
            <form id="pjAdd"><input type="text" name="title" maxlength="200" autocomplete="off" enterkeyhint="done" placeholder="What needs doing?" aria-label="New task"><button class="primary" type="submit">Add</button></form><div id="pjTasks"></div></section>
        </div></section>`;
      $('#pjNote').onsubmit = (e) => {
        e.preventDefault(); const box = e.target.elements.text, text = box.value.trim();
        if (!text) return box.focus();
        box.value = ''; grow(box); keep(`note-${p.id}`, null); send({ action: 'projectNote', id: p.id, note: { id: newId('n'), text } });
      };
      const box = $('#pjNote textarea'); box.value = kept(`note-${p.id}`) || ''; grow(box);
      box.oninput = () => { grow(box); keep(`note-${p.id}`, box.value); };
      $('#pjAdd').onsubmit = (e) => {
        e.preventDefault(); const box = e.target.elements.title, title = box.value.trim();
        if (!title) return box.focus();
        box.value = ''; send({ action: 'projectTask', id: p.id, op: 'add', task: { id: newId('t'), title } });
      };
    }
    const m = next(p), people = p.people.map((e) => person(e) || { email: e, name: e }).sort((a, b) => !!a.free - !!b.free);
    $('#pjName').textContent = p.name;
    swap($('#pjSub'), `${p.client ? `<span class="pj-client">${building}${esc(p.client)}</span>` : ''}${pill(p.status)}`);
    swap($('#pjMeet'), m || !d.free ? meetCard(p, m) : '');
    swap($('#pjPeople'), `${people.map((x) => `<span class="pj-chip">${face(x)}${esc(x.name || x.email)}${tag(x)}</span>`).join('')}${d.canEdit ? '<button type="button" class="pj-chip pj-addp" data-a="people" data-k="addp">+ People</button>' : ''}`);
    const notes = p.notes.slice().reverse();
    swap($('#pjNotes'), notes.length ? `<ol class="pj-notes pj-short">${noteList(notes.slice(0, 3))}</ol><button class="ghost pj-all" type="button" data-a="notes" data-k="notes">All remarks (${notes.length})</button>` : '<p class="pj-empty">Nothing written yet.</p>');
    $('#pjNotes').querySelectorAll('.nt-text').forEach((t) => { const b = t.parentNode.querySelector('.nt-more'); b.hidden = !t.classList.contains('open') && t.scrollHeight <= t.clientHeight + 2; });          // Show more only where something is hidden
    const left = openTasks(p).sort((a, b) => (a.due || '9999').localeCompare(b.due || '9999') || a.created - b.created), done = p.tasks.filter((t) => t.status === 'Done').sort((a, b) => b.doneAt - a.doneAt), old = $('.pj-donelist');
    swap($('#pjTh'), `Tasks${left.length ? ` <span class="muted">${left.length} open</span>` : ''}`);
    swap($('#pjTasks'), `${left.length ? `<ul class="pj-tasks">${left.map((t) => row(p, t)).join('')}</ul>` : `<p class="pj-empty">${done.length ? 'Everything is done.' : 'No tasks yet. Add one, then tap it for a date, a description or a checklist.'}</p>`}
      ${done.length ? `<details class="pj-donelist"${old && old.open ? ' open' : ''}><summary>Finished (${done.length})</summary><ul class="pj-tasks">${done.map((t) => row(p, t)).join('')}</ul></details>` : ''}`);
  }
  /* the next meeting on a calendar leaf, with Make appointment beside it (WFC only). Tapping it opens the appointment, for who is part of it */
  function meetCard(p, m) {
    const more = meetings(p).length - 1, at = m && new Date(m.when), mine = m && m.id && root.Appts.has(m.id);
    const leaf = m ? `<span class="ap-leaf" aria-hidden="true"><b>${at.getDate()}</b>${at.toLocaleDateString('en-GB', { month: 'short' })}</span>` : `<span class="ap-leaf" aria-hidden="true">${calendar}</span>`;
    const words = `${leaf}<span><small>Next meeting${more > 0 ? ` · ${more} more after it` : ''}</small><b>${m ? `${esc(root.Appts.dayLabel(m.when))}, ${esc(time(m.when))}` : 'Not set yet'}</b></span>`;
    return `<div class="pj-meet">${mine ? `<button type="button" class="pj-when" data-meet="${esc(m.id)}" data-k="meet">${words}</button>` : `<div class="pj-when">${words}</div>`}${data().free ? '' : '<button class="ghost" type="button" data-a="appt" data-k="appt">Make appointment</button>'}</div>`;
  }
  const time = (ms) => new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  const dayOf = (ms) => { const n = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(ms).setHours(0, 0, 0, 0)) / DAY); return n === 0 ? 'Today' : n === 1 ? 'Yesterday' : fmtDay(ms); };
  function grow(box) { box.style.height = ''; if (box.scrollHeight > box.clientHeight) box.style.height = `${box.scrollHeight + 2}px`; }
  /* remarks, newest first: what one person wrote on one day is one card, with the name and the day said once and only the time beside each remark */
  function noteList(list, all) {
    const cards = [];
    list.forEach((n) => { const c = cards[cards.length - 1]; if (c && c.by === n.by && c.day === dayOf(n.t)) c.notes.push(n); else cards.push({ by: n.by, day: dayOf(n.t), notes: [n] }); });
    const canAi = !data().free;          // turning a remark into tasks is for WFC, like adding the button's tasks
    return cards.map((c) => `<li class="nt"><div class="nt-head">${face(person(c.by), c.by)}<b>${esc(nameOf(c.by))}</b>${tag(person(c.by))}<span>${c.day}</span></div>${c.notes.map((n) => `<div class="nt-item"><p class="nt-text${all || U.more.has(n.id) ? ' open' : ''}">${esc(n.text)}</p>
      <span class="nt-side"><time>${time(n.t)}</time>${all && n.by === data().me ? `<button type="button" class="pj-x" data-drop="${esc(n.id)}" aria-label="Remove this remark">×</button>` : ''}</span><span class="nt-acts">${all ? '' : `<button type="button" class="link nt-more" data-more="${esc(n.id)}" data-k="more-${esc(n.id)}" hidden>${U.more.has(n.id) ? 'Show less' : 'Show more'}</button>`}${canAi ? `<button type="button" class="link nt-task" data-totask="${esc(n.id)}" data-k="ai-${esc(n.id)}">Turn into tasks</button>` : ''}</span></div>`).join('')}</li>`).join('');
  }
  /* the comment button of a task: how many, and red when something is new for me or an issue is open */
  function talkBtn(pid, t) {
    const a = alerts(t, data().me), label = [plural(a.n, 'comment'), a.fresh && `${a.fresh} new`, a.issues && plural(a.issues, 'open issue')].filter(Boolean).join(', ');
    return `<button type="button" class="pj-bub${a.fresh || a.issues ? ' hot' : ''}" data-talk="${esc(t.id)}" data-pid="${esc(pid)}" data-k="talk-${esc(t.id)}" aria-label="${esc(t.title)}: ${label}" title="${label}">${bubble}${a.n ? `<b>${a.fresh || a.n}</b>` : ''}</button>`;
  }
  function row(p, t) {
    const due = dueText(t.due), ticks = t.list.length ? `${t.list.filter((i) => i.done).length}/${t.list.length} ticked` : '', isDone = t.status === 'Done';
    const bits = [t.who ? esc(nameOf(t.who)) + tag(person(t.who)) : '', !isDone && due.text ? `<span class="nb${due.late ? ' pj-late' : ''}">${esc(due.text)}</span>` : '', ticks && `<span class="nb">${ticks}</span>`].filter(Boolean).join(' · ');
    return `<li class="pj-task${isDone ? ' td-done' : ''}"><button type="button" class="td-tick" role="checkbox" aria-checked="${isDone}" aria-label="Done: ${esc(t.title)}" data-k="tick-${esc(t.id)}" data-tick="${esc(t.id)}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 12.5l4 4 8-9"/></svg></button>
      <button type="button" class="td-open" data-task="${esc(t.id)}" data-k="task-${esc(t.id)}"><b>${esc(t.title)}</b>${t.status === 'Doing' || bits ? `<small>${t.status === 'Doing' ? '<span class="status ok">Doing</span> ' : ''}${bits}</small>` : ''}</button>${talkBtn(p.id, t)}</li>`;
  }

  /* ---------- everything that can be tapped on these screens ---------- */
  view.addEventListener('click', (e) => {
    const b = e.target.closest('button'), menu = $('.cd-menu');
    if (menu && !menu.hidden && !(b && b.dataset.a === 'menu')) closeMenu();
    if (!b) return;
    const x = b.dataset, p = project(x.id || U.id);
    if (x.talk) return talk(x.pid, x.talk);
    if (x.task) return task(U.id, x.task);
    if (x.meet) return root.Appts.open(x.meet);
    if (x.totask) return suggestSheet(p, x.totask);
    if (x.more) { if (!U.more.delete(x.more)) U.more.add(x.more); return render(); }
    if (x.tick) { const t = taskOf(U.id, x.tick); return t && setTask(U.id, t.id, { status: t.status === 'Done' ? TASK[0] : 'Done' }); }
    ({
      retry: () => { L.S.err = ''; render(); L.load(); }, view: () => { U.view = x.v; try { root.localStorage.setItem('pj-view', U.view); } catch (err) { /* no storage */ } render(); },
      open: () => go(x.id), back, 'new': newProject, move: () => moveSheet(p), menu: () => { menu.hidden = !menu.hidden; b.setAttribute('aria-expanded', String(!menu.hidden)); },
      edit: () => editSheet(p), people: () => peopleSheet(p), log: () => logSheet(p), notes: () => notesSheet(p.id),
      'delete': () => { if (root.confirm(`Delete ${p.name}? Its tasks and remarks go too, for everyone. This cannot be undone.`)) { back(); send({ action: 'projectDelete', id: p.id }); ok('Project deleted.'); } },
      appt: () => root.Appts.create({ project: p.id, title: p.client ? `${p.client}: ${p.name}` : p.name, invitees: p.people.filter((m) => m !== data().me) }),
    }[x.a] || (() => {}))();
  });
  function closeMenu() { const m = $('.cd-menu'); if (m) { m.hidden = true; $('[data-a=menu]').setAttribute('aria-expanded', 'false'); } }
  doc.addEventListener('click', (e) => { if (!view.contains(e.target)) closeMenu(); });
  doc.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); });

  /* ---------- the pop-ups. On a phone they come up from the bottom. live() is called again whenever something changes ---------- */
  function sheet(title, html, live) {
    const dlg = root.Cards.dialog(title, html), mine = live || null; dlg.classList.add('pmsheet');
    U.sheet = mine; dlg.addEventListener('close', () => { if (U.sheet === mine) U.sheet = null; });
    if (live) live();
    return dlg;
  }
  const actions = (label) => `<div class="cd-actions"><button class="primary">${label}</button></div>`;
  const onSubmit = (dlg, fn) => { dlg.querySelector('form').onsubmit = (e) => { e.preventDefault(); if (fn(e.target) !== false) dlg.close(); }; };
  const nameFields = (p) => `<label class="f">Project name<input type="text" name="name" required maxlength="120" autocomplete="off" value="${esc(p && p.name)}"></label>
      <label class="f">Client<input type="text" name="client" maxlength="120" autocomplete="off" value="${esc(p && p.client)}"></label>`;
  const named = (f) => { const name = f.elements.name.value.trim(); if (!name) say('Enter the project name.'); return name && { name, client: f.elements.client.value.trim() }; };

  function newProject() {
    const d = data();
    onSubmit(sheet('New project', `<form class="sheetbody">${nameFields(null)}<fieldset class="picks"><legend>People on this project</legend>${pick(d.people, [d.me])}</fieldset>${actions('Create project')}</form>`), (f) => {
      const n = named(f), id = newId('p'); if (!n) return false;
      send({ action: 'projectSave', make: 1, project: Object.assign({ id, people: ticked(f) }, n) }); go(id); return true;
    });
  }
  function editSheet(p) {
    onSubmit(sheet('Edit details', `<form class="sheetbody">${nameFields(p)}${actions('Save')}</form>`), (f) => {
      const n = named(f); if (!n) return false;
      send({ action: 'projectSave', project: Object.assign({ id: p.id }, n) }); return true;
    });
  }
  function peopleSheet(p) {
    onSubmit(sheet('People on this project', `<form class="sheetbody"><p class="muted">They see the project, its tasks and its remarks. Freelancers never see the activity log.</p><div class="picks">${pick(data().people, p.people)}</div>${actions('Save')}</form>`),
      (f) => { send({ action: 'projectSave', project: { id: p.id, people: ticked(f) } }); });
  }
  function moveSheet(p) {
    const dlg = sheet(`Move ${p.name}`, '<div class="sheetbody pj-moves" id="pjMoves"></div>', () => {
      const q = project(p.id); if (!q) return dlg.close();
      return swap(doc.getElementById('pjMoves'), STATUS.map((s) => `<button type="button" class="ghost" data-to="${s}" data-k="to-${s}"${s === q.status ? ' disabled' : ''}>${pill(s)}${s === q.status ? '<small>It is here now</small>' : ''}</button>`).join(''));
    });
    dlg.addEventListener('click', (e) => { const b = e.target.closest('[data-to]'); if (b) { dlg.close(); move(project(p.id), b.dataset.to); } });
  }
  async function logSheet(p) {
    const dlg = sheet('Activity log', '<div class="sheetbody"><p class="muted">Only WFC can see this.</p><div id="pjLog"><div class="cd-spin" role="status" aria-label="Loading"></div></div></div>');
    let html;
    try { html = `<ol class="cd-act">${(await call({ action: 'projectLog', id: p.id })).log.reverse().map((e) => `<li><span class="cd-actt">${esc(nameOf(e.by))} · ${esc(fmtWhen(e.t))}</span><span>${esc(logText(e, nameOf))}</span></li>`).join('')}</ol>`; }
    catch (e) { html = `<p class="note warn">${esc(errText(e))}</p>`; }
    dlg.querySelector('#pjLog').innerHTML = html;
  }
  function notesSheet(pid) {
    const dlg = sheet('All remarks', '<div class="sheetbody"><ol class="pj-notes" id="pjAllNotes"></ol></div>', () => {
      const p = project(pid); if (!p) return dlg.close();
      return swap(doc.getElementById('pjAllNotes'), noteList(p.notes.slice().reverse(), true) || '<li class="pj-empty">Nothing written yet.</li>');
    });
    dlg.addEventListener('click', (e) => {
      const b = e.target.closest('[data-drop]'); if (b && root.confirm('Remove this remark for everyone?')) send({ action: 'projectNote', id: pid, drop: b.dataset.drop });
      const t = e.target.closest('[data-totask]'); if (t) { dlg.close(); suggestSheet(project(pid), t.dataset.totask); }
    });
  }

  /* Claude reads the remarks and drafts tasks with checklists; the person ticks what gets added. WFC only (the button is not drawn for freelancers).
     The call goes the same way as reading receipts: the person's own key, or the company connection, whichever the Claims screen has. */
  function suggestSheet(p, noteId) {
    const B = root.PlanB, note = noteId ? p.notes.find((n) => n.id === noteId) : null;
    if (noteId && !note) return say('That remark is gone.');
    if (!p.notes.length) return say('Write a remark first: Claude drafts the tasks from the remarks.');
    if (!B || !B.available()) return say('Claude is not connected on this device. It is set up from the Claims screen (the Claude button), or by the admin.');
    const dlg = sheet('Turn into tasks', `<div class="sheetbody" id="pjAi"><div class="cd-spin" role="status" aria-label="Loading"></div><p class="muted">Claude is reading ${note ? 'this remark' : 'the remarks'}…</p></div>`);
    const box = dlg.querySelector('#pjAi');
    B.send(aiBody(p, B.model(), note && [note]), 'claude').then((j) => {
      if (j.stop_reason === 'refusal') throw new Error('Claude declined to read these remarks.');
      const got = aiTasks((j.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n'), project(p.id) || p);
      if (!got.length) throw new Error('Claude found nothing new to add from the remarks.');
      if (!dlg.open) return;
      box.innerHTML = `<p class="muted">Claude read ${note ? 'this remark' : 'the remarks'} and suggests these. Untick what you do not want; everything can still be changed afterwards.</p>
        <ul class="ai-picks">${got.map((t, i) => `<li><label><input type="checkbox" name="t" value="${i}" checked><span><b>${esc(t.title)}</b>${t.notes ? `<small>${esc(t.notes)}</small>` : ''}${t.list.length ? `<small class="ai-ck">${t.list.map((x) => esc(x)).join('<br>')}</small>` : ''}</span></label></li>`).join('')}</ul>
        <div class="cd-actions"><button class="primary" type="button" data-add="1">Add the ticked tasks</button></div>`;
      box.querySelector('[data-add]').onclick = () => {
        const on = Array.from(box.querySelectorAll('[name=t]:checked'), (c) => got[+c.value]);
        if (!on.length) return say('Tick at least one task.');
        on.forEach((t) => {
          const tid = newId('t');
          send({ action: 'projectTask', id: p.id, op: 'add', task: { id: tid, title: t.title, notes: t.notes } });
          t.list.forEach((text) => send({ action: 'projectTask', id: p.id, op: 'item', taskId: tid, item: { id: newId('c'), text } }));
        });
        dlg.close(); ok(`${plural(on.length, 'task')} added. Claude can be wrong, so give them a look.`);
      };
    }).catch((e) => { if (dlg.open) box.innerHTML = `<p class="note warn">${esc(B.explain(e))}</p>`; });
  }

  /* ---------- one task. Everything in it is saved as it is changed: there is no Save to forget ---------- */
  const setTask = (pid, tid, patch) => send({ action: 'projectTask', id: pid, op: 'set', task: Object.assign({ id: tid }, patch) });
  function task(pid, tid) {
    const t0 = taskOf(pid, tid), d = data();
    if (!t0) return say('That task is gone.');
    const p = project(pid), other = t0.who && t0.who !== d.me, whoIds = Array.from(new Set((d.free ? [d.me] : p.people.concat(d.me)).concat(t0.who || [])));
    const keys = ['title', 'notes', 'due', 'who']; let known = Object.assign({}, t0), timer = 0;
    const dlg = sheet('Task', `<form class="sheetbody" id="tkForm" autocomplete="off"><div class="pj-views tk-seg" role="radiogroup" aria-label="Where it stands">${TASK.map((s) => `<button type="button" role="radio" data-s="${s}">${s}</button>`).join('')}</div>
      <label class="f">Title<input type="text" name="title" maxlength="200" value="${esc(t0.title)}"></label>
      <div class="two"><label class="f">For<select name="who"${d.free && other ? ' disabled' : ''}><option value="">Anyone</option>${whoIds.map((e) => `<option value="${esc(e)}"${e === t0.who ? ' selected' : ''}>${esc(nameOf(e))}${(person(e) || {}).free ? ' (Freelancer)' : ''}</option>`).join('')}</select></label>
        <label class="f">Due date<input type="date" name="due" value="${esc(t0.due)}"></label></div>
      <label class="f">Description<textarea name="notes" rows="3" maxlength="5000" placeholder="What exactly, with sizes or links">${esc(t0.notes)}</textarea></label>
      <div class="f"><span>Checklist <small id="ckN"></small></span><ul class="ck" id="ckList"></ul><div class="ck-add"><input type="text" id="ckNew" maxlength="300" enterkeyhint="done" placeholder="Add an item" aria-label="New checklist item"><button class="ghost" type="submit">Add</button></div></div>
      <div id="tkTalk"></div><div class="tk-foot"><small>${esc(p.name)}. Saved as you go.</small>${!d.free || t0.by === d.me ? '<button type="button" class="link cd-del" id="tkDel">Delete task</button>' : ''}</div></form>`, () => {
      const t = taskOf(pid, tid), f = doc.getElementById('tkForm');
      if (!t) return dlg.close();
      keys.forEach((k) => { if (f.elements[k].value === known[k] && t[k] !== known[k]) f.elements[k].value = t[k]; }); known = Object.assign({}, t);          // what someone else changed, but never over what is being typed
      f.querySelectorAll('[data-s]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.s === t.status)));
      f.querySelector('#ckN').textContent = t.list.length ? `${t.list.filter((i) => i.done).length} of ${t.list.length}` : '';
      swap(f.querySelector('#ckList'), t.list.map((i) => `<li><label><input type="checkbox" data-i="${esc(i.id)}" data-k="ck-${esc(i.id)}"${i.done ? ' checked' : ''}><span>${esc(i.text)}</span></label><button type="button" class="pj-x" data-x="${esc(i.id)}" aria-label="Remove ${esc(i.text)}">×</button></li>`).join(''));
      const a = alerts(t, data().me);
      return swap(f.querySelector('#tkTalk'), `<button type="button" class="ghost tk-talk${a.fresh || a.issues ? ' hot' : ''}" data-k="tktalk">${bubble}${a.n ? `${plural(a.n, 'comment')}${a.fresh ? `, ${a.fresh} new` : ''}${a.issues ? `, ${plural(a.issues, 'open issue')}` : ''}` : 'Comment or raise an issue'}</button>`);
    });
    if (t0.who === d.me && !t0.got) seenTask(pid, tid);
    const f = dlg.querySelector('#tkForm'), item = (it) => send({ action: 'projectTask', id: pid, op: 'item', taskId: tid, item: it });
    const save = () => {
      root.clearTimeout(timer);
      const t = taskOf(pid, tid), patch = {}; if (!t) return;
      keys.forEach((k) => { const raw = f.elements[k].value, v = k === 'title' || k === 'notes' ? raw.trim() : raw; if (v !== t[k]) patch[k] = v; });
      if (patch.title === '') { delete patch.title; f.elements.title.value = t.title; }
      if (Object.keys(patch).length) setTask(pid, tid, patch);
    };
    f.addEventListener('change', (e) => {
      if (e.target.dataset.i) item({ id: e.target.dataset.i, done: e.target.checked });
      else if (e.target.name) { root.clearTimeout(timer); timer = root.setTimeout(save, e.target.name === 'due' ? 900 : 0); }          // a typed date arrives digit by digit
    });
    dlg.addEventListener('close', save);
    f.onsubmit = (e) => { e.preventDefault(); const box = f.querySelector('#ckNew'), text = box.value.trim(); if (text) { box.value = ''; item({ id: newId('c'), text }); } box.focus(); };
    f.addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.s) setTask(pid, tid, { status: b.dataset.s });
      else if (b.dataset.x) item({ id: b.dataset.x, drop: 1 });
      else if (b.classList.contains('tk-talk')) { dlg.close(); talk(pid, tid); }
      else if (b.id === 'tkDel' && root.confirm(`Delete ${taskOf(pid, tid).title}? Its comments go too, for everyone.`)) { send({ action: 'projectTask', id: pid, op: 'remove', taskId: tid }); ok('Task deleted.'); }
    });
  }

  /* ---------- the comments and issues of one task, and nothing else ---------- */
  function talk(pid, tid) {
    const t0 = taskOf(pid, tid);
    if (!t0) return say('That task is gone.');
    let shown = -1;
    const dlg = sheet(t0.title, `<div class="tk-thread" id="tkThread" aria-live="polite"></div><form class="tk-say"><textarea name="text" rows="2" maxlength="2000" placeholder="Write a comment" aria-label="New comment"></textarea>
      <div><label><input type="checkbox" name="issue"> This is an issue</label><button class="primary" type="submit">Send</button></div></form>`, () => {
      const t = taskOf(pid, tid), box = doc.getElementById('tkThread'), me = data().me;
      if (!t) return dlg.close();
      swap(box, t.talk.map((c) => `<div class="tk-msg${c.by === me ? ' mine' : ''}${c.issue ? (c.solved ? ' solved' : ' issue') : ''}">${face(person(c.by), c.by)}<div><span class="pj-by"><b>${c.by === me ? 'You' : esc(nameOf(c.by))}</b> ${esc(fmtWhen(c.t))}</span><p>${esc(c.text)}</p>
        ${c.issue ? `<span class="tk-state"><span class="status ${c.solved ? 'ok' : 'bad'}">${c.solved ? 'Solved' : 'Issue'}</span><button type="button" class="link" data-solve="${esc(c.id)}" data-to="${c.solved ? '' : 1}" data-k="solve-${esc(c.id)}">${c.solved ? 'Open again' : 'Mark as solved'}</button></span>` : ''}</div></div>`).join('') || '<p class="pj-empty">No comments yet.</p>');
      if (shown !== t.talk.length) { shown = t.talk.length; box.scrollTop = box.scrollHeight; }
      if (alerts(t, me).fresh) send({ action: 'projectTask', id: pid, op: 'seen', taskId: tid });          // read: on all my devices
    });
    const th = dlg.querySelector('#tkThread'); dlg.classList.add('tk-dlg'); th.scrollTop = th.scrollHeight;
    dlg.querySelector('form').onsubmit = (e) => {
      e.preventDefault(); const f = e.target, text = f.elements.text.value.trim();
      if (!text) return f.elements.text.focus();
      send({ action: 'projectTask', id: pid, op: 'say', taskId: tid, say: { id: newId('s'), text, issue: f.elements.issue.checked } });
      f.elements.text.value = ''; f.elements.issue.checked = false;
    };
    th.addEventListener('click', (e) => { const b = e.target.closest('[data-solve]'); if (b) send({ action: 'projectTask', id: pid, op: 'solve', taskId: tid, sayId: b.dataset.solve, solved: !!b.dataset.to }); });
  }

  /* for the To-do list (js/todos.js): the tasks given to me, in all my projects, in the shape of its own tasks */
  const seenTask = (pid, tid) => send({ action: 'projectTask', id: pid, op: 'got', taskId: tid });
  function myTasks() {
    const d = data(); if (!d) return [];
    return d.projects.flatMap((p) => p.tasks.filter((t) => t.who === d.me).map((t) => Object.assign({}, t, { pid: p.id, pname: p.name, fresh: !t.got && t.whoBy !== d.me })));
  }
  /* for Home (js/hub.js): { ongoing, today: new comments on my projects, then today's project meetings, meetings: later ones (with when) } or null */
  function homeInfo() {
    const d = data(); if (!d) return null;
    const mine = d.projects.filter((p) => involved(p, d.me)), isToday = (ms) => new Date(ms).toDateString() === new Date().toDateString();
    const meets = d.projects.flatMap((p) => meetings(p).filter((m) => !(m.id && root.Appts.has(m.id))).map((m) => ({ when: m.when, icon: 'proj', text: `Project meeting: ${p.name}`, sub: [p.client], run: () => go(p.id) })));          // the ones I am invited to are already there, as appointments
    const said = mine.flatMap((p) => p.tasks.filter((t) => alerts(t, d.me).fresh).map((t) => ({ icon: 'talk', text: t.title, sub: [plural(alerts(t, d.me).fresh, 'new comment'), p.name], run: () => talk(p.id, t.id), tone: 'warn' })));
    return { ongoing: summary(d.projects).ongoing, meetings: meets,
      today: said.slice(0, 3).concat(meets.filter((m) => isToday(m.when)).map((m) => Object.assign({}, m, { sub: [fmtWhen(m.when).split(', ')[1]].concat(m.sub.filter(Boolean)) }))) };
  }

  function show() {
    L.own(); if (U.want) { U.id = U.want; U.want = null; root.history.replaceState({ pj: U.id }, ''); }
    render(); L.load();
  }
  return Object.assign({ show, refresh: () => { if (!view.hidden) render(); }, homeInfo, warm: L.warm, myTasks, setTask, seenTask, task, talk, talkBtn, name: (id) => (project(id) || {}).name || '' }, pure);
});
