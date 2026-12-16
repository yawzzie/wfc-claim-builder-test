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
for (const f of ['inbox-accounts.gs', 'inbox-sync.gs', 'inbox-projects.gs', 'inbox-appointments.gs', 'inbox-todos.gs']) vm.runInContext(fs.readFileSync(__dirname + '/../docs/' + f, 'utf8'), sandbox);
const plain = (v) => JSON.parse(JSON.stringify(v));
/* what route_ does: run one action, answer { ok:false, error, code } for a refusal */
function serve(body) {
  const fn = { login: 'login_', sync: 'sync_', syncPing: 'syncPing_', syncPhotoPut: 'syncPhotoPut_', syncPhotoGet: 'syncPhotoGet_', projects: 'projects_', projectSave: 'projects_', projectDelete: 'projects_', projectNote: 'projects_', projectTask: 'projects_', projectMove: 'projects_', projectLog: 'projects_', me: 'me_', appts: 'appts_', apptSave: 'appts_', apptReply: 'appts_', apptCancel: 'appts_', todos: 'todos_', todoSave: 'todos_', todoSeen: 'todos_', todoDelete: 'todos_' }[body.action];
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

  // ---- projects (docs/inbox-projects.gs): WFC editors see and change all; everyone on a project, freelancers too, works on its tasks and remarks ----
  const P = sandbox.PropertiesService.getScriptProperties(), Projects = require('../js/projects.js');
  const admin = (o) => sandbox.adminAccounts_(Object.assign({ password: 'long-enough-1' }, o), P);
  adminMake('pm@wfc.com', 'Pat'); adminMake('tech@wfc.com', 'Tom');
  admin({ action: 'adminCreateAccount', email: 'ali@free.com', name: 'Ali', free: true }); admin({ action: 'adminCreateAccount', email: 'bea@free.com', name: 'Bea', free: true });
  const pm = signIn('pm@wfc.com'), tech = signIn('tech@wfc.com'), ali = signIn('ali@free.com'), bea = signIn('bea@free.com');
  assert.deepStrictEqual(plain(sandbox.accList_(P)).filter((a) => a.free).map((a) => a.email), ['ali@free.com', 'bea@free.com'], 'the admin page knows who is a freelancer');
  assert.strictEqual(serve({ action: 'login', email: 'ali@free.com', password: 'long-enough-1' }).user.free, true, 'and so does their own Flow');
  const pj = (token, action, extra) => serve(Object.assign({ action, token }, extra)), ID = 'proj-0001', emails = (x) => x.people.map((p) => p.email).sort();

  // a project from before remarks, checklists and comments is read as it is now; nothing written is lost
  const root = [...folders.values()].find((f) => f.name === 'Flow data');
  root.createFile('projects.json', JSON.stringify({ items: { 'proj-old1': { id: 'proj-old1', name: 'Old one', client: 'C', status: 'In progress', meeting: 1767000000000, remarks: 'Survey done', people: ['tech@wfc.com'], created: 5, createdBy: 'pm@wfc.com', updated: 9, updatedBy: 'pm@wfc.com',
    tasks: [{ id: 'task-old1', title: 'Plan', who: 'tech@wfc.com', due: '', done: true }, { id: 'task-old2', title: 'Quote', who: '', due: '2026-12-20', done: false }], log: [{ k: 'created', t: 5, by: 'pm@wfc.com' }, { k: 'note', t: 7, by: 'tech@wfc.com', text: 'Called them' }] } } }), 'application/json');
  r = pj(pm, 'projects'); const o = r.projects[0];
  assert.deepStrictEqual(o.notes.map((n) => [n.text, n.by]), [['Survey done', 'pm@wfc.com'], ['Called them', 'tech@wfc.com']], 'the old remarks and notes are the remarks now');
  assert.deepStrictEqual(o.tasks.map((t) => [t.title, t.status, t.got]), [['Plan', 'Done', true], ['Quote', 'To do', true]]); assert.strictEqual(o.meeting, 1767000000000);
  assert.ok(!('log' in o) && !('remarks' in o), 'the log does not travel with the list');
  assert.deepStrictEqual(pj(pm, 'projectLog', { id: 'proj-old1' }).log.map((e) => e.k), ['created']);
  pj(pm, 'projectMove', { id: 'proj-old1', status: 'On hold' });
  assert.deepStrictEqual(pj(pm, 'projects').projects[0].notes.map((n) => n.text), ['Survey done', 'Called them'], 'and stay so once saved'); pj(pm, 'projectDelete', { id: 'proj-old1' });

  // the page shows a change before the inbox answers: both must come to the same projects (times are compared as set or not set)
  const TIMES = ['t', 'created', 'updated', 'doneAt'];
  const tidy = (v) => (Array.isArray(v) ? v.map(tidy) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([n]) => n !== 'done' || 'text' in v).sort().map(([n, x]) => [n, TIMES.includes(n) ? !!x : n === 'seen' ? Object.keys(x).sort() : tidy(x)])) : v);
  const did = (token, action, extra, why) => {
    const before = pj(token, 'projects'), d = pj(token, action, extra);
    assert.ok(d.ok, why + ': ' + d.error); assert.deepStrictEqual(tidy(Projects.apply(before, Object.assign({ action }, extra)).projects), tidy(d.projects), why); return d;
  };
  const heard = (token) => serve({ action: 'syncPing', token }).proj, proj = (token, id) => pj(token, 'projects').projects.find((p) => p.id === (id || ID));
  r = did(pm, 'projectSave', { make: 1, project: { id: ID, name: 'AMR for Fujimoto', client: 'Fujimoto', people: ['tech@wfc.com', 'ali@free.com'] } }, 'a new project');
  assert.deepStrictEqual([r.canEdit, r.free, r.projects[0].status, r.projects[0].createdBy], [true, false, 'Planning', 'pm@wfc.com']);
  r = pj(pm, 'projectSave', { make: 1, project: { id: 'proj-0002', name: '  Internal pilot ', people: ['TECH@wfc.com', 'ghost@wfc.com', 'tech@wfc.com'] } });
  assert.deepStrictEqual([r.projects[1].name, r.projects[1].people], ['Internal pilot', ['tech@wfc.com']], 'people are real accounts, once each, any capitals');
  assert.match(pj(pm, 'projectSave', { make: 1, project: { id: 'proj-0003', name: ' ' } }).error, /project name/);
  assert.strictEqual(pj(pm, 'projectSave', { make: 1, project: { id: '../x', name: 'A' } }).ok, false);
  assert.strictEqual(pj(pm, 'projectSave', { project: { id: 'proj-0404', name: 'Back again' } }).code, 404, 'renaming a deleted project does not bring it back');
  assert.deepStrictEqual(r.people.filter((x) => x.free).map((x) => x.email), ['ali@free.com', 'bea@free.com'], 'WFC sees who is a freelancer');
  assert.ok(!r.people.some((x) => x.email === 'amy@wfc.com'), 'a turned-off account is not offered');

  // who sees and may do what
  admin({ action: 'adminSetAccount', email: 'tech@wfc.com', pm: false });
  r = pj(tech, 'projects'); assert.deepStrictEqual([r.canEdit, r.projects.length], [false, 2], 'WFC staff without the tick see the projects they are on');
  r = pj(ali, 'projects'); assert.deepStrictEqual([r.canEdit, r.free, r.projects.map((p) => p.id)], [false, true, [ID]], 'a freelancer sees only theirs, whatever the tick says');
  assert.ok(!emails(r).includes('bea@free.com') && emails(r).includes('ali@free.com') && emails(r).includes('pm@wfc.com'), 'and never the freelancers of other projects');
  assert.deepStrictEqual(pj(bea, 'projects').projects, []);
  for (const t of [tech, ali]) {
    assert.strictEqual(pj(t, 'projectSave', { project: { id: ID, name: 'Hijack' } }).code, 403, 'the details are for WFC project managers');
    assert.strictEqual(pj(t, 'projectSave', { make: 1, project: { id: 'proj-0009', name: 'Mine' } }).code, 403, 'so is making one'); assert.strictEqual(pj(t, 'projectDelete', { id: ID }).code, 403);
  }
  assert.strictEqual(pj(ali, 'projectLog', { id: ID }).code, 403, 'the activity log is for WFC'); assert.strictEqual(pj(tech, 'projectLog', { id: ID }).ok, true);
  for (const [a, x] of [['projectTask', { op: 'add', task: { id: 'task-0099', title: 'x' } }], ['projectNote', { note: { id: 'note-0099', text: 'x' } }], ['projectMove', { status: 'Done' }], ['projectLog', {}]]) {
    assert.ok(pj(bea, a, Object.assign({ id: ID }, x)).code >= 403, 'someone not on it cannot ' + a);
  }

  // tasks: everyone on the project
  const T = (token, op, extra, why) => did(token, 'projectTask', Object.assign({ id: ID, op }, extra), why), tsk = (token, id) => proj(token).tasks.find((t) => t.id === id);
  T(ali, 'add', { task: { id: 'task-0001', title: 'Send the floor plan' } }, 'a freelancer adds a task');
  assert.strictEqual(proj(pm).status, 'Planning', 'adding one does not start the project');
  const aliHeard = heard(ali), beaHeard = heard(bea);
  T(pm, 'set', { task: { id: 'task-0001', who: 'ali@free.com', due: '2026-12-20', notes: 'A3, with the door sizes' } }, 'WFC gives it to them with a date and a description');
  assert.deepStrictEqual([tsk(ali, 'task-0001').whoBy, tsk(ali, 'task-0001').got], ['pm@wfc.com', false], 'new for them');
  assert.notStrictEqual(heard(ali), aliHeard, 'their Flow hears about it'); assert.strictEqual(heard(bea), beaHeard, 'nobody else does');
  const pmHeard = heard(pm); T(ali, 'got', { taskId: 'task-0001' }, 'they have seen it'); assert.strictEqual(heard(pm), pmHeard, 'which disturbs nobody');
  T(ali, 'item', { taskId: 'task-0001', item: { id: 'item-0001', text: 'Measure the door' } }, 'a checklist item'); T(pm, 'item', { taskId: 'task-0001', item: { id: 'item-0002', text: 'Photo of the lift' } }, 'and another, from someone else');
  assert.strictEqual(proj(pm).status, 'Planning');
  r = T(ali, 'item', { taskId: 'task-0001', item: { id: 'item-0001', done: true } }, 'ticked'); assert.strictEqual(r.projects[0].status, 'In progress', 'ticking the checklist moves the project to In progress');
  T(ali, 'item', { taskId: 'task-0001', item: { id: 'item-0002', drop: 1 } }, 'taken off'); did(ali, 'projectMove', { id: ID, status: 'On hold' }, 'a freelancer moves it on the board');
  r = T(tech, 'set', { task: { id: 'task-0001', status: 'Done' } }, 'finishing a task'); assert.strictEqual(r.projects.find((p) => p.id === ID).status, 'In progress', 'starts it again'); assert.ok(tsk(pm, 'task-0001').doneAt > 0);
  T(tech, 'set', { task: { id: 'task-0001', status: 'To do' } }, 'and reopening it');
  assert.strictEqual(pj(ali, 'projectTask', { id: ID, op: 'set', task: { id: 'task-0001', who: 'tech@wfc.com' } }).code, 403, 'a freelancer does not hand work to others');
  T(ali, 'add', { task: { id: 'task-0002', title: 'Book the lift', who: 'ali@free.com' } }, 'but takes one themselves'); T(tech, 'set', { task: { id: 'task-0002', who: 'tech@wfc.com' } }, 'WFC does hand over');
  assert.strictEqual(pj(ali, 'projectTask', { id: ID, op: 'set', task: { id: 'task-0002', who: '' } }).code, 403, 'and a freelancer does not take it away again');
  for (const [task, re] of [[{ title: ' ' }, /what needs doing/], [{ title: 'X', who: 'ghost@wfc.com' }, /no account/], [{ title: 'X', due: '20 Dec' }, /due date/]]) assert.match(pj(pm, 'projectTask', { id: ID, op: 'add', task: Object.assign({ id: 'task-0003' }, task) }).error, re);
  pj(pm, 'projectTask', { id: 'proj-0002', op: 'add', task: { id: 'task-0009', title: 'Quote the pilot', who: 'bea@free.com' } });
  assert.deepStrictEqual(pj(bea, 'projects').projects.map((p) => p.id), ['proj-0002'], 'a task for someone not yet on the project puts them on it, so they can see it');

  // comments and issues
  T(ali, 'say', { taskId: 'task-0001', say: { id: 'talk-0001', text: 'The door is 80 cm, the robot needs 90.', issue: true } }, 'an issue');
  const alert = (token, me) => Projects.alerts(tsk(token, 'task-0001'), me);
  assert.deepStrictEqual(alert(pm, 'pm@wfc.com'), { n: 1, fresh: 1, issues: 1 }); assert.strictEqual(alert(ali, 'ali@free.com').fresh, 0, 'not new for the writer');
  T(pm, 'seen', { taskId: 'task-0001' }, 'read'); assert.strictEqual(alert(pm, 'pm@wfc.com').fresh, 0, 'on every device'); await sleep(3);
  T(pm, 'say', { taskId: 'task-0001', say: { id: 'talk-0002', text: 'Use the side door.' } }, 'a comment'); T(pm, 'solve', { taskId: 'task-0001', sayId: 'talk-0001', solved: true }, 'solved');
  assert.deepStrictEqual(alert(ali, 'ali@free.com'), { n: 2, fresh: 1, issues: 0 });
  pj(pm, 'projectTask', { id: ID, op: 'say', taskId: 'task-0001', say: { id: 'talk-0002', text: 'Use the side door.' } }); assert.strictEqual(tsk(pm, 'task-0001').talk.length, 2, 'sent twice (a lost connection) is there once');
  assert.match(pj(pm, 'projectTask', { id: ID, op: 'say', taskId: 'task-0001', say: { id: 'talk-0003', text: ' ' } }).error, /comment first/);

  // remarks
  const rem = { id: ID, note: { id: 'note-0001', text: 'Client wants the demo in January.' } }; did(ali, 'projectNote', rem, 'a remark'); pj(ali, 'projectNote', rem);
  assert.deepStrictEqual(proj(pm).notes.map((n) => [n.by, n.text]), [['ali@free.com', 'Client wants the demo in January.']]);
  assert.strictEqual(pj(pm, 'projectNote', { id: ID, drop: 'note-0001' }).code, 403, 'only the writer takes it back'); did(ali, 'projectNote', { id: ID, drop: 'note-0001' }, 'taken back');
  assert.match(pj(ali, 'projectNote', { id: ID, note: { id: 'note-0002', text: '' } }).error, /remark first/);

  // the details, and what the log says
  did(pm, 'projectSave', { project: { id: ID, name: 'AMR for Fujimoto Sdn Bhd', client: 'Fujimoto' } }, 'a new name'); assert.strictEqual(proj(pm).tasks.length, 2, 'the tasks are kept');
  pj(pm, 'projectSave', { project: { id: ID, name: 'AMR for Fujimoto', tasks: [], notes: [{ text: 'forged' }], log: [], createdBy: 'ali@free.com' } });
  assert.deepStrictEqual([proj(pm).tasks.length, proj(pm).notes.length, proj(pm).createdBy], [2, 0, 'pm@wfc.com'], 'a save changes nothing but the details');
  const log = pj(tech, 'projectLog', { id: ID }).log; assert.ok(['created', 'task', 'status', 'edit'].every((k) => log.some((e) => e.k === k)));
  assert.ok(log.some((e) => e.what === 'ticked' && e.title === 'Measure the door') && log.some((e) => e.what === 'issue') && !log.some((e) => e.k === 'note'));
  assert.strictEqual(pj(ali, 'projectTask', { id: ID, op: 'remove', taskId: 'task-0001' }).ok, true, 'a freelancer removes a task they made');
  pj(pm, 'projectTask', { id: ID, op: 'add', task: { id: 'task-0010', title: 'From WFC' } }); assert.strictEqual(pj(ali, 'projectTask', { id: ID, op: 'remove', taskId: 'task-0010' }).code, 403, 'not one of someone else');
  did(pm, 'projectSave', { project: { id: ID, people: ['tech@wfc.com'] } }, 'off the project'); assert.deepStrictEqual(pj(ali, 'projects').projects, [], 'and it is gone for them');
  // an older page (no "make", every detail, done/undone) keeps working
  r = pj(pm, 'projectSave', { project: { id: 'proj-0005', name: 'From an older page', client: '', status: 'On hold', meeting: null, remarks: '', people: [] } }); assert.strictEqual(r.projects.find((p) => p.id === 'proj-0005').status, 'On hold');
  assert.strictEqual(pj(pm, 'projectTask', { id: ID, op: 'done', taskId: 'task-0010' }).projects.find((p) => p.id === ID).tasks.find((t) => t.id === 'task-0010').done, true);
  pj(pm, 'projectDelete', { id: 'proj-0005' }); assert.strictEqual(pj(pm, 'projectDelete', { id: 'proj-0005' }).code, 404); assert.strictEqual(pj('nope', 'projects').code, 401, 'no session, no projects');
  // the admin changes their mind about someone: Flow hears it at its next start, nobody is signed out
  admin({ action: 'adminSetAccount', email: 'bea@free.com', free: false }); assert.strictEqual(serve({ action: 'me', token: bea }).user.free, false); admin({ action: 'adminSetAccount', email: 'bea@free.com', free: true });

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
  r = ap(pm, 'apptSave', { appt: { id: 'appt-0009', title: 'Just me', when: at, invitees: [] } });
  assert.deepStrictEqual(r.appts.find((a) => a.id === 'appt-0009').invitees, [], 'inviting is optional: an appointment for myself');
  assert.ok(!ap(tech, 'appts').appts.some((a) => a.id === 'appt-0009'), 'which nobody else sees');
  ap(pm, 'apptCancel', { id: 'appt-0009' });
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

  // one made from a project shows there, for everyone on it; a freelancer answers but does not make or cancel
  const Appts = require('../js/appts.js'); pj(pm, 'projectSave', { project: { id: ID, people: ['tech@wfc.com', 'ali@free.com'] } });
  const short = (list) => list.map((a) => [a.id, a.title, a.when, a.place, a.remarks, a.by, a.project || '', !!a.cancelled, a.invitees.map((x) => [x.email, x.reply])]);
  const agree = (token, op, why) => { const was = ap(token, 'appts'), d = ap(token, op.action, op); assert.ok(d.ok, why + ': ' + d.error); assert.deepStrictEqual(short(Appts.apply(was, op).appts), short(d.appts), why); return d; };
  const meet = { id: 'appt-0100', title: 'Fujimoto: AMR', when: at, place: '', remarks: '', invitees: ['ali@free.com'], project: ID };
  agree(pm, { action: 'apptSave', appt: meet }, 'from a project');
  assert.deepStrictEqual(proj(tech).meetings, { 'appt-0100': { when: at, title: 'Fujimoto: AMR' } }, 'the next meeting, also for someone not invited'); assert.ok(!ap(tech, 'appts').appts.some((a) => a.id === 'appt-0100'));
  agree(ali, { action: 'apptReply', id: 'appt-0100', reply: 'yes' }, 'the freelancer is going');
  assert.strictEqual(ap(ali, 'apptSave', { appt: { id: 'appt-0101', title: 'Mine', when: at, invitees: [] } }).code, 403); assert.strictEqual(ap(ali, 'apptCancel', { id: 'appt-0100' }).code, 403);
  assert.ok(!emails(ap(ali, 'appts')).includes('bea@free.com'), 'and does not see other freelancers');
  agree(pm, { action: 'apptSave', appt: Object.assign({}, meet, { when: at + 36e5, project: '' }) }, 'moved: asked again'); assert.strictEqual(proj(pm).meetings['appt-0100'].when, at + 36e5, 'and moved in the project');
  agree(pm, { action: 'apptCancel', id: 'appt-0100' }, 'cancelled'); assert.deepStrictEqual(proj(pm).meetings, {}, 'and gone from the project');

  // ---- the to-do list (docs/inbox-todos.gs): my own tasks; inviting someone puts the same task on their list ----
  const Todos = require('../js/todos.js');
  const ping = (token) => serve({ action: 'syncPing', token }).todo, pinged = { tech: ping(tech), ann: ping(ann) };
  const save = (token, id, todo, extra) => ap(token, 'todoSave', Object.assign({ todo: Object.assign({ id }, todo) }, extra));
  r = save(pm, 'todo-0001', { title: ' Order the cable ' }, { make: 1 });
  assert.deepStrictEqual(r.todos.map((t) => [t.title, t.status, t.by, t.who]), [['Order the cable', 'To do', 'pm@wfc.com', []]]);
  assert.deepStrictEqual(ap(tech, 'todos').todos, [], 'a task is private until someone is invited');
  assert.strictEqual(ping(tech), pinged.tech, 'and nobody is disturbed');
  assert.strictEqual(save(tech, 'todo-0001', { title: 'Mine now' }).code, 404, 'someone not on it cannot change it');
  assert.strictEqual(save(tech, 'todo-0001', { title: 'Mine now' }, { make: 1 }).code, 404, 'nor take it over by making it again');
  assert.match(save(pm, 'todo-0002', { title: '  ' }, { make: 1 }).error, /what needs doing/);
  assert.strictEqual(save(pm, 'todo-0404', { status: 'Done' }).code, 404, 'a task that is gone is not made again by ticking it');
  // the page shows a change before the inbox answers: both must come to the same task
  const same = (list) => list.map((t) => ({ id: t.id, title: t.title, notes: t.notes, due: t.due, status: t.status, by: t.by, who: t.who.map((p) => [p.email, p.by]), done: !!t.doneAt, updatedBy: t.updatedBy }));
  let here = r.todos; const both = (token, me, op, why) => { const d = ap(token, op.action, op); assert.ok(d.ok, why + ': ' + d.error); here = Todos.apply(here, op, me); assert.deepStrictEqual(same(here), same(d.todos), why); here = d.todos; return d; };
  r = both(pm, 'pm@wfc.com', { action: 'todoSave', todo: { id: 'todo-0001', due: '2026-12-20', notes: 'Cat 6' }, add: ['tech@wfc.com', 'pm@wfc.com', 'tech@wfc.com'] }, 'a date, notes and an invitation');
  assert.deepStrictEqual(r.todos[0].who.map((p) => [p.email, p.by]), [['tech@wfc.com', 'pm@wfc.com']], 'once each, never the maker');
  assert.deepStrictEqual(save(pm, 'todo-0001', {}, { add: ['ghost@wfc.com'] }).todos[0].who.length, 1, 'only real accounts');
  assert.notStrictEqual(ping(tech), pinged.tech, 'the invited person\'s quick check has a new stamp');
  assert.strictEqual(ping(ann), pinged.ann, 'nobody else\'s has');
  assert.deepStrictEqual(ap(tech, 'todos').todos.map((t) => [t.title, t.due, t.notes]), [['Order the cable', '2026-12-20', 'Cat 6']], 'and it is on their list');
  const pmPing = ping(pm); here = ap(tech, 'todos').todos;
  r = both(tech, 'tech@wfc.com', { action: 'todoSave', todo: { id: 'todo-0001', status: 'Done' } }, 'an invited person finishes it');
  assert.ok(r.todos[0].doneAt > 0); assert.notStrictEqual(ping(pm), pmPing, 'the maker hears about it');
  both(tech, 'tech@wfc.com', { action: 'todoSave', todo: { id: 'todo-0001', status: 'Doing' } }, 'and reopens it');
  both(tech, 'tech@wfc.com', { action: 'todoSave', todo: { id: 'todo-0001' }, add: ['ann@wfc.com'] }, 'and invites someone else');
  assert.strictEqual(save(tech, 'todo-0001', {}, { drop: ['ann@wfc.com'] }).code, 403, 'but does not take others off');
  assert.strictEqual(ap(tech, 'todoDelete', { id: 'todo-0001' }).code, 403, 'or delete it');
  r = both(tech, 'tech@wfc.com', { action: 'todoSave', todo: { id: 'todo-0001' }, drop: ['tech@wfc.com'] }, 'they take themselves off');
  assert.deepStrictEqual(r.todos, []);
  assert.deepStrictEqual(ap(pm, 'todos').todos[0].who.map((p) => p.email), ['ann@wfc.com']);
  assert.match(save(pm, 'todo-0001', { due: '20 Dec' }).error, /due date/); assert.match(save(pm, 'todo-0001', { status: 'Later' }).error, /list/);
  assert.deepStrictEqual([ap(pm, 'todos').todos[0].due, ap(pm, 'todos').todos[0].status], ['2026-12-20', 'Doing'], 'a refused save changes nothing');
  here = ap(pm, 'todos').todos; both(pm, 'pm@wfc.com', { action: 'todoDelete', id: 'todo-0001' }, 'the maker deletes it');
  assert.deepStrictEqual(ap(ann, 'todos').todos, [], 'for everyone');
  assert.strictEqual(ap('nope', 'todos').code, 401, 'no session, no list');
  save(pm, 'todo-0010', { title: 'Sign the form' }, { make: 1, add: ['ali@free.com'] }); assert.strictEqual(Todos.unseen(ap(ali, 'todos').todos, 'ali@free.com').length, 1);
  ap(ali, 'todoSeen', { ids: ['todo-0010', 'ghost'] }); assert.strictEqual(Todos.unseen(ap(ali, 'todos').todos, 'ali@free.com').length, 0, 'looked at on one device, seen on all');
  r = save(ali, 'todo-0011', { title: 'Mine' }, { make: 1, add: ['bea@free.com', 'tech@wfc.com'] });
  assert.deepStrictEqual(r.todos.find((t) => t.id === 'todo-0011').who.map((p) => p.email), ['tech@wfc.com'], 'a freelancer invites WFC, not a freelancer they share nothing with');
  assert.ok(root.files.some((f) => f.name === 'appointments.json') && root.files.some((f) => f.name === 'projects.json'), 'both kept as files in Flow data');

  console.log('sync.test.js: all checks passed');
})().catch((e) => { console.error(e); process.exit(1); });
