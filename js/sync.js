/* Flow: keeps a person's clients, quotations and profile the same on every device they sign in on (for email-and-password accounts only).
   Each device keeps its own full copy and works with no signal. Every few minutes (and a moment after a change) it sends what it changed to the company
   inbox, which keeps one folder per person in the marketing Google Drive, and takes what the other devices changed. The newest change to an item wins;
   a deleted item is a change too.
   How it knows what changed, with no change to the screens that save things: after each sync it remembers a short fingerprint of every item. Next time,
   an item whose fingerprint differs was changed here; an item that is gone was deleted here. A sync record per person ("flow-sync:<email>") keeps the
   fingerprints and a permanent id for every item (the screens number quotations 1, 2, 3 on each device, so those numbers cannot be shared).
   The engine (run) is plain logic with no browser in it; the part below it wires it to localStorage, IndexedDB and the sign-in. */
(function (root) {
  'use strict';

  const stable = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.keys(x).sort().reduce((o, key) => { o[key] = x[key]; return o; }, {}) : x));
  const fnv = (s) => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return h.toString(36) + '.' + s.length; };
  const hash = (doc) => fnv(stable(doc));
  const uuid = () => (root.crypto && root.crypto.randomUUID ? root.crypto.randomUUID() : 'u' + Math.random().toString(36).slice(2) + Date.now().toString(36));
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const FILES_PER_RUN = 6;                                  // photos moved in one run; the rest wait for the next one

  /* ---------- adapters: how the engine reads and writes one kind of item on this device ----------
     { name, list() -> [{ key, doc }], put(key | null, doc, uid) -> key, remove(key), uidFor?(item), noDelete?, files?(post, meta, budget) }
     `key` is whatever this device calls the item (a counter, an id); `doc` is the item as plain data. put(..., doc) then list() must give the same doc back,
     or the item would look changed and bounce between devices forever. */

  // a list kept as a JSON array in localStorage, each item numbered by a counter in its own `id`
  function arrayAdapter(name, keyOf, ls) {
    const read = () => { const v = ls.get(keyOf()); return Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []; };
    return {
      name,
      list: () => read().map((x) => { const doc = Object.assign({}, x); delete doc.id; return { key: String(x.id), doc }; }),
      put(key, doc) {
        const a = read();
        if (key != null) { const i = a.findIndex((x) => String(x.id) === key); if (i >= 0) { a[i] = Object.assign({}, doc, { id: a[i].id }); ls.set(keyOf(), a); return key; } }
        const id = a.reduce((m, x) => Math.max(m, Number(x.id) || 0), 0) + 1;
        a.push(Object.assign({}, doc, { id })); ls.set(keyOf(), a); return String(id);
      },
      remove(key) { ls.set(keyOf(), read().filter((x) => String(x.id) !== key)); },
    };
  }
  // one object (the company details, the profile): never deleted, the newest save wins as a whole
  function singleAdapter(name, keyOf, ls) {
    return {
      name, noDelete: true,
      uidFor: () => name,
      list: () => { const v = ls.get(keyOf()); return v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length ? [{ key: 'one', doc: v }] : []; },
      put(key, doc) { ls.set(keyOf(), doc); return 'one'; },
      remove() { /* never */ },
    };
  }
  /* the clients (name cards): kept in IndexedDB with their photos. The photos travel separately, after the details.
     io: { all(), get(id), put(rec), del(id), toB64(blob), fromB64(b64, mime) }  (the first four only see this person's contacts) */
  const PHOTO = [['front', 'photo'], ['back', 'back']];
  function contactsAdapter(io, owner) {
    const docOf = (c) => {
      const doc = Object.assign({}, c); ['photo', 'back', 'owner', 'warning', 'phRemote'].forEach((k) => { delete doc[k]; });
      const r = c.phRemote || {};
      doc.ph = { front: !!c.photo || !!r.front, back: !!c.back || !!r.back };          // "this card has a photo" is part of the item, so the other devices know to fetch it
      return doc;
    };
    return {
      name: 'contacts',
      uidFor: (it) => it.key,
      list: async () => (await io.all()).map((c) => ({ key: c.id, doc: docOf(c) })),
      async put(key, doc, uid) {
        const id = key || uid, old = (await io.get(id)) || {}, rec = Object.assign({}, doc, { id, owner: owner() });
        delete rec.ph; rec.phRemote = doc.ph || {};
        if (old.photo) rec.photo = old.photo; if (old.back) rec.back = old.back;
        await io.put(rec); return id;
      },
      remove: (key) => io.del(key),
      async files(post, meta, budget) {
        const up = meta.up || (meta.up = {});
        for (const c of await io.all()) {
          for (const [which, field] of PHOTO) {
            if (budget.left <= 0) return;
            const u = up[c.id] || (up[c.id] = {});
            try {
              if (c[field] && !u[which]) {                                                           // made here: send it
                budget.left--; await post({ action: 'syncPhotoPut', id: c.id, which, mime: c[field].type || 'image/jpeg', data: await io.toB64(c[field]) }); u[which] = true;
              } else if (!c[field] && c.phRemote && c.phRemote[which]) {                              // made on another device: fetch it
                budget.left--; const r = await post({ action: 'syncPhotoGet', id: c.id, which });
                const fresh = (await io.get(c.id)) || c; fresh[field] = io.fromB64(r.data, r.mime); u[which] = true; await io.put(fresh); budget.changed = true;
              }
            } catch (e) { if (e && e.code === 401) throw e; /* a photo that is not there yet, or a hiccup: the next run tries again */ }
          }
        }
      },
    };
  }

  /* ---------- the engine ----------
     meta: what this device remembers: { cursor, offset, items: { collection: { uid: { key, hash, at, dirty, deleted } } }, up }
       key = what this device calls the item; hash = its fingerprint when last seen; at = when it last changed (inbox time); dirty = changed here, not yet confirmed by the inbox.
     detect(adapters, meta, stamp) compares what is on this device with the fingerprints and marks what changed (or was deleted) as dirty, stamped with the time it
     was noticed. It is called when something is written (so the time is the time of the edit, even if the device is offline until evening), and again before every sync.
     run({ adapters, meta, post, now }) sends the dirty items, takes what other devices changed, and hands back the new meta (keep it only when run returns). */
  async function detect(adapters, meta, stamp) {
    meta.items = meta.items || {};
    const docs = {}; let restore = false;
    const later = (e) => Math.max(stamp(), (e.at || 0) + 1);          // an item's time only ever goes up on its own device, however the clock estimate wobbles
    for (const ad of adapters) {
      const m = meta.items[ad.name] || (meta.items[ad.name] = {}), items = await ad.list(), byKey = {}, seen = new Set(), here = docs[ad.name] = {};
      Object.keys(m).forEach((u) => { if (!m[u].deleted && m[u].key != null) byKey[m[u].key] = u; });
      for (const it of items) {
        let uid = byKey[it.key];
        if (!uid) { uid = ad.uidFor ? ad.uidFor(it) : uuid(); m[uid] = { key: it.key, hash: '', at: 0, dirty: true }; byKey[it.key] = uid; }
        seen.add(uid); here[uid] = it.doc;
        const h = hash(it.doc), e = m[uid];
        if (e.deleted) { m[uid] = { key: it.key, hash: h, at: later(e), dirty: true }; }
        else if (e.hash !== h) { e.hash = h; e.at = later(e); e.dirty = true; }
      }
      if (!ad.noDelete) {
        const live = Object.keys(m).filter((u) => !m[u].deleted), gone = live.filter((u) => !seen.has(u));
        if (gone.length >= 3 && gone.length === live.length) { gone.forEach((u) => { delete m[u]; }); restore = true; }     // everything vanished at once: storage was cleared, not deleted by hand. Bring it back.
        else gone.forEach((u) => { m[u] = { key: null, hash: '', at: later(m[u]), dirty: true, deleted: true }; });
      }
    }
    return { docs, restore };
  }

  async function run(opts) {
    const { adapters, post, now } = opts, next = clone(opts.meta || {});
    next.offset = Number(next.offset) || 0;
    const { docs, restore } = await detect(adapters, next, () => now() + next.offset);

    const push = {}, sent = []; let pushed = 0;
    for (const ad of adapters) {
      const m = next.items[ad.name], out = push[ad.name] = [];
      Object.keys(m).forEach((uid) => {
        const e = m[uid]; if (!e.dirty) return;
        out.push(e.deleted ? { uid, at: e.at, deleted: true } : { uid, at: e.at, doc: docs[ad.name][uid] }); sent.push([ad.name, uid]); pushed++;
      });
    }
    const t0 = now();
    const res = await post({ action: 'sync', since: restore ? 0 : Number(next.cursor) || 0, push });
    if (res.serverNow) next.offset = res.serverNow - (t0 + now()) / 2;      // this device's clock against the inbox's (taken at the middle of the round trip), so "newest" means the same thing everywhere
    sent.forEach(([name, uid]) => { const e = next.items[name][uid]; if (e.deleted) delete next.items[name][uid]; else e.dirty = false; });

    let pulled = 0, changed = false;
    for (const ad of adapters) {
      const m = next.items[ad.name];
      for (const p of (res.pull && res.pull[ad.name]) || []) {
        const e = m[p.uid];
        if (e && !e.deleted && e.at >= p.at) continue;              // this device already has that version or a newer one
        if (p.deleted) { if (e && !e.deleted) { await ad.remove(e.key); pulled++; changed = true; } delete m[p.uid]; continue; }
        if (!p.doc || typeof p.doc !== 'object') continue;
        const key = await ad.put(e && !e.deleted ? e.key : null, p.doc, p.uid);
        m[p.uid] = { key, hash: hash(p.doc), at: p.at, dirty: false }; pulled++; changed = true;
      }
    }
    next.cursor = res.cursor; next.ver = res.ver == null ? '' : String(res.ver);      // the inbox's version number of this person's data, for the quick "has anything changed?" check

    const budget = { left: FILES_PER_RUN, changed: false };
    for (const ad of adapters) if (ad.files) await ad.files(post, next, budget);
    if (budget.changed) changed = true;
    return { meta: next, pushed, pulled, changed, more: budget.left <= 0 };
  }

  const api = { run, detect, hash, arrayAdapter, singleAdapter, contactsAdapter };
  root.Sync = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (!root.document) return;

  /* ---------- in the browser ---------- */
  const doc = root.document;
  const ls = {
    get: (k) => { try { const v = JSON.parse(root.localStorage.getItem(k)); return v == null ? null : v; } catch (e) { return null; } },
    set: (k, v) => root.localStorage.setItem(k, JSON.stringify(v)),
  };
  const user = () => { const u = root.Auth && root.Auth.get(); return u && u.provider === 'account' && u.token && /@/.test(u.email || '') ? u : null; };
  const metaKey = (email) => 'flow-sync:' + email;
  const blobToB64 = (blob) => new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(String(r.result).split(',')[1]); r.onerror = () => reject(r.error); r.readAsDataURL(blob); });
  const b64ToBlob = (b64, mime) => { const s = atob(b64), a = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) a[i] = s.charCodeAt(i); return new Blob([a], { type: mime || 'image/jpeg' }); };
  const adaptersFor = (email) => {
    const io = root.Cards && root.Cards.syncIO;
    const list = [
      arrayAdapter('quotes', () => 'quo-list:' + email, ls), arrayAdapter('qclients', () => 'quo-clients:' + email, ls),
      singleAdapter('qsettings', () => 'quo-settings:' + email, ls), singleAdapter('profile', () => 'cards-me:' + email, ls),
    ];
    if (io) list.push(contactsAdapter(Object.assign({}, io, { toB64: blobToB64, fromB64: b64ToBlob }), () => email));
    return list;
  };

  const S = { running: false, again: false, timer: 0, last: 0, error: '', started: false };
  /* a change was written: note it now (with the time of the edit), so the time is right even if the sync only happens later */
  let marking = Promise.resolve();
  const mark = () => { marking = marking.then(async () => {
    const u = user(); if (!u || S.running) return;                 // while a sync runs, it notices changes itself on its next round
    try {
      const meta = ls.get(metaKey(u.email)) || {}; meta.offset = Number(meta.offset) || 0;
      await detect(adaptersFor(u.email), meta, () => Date.now() + meta.offset); ls.set(metaKey(u.email), meta);
    } catch (e) { /* the next sync notices it anyway */ }
  }); return marking; };
  async function once() {
    await marking;
    const u = user(), api = root.FlowDashApi && root.FlowDashApi();
    if (!u || !api || !root.Accounts || !root.Accounts.sync) return;
    if (S.running) { S.again = true; return; }
    S.running = true; let more = false;
    try {
      const post = (body) => root.Accounts.sync(api, u.token, body);
      const r = await run({ adapters: adaptersFor(u.email), meta: ls.get(metaKey(u.email)) || {}, post, now: () => Date.now() });
      ls.set(metaKey(u.email), r.meta); S.last = Date.now(); S.error = ''; more = r.more;
      if (r.changed) root.dispatchEvent(new root.CustomEvent('flow-synced'));
    } catch (e) {
      S.error = String((e && e.message) || e);
      if (e && e.code === 401 && root.FlowAuthLost) root.FlowAuthLost();             // the account was turned off or the password changed
    } finally { S.running = false; }
    if (S.again || more) { S.again = false; root.setTimeout(() => once(), more ? 4000 : 500); }
  }
  let soonTimer = 0;
  const soon = () => { if (!user()) return; mark(); root.clearTimeout(soonTimer); soonTimer = root.setTimeout(() => once(), 2500); };
  /* "has anything changed?" every few seconds while Flow is open and showing: one tiny call that the inbox answers from its cache. A full sync follows only when the
     answer is not what this device last saw. If the inbox is slow or refuses, the asking slows down (up to 20 seconds) until it answers again. */
  const PING_MS = 5000;
  let pingDelay = PING_MS, pingTimer = 0;
  const nextPing = (ms) => { root.clearTimeout(pingTimer); pingTimer = root.setTimeout(ping, ms == null ? pingDelay : ms); };
  const slower = () => { pingDelay = Math.min(pingDelay * 2, 20000); };
  async function ping() {
    const u = user(), api = root.FlowDashApi && root.FlowDashApi();
    if (!u || !api || S.running || doc.hidden || (root.navigator && root.navigator.onLine === false)) return nextPing();
    try {
      const r = await root.Accounts.sync(api, u.token, { action: 'syncPing' });
      pingDelay = PING_MS;
      root.dispatchEvent(new root.CustomEvent('flow-ping', { detail: r }));          // js/shared.js: a new inv, todo or proj stamp means the appointments, the to-do list or the projects changed
      const meta = ls.get(metaKey(u.email)) || {};
      if (r.ver === '' || String(r.ver) !== String(meta.ver == null ? '' : meta.ver)) { await once(); if (S.error) slower(); }
    } catch (e) {
      if (e && e.code === 401 && root.FlowAuthLost) { root.FlowAuthLost(); return; }
      slower();
    }
    nextPing();
  }
  function start() {
    if (S.started || !user()) return;
    S.started = true; once(); nextPing();
    S.timer = root.setInterval(() => { if (!doc.hidden) once(); }, 3 * 60 * 1000);                  // a full sync now and then, whatever the quick check says
    doc.addEventListener('visibilitychange', () => { if (!doc.hidden) { once(); nextPing(1500); } });
    root.addEventListener('online', () => once());
  }
  root.FlowSync = { start, soon, now: () => once().then(() => ({ last: S.last, error: S.error })), status: () => ({ last: S.last, error: S.error, running: S.running }) };
})(typeof window !== 'undefined' ? window : globalThis);
