/* Flow: what Projects, Appointments and the To-do list share: the signed-in call to the inbox, a list that shows changes at once and sends them behind the
   screen (live), short messages, the notice at the top of the page, the red counts in the menu, and choosing people (WFC and freelancers apart). */
(function (root) {
  'use strict';
  const doc = root.document;
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const user = () => root.Auth.get() || {};
  const say = (m) => (root.Tip ? root.Tip.toast(m, 'warn') : root.alert(m));
  const ok = (m) => { if (root.Tip) root.Tip.toast(m, 'ok'); };
  const errText = (e) => { const t = String((e && e.message) || e); return t.charAt(0).toUpperCase() + t.slice(1); };
  const initials = (name) => String(name || '').split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
  async function call(body) {
    const u = user(), api = root.FlowDashApi ? root.FlowDashApi() : '';
    if (!u.token || !api) throw new Error('Sign in with your Flow account first.');
    return root.Accounts.sync(api, u.token, body);
  }

  /* small per-person memory on this device: name = 'appts', 'projects', 'todos' ... */
  const key = (name) => `flow-${name}:${user().email}`;
  function kept(name) { try { return JSON.parse(root.localStorage.getItem(key(name))); } catch (e) { return null; } }
  function keep(name, data) { try { if (data == null || data === '') root.localStorage.removeItem(key(name)); else root.localStorage.setItem(key(name), JSON.stringify(data)); } catch (e) { /* no storage: the next visit waits for the inbox */ } }

  /* One list that lives in the inbox and is the same on every device.
     What this device last had shows at once, before the inbox answers. A change also shows at once, is kept on this device until the inbox has it (closing Flow or
     losing the connection does not lose it) and is sent in order, one at a time. Ids are made on the device, so a change sent twice does nothing the second time.
     o = { name, action (asks for the list), stamp (its name in the quick check, js/sync.js), apply(data, op) -> new data, show() (something changed),
           news(before, now) (what the inbox sent that this device did not have), refused(op) } */
  const RETRY_MS = 10000;
  function live(o) {
    const S = { owner: null, base: null, data: null, queue: [], sending: false, loading: null, asked: 0, got: 0, stamp: undefined, err: '', timer: 0, waiting: false };
    const rebuild = () => { S.data = S.base && S.queue.reduce((d, op) => o.apply(d, op), S.base); };
    const keepQueue = () => keep(o.name + '-queue', S.queue);
    /* whose list this is: another person starts from what this device last had for them */
    function own() {
      const me = user().email || '';
      if (S.owner === me) return S;
      Object.assign(S, { owner: me, base: me ? kept(o.name) : null, queue: (me && kept(o.name + '-queue')) || [], stamp: undefined, err: '', got: 0 });
      rebuild(); if (S.base) root.setTimeout(o.show, 0);          // the counts in the menu, from what was kept
      if (S.queue.length) drain();
      return S;
    }
    /* an answer from the inbox; one asked for before an answer already here is old news */
    function take(d, asked) {
      if (asked < S.got) return;
      const before = S.base;
      S.got = asked; S.base = d; S.err = ''; keep(o.name, d); rebuild();
      if (o.news) o.news(before, d);
      o.show();
    }
    function load() {
      own();
      if (S.sending) return Promise.resolve(false);          // the answer to what is being sent carries the whole list
      const asked = ++S.asked, who = S.owner;
      if (!S.loading) {
        S.loading = call({ action: o.action }).then((d) => { if (who === S.owner) { take(d, asked); if (S.queue.length) drain(); } return true; },
          (e) => { S.err = errText(e); o.show(); return false; }).finally(() => { S.loading = null; });
      }
      return S.loading;
    }
    function send(op) {
      own(); S.queue.push(Object.assign({ at: Date.now() }, op)); keepQueue(); rebuild(); o.show(); drain();
    }
    async function drain() {
      if (S.sending) return;
      const who = S.owner; S.sending = true; root.clearTimeout(S.timer);
      while (S.queue.length && who === user().email) {
        const op = S.queue[0], asked = ++S.asked; let d = null, err = null;
        try { d = await call(op); } catch (e) { err = e; }
        if (who !== user().email) break;
        if (err && (err.retry || err.code === 401)) {          // no connection (or the sign-in ended): the change stays here and goes out later
          if (!S.waiting) { S.waiting = true; say('No connection. Your change is kept and will be sent by itself.'); }
          S.timer = root.setTimeout(drain, RETRY_MS); break;
        }
        S.waiting = false; S.queue.shift(); keepQueue();
        if (d) take(d, asked); else { say(`Not saved. ${errText(err)}`); rebuild(); o.show(); if (o.refused) o.refused(op); }
      }
      S.sending = false;
    }
    let warmed = '';
    function warm() { const me = user().email; if (me && warmed !== me) { warmed = me; load(); } }          // Home asks once, straight after sign-in
    root.addEventListener('online', () => { if (S.queue.length) drain(); });
    root.addEventListener('flow-ping', (e) => {          // the quick check: a new stamp means someone (or another device of this person) changed something
      const stamp = String((e.detail && e.detail[o.stamp]) || '');
      if (S.owner === user().email && stamp === S.stamp) return;
      load().then((got) => { if (got) S.stamp = stamp; });          // a failed fetch is tried again at the next check
    });
    return { S, own, load, send, warm };
  }

  const bell = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 21a2 2 0 0 0 4 0"/></svg>';
  function notice(text, open) {
    let box = doc.getElementById('apNotices');
    if (!box) { box = doc.createElement('div'); box.id = 'apNotices'; box.className = 'ap-notices'; box.setAttribute('aria-live', 'polite'); doc.body.append(box); }
    const el = doc.createElement('div'); el.className = 'ap-note'; el.setAttribute('role', 'status');
    el.innerHTML = `<span class="ap-nico">${bell}</span><span class="ap-ntext">${esc(text)}</span><button type="button" class="primary ap-nopen">Open</button><button type="button" class="ap-nx" aria-label="Close">×</button>`;
    const gone = () => el.remove();
    el.querySelector('.ap-nopen').onclick = () => { gone(); open(); };
    el.querySelector('.ap-nx').onclick = gone;
    box.append(el); setTimeout(gone, 20000);
  }

  /* draw a part of the screen again, only if it changed, and keep the keyboard where it was (data-k names a button from one drawing to the next) */
  function swap(el, html) {
    if (el.drawn === html) return;
    const at = doc.activeElement, k = el.contains(at) && at.dataset.k;
    el.innerHTML = html; el.drawn = html;
    if (k) { const b = el.querySelector(`[data-k="${k}"]`); if (b) b.focus({ preventScroll: true }); }
  }

  /* a person's round badge; freelancers have their own colour, so nobody is mistaken for staff */
  const face = (p, email) => { const name = (p && p.name) || email || ''; return `<i class="face${p && p.free ? ' free' : ''}" title="${esc(name)}${p && p.free ? ' (Freelancer)' : ''}">${esc(initials(name))}</i>`; };
  const tag = (p) => (p && p.free ? ' <em class="ftag">Freelancer</em>' : '');
  /* tick boxes to choose people, WFC first and freelancers in their own group. on = emails ticked; lock(email) = may not be changed */
  function pick(people, on, lock) {
    const sorted = people.slice().sort((a, b) => (a.name || a.email).localeCompare(b.name || b.email));
    const box = (x) => `<label><input type="checkbox" name="who" value="${esc(x.email)}"${on.includes(x.email) ? ' checked' : ''}${lock && lock(x.email) ? ' disabled' : ''}>${face(x)}<span>${esc(x.name || x.email)}${tag(x)}</span></label>`;
    const group = (title, list) => (list.length ? `<div class="pick"><b>${title}</b>${list.map(box).join('')}</div>` : '');
    return group('WFC', sorted.filter((x) => !x.free)) + group('Freelancers', sorted.filter((x) => x.free)) || '<span class="muted">There is nobody else with a Flow account yet.</span>';
  }
  const ticked = (form) => Array.from(form.querySelectorAll('[name=who]:checked'), (c) => c.value);

  /* the red count on one function in the menu; the Apps tab on a phone shows them added up */
  const counts = {};
  function badge(fn, n) {
    counts[fn] = n;
    const put = (b, c) => {
      let s = b.querySelector('.hn-badge');
      if (!c) { if (s) s.remove(); return; }
      if (!s) { s = doc.createElement('span'); s.className = 'hn-badge'; b.append(s); }
      s.textContent = c; s.setAttribute('aria-label', `${c} new`);
    };
    doc.querySelectorAll(`#hubNav [data-key="${fn}"]`).forEach((b) => put(b, n));
    doc.querySelectorAll('#hubNav .hn-tab[data-key="apps"]').forEach((b) => put(b, Object.values(counts).reduce((a, c) => a + c, 0)));
  }

  root.Shared = { esc, user, say, ok, errText, call, kept, keep, notice, badge, live, swap, face, tag, pick, ticked };
})(window);
