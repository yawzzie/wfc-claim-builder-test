/* Flow: Appointments (Project management). WFC makes an appointment with a time, a place and remarks, and invites colleagues and freelancers if needed; they answer
   Going or Can't go. One made from a project (Make appointment there) shows in that project as its next meeting.
   Kept in the inbox (docs/inbox-appointments.gs) and the same on every device; changes show at once (Shared.live). What is new since this device last looked shows
   as a notice at the top of the page, a count on Appointments in the menu, and the invitation on Home. Pure parts work in Node for testing.
   ponytail: no phone notification while Flow is closed (that needs the service worker, sw.js, to tell an invitation from a claim reminder). */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api; else root.Appts = api;
})(typeof self !== 'undefined' ? self : globalThis, function (root) {
  'use strict';

  const HOUR = 36e5, DAY = 864e5;
  const fmtTime = (ms) => new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  const fmtWhen = (ms) => `${new Date(ms).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}, ${fmtTime(ms)}`;
  const midnight = (ms) => new Date(ms).setHours(0, 0, 0, 0);
  const dayLabel = (ms, now) => { const d = Math.round((midnight(ms) - midnight(now == null ? Date.now() : now)) / DAY); return d === 0 ? 'Today' : d === 1 ? 'Tomorrow' : new Date(ms).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }); };
  const mine = (a, me) => (a.invitees || []).find((x) => x.email === me);

  /* -> { invites: waiting for my answer, coming: the rest still to come (soonest first), past: gone by or cancelled, newest first }. One counts as still to come for an hour after it starts */
  function groups(list, me, now) {
    const t = now == null ? Date.now() : now, ahead = list.filter((a) => !a.cancelled && a.when >= t - HOUR).sort((a, b) => a.when - b.when);
    const invites = ahead.filter((a) => (mine(a, me) || {}).reply === 'pending');
    return { invites, coming: ahead.filter((a) => !invites.includes(a)), past: list.filter((a) => !ahead.includes(a)).sort((a, b) => b.when - a.when) };
  }
  /* one change, done on this device the same way the inbox does it. d = the inbox's answer, op = the request */
  function apply(d, op) {
    const me = d.me, at = op.at || Date.now(), swapIn = (a, n) => Object.assign({}, d, { appts: d.appts.map((o) => (o === a ? n : o)) });
    if (op.action === 'apptSave') {
      const x = op.appt, was = d.appts.find((a) => a.id === x.id), moved = !was || was.when !== x.when || was.place !== x.place;          // a new time or place asks everyone again
      const n = Object.assign({ by: me, created: at, project: x.project || '' }, was, { id: x.id, title: x.title, when: x.when, place: x.place, remarks: x.remarks, updated: at, cancelled: 0,
        invitees: x.invitees.map((e) => { const r = was && mine(was, e); return r && !moved ? r : { email: e, reply: 'pending', at: 0 }; }) });
      return was ? swapIn(was, n) : Object.assign({}, d, { appts: d.appts.concat(n) });
    }
    const a = d.appts.find((o) => o.id === op.id);
    if (!a) return d;
    return swapIn(a, op.action === 'apptCancel' ? Object.assign({}, a, { cancelled: at }) : Object.assign({}, a, { invitees: a.invitees.map((x) => (x.email === me ? Object.assign({}, x, { reply: op.reply, at }) : x)) }));
  }
  const counts = (a) => (a.invitees || []).reduce((n, x) => { n[x.reply] = (n[x.reply] || 0) + 1; return n; }, { yes: 0, no: 0, pending: 0 });

  /* what happened since the list this device had before (prev) -> [{ id, text }]: invitations to me, a new time or place, a cancellation; answers to the ones I made */
  function news(prev, list, me, nameOf, now) {
    const n = nameOf || ((e) => e), t = now == null ? Date.now() : now, out = [];
    list.forEach((a) => {
      const was = prev.find((o) => o.id === a.id);
      if (a.by === me) {
        if (!was || a.cancelled) return;
        (a.invitees || []).forEach((x) => { if (x.reply !== 'pending' && x.reply !== (mine(was, x.email) || {}).reply) out.push({ id: a.id, text: `${n(x.email)} ${x.reply === 'yes' ? 'is going to' : "can't make"} ${a.title}` }); });
        return;
      }
      if (a.when < t - HOUR) return;
      if (!was) { if (!a.cancelled && (mine(a, me) || {}).reply === 'pending') out.push({ id: a.id, text: `${n(a.by)} invited you: ${a.title}, ${fmtWhen(a.when)}` }); return; }
      if (a.cancelled && !was.cancelled) out.push({ id: a.id, text: `${n(a.by)} cancelled ${a.title}` });
      else if (!a.cancelled && (was.when !== a.when || (was.place || '') !== (a.place || ''))) out.push({ id: a.id, text: `${n(a.by)} moved ${a.title} to ${fmtWhen(a.when)}${a.place ? ', ' + a.place : ''}` });
    });
    return out;
  }

  const pure = { groups, counts, apply, news, dayLabel };
  if (!root.document) return pure;

  /* ================= in the browser ================= */
  const doc = root.document, view = doc.getElementById('viewAppts');
  const { esc, say, ok, face, tag, pick, ticked, notice, swap } = root.Shared;
  const L = root.Shared.live({ name: 'appts', action: 'appts', stamp: 'inv', apply, show: () => changed(),
    news(before, d) { news(before ? before.appts : [], d.appts, d.me, nameOf).forEach((n) => notice(n.text, () => { root.Hub.go('pm/appointments'); openId(n.id); })); } });
  const data = () => L.own().data, send = (op) => L.send(op);
  const $ = (s) => view.querySelector(s);
  const person = (email) => ((data() || {}).people || []).find((x) => x.email === email);
  const nameOf = (email) => { const p = person(email); return (p && p.name) || email; };
  const appt = (id) => data() && data().appts.find((a) => a.id === id);
  function changed() {
    root.Shared.badge('pm/appointments', data() ? groups(data().appts, data().me).invites.length : 0);
    if (!view.hidden) render();
    if (root.Projects) root.Projects.refresh();          // a project shows its next meeting
    if (root.Hub) root.Hub.refreshHome();          // Home lists the invitations and the appointments
  }

  /* for Home (js/hub.js): { today: invitations waiting, then today's appointments; coming: the later ones I go to or made (with when); count } or null */
  function homeInfo() {
    if (!data()) return null;
    const me = data().me, g = groups(data().appts, me), run = (a) => () => openId(a.id);
    const going = g.coming.filter((a) => a.by === me || (mine(a, me) || {}).reply === 'yes'), today = going.filter((a) => dayLabel(a.when) === 'Today');
    return {
      today: g.invites.map((a) => ({ icon: 'appt', text: `Invitation: ${a.title}`, sub: [`from ${nameOf(a.by)}`, `${dayLabel(a.when)} ${fmtTime(a.when)}`], run: run(a), tone: 'warn' }))
        .concat(today.map((a) => ({ icon: 'appt', text: a.title, sub: [fmtTime(a.when), a.place].filter(Boolean), run: run(a) }))),
      coming: going.filter((a) => !today.includes(a)).map((a) => ({ when: a.when, icon: 'appt', text: a.title, sub: [a.place, whoLine(a)], run: run(a) })),
      count: going.length,
    };
  }
  /* from Home or a project: open one appointment, or the New appointment form (from = what a project fills in), once the list is here */
  const ready = () => (data() ? Promise.resolve(true) : L.load());
  const openId = (id) => ready().then(() => details(appt(id)));
  const create = (from) => ready().then(() => { if (data()) edit(null, from); else say('Could not reach the inbox. Try again in a moment.'); });

  /* ---------- the screen ---------- */
  const pill = (a) => {
    if (a.cancelled) return '<span class="status bad">Cancelled</span>';
    if (a.by === data().me) { if (!a.invitees.length) return ''; const c = counts(a); return `<span class="status${c.pending ? '' : ' ok'}">${[c.yes && `${c.yes} going`, c.no && `${c.no} can't`, c.pending && `${c.pending} waiting`].filter(Boolean).join(' · ')}</span>`; }
    const r = (mine(a, data().me) || {}).reply;
    return r === 'yes' ? '<span class="status ok">Going</span>' : r === 'no' ? '<span class="status">Can\'t go</span>' : '<span class="status warn">Waiting for you</span>';
  };
  const whoLine = (a) => (a.by === data().me ? (a.invitees.length ? `with ${a.invitees.map((x) => nameOf(x.email)).join(', ')}` : '') : `from ${nameOf(a.by)}`);
  const when = (a) => `<span class="cd-when">${esc(dayLabel(a.when))}<b>${esc(fmtTime(a.when))}</b></span>`;
  const row = (a) => `<button type="button" class="cd-row${a.cancelled ? ' ap-off' : ''}" data-id="${esc(a.id)}">${when(a)}<span class="cd-who"><b>${esc(a.title)}</b><span>${esc([a.place, whoLine(a)].filter(Boolean).join(' · '))}</span>${pill(a)}</span></button>`;
  const inviteRow = (a) => `<div class="cd-row ap-inv"><button type="button" class="ap-open" data-id="${esc(a.id)}">${when(a)}<span class="cd-who"><b>${esc(a.title)}</b><span>${esc([a.place, whoLine(a)].filter(Boolean).join(' · '))}</span></span></button>
    <span class="ap-acts"><button type="button" class="primary cd-small" data-reply="yes" data-for="${esc(a.id)}">Going</button><button type="button" class="ghost cd-small" data-reply="no" data-for="${esc(a.id)}">Can't go</button></span></div>`;

  function render() {
    if (!data()) {
      view.innerHTML = `<section class="card"><h2>Appointments</h2>${L.S.err ? `<p class="note warn">${esc(L.S.err)}</p><div class="cd-actions"><button class="ghost" type="button" id="apRetry">Try again</button></div>` : '<div class="cd-spin" role="status" aria-label="Loading appointments"></div>'}</section>`;
      if ($('#apRetry')) $('#apRetry').onclick = () => { L.S.err = ''; render(); L.load(); };
      return;
    }
    const g = groups(data().appts, data().me);
    if (!$('#apBody')) view.innerHTML = '<section class="card"><h2>Appointments</h2><div id="apBody"></div></section>';
    const old = $('.ap-past');
    swap($('#apBody'), `${data().free ? '' : '<div class="cd-actions ap-top"><button class="primary" type="button" data-new data-k="new">New appointment</button></div>'}
      ${g.invites.length ? `<h3 class="cd-h3">Invitations <span class="hn-badge">${g.invites.length}</span></h3><div class="cd-list">${g.invites.map(inviteRow).join('')}</div>` : ''}
      <h3 class="cd-h3">Coming up</h3>${g.coming.length ? `<div class="cd-list">${g.coming.map(row).join('')}</div>` : `<div class="empty-state"><b>Nothing coming up</b><span>${data().free ? 'When WFC invites you to a meeting, it shows here.' : 'Make an appointment, and invite people if you like.'}</span></div>`}
      ${g.past.length ? `<details class="ap-past"${old && old.open ? ' open' : ''}><summary>Past and cancelled (${g.past.length})</summary><div class="cd-list">${g.past.map(row).join('')}</div></details>` : ''}`);
  }
  view.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if ('new' in b.dataset) edit(null); else if (b.dataset.reply) reply(b.dataset.for, b.dataset.reply); else if (b.dataset.id) details(appt(b.dataset.id));
  });
  const reply = (id, r) => { send({ action: 'apptReply', id, reply: r }); ok(r === 'yes' ? 'You are going. The organiser can see it.' : 'Answer sent: you can\'t go.'); };

  /* one appointment in a pop-up: the details, everyone's answers, and what this person can do */
  function details(a) {
    if (!a) return;
    const me = data().me, own = a.by === me, my = mine(a, me), live = !a.cancelled && a.when >= Date.now() - HOUR;
    const line = (icon, label, html) => `<div class="ap-line"><svg viewBox="0 0 24 24" role="img" aria-label="${label}">${icon}</svg><div>${html}</div></div>`;          // what was not filled in is left out
    const one = (e, right) => `<li>${face(person(e), e)}<span>${e === me ? 'You' : esc(nameOf(e))}${tag(person(e))}</span>${right}</li>`;
    const answer = (x) => (x.reply === 'yes' ? '<span class="status ok">Going</span>' : x.reply === 'no' ? '<span class="status">Can\'t go</span>' : '<span class="status warn">Waiting</span>');
    const cal = { id: a.id, name: a.title, company: '', when: a.when, place: a.place, notes: a.remarks }, d = new Date(a.when);
    const from = a.project && root.Projects.name(a.project);
    const dlg = root.Cards.dialog(a.title, `
      ${a.cancelled ? '<p class="note warn">This appointment was cancelled.</p>' : ''}
      ${live && my ? `<div class="ap-ask"><button type="button" class="${my.reply === 'yes' ? 'primary' : 'ghost'}" data-r="yes" aria-pressed="${my.reply === 'yes'}">Going</button><button type="button" class="${my.reply === 'no' ? 'primary' : 'ghost'}" data-r="no" aria-pressed="${my.reply === 'no'}">Can't go</button></div>` : ''}
      <div class="ap-lines">
        ${a.place ? line('<path d="M12 21s7-6.2 7-11.5a7 7 0 0 0-14 0C5 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>', 'Where', esc(a.place)) : ''}
        ${from ? line('<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M8 9v6M12 9v3M16 9v8"/>', 'Project', esc(from)) : ''}
        ${a.remarks ? line('<path d="M5 6h14M5 11h14M5 16h9"/>', 'Remarks', `<span class="cd-notes">${esc(a.remarks)}</span>`) : ''}
        ${a.invitees.length ? line('<circle cx="9" cy="8" r="3"/><path d="M3.5 19c.6-3 2.8-4.5 5.5-4.5s4.9 1.5 5.5 4.5"/><circle cx="17" cy="9" r="2.3"/><path d="M16 14.6c2.6-.2 4.2 1.1 4.8 3.4"/>', 'People', `<ul class="ap-people">${one(a.by, '<small>Organiser</small>')}${a.invitees.map((x) => one(x.email, answer(x))).join('')}</ul>`) : ''}
        ${live ? line('<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4M12 13v5M9.5 15.5h5"/>', 'Calendar', `<span class="ap-cal">Add to calendar <a class="link" target="_blank" rel="noopener" href="${esc(root.Cards.gcalUrl(cal))}">Google</a><button class="link" type="button" id="apIcs">Phone</button></span>`) : ''}
      </div>
      ${live && own ? '<div class="ap-foot"><button class="ghost" type="button" id="apEdit">Edit</button><button class="link cd-del" type="button" id="apCancel">Cancel appointment</button></div>' : ''}`);
    dlg.classList.add('ap-dlg', 'pmsheet');
    const head = dlg.querySelector('.cd-dlgh b');          // the date on a small calendar leaf, then the title with the day and time under it
    head.insertAdjacentHTML('beforebegin', `<span class="ap-leaf" aria-hidden="true"><b>${d.getDate()}</b>${d.toLocaleDateString('en-GB', { month: 'short' })}</span>`);
    head.insertAdjacentHTML('beforeend', `<small>${esc(dayLabel(a.when))}, ${esc(fmtTime(a.when))}</small>`);
    dlg.querySelectorAll('[data-r]').forEach((b) => { b.onclick = () => { dlg.close(); reply(a.id, b.dataset.r); }; });
    const ics = dlg.querySelector('#apIcs');
    if (ics) ics.onclick = () => { const x = doc.createElement('a'); x.href = URL.createObjectURL(new Blob([root.Cards.buildIcs(cal)], { type: 'text/calendar' })); x.download = 'appointment.ics'; x.click(); setTimeout(() => URL.revokeObjectURL(x.href), 10000); };
    if (!own || !live) return;
    dlg.querySelector('#apEdit').onclick = () => { dlg.close(); edit(a); };
    dlg.querySelector('#apCancel').onclick = () => {
      const told = a.invitees.length ? ' Everyone invited is told.' : '';
      if (root.confirm(`Cancel ${a.title}?${told}`)) { dlg.close(); send({ action: 'apptCancel', id: a.id }); ok(`Appointment cancelled.${told}`); }
    };
  }

  /* make an appointment, or change one I made (a new time or place asks everyone again). from = { project, title, invitees } when it comes from a project */
  function edit(a, from) {
    const iso = (ms) => new Date(ms - new Date(ms).getTimezoneOffset() * 6e4).toISOString(), v = a || from || {};
    const on = a ? a.invitees.map((x) => x.email) : v.invitees || [], people = data().people.filter((x) => x.email !== data().me), project = v.project && root.Projects.name(v.project);
    const dlg = root.Cards.dialog(a ? 'Change appointment' : 'New appointment', `<form class="cd-form cd-dlgbody" id="apForm">
      ${project ? `<p class="muted cd-wide ap-hint">For the project <b>${esc(project)}</b>. It shows there as the next meeting.</p>` : ''}
      <label class="f">Date<input type="date" name="date" required min="${iso(Date.now()).slice(0, 10)}" value="${a ? iso(a.when).slice(0, 10) : ''}"></label>
      <label class="f">Time<input type="time" name="time" required value="${a ? iso(a.when).slice(11, 16) : ''}"></label>
      <label class="f cd-wide">Title<input type="text" name="title" required maxlength="120" autocomplete="off" placeholder="e.g. Site visit at Fujimoto" value="${esc(v.title)}"></label>
      <label class="f cd-wide">Venue<input type="text" name="place" maxlength="120" autocomplete="off" placeholder="Their office, our office, Google Meet…" value="${esc(v.place)}"></label>
      <label class="f cd-wide">Remarks<textarea name="remarks" rows="3" maxlength="2000" placeholder="What it is about, what to bring">${esc(v.remarks)}</textarea></label>
      <fieldset class="cd-wide picks"><legend>Invite <small>(optional, they get a notice in Flow)</small></legend>${pick(people, on)}</fieldset>
      ${a && a.invitees.length ? '<p class="muted cd-wide ap-hint">A new date, time or venue asks everyone to answer again.</p>' : ''}
      <div class="cd-actions cd-wide"><button class="primary" id="apSave"></button><button class="ghost" type="button" id="apX">Cancel</button></div></form>`);
    dlg.classList.add('pmsheet');
    const f = dlg.querySelector('#apForm'), x = f.elements;
    dlg.querySelector('#apX').onclick = () => dlg.close();
    const label = () => { dlg.querySelector('#apSave').textContent = a ? 'Save changes' : ticked(f).length ? 'Save and invite' : 'Save appointment'; };
    f.addEventListener('change', label); label();
    f.onsubmit = (e) => {
      e.preventDefault();
      const invitees = ticked(f), when = new Date(`${x.date.value}T${x.time.value}`).getTime(), title = x.title.value.trim();
      if (!title) return say('Give the appointment a title.');
      if (!a && !(when > Date.now())) return say('Pick a time in the future.');
      dlg.close();
      send({ action: 'apptSave', appt: { id: a ? a.id : `ap-${root.crypto.randomUUID()}`, title, when, place: x.place.value.trim(), remarks: x.remarks.value.trim(), invitees, project: v.project || '' } });
      ok(`Appointment saved.${!a && invitees.length ? ` ${invitees.length} ${invitees.length === 1 ? 'person' : 'people'} invited.` : ''}`);
    };
  }

  function show() { L.own(); render(); L.load(); }
  return Object.assign({ show, homeInfo, warm: L.warm, create, has: (id) => !!appt(id), forProjects: () => (data() ? data().appts.filter((a) => a.project) : []) }, pure);
});
