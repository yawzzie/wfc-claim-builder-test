/* Flow: To-do list (Project management). Like a small Trello board: To do, Doing, Done. Type a task and press Enter; tick it when it is done; invite a
   colleague and the same task shows on their list, with a notice. The tasks a project gives this person are on it too, with the project's name; they live in
   the project (js/projects.js), so ticking one here ticks it there. Kept in the inbox (docs/inbox-todos.gs) and the same on every device (Shared.live).
   Pure parts work in Node for testing. */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api; else root.Todos = api;
})(typeof self !== 'undefined' ? self : globalThis, function (root) {
  'use strict';

  const STATUS = ['To do', 'Doing', 'Done'];
  const isOn = (t, e) => t.by === e || t.who.some((p) => p.email === e);

  /* list -> { status: tasks }: soonest due first (no date last), then newest; Done: last finished first */
  function columns(list) {
    const out = {};
    STATUS.forEach((s) => {
      out[s] = list.filter((t) => t.status === s).sort((a, b) => (s === 'Done' ? b.doneAt - a.doneAt : (a.due || '9999').localeCompare(b.due || '9999') || b.created - a.created));
    });
    return out;
  }
  /* one change, done on this device the same way the inbox does it. op = the request body (docs/inbox-todos.gs) */
  function apply(list, op, me, now) {
    const t0 = now == null ? op.at || Date.now() : now;
    if (op.action === 'todoDelete') return list.filter((t) => t.id !== op.id);
    if (op.action === 'todoSeen') return list.map((t) => (op.ids.includes(t.id) ? Object.assign({}, t, { who: t.who.map((p) => (p.email === me ? Object.assign({}, p, { seen: t0 }) : p)) }) : t));
    const x = op.todo, was = list.find((t) => t.id === x.id), drop = op.drop || [];
    if (!was && !op.make) return list;
    const t = Object.assign({ title: '', notes: '', due: '', status: STATUS[0], by: me, who: [], created: t0, doneAt: 0 }, was, x, { updated: t0, updatedBy: me });
    if (x.status && x.status !== (was ? was.status : STATUS[0])) t.doneAt = x.status === 'Done' ? t0 : 0;
    t.who = t.who.filter((p) => !drop.includes(p.email));
    (op.add || []).forEach((e) => { if (!isOn(t, e)) t.who = t.who.concat({ email: e, by: me, at: t0 }); });
    return (was ? list.map((o) => (o.id === t.id ? t : o)) : list.concat(t)).filter((o) => isOn(o, me));
  }
  /* open tasks someone else put me on that I have not looked at yet, on any device */
  const unseen = (list, me) => list.filter((t) => t.status !== 'Done' && t.who.some((p) => p.email === me && p.by !== me && !p.seen));
  /* what others did since the last list: put me on a task, finished one I am on -> [{ id, text }] */
  function news(prev, list, me, nameOf) {
    const n = nameOf || ((e) => e), out = [];
    list.forEach((t) => {
      const was = prev.find((o) => o.id === t.id), mine = t.who.find((p) => p.email === me);
      if (!was) { if (mine && mine.by !== me && !mine.seen && t.status !== 'Done') out.push({ id: t.id, text: `${n(mine.by)} added you to a task: ${t.title}` }); }
      else if (t.status === 'Done' && was.status !== 'Done' && t.updatedBy !== me) out.push({ id: t.id, text: `${n(t.updatedBy)} finished a task: ${t.title}` });
    });
    return out;
  }

  /* Split a text into tasks: the question to Claude. The pasted (or dictated) text and the open tasks already on the list go in;
     the answer is read by Projects' aiTasks, which also drops what the list already has. Pure for testing. */
  function aiBody(text, titles, model) {
    return { model, max_tokens: 1500, output_config: { effort: 'low' },
      system: 'You turn a pasted or spoken note into a to-do list for one person at a Malaysian company. Answer with ONLY a JSON array, no other text: [{"title": "one thing to do, short and plain, starting with a verb", "notes": "one short sentence with the detail that matters (a name, a number, a place), or \\"\\""}]. At most 10 tasks, in the order they should be done. Simple everyday words. Only what the text asks for; never invent work. Never repeat a task that is already on the list.',
      messages: [{ role: 'user', content: `${titles.length ? `Already on the list:\n${titles.map((t) => `- ${t}`).join('\n')}\n` : ''}The note:\n${String(text).slice(0, 20000)}` }] };
  }

  const pure = { STATUS, columns, apply, unseen, news, aiBody };
  if (!root.document) return pure;

  /* ================= in the browser ================= */
  const doc = root.document, view = doc.getElementById('viewTodo');
  const { esc, say, ok, face, tag, pick, ticked, notice, swap } = root.Shared, Pj = root.Projects;
  const KEEP = 90 * 864e5;
  const U = { fresh: new Set(), drag: false };          // fresh: marked "New" for this visit
  const L = root.Shared.live({ name: 'todos', action: 'todos', stamp: 'todo', apply: (d, op) => Object.assign({}, d, { todos: apply(d.todos, op, d.me) }), show: () => changed(),
    news(before, d) { if (before) news(before.todos, d.todos, d.me, nameOf).slice(-3).forEach((n) => notice(n.text, () => { root.Hub.go('pm/todo'); if (todo(n.id)) edit(todo(n.id)); })); },
    refused(op) { const box = $('#tdNew'); if (op.make && box && !box.value) box.value = op.todo.title; } });
  const data = () => L.own().data, send = (op) => L.send(op);
  const $ = (s) => view.querySelector(s);
  const person = (email) => ((data() || {}).people || []).find((x) => x.email === email);
  const nameOf = (email) => { const p = person(email); return (p && p.name) || email; };
  const todo = (id) => data() && data().todos.find((t) => t.id === id);
  const all = () => { const old = Date.now() - KEEP; return data().todos.concat(Pj.myTasks().filter((t) => t.status !== 'Done' || t.doneAt > old)); };          // my own, and the ones from my projects (pid)
  const due = (t) => Pj.dueText(t.due);          // '2026-12-20' -> { text: 'Due tomorrow', late }
  const waiting = () => (data() ? unseen(data().todos, data().me).concat(Pj.myTasks().filter((t) => t.fresh && t.status !== 'Done')) : []);

  function changed() { refresh(); if (root.Hub) root.Hub.refreshHome(); }
  function refresh() { if (!view.hidden) { look(); paint(); } root.Shared.badge('pm/todo', waiting().length); }          // also called when the projects changed
  /* this person sees the list now: what is new is marked "New" until they come back, and is no longer new on any device */
  function look() {
    const n = waiting(); if (!n.length) return;
    n.forEach((t) => U.fresh.add(t.id));
    const mine = n.filter((t) => !t.pid).map((t) => t.id);
    if (mine.length) send({ action: 'todoSeen', ids: mine });
    n.filter((t) => t.pid).forEach((t) => Pj.seenTask(t.pid, t.id));
  }

  /* ---------- the board ---------- */
  const move = (t, status) => (t.pid ? Pj.setTask(t.pid, t.id, { status }) : send({ action: 'todoSave', todo: { id: t.id, status } }));
  const openOne = (t, invite) => (t.pid ? Pj.task(t.pid, t.id) : edit(t, invite));
  function card(t) {
    const me = data().me, d = due(t), done = t.status === 'Done', others = t.pid ? [] : [t.by].concat(t.who.map((p) => p.email)).filter((e) => e !== me), id = esc(t.id);
    const bits = [t.pid ? esc(t.pname) : '', t.due && !done ? `<span class="nb${d.late ? ' pj-late' : ''}">${esc(d.text)}</span>` : '', !t.pid && t.by !== me ? `from ${esc(nameOf(t.by))}` : '', !t.pid && t.notes ? 'has notes' : '', t.list && t.list.length ? `<span class="nb">${t.list.filter((i) => i.done).length}/${t.list.length} ticked</span>` : ''].filter(Boolean).join(' · ');
    const foot = `${others.length ? `<span class="td-who" role="img" aria-label="With ${esc(others.map(nameOf).join(', '))}">${others.slice(0, 4).map((e) => face(person(e), e)).join('')}${others.length > 4 ? `<i class="face">+${others.length - 4}</i>` : ''}</span>` : ''}
        ${done || t.pid ? '' : `<button type="button" class="link" data-k="inv-${id}" data-a="invite" aria-label="Invite someone to ${esc(t.title)}">+ Invite</button>`}
        ${t.status === STATUS[0] ? `<button type="button" class="link" data-k="start-${id}" data-a="start" aria-label="Start ${esc(t.title)}">Start</button>` : ''}`;
    return `<li class="td-card${done ? ' td-done' : ''}" draggable="true" data-id="${id}">
      <button type="button" class="td-tick" role="checkbox" aria-checked="${done}" aria-label="Done: ${esc(t.title)}" data-k="tick-${id}" data-a="tick"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 12.5l4 4 8-9"/></svg></button>
      <button type="button" class="td-open" data-k="open-${id}" data-a="open"><b>${esc(t.title)}</b>${U.fresh.has(t.id) ? '<span class="status ok">New</span>' : ''}${bits ? `<small>${bits}</small>` : ''}</button>${t.pid ? Pj.talkBtn(t.pid, t) : ''}
      <div class="td-foot">${foot}</div></li>`;
  }
  const SHOWN_DONE = 10;
  function paint() {
    if (view.hidden || U.drag) return;
    if (!data()) {
      view.innerHTML = `<section class="card"><h2>To-do list</h2>${L.S.err ? `<p class="note warn">${esc(L.S.err)}</p><div class="cd-actions"><button class="ghost" type="button" id="tdRetry">Try again</button></div>` : '<div class="cd-spin" role="status" aria-label="Loading your to-do list"></div>'}</section>`;
      if ($('#tdRetry')) $('#tdRetry').onclick = () => { L.S.err = ''; paint(); L.load(); };
      return;
    }
    if (!$('#tdBoard')) {          // the add box is made once, so a refresh of the board never disturbs someone typing
      view.innerHTML = `<section class="card"><h2>To-do list</h2>
        <form class="td-add" id="tdAdd"><input type="text" id="tdNew" maxlength="200" autocomplete="off" enterkeyhint="done" placeholder="What needs doing?" aria-label="New task"><button class="primary" type="submit">Add</button></form>
        ${(person(data().me) || {}).free ? '' : '<button type="button" class="link pj-ai" id="tdAiBtn">Let Claude turn a text into tasks</button>'}
        <div class="td-board" id="tdBoard"></div></section>`;
      $('#tdAdd').onsubmit = (e) => {
        e.preventDefault(); const title = $('#tdNew').value.trim();
        if (!title) return $('#tdNew').focus();
        $('#tdNew').value = ''; send({ action: 'todoSave', make: 1, todo: { id: `td-${root.crypto.randomUUID()}`, title } });
      };
      if ($('#tdAiBtn')) $('#tdAiBtn').onclick = aiSheet;
      wire($('#tdBoard'));
    }
    const more = $('.td-more') && $('.td-more').open, cols = columns(all()), ul = (list) => `<ul class="pj-cards">${list.map(card).join('')}</ul>`;
    swap($('#tdBoard'), STATUS.map((s) => {
      const list = cols[s], top = s === 'Done' ? list.slice(0, SHOWN_DONE) : list, rest = list.slice(top.length);
      return `<section class="pj-col" data-status="${s}" aria-label="${s}"><h3>${s}<b>${list.length}</b></h3>${list.length ? ul(top) : `<p class="pj-empty">${s === 'To do' ? 'Nothing to do. Add a task above.' : s === 'Doing' ? 'Nothing started yet.' : 'Nothing finished yet.'}</p>`}
        ${rest.length ? `<details class="td-more"${more ? ' open' : ''}><summary>${rest.length} older</summary>${ul(rest)}</details>` : ''}${s === 'Done' && list.length ? '<p class="pj-empty">Off this list 90 days after they are finished.</p>' : ''}</section>`;
    }).join(''));
  }
  function wire(board) {
    const item = (id) => all().find((t) => t.id === id);
    board.addEventListener('click', (e) => {
      const b = e.target.closest('button'), t = b && item(b.closest('[data-id]').dataset.id);
      if (!t) return;
      if (b.dataset.talk) Pj.talk(t.pid, t.id);
      else if (b.dataset.a === 'tick') move(t, t.status === 'Done' ? STATUS[0] : 'Done');
      else if (b.dataset.a === 'start') move(t, 'Doing');
      else openOne(t, b.dataset.a === 'invite');
    });
    /* on a computer a card can also be dragged to another column */
    let id = '';
    const col = (e) => e.target.closest('.pj-col'), clear = () => board.querySelectorAll('.pj-over').forEach((c) => c.classList.remove('pj-over'));
    board.addEventListener('dragstart', (e) => { const c = e.target.closest('.td-card'); if (!c) return; id = c.dataset.id; U.drag = true; e.dataTransfer.setData('text/plain', id); e.dataTransfer.effectAllowed = 'move'; c.classList.add('pj-dragging'); });
    board.addEventListener('dragover', (e) => { const c = col(e); if (!U.drag || !c) return; e.preventDefault(); if (!c.classList.contains('pj-over')) { clear(); c.classList.add('pj-over'); } });
    board.addEventListener('drop', (e) => { const c = col(e), t = item(id); if (!U.drag || !c) return; e.preventDefault(); U.drag = false; if (t && t.status !== c.dataset.status) move(t, c.dataset.status); });
    board.addEventListener('dragend', (e) => { U.drag = false; clear(); if (e.target.classList) e.target.classList.remove('pj-dragging'); paint(); });
  }

  /* Paste (or say, with the keyboard's microphone) a text; Claude splits it into to-do items; the person ticks what gets added.
     The call goes the same way as reading receipts: the person's own key, or the company connection. */
  function aiSheet() {
    const B = root.PlanB;
    if (!B || !B.available()) return say('Claude is not connected on this device. It is set up from the Claims screen (the Claude button), or by the admin.');
    const dlg = root.Cards.dialog('Turn a text into tasks', `<div class="cd-dlgbody" id="tdAi">
      <p class="muted">Paste what the client sent, or notes from a meeting — or tap the box and use the keyboard's microphone to say it. Claude turns it into a simple to-do list.</p>
      <textarea id="tdAiText" rows="6" maxlength="20000" placeholder="Paste or say it here" aria-label="The text to turn into tasks"></textarea>
      <div class="cd-actions"><button class="primary" type="button" data-go="1">Make the list</button></div></div>`);
    dlg.classList.add('pmsheet');
    const box = dlg.querySelector('#tdAi');
    box.querySelector('[data-go]').onclick = () => {
      const text = box.querySelector('#tdAiText').value.trim();
      if (!text) return say('Paste or say something first.');
      box.innerHTML = '<div class="cd-spin" role="status" aria-label="Loading"></div><p class="muted">Claude is reading it…</p>';
      const titles = all().filter((t) => t.status !== 'Done').map((t) => t.title);
      B.send(aiBody(text, titles, B.model()), 'claude').then((j) => {
        if (j.stop_reason === 'refusal') throw new Error('Claude declined to read this text.');
        const got = Pj.aiTasks((j.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n'), { tasks: titles.map((t) => ({ title: t })) }, 10);
        if (!got.length) throw new Error('Claude found no tasks in that text.');
        if (!dlg.open) return;
        box.innerHTML = `<p class="muted">Untick what you do not want, then add.</p>
          <ul class="ai-picks">${got.map((t, i) => `<li><label><input type="checkbox" name="t" value="${i}" checked><span><b>${esc(t.title)}</b>${t.notes ? `<small>${esc(t.notes)}</small>` : ''}</span></label></li>`).join('')}</ul>
          <div class="cd-actions"><button class="primary" type="button" data-add="1">Add to my list</button></div>`;
        box.querySelector('[data-add]').onclick = () => {
          const on = Array.from(box.querySelectorAll('[name=t]:checked'), (c) => got[+c.value]);
          if (!on.length) return say('Tick at least one task.');
          on.forEach((t) => send({ action: 'todoSave', make: 1, todo: { id: `td-${root.crypto.randomUUID()}`, title: t.title, notes: t.notes } }));
          dlg.close(); ok(`${on.length} task${on.length === 1 ? '' : 's'} added. Claude can be wrong, so give them a look.`);
        };
      }).catch((e) => { if (dlg.open) box.innerHTML = `<p class="note warn">${esc(B.explain(e))}</p>`; });
    };
  }

  /* one of my own tasks in a pop-up: what, who, when, notes. invite = opened from "+ Invite" */
  function edit(t, invite) {
    const me = data().me, mine = t.by === me, on = t.who.map((p) => p.email);
    const people = data().people.filter((x) => x.email !== t.by && x.email !== me);
    const dlg = root.Cards.dialog(invite ? 'Invite to this task' : 'Task', `<form class="cd-form cd-dlgbody" id="tdForm">
      <label class="f cd-wide">Task<input type="text" name="title" required maxlength="200" autocomplete="off" value="${esc(t.title)}"></label>
      <fieldset class="cd-wide picks"><legend>Invite <small>(it shows on their to-do list)</small></legend>
        ${mine ? '' : `<p class="td-maker">${face(person(t.by), t.by)}<span>${esc(nameOf(t.by))}${tag(person(t.by))}</span> <small class="muted">made this task</small></p>`}${pick(people, on, (e) => !mine && on.includes(e))}</fieldset>
      <label class="f">Due date<input type="date" name="due" value="${esc(t.due)}"></label>
      <label class="f">List<select name="status">${STATUS.map((s) => `<option${s === t.status ? ' selected' : ''}>${s}</option>`).join('')}</select></label>
      <label class="f cd-wide">Notes<textarea name="notes" rows="3" maxlength="2000" placeholder="Anything that helps">${esc(t.notes)}</textarea></label>
      <div class="cd-actions cd-wide"><button class="primary">Save</button><button class="ghost" type="button" id="tdX">Cancel</button><button class="link cd-del" type="button" id="tdDel">${mine ? 'Delete task' : 'Take me off this task'}</button></div></form>`);
    dlg.classList.add('pmsheet');
    const f = dlg.querySelector('#tdForm'), go = (op, done) => { dlg.close(); send(op); if (done) ok(done); };
    const first = invite && f.querySelector('[name=who]:not([disabled])');
    if (first) first.focus();
    dlg.querySelector('#tdX').onclick = () => dlg.close();
    dlg.querySelector('#tdDel').onclick = () => {
      if (!mine) return go({ action: 'todoSave', todo: { id: t.id }, drop: [me] }, 'You are off this task.');
      if (root.confirm(`Delete ${t.title}?${on.length ? ' It goes from everyone\'s list.' : ''} This cannot be undone.`)) go({ action: 'todoDelete', id: t.id }, 'Task deleted.');
    };
    f.onsubmit = (e) => {
      e.preventDefault();
      const patch = { id: t.id }, x = f.elements, now = { title: x.title.value.trim(), due: x.due.value, status: x.status.value, notes: x.notes.value.trim() }, sel = ticked(f);
      if (!now.title) return say('Write what needs doing.');
      Object.keys(now).forEach((k) => { if (now[k] !== t[k]) patch[k] = now[k]; });          // only what changed
      const add = sel.filter((v) => !on.includes(v)), drop = mine ? on.filter((v) => !sel.includes(v)) : [];
      if (Object.keys(patch).length === 1 && !add.length && !drop.length) return dlg.close();
      go({ action: 'todoSave', todo: patch, add, drop }, add.length ? `Saved. It is on ${add.map(nameOf).join(' and ')}'s to-do list now.` : '');
    };
  }

  /* for Home (js/hub.js): { open, today: tasks others just gave me, then mine late or due today } or null */
  function homeInfo() {
    if (!data()) return null;
    const open = all().filter((t) => t.status !== 'Done'), fresh = waiting(), isNew = (t) => fresh.some((n) => n.id === t.id);
    const urgent = open.filter((t) => t.due && !isNew(t) && (due(t).late || due(t).text === 'Due today')).sort((a, b) => a.due.localeCompare(b.due)).slice(0, 3);
    const row = (t, text, sub, warn) => ({ icon: 'todo', text, sub: sub.filter(Boolean), run: () => openOne(t.pid ? t : todo(t.id) || t), tone: warn ? 'warn' : '' });
    return {
      open: open.length,
      today: fresh.map((t) => row(t, `New task: ${t.title}`, [t.pid ? t.pname : `from ${nameOf(t.who.find((p) => p.email === data().me).by)}`, t.due && due(t).text], true)).concat(urgent.map((t) => row(t, t.title, [due(t).text, t.pname], due(t).late))),
    };
  }

  function show() { L.own(); U.fresh = new Set(); refresh(); L.load(); Pj.warm(); }
  return Object.assign({ show, homeInfo, warm: L.warm, refresh }, pure);
});
