/* Flow hub: the Home screen, the Apps page (every function, grouped by category), the Me page and the tab bar.
   A function is one entry in CATEGORIES below; it names the view that js/app.js shows. This file changes nothing about how a function works,
   it only decides where the person finds it. Add a function = one entry here (and its view in index.html). */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api; else root.Hub = api;
})(typeof self !== 'undefined' ? self : this, function (root) {
  'use strict';

  /* 24x24 outline icons (stroke 1.8, drawn by css/hub.css) */
  const SVG = {
    home: '<path d="M4 11l8-7 8 7"/><path d="M6 10v9a1 1 0 0 0 1 1h3v-5h4v5h3a1 1 0 0 0 1-1v-9"/>',
    apps: '<rect x="4" y="4" width="7" height="7" rx="2"/><rect x="13" y="4" width="7" height="7" rx="2"/><rect x="4" y="13" width="7" height="7" rx="2"/><rect x="13" y="13" width="7" height="7" rx="2"/>',
    me: '<circle cx="12" cy="8" r="3.5"/><path d="M5 20c.8-3.6 3.6-5.5 7-5.5s6.2 1.9 7 5.5"/>',
    sales: '<rect x="3" y="7" width="18" height="13" rx="3"/><path d="M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M3 13h18"/>',
    hr: '<circle cx="9" cy="8" r="3"/><path d="M3.5 19c.6-3 2.8-4.5 5.5-4.5s4.9 1.5 5.5 4.5"/><circle cx="17" cy="9" r="2.3"/><path d="M16 14.6c2.6-.2 4.2 1.1 4.8 3.4"/>',
    cards: '<rect x="3" y="5" width="18" height="14" rx="3"/><circle cx="8.5" cy="11" r="2"/><path d="M5.5 16c.8-2.2 5.2-2.2 6 0M14 10h4M14 14h4"/>',
    leave: '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/>',
    claim: '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M9 8h6M9 12h6"/>',
    quote: '<path d="M7 3h8l4 4v14H7z"/><path d="M15 3v4h4M10 12h6M10 16h6"/>',
    appt: '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4M9 15l2 2 4-4"/>',
    proj: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M8 9v6M12 9v3M16 9v8"/>',
    chevron: '<path d="M9 6l6 6-6 6"/>',
    back: '<path d="M15 6l-6 6 6 6"/>',
    out: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="M16 17l5-5-5-5M21 12H9"/>',
  };

  /* the categories and what is in them */
  const CATEGORIES = [
    { id: 'sales', name: 'Sales', icon: 'sales', fns: [
      { id: 'cards', name: 'Clients', view: 'cards', icon: 'cards', desc: 'Your clients. Scan a name card, book a meeting, send an intro.' },
      { id: 'quotation', name: 'Quotations', view: 'quotes', icon: 'quote', desc: 'Price the items, add your mark-up, preview the sheet.' },
    ] },
    { id: 'hr', name: 'HR', icon: 'hr', fns: [
      { id: 'leave', name: 'Leave', view: 'leave', icon: 'leave', desc: 'Apply for leave. Add your MC and the dates fill in.' },
      { id: 'claim', name: 'Claims', view: 'claim', icon: 'claim', desc: 'Your monthly expenses and toll, ready to send.' },
    ] },
    { id: 'pm', name: 'Project management', icon: 'proj', fns: [
      { id: 'projects', name: 'Projects', view: 'projects', icon: 'proj', desc: 'Every project: status, next meeting and remarks.' },
      { id: 'appointments', name: 'Appointments', view: 'appts', icon: 'appt', desc: 'Invite colleagues to a meeting. They get a notice and answer Going or Can\'t go.' },
    ] },
  ];
  const FN = {};
  CATEGORIES.forEach((c) => c.fns.forEach((f) => { FN[`${c.id}/${f.id}`] = Object.assign({ cat: c }, f); }));

  /* ---------- pure parts (tested in tests/hub.test.js) ---------- */
  const HUB_VIEWS = ['home', 'apps', 'me'];
  // '#/home', '#/apps', '#/me', '#/sales/cards' -> { key, view, fn?, cat? }; anything else -> null
  function parseRoute(hash) {
    const key = String(hash || '').replace(/^#\/?/, '').replace(/\/+$/, '');
    if (HUB_VIEWS.indexOf(key) >= 0) return { key, view: key };
    const f = FN[key];
    return f ? { key, view: f.view, fn: f, cat: f.cat } : null;
  }
  const hashFor = (key) => '#/' + key;
  function greeting(now, name) {
    const hr = (now || new Date()).getHours();
    return `Good ${hr < 12 ? 'morning' : hr < 18 ? 'afternoon' : 'evening'}${name ? ', ' + name : ''}`;
  }
  // the name shown for the signed-in person: the one in Your details, else the account's
  const nameOf = (user) => { const p = root.Cards && root.Cards.profile && root.Cards.profile(); return String((p && p.name) || (user && user.name) || '').trim(); };
  const firstName = (user) => nameOf(user).split(/\s+/)[0] || '';
  /* what is waiting today: x = { due (Remind.due), claimed, draft, meetings: [{ name, label }] } -> [{ icon, text, sub: [parts], go, tone }] */
  function todayItems(x) {
    const items = [];
    if (x.draft) items.push({ icon: 'claim', text: 'Continue your unfinished claim', sub: [], go: 'hr/claim' });
    else if (x.due && x.due.open && !x.claimed) {
      const n = x.due.daysLeft;
      items.push({ icon: 'claim', text: `${x.due.label} claim`, sub: n <= 0 ? ['Last day today'] : [`Due ${x.due.due}`, `${n} day${n === 1 ? '' : 's'} left`], go: 'hr/claim', tone: n <= 2 ? 'warn' : '' });
    }
    (x.meetings || []).slice(0, 3).forEach((m) => items.push({ icon: 'leave', text: `Meet ${m.name || 'a contact'}`, sub: [m.label], go: 'sales/cards' }));
    return items.concat(x.appts || []);          // invitations waiting and today's appointments (js/appts.js)
  }
  const pure = { CATEGORIES, parseRoute, hashFor, greeting, firstName, todayItems };

  if (typeof document === 'undefined') return pure;

  /* ---------- the screens ---------- */
  const doc = document, NS = 'http://www.w3.org/2000/svg';
  const $ = (s) => doc.querySelector(s);
  const h = (tag, attrs, ...kids) => {
    const el = doc.createElement(tag);
    Object.entries(attrs || {}).forEach(([k, v]) => {
      if (k === 'class') el.className = v;
      else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
      else if (v !== false && v != null) el.setAttribute(k, v);
    });
    kids.flat().forEach((k) => { if (k != null && k !== false) el.append(k.nodeType ? k : doc.createTextNode(k)); });
    return el;
  };
  const ic = (name) => { const s = doc.createElementNS(NS, 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); s.innerHTML = SVG[name]; return s; };
  let show = null, current = '';
  const locked = () => doc.body.classList.contains('locked');

  function go(key) {
    if (root.location.hash === hashFor(key)) apply(parseRoute(hashFor(key))); else root.location.hash = hashFor(key);
  }

  function apply(route) {
    current = route.key;
    show(route.view);
    doc.querySelectorAll('#hubNav [data-key]').forEach((b) => {
      const tab = b.classList.contains('hn-tab');
      const on = b.dataset.key === route.key || (tab && b.dataset.key === 'apps' && !!route.fn);
      if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
    paintUser();
    $('#fnBar').hidden = !route.fn;
    doc.body.classList.toggle('at-home', route.view === 'home');          // Home already says what is due, so the slim reminder bar is hidden there
    if (route.view === 'home') paintHome(); else if (route.view === 'apps') paintApps(); else if (route.view === 'me') paintMe();
    root.scrollTo(0, 0);
  }

  const row = (item) => h('button', { class: 'hb-row' + (item.tone ? ' ' + item.tone : ''), type: 'button', onclick: () => go(item.go) }, ic(item.icon), h('span', { class: 'hb-rt' }, h('span', { class: 'hb-rmain' }, item.text), item.sub && item.sub.length ? h('small', {}, item.sub.flatMap((p, i) => [i ? ' · ' : null, h('span', { class: 'nb' }, p)])) : null), ic('chevron'));

  async function paintHome() {
    const el = $('#viewHome'), now = new Date(), user = root.Auth && root.Auth.get();
    const [stats, draft] = await Promise.all([
      root.Cards && root.Cards.stats ? root.Cards.stats().catch(() => null) : null,
      root.Draft ? root.Draft.load().catch(() => null) : null,
    ]);
    if (current !== 'home') return;          // the person already moved on
    const due = root.Remind ? root.Remind.due(now) : null;
    const items = todayItems({ due, claimed: !!(due && root.Remind.isClaimed(due.month)), draft, meetings: stats ? stats.upcoming : [], appts: root.Appts ? root.Appts.homeItems() : [] });
    const tile = (key, icon, label) => h('button', { class: 'hb-tile', type: 'button', onclick: () => go(key) }, ic(icon), label);
    el.replaceChildren(
      h('div', { class: 'hb-hello' }, h('h1', {}, greeting(now, firstName(user))), h('p', { class: 'hint' }, now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }))),
      h('section', { class: 'card hb-card', 'aria-labelledby': 'hbToday' }, h('h2', { id: 'hbToday' }, 'Today'),
        items.length ? h('div', { class: 'hb-list' }, items.map(row)) : h('p', { class: 'hint' }, 'You are all caught up.')),
      h('section', { 'aria-label': 'Quick actions' }, h('div', { class: 'hb-tiles' }, tile('sales/cards', 'cards', 'Scan card'), tile('hr/claim', 'claim', 'New claim'), tile('hr/leave', 'leave', 'Apply leave'))),
      stats ? h('section', { 'aria-label': 'Your numbers' }, h('div', { class: 'hb-metrics' },
        h('div', { class: 'hb-metric' }, h('span', {}, 'Clients saved'), h('b', {}, String(stats.count))),
        h('div', { class: 'hb-metric' }, h('span', {}, 'Meetings coming up'), h('b', {}, String(stats.upcoming.length))))) : null,
    );
  }

  function paintApps() {
    const el = $('#viewApps');
    if (!el.firstChild) {
      const box = h('div', { class: 'hb-cats' }), none = h('p', { class: 'hint', hidden: '' }, 'No function matches that.');
      const search = h('input', { type: 'search', id: 'hbSearch', placeholder: 'Search functions', 'aria-label': 'Search functions', autocomplete: 'off' });
      CATEGORIES.forEach((c) => box.append(h('section', { class: 'card hb-card hb-cat', 'data-cat': c.id },
        h('h2', {}, h('span', { class: 'hb-cicon' }, ic(c.icon)), c.name),
        c.fns.map((f) => h('button', { class: 'hb-fn', type: 'button', 'data-find': `${f.name} ${f.desc} ${c.name}`.toLowerCase(), onclick: () => go(`${c.id}/${f.id}`) },
          h('span', { class: 'hb-ficon' }, ic(f.icon)), h('span', { class: 'hb-ftext' }, h('b', {}, f.name), h('small', {}, f.desc)), ic('chevron'))))));
      search.addEventListener('input', () => {
        const q = search.value.trim().toLowerCase();
        let any = false;
        box.querySelectorAll('.hb-cat').forEach((card) => {
          let n = 0;
          card.querySelectorAll('.hb-fn').forEach((b) => { const ok = !q || b.dataset.find.indexOf(q) >= 0; b.hidden = !ok; if (ok) n++; });
          card.hidden = !n; if (n) any = true;
        });
        none.hidden = any;
      });
      el.append(h('h1', { class: 'hb-title' }, 'Apps'), h('div', { class: 'hb-search' }, search), box, none);
    }
  }

  /* the Me page lists whatever the account menu in the top bar offers right now, so the two never differ */
  function paintMe() {
    const user = root.Auth && root.Auth.get(), name = nameOf(user), email = (user && user.email) || '';
    const initials = (name ? name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('') : (email[0] || 'G')).toUpperCase();
    const items = Array.from(doc.querySelectorAll('#acMenu [role=menuitem]')).filter((b) => !b.hidden && !b.classList.contains('theme-btn'));      // dark mode is the sun/moon button on a phone
    $('#viewMe').replaceChildren(
      h('h1', { class: 'hb-title' }, 'Me'),
      h('div', { class: 'card hb-card hb-me' }, h('span', { class: 'hb-av', 'aria-hidden': 'true' }, initials),
        h('div', {}, h('b', {}, name || 'Guest'), h('small', {}, email || 'Not signed in'))),
      h('section', { class: 'card hb-card' }, h('div', { class: 'hb-list' }, items.map((b) => {
        const svg = b.querySelector('svg');
        return h('button', { class: 'hb-row', type: 'button', onclick: () => b.click() }, svg ? svg.cloneNode(true) : ic('me'), h('span', {}, (b.querySelector('span') || b).textContent.trim()), ic('chevron'));
      }))),
    );
  }

  /* the person at the bottom of the sidebar (computer only): opens Me; the arrow signs out, the same as the account menu */
  function paintUser() {
    const user = root.Auth && root.Auth.get(), name = nameOf(user), email = (user && user.email) || '';
    const set = (id, t) => { const e = $(id); if (e) e.textContent = t; };
    set('#hnAv', (name ? name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('') : (email[0] || 'G')).toUpperCase());
    set('#hnName', name || 'Guest'); set('#hnSub', email || 'Not signed in');
    const out = $('#hnOut'); if (out) { const t = email ? 'Sign out' : 'Sign in'; out.title = t; out.setAttribute('aria-label', t); }
  }

  function buildNav() {
    const tab = (key, label, cls) => h('button', { class: 'hn-tab ' + cls, type: 'button', 'data-key': key, onclick: () => go(key) }, ic(key), h('span', {}, label));
    $('#hubNav').replaceChildren(
      tab('home', 'Home', 'hn-home'), tab('apps', 'Apps', 'hn-apps'),
      h('div', { class: 'hn-cats' }, CATEGORIES.map((c) => h('div', { class: 'hn-cat' }, h('p', { class: 'hn-head' }, c.name),
        c.fns.map((f) => h('button', { class: 'hn-fn', type: 'button', 'data-key': `${c.id}/${f.id}`, onclick: () => go(`${c.id}/${f.id}`) }, ic(f.icon), f.name))))),
      tab('me', 'Me', 'hn-me'),
      h('div', { class: 'hn-user' },
        h('button', { class: 'hn-who', type: 'button', onclick: () => go('me') }, h('span', { class: 'hb-av', id: 'hnAv', 'aria-hidden': 'true' }), h('span', { class: 'hn-wtext' }, h('b', { id: 'hnName' }), h('small', { id: 'hnSub' }))),
        h('button', { class: 'hn-out', id: 'hnOut', type: 'button', onclick: () => $('#btnSignOut').click() }, ic('out'))));
    $('#fnBar').replaceChildren(h('button', { class: 'link', type: 'button', onclick: () => go('apps') }, ic('back'), 'Apps'));
  }

  /* init(showView): called once by js/app.js. enter(): after sign-in, opens the page in the address (or Home). */
  function init(showView) {
    show = showView;
    buildNav();
    root.addEventListener('hashchange', () => { if (!locked()) apply(parseRoute(root.location.hash) || parseRoute('#/home')); });
  }
  function enter() {
    const r = parseRoute(root.location.hash);
    if (!r) root.history.replaceState(null, '', hashFor('home'));
    apply(r || parseRoute('#/home'));
  }

  return Object.assign({ init, enter, go }, pure);
});
