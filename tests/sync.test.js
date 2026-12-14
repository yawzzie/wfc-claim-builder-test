/* node tests/sync.test.js - Flow's sync (js/sync.js) talking to the inbox code (docs/inbox-accounts.gs + docs/inbox-sync.gs), run here with stand-ins for Google's
   Drive, Properties, Cache and Utilities. Several "devices" share one inbox, the way a phone and a laptop do. */
'use strict';
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const vm = require('vm');
const Sync = require('../js/sync.js');

/* ---------- a stand-in for Google ---------- */
const props = new Map(), cache = new Map();
let propReads = 0;                       // how many times the script's settings were read (they have a daily limit)
const signed = (buf) => Array.from(buf, (b) => (b > 127 ? b - 256 : b));
const unsigned = (a) => Buffer.from(Array.from(a, (b) => (b < 0 ? b + 256 : b)));
const web = (b64) => b64.replace(/\+/g, '-').replace(/\//g, '_');
const blobOf = (buf, mime, name) => ({ name, getBytes: () => signed(buf), getDataAsString: () => buf.toString('utf8'), getContentType: () => mime || 'application/octet-stream' });
class File {
  constructor(name, buf, mime) { this.name = name; this.buf = buf; this.mime = mime; this.trashed = false; }
  getBlob() { return blobOf(this.buf, this.mime, this.name); }
  setContent(s) { this.buf = Buffer.from(s, 'utf8'); }
  setTrashed(t) { this.trashed = t; }
}
const iter = (arr) => { let i = 0; return { hasNext: () => i < arr.length, next: () => arr[i++] }; };
const folders = new Map();
class Folder {
  constructor(name) { this.name = name; this.id = 'F' + (folders.size + 1); this.files = []; this.subs = []; folders.set(this.id, this); }
  getId() { return this.id; }
  getFilesByName(n) { return iter(this.files.filter((f) => f.name === n && !f.trashed)); }
  getFoldersByName(n) { return iter(this.subs.filter((f) => f.name === n)); }
  createFolder(n) { const f = new Folder(n); this.subs.push(f); return f; }
  createFile(a, content, mime) {
    const f = typeof a === 'string' ? new File(a, Buffer.from(content, 'utf8'), mime) : new File(a.name, Buffer.from(a.getBytes().map((b) => (b < 0 ? b + 256 : b))), a.getContentType());
    this.files.push(f); return f;
  }
}
const sandbox = {
  console, Date, MAX_FILE: 8 * 1024 * 1024,
  fail_: (m, code) => { const e = new Error(m); e.userMessage = m; e.code = code || 400; return e; },
  PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => { propReads++; return props.has(k) ? props.get(k) : null; }, setProperty: (k, v) => props.set(k, String(v)), deleteProperty: (k) => props.delete(k), getProperties: () => Object.fromEntries(props) }) },
  CacheService: { getScriptCache: () => ({ get: (k) => (cache.has(k) ? cache.get(k) : null), put: (k, v) => cache.set(k, v), remove: (k) => cache.delete(k) }) },
  LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
  DriveApp: { createFolder: (n) => new Folder(n), getFolderById: (id) => { if (!folders.has(id)) throw new Error('no folder'); return folders.get(id); } },
  Utilities: {
    sleep() {}, getUuid: () => crypto.randomUUID(), Charset: { UTF_8: 'UTF_8' },
    newBlob: (v, mime, name) => blobOf(typeof v === 'string' ? Buffer.from(v, 'utf8') : unsigned(v), mime, name),
    computeHmacSha256Signature: (v, k) => {
      if (typeof v !== typeof k) throw new Error('Apps Script takes (string, string) or (bytes, bytes), not a mix');
      return signed(crypto.createHmac('sha256', typeof k === 'string' ? k : unsigned(k)).update(typeof v === 'string' ? v : unsigned(v)).digest());
    },
    base64Encode: (b) => (typeof b === 'string' ? Buffer.from(b) : unsigned(b)).toString('base64'),
    base64Decode: (s) => signed(Buffer.from(s, 'base64')),
    base64EncodeWebSafe: (v) => web(Buffer.from(v).toString('base64')),
    base64DecodeWebSafe: (s) => signed(Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64')),
  },
};
vm.createContext(sandbox);
for (const f of ['inbox-accounts.gs', 'inbox-sync.gs', 'inbox-projects.gs', 'inbox-appointments.gs']) vm.runInContext(fs.readFileSync(__dirname + '/../docs/' + f, 'utf8'), sandbox);
const plain = (v) => JSON.parse(JSON.stringify(v));
/* what route_ does: run one action, answer { ok:false, error, code } for a refusal */
function serve(body) {
  const fn = { login: 'login_', sync: 'sync_', syncPing: 'syncPing_', syncPhotoPut: 'syncPhotoPut_', syncPhotoGet: 'syncPhotoGet_', projects: 'projects_', projectSave: 'projects_', projectDelete: 'projects_', projectNote: 'projects_', projectTask: 'projects_', appts: 'appts_', apptSave: 'appts_', apptReply: 'appts_', apptCancel: 'appts_' }[body.action];
  try { return plain(sandbox[fn](plain(body))); } catch (e) { if (!e.userMessage) throw e; return { ok: false, error: e.userMessage, code: e.code }; }
}
const adminMake = (email, name) => sandbox.adminAccounts_({ action: 'adminCreateAccount', email, name, password: 'long-enough-1' }, sandbox.PropertiesService.getScriptProperties());
const signIn = (email) => serve({ action: 'login', email, password: 'long-enough-1' }).token;

/* ---------- a device: its own storage, its own clock, one inbox ---------- */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function device(email, skew = 0) {
  const store = new Map(), contacts = new Map(), email_ = email;
  const ls = { get: (k) => (store.has(k) ? JSON.parse(store.get(k)) : null), set: (k, v) => store.set(k, JSON.stringify(v)) };
  const copy = (r) => Object.assign({}, r);
  const io = {
    all: async () => [...contacts.values()].map(copy), get: async (id) => (contacts.has(id) ? copy(contacts.get(id)) : undefined),
    put: async (rec) => { contacts.set(rec.id, copy(rec)); }, del: async (id) => { contacts.delete(id); },
    toB64: async (b) => Buffer.from(b.data).toString('base64'), fromB64: (b64, mime) => ({ type: mime, data: Buffer.from(b64, 'base64').toString() }),
  };
  const d = {
    ls, contacts, token: signIn(email), meta: {}, wire: true,
    adapters: [
      Sync.arrayAdapter('quotes', () => 'quo-list:' + email, ls), Sync.arrayAdapter('qclients', () => 'quo-clients:' + email, ls),
      Sync.singleAdapter('qsettings', () => 'quo-settings:' + email, ls), Sync.singleAdapter('profile', () => 'cards-me:' + email, ls),
      Sync.contactsAdapter(io, () => email_),
    ],
    q: () => ls.get('quo-list:' + email) || [],
    /* what the app does when something is written: note the change now, with the time of the edit */
    async mark() { d.meta.offset = Number(d.meta.offset) || 0; await Sync.detect(d.adapters, d.meta, () => Date.now() + skew + d.meta.offset); },
    async sync() {
      const post = async (body) => { const r = serve(Object.assign({ token: d.token }, body)); if (!r.ok) { const e = new Error(r.error); e.code = r.code; throw e; } return r; };
      const r = await Sync.run({ adapters: d.adapters, meta: d.meta, post, now: () => Date.now() + skew });
      d.meta = r.meta; return r;
    },
  };
  return d;
}
const quote = (no, total) => ({ status: 'draft', quo_no: no, date: '2026-12-09', total, created: '2026-12-09T01:00:00Z', data: { quo_no: no, items: [{ desc: 'Item ' + no, qty: 1 }] } });

(async () => {
  adminMake('sarah@wfc.com', 'Sarah'); adminMake('amy@wfc.com', 'Amy');

  // ---- a phone with data goes first; a laptop then gets all of it ----
  const phone = device('sarah@wfc.com'), laptop = device('sarah@wfc.com');
  phone.ls.set('quo-list:sarah@wfc.com', [Object.assign({ id: 1 }, quote('Q-1', 100)), Object.assign({ id: 2 }, quote('Q-2', 200))]);
  phone.ls.set('quo-clients:sarah@wfc.com', [{ id: 1, name: 'Fujimoto Co', code: 'FJ' }]);
  phone.ls.set('cards-me:sarah@wfc.com', { name: 'Sarah Lim', phone: '012' });
  phone.ls.set('quo-settings:sarah@wfc.com', { quo_seq: '5', company: 'WFC' });
  phone.contacts.set('c-1', { id: 'c-1', owner: 'sarah@wfc.com', name: 'Elaine Soh', company: 'Yoshitec', photo: { type: 'image/jpeg', data: 'front-bytes' } });
  let r = await phone.sync(); assert.ok(r.pushed >= 6, 'everything is sent the first time: ' + r.pushed);
  // the laptop has its own quotation counter: its first quotation is also "id 1"
  laptop.ls.set('quo-list:sarah@wfc.com', [Object.assign({ id: 1 }, quote('Q-LAP', 999))]);
  r = await laptop.sync();
  assert.deepStrictEqual(laptop.q().map((x) => x.quo_no).sort(), ['Q-1', 'Q-2', 'Q-LAP'], 'both devices\' quotations are kept, even with the same local number');
  assert.strictEqual(new Set(laptop.q().map((x) => x.id)).size, 3, 'each has its own number on this device');
  assert.deepStrictEqual(laptop.ls.get('cards-me:sarah@wfc.com'), { name: 'Sarah Lim', phone: '012' });
  assert.strictEqual(laptop.ls.get('quo-clients:sarah@wfc.com')[0].name, 'Fujimoto Co');
  assert.strictEqual(laptop.contacts.get('c-1').name, 'Elaine Soh');
  assert.strictEqual(laptop.contacts.get('c-1').photo.data, 'front-bytes', 'the card photo came across');
  assert.strictEqual(laptop.contacts.get('c-1').owner, 'sarah@wfc.com');
  await phone.sync(); assert.strictEqual(phone.q().length, 3, 'the phone gets the laptop\'s quotation');

  // ---- nothing changed: nothing is sent, nothing comes back (no ping-pong) ----
  for (const dev of [phone, laptop, phone, laptop]) { r = await dev.sync(); assert.deepStrictEqual([r.pushed, r.pulled], [0, 0], 'settled'); }

  // ---- an edit on one device reaches the other; a delete too ----
  await sleep(5);
  const ql = laptop.q(); ql.find((x) => x.quo_no === 'Q-1').total = 150; laptop.ls.set('quo-list:sarah@wfc.com', ql);
  await laptop.sync(); r = await phone.sync(); assert.strictEqual(phone.q().find((x) => x.quo_no === 'Q-1').total, 150);
  phone.ls.set('quo-list:sarah@wfc.com', phone.q().filter((x) => x.quo_no !== 'Q-2'));
  await phone.sync(); await laptop.sync(); assert.deepStrictEqual(laptop.q().map((x) => x.quo_no).sort(), ['Q-1', 'Q-LAP'], 'the delete reaches the other device');
  for (const dev of [phone, laptop]) { r = await dev.sync(); assert.deepStrictEqual([r.pushed, r.pulled], [0, 0]); }

  // ---- both edit the same item before syncing: the later edit wins, on both ----
  await sleep(5);
  let a = phone.q(); a.find((x) => x.quo_no === 'Q-1').total = 111; phone.ls.set('quo-list:sarah@wfc.com', a); await phone.mark();
  await sleep(60);
  let b = laptop.q(); b.find((x) => x.quo_no === 'Q-1').total = 222; laptop.ls.set('quo-list:sarah@wfc.com', b); await laptop.mark();
  await laptop.sync(); await phone.sync(); await laptop.sync();
  assert.strictEqual(phone.q().find((x) => x.quo_no === 'Q-1').total, 222, 'the later edit (laptop) wins');
  assert.strictEqual(laptop.q().find((x) => x.quo_no === 'Q-1').total, 222);
  // ...whichever device happens to sync first: it is the time of the edit that counts (a phone that was offline all day does not overwrite a later edit)
  await sleep(5);
  a = phone.q(); a.find((x) => x.quo_no === 'Q-1').total = 333; phone.ls.set('quo-list:sarah@wfc.com', a); await phone.mark();
  await sleep(60);
  b = laptop.q(); b.find((x) => x.quo_no === 'Q-1').total = 444; laptop.ls.set('quo-list:sarah@wfc.com', b); await laptop.mark();
  await sleep(60); await phone.sync(); await laptop.sync(); await phone.sync();      // the phone, which edited FIRST, syncs first and then last
  assert.strictEqual(phone.q().find((x) => x.quo_no === 'Q-1').total, 444, 'the edit made later wins, not the sync made later');
  assert.strictEqual(laptop.q().find((x) => x.quo_no === 'Q-1').total, 444);

  // ---- a clock that is 10 minutes fast does not win unfairly: it learns the inbox's time at its first visit ----
  const fast = device('sarah@wfc.com', 10 * 60 * 1000); await fast.sync();
  await sleep(5); a = phone.q(); a.find((x) => x.quo_no === 'Q-1').total = 666; phone.ls.set('quo-list:sarah@wfc.com', a); await phone.mark(); await phone.sync();
  await sleep(60); b = fast.q(); b.find((x) => x.quo_no === 'Q-1').total = 777; fast.ls.set('quo-list:sarah@wfc.com', b); await fast.mark(); await fast.sync();   // really later
  await phone.sync(); assert.strictEqual(phone.q().find((x) => x.quo_no === 'Q-1').total, 777, 'really-later wins');
  await sleep(60); a = phone.q(); a.find((x) => x.quo_no === 'Q-1').total = 888; phone.ls.set('quo-list:sarah@wfc.com', a); await phone.mark(); await phone.sync();
  await fast.sync(); assert.strictEqual(fast.q().find((x) => x.quo_no === 'Q-1').total, 888, 'and a fast clock does not keep winning');

  // ---- single objects (profile, company details): the newest save wins as a whole ----
  await sleep(5); laptop.ls.set('cards-me:sarah@wfc.com', { name: 'Sarah Lim', phone: '999', title: 'Manager' }); await laptop.sync(); await phone.sync();
  assert.deepStrictEqual(phone.ls.get('cards-me:sarah@wfc.com'), { name: 'Sarah Lim', phone: '999', title: 'Manager' });

  // ---- clients: an edit, a second photo, and a delete ----
  await sleep(5);
  const c = phone.contacts.get('c-1'); c.notes = 'likes robots'; c.back = { type: 'image/jpeg', data: 'back-bytes' }; phone.contacts.set('c-1', c);
  await phone.sync(); await laptop.sync();
  assert.strictEqual(laptop.contacts.get('c-1').notes, 'likes robots');
  assert.strictEqual(laptop.contacts.get('c-1').back.data, 'back-bytes', 'the back of the card came across');
  for (const dev of [phone, laptop, phone]) { r = await dev.sync(); assert.deepStrictEqual([r.pushed, r.pulled], [0, 0], 'photos do not bounce'); }
  await sleep(5); laptop.contacts.delete('c-1'); await laptop.sync(); await phone.sync();
  assert.strictEqual(phone.contacts.has('c-1'), false, 'a deleted client goes from every device');
  const myFolder = [...folders.values()].find((f) => f.name === 'sarah@wfc.com');
  assert.deepStrictEqual(myFolder.files.filter((f) => !f.trashed).map((f) => f.name), ['data.json'], 'and its photos are removed from Drive');

  // ---- a device that lost its local data (but kept its sync record) gets everything back instead of deleting it everywhere ----
  laptop.ls.set('quo-list:sarah@wfc.com', laptop.q().concat([Object.assign({ id: 50 }, quote('Q-X', 1)), Object.assign({ id: 51 }, quote('Q-Y', 2))])); await laptop.sync(); await phone.sync();
  const before = laptop.q().length; assert.ok(before >= 3);
  laptop.ls.set('quo-list:sarah@wfc.com', []);
  r = await laptop.sync(); assert.strictEqual(laptop.q().length, before, 'restored from the cloud');
  await phone.sync(); assert.strictEqual(phone.q().length, before, 'and nothing was deleted on the other device');

  // ---- a new device signs in later: it gets everything ----
  const tablet = device('sarah@wfc.com'); await tablet.sync();
  assert.strictEqual(tablet.q().length, before); assert.strictEqual(tablet.ls.get('quo-clients:sarah@wfc.com').length, 1);

  // ---- people are kept apart ----
  const amy = device('amy@wfc.com'); await amy.sync();
  assert.deepStrictEqual([amy.q().length, amy.ls.get('cards-me:amy@wfc.com')], [0, null], 'Amy sees none of Sarah\'s data');
  amy.ls.set('quo-list:amy@wfc.com', [Object.assign({ id: 1 }, quote('A-1', 5))]); await amy.sync(); await phone.sync();
  assert.ok(!phone.q().some((x) => x.quo_no === 'A-1'), 'and Sarah none of Amy\'s');
  const amyFolder = [...folders.values()].find((f) => f.name === 'amy@wfc.com'); assert.ok(amyFolder, 'each person has a folder');
  // somebody else's session cannot be pointed at another person's folder: the folder comes from the token
  assert.strictEqual(serve({ action: 'sync', token: amy.token, since: 0, push: {}, email: 'sarah@wfc.com' }).pull.quotes.length, 1);

  // ---- the quick "has anything changed?" check every device asks every few seconds ----
  await phone.sync(); await laptop.sync();
  const pingOf = (dev) => serve({ action: 'syncPing', token: dev.token });
  assert.ok(phone.meta.ver && phone.meta.ver !== '', 'a sync brings back the inbox\'s number for this person\'s data');
  assert.strictEqual(pingOf(phone).ver, phone.meta.ver, 'nothing new: the same number this device already saw');
  assert.strictEqual(pingOf(laptop).ver, laptop.meta.ver);
  await sleep(5); const qv = phone.q(); qv.find((x) => x.quo_no === 'Q-1').total = 9001; phone.ls.set('quo-list:sarah@wfc.com', qv); await phone.mark(); await phone.sync();
  assert.strictEqual(pingOf(phone).ver, phone.meta.ver, 'the device that made the change is already up to date');
  assert.notStrictEqual(pingOf(laptop).ver, laptop.meta.ver, 'the other device sees a different number, so it does a full sync');
  await laptop.sync(); assert.strictEqual(pingOf(laptop).ver, laptop.meta.ver); assert.strictEqual(laptop.q().find((x) => x.quo_no === 'Q-1').total, 9001);
  const readsBefore = propReads; for (let i = 0; i < 25; i++) pingOf(phone);
  assert.strictEqual(propReads, readsBefore, 'once warm, 25 checks read no script settings at all (only the cache)');
  cache.clear(); assert.strictEqual(pingOf(phone).ver, '', 'cache emptied: the answer is "unknown", which makes the device do a full sync');
  await phone.sync(); assert.strictEqual(pingOf(phone).ver, phone.meta.ver, 'and that full sync fills the cache again');
  assert.strictEqual(serve({ action: 'syncPing', token: 'nope' }).code, 401, 'no session, no answer');
  assert.strictEqual(serve({ action: 'syncPing' }).code, 401);
  const forged = phone.token.split('.')[0] + '.' + 'AAAA'; assert.strictEqual(serve({ action: 'syncPing', token: forged }).code, 401, 'a forged session is refused');

  // ---- bad requests are refused ----
  assert.strictEqual(serve({ action: 'sync', token: 'nope', push: {} }).code, 401, 'no session, no sync');
  assert.strictEqual(serve({ action: 'syncPhotoGet', token: phone.token, id: '../x', which: 'front' }).ok, false);
  assert.strictEqual(serve({ action: 'syncPhotoGet', token: phone.token, id: 'nothing-here', which: 'front' }).code, 404);
  const big = { action: 'sync', token: phone.token, since: 0, push: { quotes: [{ uid: 'big', at: Date.now(), doc: { x: 'y'.repeat(500000) } }] } };
  assert.match(serve(big).error, /too big/);
  assert.strictEqual(serve({ action: 'sync', token: phone.token, since: 0, push: { evil: [{ uid: 'a', at: 1, doc: {} }] } }).ok, true, 'an unknown collection is ignored');

  // ---- turned-off account: sync stops with a 401 ----
  sandbox.adminAccounts_({ action: 'adminSetAccount', email: 'amy@wfc.com', status: 'off' }, sandbox.PropertiesService.getScriptProperties());
  await assert.rejects(amy.sync(), (e) => e.code === 401);

  // ---- a failed sync changes nothing here: the next one carries on ----
  const flaky = device('sarah@wfc.com'); await flaky.sync();
  flaky.ls.set('quo-list:sarah@wfc.com', flaky.q().concat([Object.assign({ id: 99 }, quote('F-1', 1))]));
  const keep = JSON.stringify(flaky.meta); const tok = flaky.token; flaky.token = 'broken';
  await assert.rejects(flaky.sync()); assert.strictEqual(JSON.stringify(flaky.meta), keep, 'the sync record is untouched by a failed run');
  flaky.token = tok; r = await flaky.sync(); assert.strictEqual(r.pushed, 1); await phone.sync(); assert.ok(phone.q().some((x) => x.quo_no === 'F-1'));

  // ---- projects (docs/inbox-projects.gs): one shared list; editors see all, others only the projects they are on ----
  const P = sandbox.PropertiesService.getScriptProperties();
  adminMake('pm@wfc.com', 'Pat'); adminMake('tech@wfc.com', 'Tom');
  const pm = signIn('pm@wfc.com'), tech = signIn('tech@wfc.com');
  const pj = (token, action, extra) => serve(Object.assign({ action, token }, extra));
  r = pj(pm, 'projects'); assert.deepStrictEqual([r.ok, r.canEdit, r.projects.length], [true, true, 0], 'every account starts able to edit, the list starts empty');
  assert.ok(sandbox.accList_(P).every((a) => a.pm === true), 'the admin page sees everyone ticked');
  assert.ok(!r.people.some((x) => x.email === 'amy@wfc.com'), 'a turned-off account is not offered as a project person');
  r = pj(pm, 'projectSave', { project: { id: 'proj-0001', name: '  AMR for Fujimoto ', client: 'Fujimoto', status: 'In progress', meeting: 1767000000000, remarks: 'Site survey done', people: ['TECH@wfc.com', 'ghost@wfc.com', 'tech@wfc.com'] } });
  assert.deepStrictEqual(r.projects[0].people, ['tech@wfc.com'], 'people are real accounts, once each, any capitals');
  assert.deepStrictEqual([r.projects[0].name, r.projects[0].updatedBy, r.projects[0].createdBy], ['AMR for Fujimoto', 'pm@wfc.com', 'pm@wfc.com']);
  pj(pm, 'projectSave', { project: { id: 'proj-0002', name: 'Internal AI pilot', status: 'Nonsense' } });
  r = pj(pm, 'projects'); assert.strictEqual(r.projects.length, 2); assert.strictEqual(r.projects.find((p) => p.id === 'proj-0002').status, 'Planning', 'an unknown status becomes Planning');
  assert.match(pj(pm, 'projectSave', { project: { id: 'proj-0003', name: ' ' } }).error, /project name/);
  assert.strictEqual(pj(pm, 'projectSave', { project: { id: '../x', name: 'A' } }).ok, false);
  // the admin unticks Tom: he sees only his project and cannot change anything
  sandbox.adminAccounts_({ action: 'adminSetAccount', email: 'tech@wfc.com', pm: false }, P);
  assert.strictEqual(sandbox.accList_(P).find((a) => a.email === 'tech@wfc.com').pm, false);
  r = pj(tech, 'projects'); assert.deepStrictEqual([r.canEdit, r.projects.map((p) => p.id)], [false, ['proj-0001']], 'a viewer sees only the projects they are on');
  assert.strictEqual(r.people.find((x) => x.email === 'pm@wfc.com').name, 'Pat', 'and the names of the people on them');
  assert.strictEqual(pj(tech, 'projectSave', { project: { id: 'proj-0001', name: 'Hijack' } }).code, 403, 'a viewer cannot save');
  assert.strictEqual(pj(tech, 'projectDelete', { id: 'proj-0001' }).code, 403, 'or delete');
  assert.strictEqual(pj(tech, 'projects').ok, true, 'unticking does not sign anyone out');
  // tasks, notes and the timeline (the timeline is written by the inbox only)
  const one = (token) => pj(token, 'projects').projects.find((p) => p.id === 'proj-0001');
  assert.deepStrictEqual(one(pm).log.map((e) => e.k), ['created'], 'a new project starts its timeline');
  r = pj(pm, 'projectTask', { id: 'proj-0001', op: 'add', task: { id: 'task-0001', title: 'Send the floor plan', who: 'tech@wfc.com', due: '2026-12-20' } });
  assert.deepStrictEqual(one(pm).tasks.map((t) => [t.title, t.who, t.due, t.done]), [['Send the floor plan', 'tech@wfc.com', '2026-12-20', false]]);
  pj(pm, 'projectTask', { id: 'proj-0001', op: 'add', task: { id: 'task-0002', title: 'Book the site visit', who: 'pm@wfc.com' } });
  assert.match(pj(pm, 'projectTask', { id: 'proj-0001', op: 'add', task: { id: 'task-0003', title: ' ' } }).error, /what needs doing/);
  assert.match(pj(pm, 'projectTask', { id: 'proj-0001', op: 'add', task: { id: 'task-0003', title: 'X', who: 'ghost@wfc.com' } }).error, /no account/);
  assert.match(pj(pm, 'projectTask', { id: 'proj-0001', op: 'add', task: { id: 'task-0003', title: 'X', due: '20 Dec' } }).error, /due date/);
  assert.strictEqual(pj(tech, 'projectTask', { id: 'proj-0001', op: 'add', task: { id: 'task-0003', title: 'Mine' } }).code, 403, 'a viewer cannot add tasks');
  assert.strictEqual(pj(tech, 'projectTask', { id: 'proj-0001', op: 'done', taskId: 'task-0002' }).code, 403, 'or tick someone else\'s');
  r = pj(tech, 'projectTask', { id: 'proj-0001', op: 'done', taskId: 'task-0001' });
  assert.strictEqual(r.projects[0].tasks.find((t) => t.id === 'task-0001').done, true, 'but ticks their own');
  r = pj(tech, 'projectNote', { id: 'proj-0001', text: '  Floor plan sent by email.  ' });
  assert.deepStrictEqual(r.projects[0].log.slice(-2).map((e) => [e.k, e.by, e.what || e.text]), [['task', 'tech@wfc.com', 'done'], ['note', 'tech@wfc.com', 'Floor plan sent by email.']], 'a person on the project adds notes');
  assert.match(pj(tech, 'projectNote', { id: 'proj-0001', text: '' }).error, /note first/);
  assert.strictEqual(pj(tech, 'projectNote', { id: 'proj-0002', text: 'sneaky' }).code, 404, 'nobody writes on a project they are not on');
  assert.strictEqual(pj(tech, 'projectTask', { id: 'proj-0002', op: 'done', taskId: 'x' }).code, 404);
  // a task for someone not yet on the project puts them on it, so they can see it
  pj(pm, 'projectTask', { id: 'proj-0002', op: 'add', task: { id: 'task-0009', title: 'Quote the pilot', who: 'tech@wfc.com' } });
  assert.deepStrictEqual(pj(tech, 'projects').projects.map((p) => p.id).sort(), ['proj-0001', 'proj-0002']);
  // saving the details logs what changed, and keeps the tasks and the timeline
  r = pj(pm, 'projectSave', { project: { id: 'proj-0001', name: 'AMR for Fujimoto Sdn Bhd', client: 'Fujimoto', status: 'On hold', meeting: 1767100000000, remarks: 'Site survey done', people: ['tech@wfc.com'] } });      // Pat was put on it by their task; taken off here
  const p1 = one(pm), last = p1.log.slice(-4);
  assert.deepStrictEqual(last.map((e) => e.k), ['status', 'meeting', 'people', 'edit']);
  assert.deepStrictEqual([last[0].from, last[0].to, last[1].from, last[1].to, last[2].removed, last[3].fields], ['In progress', 'On hold', 1767000000000, 1767100000000, ['pm@wfc.com'], ['name']]);
  assert.strictEqual(p1.tasks.length, 2, 'the tasks are kept when the details are saved');
  assert.ok(p1.log.some((e) => e.k === 'note'), 'and so are the notes');
  pj(pm, 'projectSave', { project: Object.assign({}, p1, { log: [{ k: 'note', text: 'forged' }], tasks: [] }) });
  assert.ok(!one(pm).log.some((e) => e.text === 'forged') && one(pm).tasks.length === 2, 'the page cannot write the timeline or the tasks through a save');
  r = pj(pm, 'projectTask', { id: 'proj-0001', op: 'remove', taskId: 'task-0002' });
  assert.deepStrictEqual(one(pm).tasks.map((t) => t.id), ['task-0001']); assert.strictEqual(one(pm).log.slice(-1)[0].what, 'removed');
  // an edit keeps who made it; a delete is gone for everyone
  const made = pj(pm, 'projects').projects.find((p) => p.id === 'proj-0001').created;
  r = pj(pm, 'projectSave', { project: { id: 'proj-0001', name: 'AMR for Fujimoto', status: 'Done', people: ['tech@wfc.com'] } });
  assert.deepStrictEqual([r.projects.find((p) => p.id === 'proj-0001').created, r.projects.find((p) => p.id === 'proj-0001').status], [made, 'Done']);
  pj(pm, 'projectDelete', { id: 'proj-0001' }); assert.deepStrictEqual(pj(tech, 'projects').projects.map((p) => p.id), ['proj-0002'], 'the deleted project is gone for everyone');
  assert.strictEqual(pj(pm, 'projectDelete', { id: 'proj-0001' }).code, 404);
  assert.strictEqual(pj('nope', 'projects').code, 401, 'no session, no projects');
  const root = [...folders.values()].find((f) => f.name === 'Flow data');
  assert.ok(root.files.some((f) => f.name === 'projects.json'), 'kept as one file in the Flow data folder');

  // ---- appointments (docs/inbox-appointments.gs): the maker invites colleagues, they answer, the quick check tells them ----
  adminMake('ann@wfc.com', 'Ann'); const ann = signIn('ann@wfc.com');
  const ap = (token, action, extra) => serve(Object.assign({ action, token }, extra));
  const inv = (token) => serve({ action: 'syncPing', token }).inv;
  const stamp0 = { tech: inv(tech), ann: inv(ann) };
  const at = Date.now() + 2 * 864e5;
  r = ap(pm, 'apptSave', { appt: { id: 'appt-0001', title: ' Site visit ', when: at, place: 'Fujimoto office', remarks: 'Bring the floor plan.', invitees: ['TECH@wfc.com', 'pm@wfc.com', 'ghost@wfc.com', 'tech@wfc.com'] } });
  assert.deepStrictEqual(r.appts[0].invitees.map((x) => [x.email, x.reply]), [['tech@wfc.com', 'pending']], 'invitees are real accounts, once each, never the maker');
  assert.deepStrictEqual([r.appts[0].title, r.appts[0].by, r.me], ['Site visit', 'pm@wfc.com', 'pm@wfc.com']);
  assert.notStrictEqual(inv(tech), stamp0.tech, 'the invitee\'s quick check has a new stamp, so their Flow fetches the appointments');
  assert.strictEqual(inv(ann), stamp0.ann, 'someone not invited is not disturbed');
  assert.deepStrictEqual(ap(ann, 'appts').appts, [], 'and does not see it');
  assert.strictEqual(ap(tech, 'appts').appts[0].remarks, 'Bring the floor plan.', 'the invitee sees it, remarks included');
  assert.match(ap(pm, 'apptSave', { appt: { id: 'appt-0002', title: 'X', when: at, invitees: [] } }).error, /at least one/);
  assert.match(ap(pm, 'apptSave', { appt: { id: 'appt-0002', title: ' ', when: at, invitees: ['tech@wfc.com'] } }).error, /title/);
  assert.match(ap(pm, 'apptSave', { appt: { id: 'appt-0002', title: 'X', when: 'soon', invitees: ['tech@wfc.com'] } }).error, /date and time/);
  // answering
  assert.strictEqual(ap(ann, 'apptReply', { id: 'appt-0001', reply: 'yes' }).code, 404, 'nobody answers an invitation they did not get');
  assert.strictEqual(ap(pm, 'apptReply', { id: 'appt-0001', reply: 'yes' }).code, 403, 'the maker does not answer their own');
  assert.match(ap(tech, 'apptReply', { id: 'appt-0001', reply: 'maybe' }).error, /Going/);
  const pmStamp = inv(pm);
  r = ap(tech, 'apptReply', { id: 'appt-0001', reply: 'yes' });
  assert.strictEqual(r.appts[0].invitees[0].reply, 'yes');
  assert.notStrictEqual(inv(pm), pmStamp, 'the maker hears about the answer');
  // changes: only the maker; the same time keeps the answers, a new time asks again; adding Ann tells Ann
  assert.strictEqual(ap(tech, 'apptSave', { appt: { id: 'appt-0001', title: 'Mine now', when: at, invitees: ['pm@wfc.com'] } }).code, 403);
  r = ap(pm, 'apptSave', { appt: { id: 'appt-0001', title: 'Site visit', when: at, place: 'Fujimoto office', remarks: 'Bring the floor plan and the quote.', invitees: ['tech@wfc.com', 'ann@wfc.com'] } });
  assert.deepStrictEqual(r.appts[0].invitees.map((x) => x.reply), ['yes', 'pending'], 'new remarks keep the answers');
  assert.notStrictEqual(inv(ann), stamp0.ann, 'Ann, newly invited, gets a stamp');
  r = ap(pm, 'apptSave', { appt: { id: 'appt-0001', title: 'Site visit', when: at + 36e5, place: 'Fujimoto office', invitees: ['tech@wfc.com', 'ann@wfc.com'] } });
  assert.deepStrictEqual(r.appts[0].invitees.map((x) => x.reply), ['pending', 'pending'], 'a new time asks everyone again');
  r = ap(pm, 'apptSave', { appt: { id: 'appt-0001', title: 'Site visit', when: at + 36e5, place: 'Fujimoto office', invitees: ['tech@wfc.com'] } });
  assert.deepStrictEqual(ap(ann, 'appts').appts, [], 'someone taken off no longer sees it');
  // cancelling
  assert.strictEqual(ap(tech, 'apptCancel', { id: 'appt-0001' }).code, 403, 'only the maker cancels');
  r = ap(pm, 'apptCancel', { id: 'appt-0001' }); assert.ok(r.appts[0].cancelled > 0);
  assert.ok(ap(tech, 'appts').appts[0].cancelled > 0, 'the invitee sees it cancelled');
  assert.match(ap(tech, 'apptReply', { id: 'appt-0001', reply: 'yes' }).error, /cancelled/);
  assert.match(ap(pm, 'apptSave', { appt: { id: 'appt-0001', title: 'Again', when: at, invitees: ['tech@wfc.com'] } }).error, /cancelled/);
  // old ones are dropped on the next change
  ap(pm, 'apptSave', { appt: { id: 'appt-old1', title: 'Long ago', when: Date.now() - 40 * 864e5, invitees: ['tech@wfc.com'] } });
  r = ap(pm, 'apptSave', { appt: { id: 'appt-0003', title: 'Next week', when: at, invitees: ['tech@wfc.com'] } });
  assert.ok(!r.appts.some((a) => a.id === 'appt-old1') && r.appts.some((a) => a.id === 'appt-0003'), 'more than 30 days past is dropped');
  assert.strictEqual(ap('nope', 'appts').code, 401, 'no session, no appointments');
  assert.ok(root.files.some((f) => f.name === 'appointments.json') && root.files.some((f) => f.name === 'projects.json'), 'both kept as files in Flow data');

  console.log('sync.test.js: all checks passed');
})().catch((e) => { console.error(e); process.exit(1); });
