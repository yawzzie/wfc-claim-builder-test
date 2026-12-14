/* Flow: Appointments (Project management). Make an appointment with a time, a place and remarks and invite colleagues; they answer Going or Can't go.
   Kept in the inbox (docs/inbox-appointments.gs), never on the device. While Flow is open, the quick "anything changed?" check (js/sync.js) passes on the
   inbox's stamp for this person; a new stamp means fetch the appointments again. What is new since this device last looked shows as a notice at the
   top of the page, a count on Appointments in the menu, and the invitation on Home. Pure parts work in Node for testing.
   ponytail: no phone notification while Flow is closed (that needs the service worker, sw.js, to tell an invitation from a claim reminder). */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api; else root.Appts = api;
})(typeof self !== 'undefined' ? self : globalThis, function (root) {
  'use strict';

  const HOUR = 36e5, DAY = 864e5;
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const fmtTime = (ms) => new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  const fmtWhen = (ms) => `${new Date(ms).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}, ${fmtTime(ms)}`;
  const midnight = (ms) => new Date(ms).setHours(0, 0, 0, 0);
  const dayLabel = (ms, now) => { const d = Math.round((midnight(ms) - midnight(now == null ? Date.now() : now)) / DAY); return d === 0 ? 'Today' : d === 1 ? 'Tomorrow' : new Date(ms).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }); };
  const mine = (a, me) => (a.invitees || []).find((x) => x.email === me);

  /* -> { invites: waiting for my answer, coming: the rest still to come (soonest first), past: newest first }. One counts as still to come for an hour after it starts */
  function groups(list, me, now) {
    const t = now == null ? Date.now() : now, ahead = list.filter((a) => a.when >= t - HOUR).sort((a, b) => a.when - b.when);
    const invites = ahead.filter((a) => !a.cancelled && (mine(a, me) || {}).reply === 'pending');
    return { invites, coming: ahead.filter((a) => !invites.includes(a)), past: list.filter((a) => a.when < t - HOUR).sort((a, b) => b.when - a.when) };
  }
  const counts = (a) => (a.invitees || []).reduce((n, x) => { n[x.reply] = (n[x.reply] || 0) + 1; return n; }, { yes: 0, no: 0, pending: 0 });

  /* what this device remembers about each appointment, to tell what is new next time */
  const snapshot = (list) => Object.fromEntries(list.map((a) => [a.id, { w: a.when, p: a.place || '', c: a.cancelled ? 1 : 0, r: Object.fromEntries((a.invitees || []).map((x) => [x.email, x.reply])) }]));
  /* what happened since the snapshot `prev` -> [{ id, text }]: invitations to me, a new time or place, a cancellation; answers to the ones I made */
  function news(prev, list, me, nameOf, now) {
    const n = nameOf || ((e) => e), t = now == null ? Date.now() : now, out = [];
    list.forEach((a) => {
      const was = prev[a.id];
      if (a.by === me) {
        if (!was || a.cancelled) return;
        (a.invitees || []).forEach((x) => { if (x.reply !== 'pending' && x.reply !== (was.r || {})[x.email]) out.push({ id: a.id, text: `${n(x.email)} ${x.reply === 'yes' ? 'is going to' : "can't make"} ${a.title}` }); });
        return;
      }
      if (a.when < t - HOUR) return;
      if (!was) { if (!a.cancelled && (mine(a, me) || {}).reply === 'pending') out.push({ id: a.id, text: `${n(a.by)} invited you: ${a.title}, ${fmtWhen(a.when)}` }); return; }
      if (a.cancelled && !was.c) out.push({ id: a.id, text: `${n(a.by)} cancelled ${a.title}` });
      else if (!a.cancelled && (was.w !== a.when || was.p !== (a.place || ''))) out.push({ id: a.id, text: `${n(a.by)} moved ${a.title} to ${fmtWhen(a.when)}${a.place ? ', ' + a.place : ''}` });
    });
    return out;
  }

  const pure = { groups, counts, snapshot, news, dayLabel };
  if (!root.document) return pure;

  /* ================= in the browser ================= */
  const doc = root.document, view = doc.getElementById('viewAppts');
  const S = { data: null, err: '', owner: null, stamp: undefined, loading: null };
  const user = () => root.Auth.get() || {};
  const $ = (s) => view.querySelector(s);
  const say = (m) => (root.Tip ? root.Tip.toast(m, 'warn') : root.alert(m));
  const ok = (m) => { if (root.Tip) root.Tip.toast(m, 'ok'); };
  const errText = (e) => { const t = String((e && e.message) || e); return t.charAt(0).toUpperCase() + t.slice(1); };
  const nameOf = (email) => { const p = ((S.data && S.data.people) || []).find((x) => x.email === email); return (p && p.name) || email; };
  const appt = (id) => S.data && S.data.appts.find((a) => a.id === id);
  const seenKey = () => 'appt-seen:' + user().email;
  const shown = () => !view.hidden && !!view.firstChild;
  async function call(body) {
    const u = user(), api = root.FlowDashApi ? root.FlowDashApi() : '';
    if (!u.token || !api) throw new Error('Sign in with your Flow account to see appointments.');
    return root.Accounts.sync(api, u.token, body);          // a signed-in call to the inbox, the same plumbing as the sync
  }
  /* new data from the inbox: tell what is new, keep the snapshot, update the count, Home and this screen */
  function take(data) {
    S.data = data;
    let prev = null; try { prev = JSON.parse(root.localStorage.getItem(seenKey())); } catch (e) { /* none yet */ }
    news(prev || {}, data.appts, data.me, nameOf).forEach(notice);
    try { root.localStorage.setItem(seenKey(), JSON.stringify(snapshot(data.appts))); } catch (e) { /* no storage */ }
    badge();
    if (shown()) render();
    if (root.location.hash === '#/home' && root.Hub) root.Hub.go('home');          // Home lists today's appointments and the invitations
  }
  async function load() {
    if (S.owner !== user().email) { S.owner = user().email; S.data = null; S.stamp = undefined; }
    if (!S.loading) S.loading = call({ action: 'appts' }).then((d) => { take(d); return true; }, (e) => { S.err = errText(e); if (shown()) render(); return false; }).finally(() => { S.loading = null; });
    return S.loading;
  }
  async function act(body, done, buttons) {
    (buttons || []).forEach((b) => { b.disabled = true; });
    try { take(await call(body)); if (done) ok(done); return true; }
    catch (e) { say(errText(e)); (buttons || []).forEach((b) => { b.disabled = false; }); return false; }
  }

  /* ---------- the notice at the top of the page, and the counts in the menu ---------- */
  const bell = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 21a2 2 0 0 0 4 0"/></svg>';
  function notice(n) {
    let box = doc.getElementById('apNotices');
    if (!box) { box = doc.createElement('div'); box.id = 'apNotices'; box.className = 'ap-notices'; box.setAttribute('aria-live', 'polite'); doc.body.append(box); }
    const el = doc.createElement('div'); el.className = 'ap-note'; el.setAttribute('role', 'status');
    el.innerHTML = `<span class="ap-nico">${bell}</span><span class="ap-ntext">${esc(n.text)}</span><button type="button" class="primary ap-nopen">Open</button><button type="button" class="ap-nx" aria-label="Close">×</button>`;
    const gone = () => el.remove();
    el.querySelector('.ap-nopen').onclick = () => { gone(); if (root.Hub) root.Hub.go('pm/appointments'); setTimeout(() => { if (appt(n.id)) details(appt(n.id)); }, 50); };
    el.querySelector('.ap-nx').onclick = gone;
    box.append(el); setTimeout(gone, 20000);
  }
  function badge() {
    const n = S.data ? groups(S.data.appts, S.data.me).invites.length : 0;
    doc.querySelectorAll('#hubNav [data-key="pm/appointments"], #hubNav .hn-tab[data-key="apps"]').forEach((b) => {
      let s = b.querySelector('.hn-badge');
      if (!n) { if (s) s.remove(); return; }
      if (!s) { s = doc.createElement('span'); s.className = 'hn-badge'; b.append(s); }
      s.textContent = n; s.setAttribute('aria-label', `${n} invitation${n === 1 ? '' : 's'} waiting`);
    });
  }
  /* for Home (js/hub.js): invitations waiting, then today's appointments -> rows in its "Today" list */
  function homeItems() {
    if (!S.data) return [];
    const g = groups(S.data.appts, S.data.me), today = g.coming.filter((a) => !a.cancelled && dayLabel(a.when) === 'Today' && (a.by === S.data.me || (mine(a, S.data.me) || {}).reply === 'yes'));
    return g.invites.map((a) => ({ icon: 'appt', text: `Invitation: ${a.title}`, sub: [`from ${nameOf(a.by)}`, `${dayLabel(a.when)} ${fmtTime(a.when)}`], go: 'pm/appointments', tone: 'warn' }))
      .concat(today.map((a) => ({ icon: 'appt', text: a.title, sub: [fmtTime(a.when), a.place].filter(Boolean), go: 'pm/appointments' })));
  }

  /* ---------- the screen ---------- */
  const pill = (a) => {
    if (a.cancelled) return '<span class="status bad">Cancelled</span>';
    if (a.by === S.data.me) { const c = counts(a); return `<span class="status${c.pending ? '' : ' ok'}">${[c.yes && `${c.yes} going`, c.no && `${c.no} can't`, c.pending && `${c.pending} waiting`].filter(Boolean).join(' · ')}</span>`; }
    const r = (mine(a, S.data.me) || {}).reply;
    return r === 'yes' ? '<span class="status ok">Going</span>' : r === 'no' ? '<span class="status">Can\'t go</span>' : '<span class="status warn">Waiting for you</span>';
  };
  const whoLine = (a) => (a.by === S.data.me ? `with ${a.invitees.map((x) => nameOf(x.email)).join(', ')}` : `from ${nameOf(a.by)}`);
  const when = (a) => `<span class="cd-when">${esc(dayLabel(a.when))}<b>${esc(fmtTime(a.when))}</b></span>`;
  const row = (a) => `<button type="button" class="cd-row${a.cancelled ? ' ap-off' : ''}" data-id="${esc(a.id)}">${when(a)}<span class="cd-who"><b>${esc(a.title)}</b><span>${esc([a.place, whoLine(a)].filter(Boolean).join(' · '))}</span>${pill(a)}</span></button>`;
  const inviteRow = (a) => `<div class="cd-row ap-inv"><button type="button" class="ap-open" data-id="${esc(a.id)}">${when(a)}<span class="cd-who"><b>${esc(a.title)}</b><span>${esc([a.place, whoLine(a)].filter(Boolean).join(' · '))}</span></span></button>
    <span class="ap-acts"><button type="button" class="primary cd-small" data-reply="yes" data-for="${esc(a.id)}">Going</button><button type="button" class="ghost cd-small" data-reply="no" data-for="${esc(a.id)}">Can't go</button></span></div>`;

  function render() {
    if (!S.data) {
      view.innerHTML = `<section class="card"><h2>Appointments</h2>${S.err ? `<p class="note warn">${esc(S.err)}</p><div class="cd-actions"><button class="ghost" type="button" id="apRetry">Try again</button></div>` : '<div class="cd-spin" role="status" aria-label="Loading appointments"></div>'}</section>`;
      if ($('#apRetry')) $('#apRetry').onclick = () => { S.err = ''; render(); load(); };
      return;
    }
    const g = groups(S.data.appts, S.data.me);
    view.innerHTML = `<section class="card"><h2>Appointments</h2>
      <div class="cd-actions ap-top"><button class="primary" type="button" id="apNew">New appointment</button></div>
      ${g.invites.length ? `<h3 class="cd-h3">Invitations <span class="hn-badge">${g.invites.length}</span></h3><div class="cd-list">${g.invites.map(inviteRow).join('')}</div>` : ''}
      <h3 class="cd-h3">Coming up</h3>${g.coming.length ? `<div class="cd-list">${g.coming.map(row).join('')}</div>` : '<div class="empty-state"><b>Nothing coming up</b><span>Make an appointment and invite your colleagues.</span></div>'}
      ${g.past.length ? `<details class="ap-past"><summary>Past (${g.past.length})</summary><div class="cd-list">${g.past.map(row).join('')}</div></details>` : ''}</section>`;
    $('#apNew').onclick = () => edit(null);
    view.querySelectorAll('[data-id]').forEach((b) => { b.onclick = () => details(appt(b.dataset.id)); });
    view.querySelectorAll('[data-reply]').forEach((b) => { b.onclick = () => reply(b.dataset.for, b.dataset.reply, [b]); });
  }
  const reply = (id, r, buttons) => act({ action: 'apptReply', id, reply: r }, r === 'yes' ? 'You are going. The organiser can see it.' : 'Answer sent: you can\'t go.', buttons);

  /* one appointment in a pop-up: the details, everyone's answers, and what this person can do */
  function details(a) {
    if (!a) return;
    const me = S.data.me, own = a.by === me, my = mine(a, me), live = !a.cancelled && a.when >= Date.now() - HOUR;
    const rowv = (k, v, wide) => `<div class="cd-info${wide ? ' cd-wide' : ''}"><span class="cd-k">${k}</span><span class="cd-v">${v || '<span class="cd-none">Not added</span>'}</span></div>`;
    const answer = (x) => (x.reply === 'yes' ? '<span class="status ok">Going</span>' : x.reply === 'no' ? '<span class="status">Can\'t go</span>' : '<span class="status warn">Waiting</span>');
    const cal = root.Cards && { id: a.id, name: a.title, company: '', when: a.when, place: a.place, notes: a.remarks };
    const dlg = root.Cards.dialog(a.title, `<div class="cd-dlgbody">
      ${a.cancelled ? '<p class="note warn">This appointment was cancelled.</p>' : ''}
      <div class="cd-form cd-view">${rowv('When', esc(fmtWhen(a.when)))}${rowv('Where', esc(a.place))}${rowv('Remarks', a.remarks ? `<span class="cd-notes">${esc(a.remarks)}</span>` : '', true)}
        ${rowv('People', `<ul class="ap-people"><li><span>${esc(nameOf(a.by))} <small>(organiser)</small></span></li>${a.invitees.map((x) => `<li><span>${esc(nameOf(x.email))}</span>${answer(x)}</li>`).join('')}</ul>`, true)}</div>
      ${live && my ? `<div class="cd-actions"><button type="button" class="${my.reply === 'yes' ? 'primary' : 'ghost'}" data-r="yes">Going</button><button type="button" class="${my.reply === 'no' ? 'primary' : 'ghost'}" data-r="no">Can't go</button></div>` : ''}
      ${live ? `<div class="cd-actions"><a class="cd-btn ghost" target="_blank" rel="noopener" href="${esc(root.Cards.gcalUrl(cal))}">Google Calendar</a><button class="ghost" type="button" id="apIcs">Phone calendar</button></div>` : ''}
      ${live && own ? '<div class="cd-actions"><button class="ghost" type="button" id="apEdit">Edit</button><button class="link cd-del" type="button" id="apCancel">Cancel appointment</button></div>' : ''}</div>`);
    dlg.querySelectorAll('[data-r]').forEach((b) => { b.onclick = () => reply(a.id, b.dataset.r, [b]).then((done) => { if (done) dlg.close(); }); });
    const ics = dlg.querySelector('#apIcs');
    if (ics) ics.onclick = () => { const x = doc.createElement('a'); x.href = URL.createObjectURL(new Blob([root.Cards.buildIcs(cal)], { type: 'text/calendar' })); x.download = 'appointment.ics'; x.click(); setTimeout(() => URL.revokeObjectURL(x.href), 10000); };
    if (!own || !live) return;
    dlg.querySelector('#apEdit').onclick = () => { dlg.close(); edit(a); };
    dlg.querySelector('#apCancel').onclick = () => {
      if (root.confirm(`Cancel ${a.title}? Everyone invited is told.`)) act({ action: 'apptCancel', id: a.id }, 'Appointment cancelled. Everyone invited is told.').then((done) => { if (done) dlg.close(); });
    };
  }

  /* make an appointment, or change one I made (a new time or place asks everyone again) */
  function edit(a) {
    const iso = (ms) => new Date(ms - new Date(ms).getTimezoneOffset() * 6e4).toISOString();
    const on = new Set(a ? a.invitees.map((x) => x.email) : []);
    const people = S.data.people.filter((x) => x.email !== S.data.me).sort((x, y) => (x.name || x.email).localeCompare(y.name || y.email));
    const dlg = root.Cards.dialog(a ? 'Change appointment' : 'New appointment', `<form class="cd-form cd-dlgbody" id="apForm">
      <label class="f cd-wide">Title<input type="text" name="title" required autocomplete="off" placeholder="e.g. Site visit at Fujimoto" value="${esc(a && a.title)}"></label>
      <label class="f">Date<input type="date" name="date" required min="${iso(Date.now()).slice(0, 10)}" value="${a ? iso(a.when).slice(0, 10) : ''}"></label>
      <label class="f">Time<input type="time" name="time" required value="${a ? iso(a.when).slice(11, 16) : ''}"></label>
      <label class="f cd-wide">Venue<input type="text" name="place" autocomplete="off" placeholder="Their office, our office, Google Meet…" value="${esc(a && a.place)}"></label>
      <label class="f cd-wide">Remarks<textarea name="remarks" rows="3" placeholder="What it is about, what to bring">${esc(a && a.remarks)}</textarea></label>
      <fieldset class="cd-wide pj-people"><legend>Invite <small>(they get a notice in Flow)</small></legend>
        ${people.map((x) => `<label><input type="checkbox" name="who" value="${esc(x.email)}"${on.has(x.email) ? ' checked' : ''}> ${esc(x.name || x.email)}</label>`).join('') || '<span class="muted">There is nobody else with a Flow account yet.</span>'}</fieldset>
      ${a ? '<p class="muted cd-wide ap-hint">A new date, time or venue asks everyone to answer again.</p>' : ''}
      <div class="cd-actions cd-wide"><button class="primary">${a ? 'Save and tell everyone' : 'Send invitation'}</button><button class="ghost" type="button" id="apX">Cancel</button></div></form>`);
    const f = dlg.querySelector('#apForm');
    dlg.querySelector('#apX').onclick = () => dlg.close();
    f.onsubmit = async (e) => {
      e.preventDefault();
      const invitees = Array.from(f.querySelectorAll('[name=who]:checked'), (c) => c.value), at = new Date(`${f.date.value}T${f.time.value}`).getTime();
      if (!invitees.length) return say('Tick at least one person to invite.');
      if (!a && !(at > Date.now())) return say('Pick a time in the future.');
      const done = await act({ action: 'apptSave', appt: { id: a ? a.id : `ap-${root.crypto.randomUUID()}`, title: f.title.value.trim(), when: at, place: f.place.value.trim(), remarks: f.remarks.value.trim(), invitees } },
        `Invitation sent to ${invitees.length} ${invitees.length === 1 ? 'person' : 'people'}.`, Array.from(f.querySelectorAll('button')));
      if (done) dlg.close();
    };
  }

  function show() {
    if (S.owner !== user().email) { S.data = null; S.err = ''; }
    render(); load();
  }
  /* the quick check said this person's appointments changed (or it is the first check since Flow opened): fetch them */
  root.addEventListener('flow-ping', (e) => {
    const stamp = String((e.detail && e.detail.inv) || '');
    if (S.owner === user().email && stamp === S.stamp) return;
    load().then((got) => { if (got) S.stamp = stamp; });          // a failed fetch is tried again at the next check
  });

  return Object.assign({ show, homeItems }, pure);
});
