/* node tests/accounts.test.js - the sender that puts a saved claim on the accountant's dashboard (against a stand-in inbox) */
'use strict';
const assert = require('assert');
const Accounts = require('../js/accounts.js');

function fakeInbox(opts = {}) {
  const calls = [];
  let flaky = opts.failFirstUpload ? 1 : 0;
  const fn = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, action: body.action, body });
    assert.strictEqual(init.method, 'POST');
    assert.ok(/^text\/plain/.test(init.headers['Content-Type']), 'must stay a simple request (no pre-flight)');
    const reply = (obj, status = 200) => ({ status, json: async () => obj });
    if (body.action === 'submit') return opts.refuseSubmit ? reply({ ok: false, error: 'The claim has no lines.' }) : reply({ ok: true, id: '2026-10_a', token: 'tok' });
    if (body.action === 'upload') {
      if (flaky-- > 0) throw new TypeError('Failed to fetch');
      if (opts.refuseUpload) return reply({ ok: false, error: 'The file is too big.' });
      return reply({ ok: true });
    }
    if (body.action === 'finish') return reply({ ok: true, version: 3, files: calls.filter((c) => c.action === 'upload').length });
    return reply({ ok: false, error: 'Unknown action.' });
  };
  return { fn, calls };
}

const claim = { claimant: 'A', month: '2026-10', lines: [{ category: 'Petrol', amount: 10 }] };
const pdf = new Blob(['%PDF-1.4 hello'], { type: 'application/pdf' });
const buf = new TextEncoder().encode('statement bytes').buffer;

(async () => {
  // in order: submit, every file, finish; names, kinds and lines travel with the files; the bytes arrive intact
  let inbox = fakeInbox(); globalThis.fetch = inbox.fn;
  const seen = [];
  const r = await Accounts.send({
    api: 'http://x/api', claim, onProgress: (p) => seen.push(p.done + '/' + p.total),
    files: [{ name: 'Claim form.pdf', data: pdf, kind: 'form-pdf' }, { name: 'Receipt 01.jpg', data: buf, kind: 'receipt', line: 1 }, { name: 'raw.bin', data: new Uint8Array([1, 2, 3]) }],
    concurrency: 1,
  });
  assert.deepStrictEqual(inbox.calls.map((c) => c.action), ['submit', 'upload', 'upload', 'upload', 'finish']);
  const up = inbox.calls.filter((c) => c.action === 'upload').map((c) => c.body.file);
  assert.deepStrictEqual(up.map((f) => [f.id, f.name, f.kind, f.line]), [['f01', 'Claim form.pdf', 'form-pdf', 0], ['f02', 'Receipt 01.jpg', 'receipt', 1], ['f03', 'raw.bin', 'other', 0]]);
  assert.strictEqual(Buffer.from(up[0].data, 'base64').toString(), '%PDF-1.4 hello');
  assert.strictEqual(Buffer.from(up[1].data, 'base64').toString(), 'statement bytes');
  assert.deepStrictEqual([...Buffer.from(up[2].data, 'base64')], [1, 2, 3]);
  assert.strictEqual(up[0].mime, 'application/pdf');
  assert.ok(inbox.calls.every((c) => c.action === 'submit' || c.body.token === 'tok'), 'the token from the first call is used throughout');
  assert.deepStrictEqual(r, { id: '2026-10_a', version: 3, files: 3, skipped: [] });
  assert.strictEqual(seen[0], '0/4'); assert.strictEqual(seen[seen.length - 1], '4/4');
  assert.strictEqual(inbox.calls[0].body.token, undefined, 'no sign-in token given: none sent');
  // a signed-in person's session token goes with the claim (and with a leave form), so the inbox can record which account saved it
  inbox = fakeInbox(); globalThis.fetch = inbox.fn;
  await Accounts.send({ api: 'http://x/api', claim, token: 'SESSION', files: [] });
  assert.strictEqual(inbox.calls[0].action, 'submit'); assert.strictEqual(inbox.calls[0].body.token, 'SESSION');
  inbox = fakeInbox(); globalThis.fetch = inbox.fn;
  await Accounts.send({ api: 'http://x/api', leave: { claimant: 'A', type: 'annual', start: '2026-12-01', end: '2026-12-02', days: 2 }, token: 'SESSION', files: [] }).catch(() => {});
  assert.strictEqual(inbox.calls[0].body.token, 'SESSION', 'a leave form carries it too');
  inbox = fakeInbox(); globalThis.fetch = inbox.fn;
  console.log('  ok  submit, files, finish');

  // many files at once: all arrive, "finish" is last
  inbox = fakeInbox(); globalThis.fetch = inbox.fn;
  const many = Array.from({ length: 9 }, (_, i) => ({ name: `r${i}.jpg`, data: new Uint8Array([i]), kind: 'receipt', line: i + 1 }));
  await Accounts.send({ api: 'http://x/api', claim, files: many });
  assert.strictEqual(inbox.calls.filter((c) => c.action === 'upload').length, 9);
  assert.strictEqual(inbox.calls[inbox.calls.length - 1].action, 'finish');
  assert.deepStrictEqual(inbox.calls.filter((c) => c.action === 'upload').map((c) => c.body.file.id).sort(), many.map((_, i) => 'f' + String(i + 1).padStart(2, '0')));
  console.log('  ok  many files, finish last');

  // a file too big for the inbox is left out and named; the rest still goes
  inbox = fakeInbox(); globalThis.fetch = inbox.fn;
  const big = { name: 'huge.jpg', data: { size: Accounts.MAX_FILE + 1, arrayBuffer: async () => { throw new Error('must not be read'); } } };
  const r2 = await Accounts.send({ api: 'http://x/api', claim, files: [big, { name: 'ok.pdf', data: pdf, kind: 'form-pdf' }] });
  assert.deepStrictEqual(r2.skipped, ['huge.jpg']);
  assert.strictEqual(inbox.calls.filter((c) => c.action === 'upload').length, 1);
  console.log('  ok  too-big file left out');

  // a dropped connection is tried once more
  inbox = fakeInbox({ failFirstUpload: true }); globalThis.fetch = inbox.fn;
  await Accounts.send({ api: 'http://x/api', claim, files: [{ name: 'a.pdf', data: pdf }], concurrency: 1 });
  assert.strictEqual(inbox.calls.filter((c) => c.action === 'upload').length, 2);
  console.log('  ok  one retry');

  // the inbox saying no is passed on in its own words, with no retry
  inbox = fakeInbox({ refuseSubmit: true }); globalThis.fetch = inbox.fn;
  await assert.rejects(Accounts.send({ api: 'http://x/api', claim, files: [] }), /no lines/);
  inbox = fakeInbox({ refuseUpload: true }); globalThis.fetch = inbox.fn;
  await assert.rejects(Accounts.send({ api: 'http://x/api', claim, files: [{ name: 'a.pdf', data: pdf }] }), /too big/);
  assert.strictEqual(inbox.calls.filter((c) => c.action === 'upload').length, 1);
  assert.ok(!inbox.calls.some((c) => c.action === 'finish'), 'a claim whose upload failed is never finished');
  console.log('  ok  refusals');

  // a leave form goes the same way, as `leave` instead of `claim`
  inbox = fakeInbox(); globalThis.fetch = inbox.fn;
  const leave = { claimant: 'A', type: 'sick', start: '2026-11-05', end: '2026-11-09', days: 3, reason: 'Fever', signedOn: '2026-11-05' };
  const rl = await Accounts.send({ api: 'http://x/api', leave, files: [{ name: 'Leave.pdf', data: pdf, kind: 'form-pdf' }, { name: 'MC 1.jpg', data: new Uint8Array([9]), kind: 'mc' }], concurrency: 1 });
  assert.deepStrictEqual(inbox.calls.map((c) => c.action), ['submit', 'upload', 'upload', 'finish']);
  assert.deepStrictEqual(inbox.calls[0].body.leave, leave); assert.ok(!('claim' in inbox.calls[0].body), 'a leave form is not sent as a claim');
  assert.deepStrictEqual(inbox.calls.filter((c) => c.action === 'upload').map((c) => c.body.file.kind), ['form-pdf', 'mc']);
  assert.strictEqual(rl.version, 3);
  console.log('  ok  leave form');

  // working days of a leave application: Monday to Friday, minus public holidays
  const hol = new Map([['2026-11-10', 'Deepavali (test)']]);
  assert.strictEqual(Accounts.leaveDays('2026-11-05', '2026-11-05'), 1, 'one Thursday');
  assert.strictEqual(Accounts.leaveDays('2026-11-05', '2026-11-09'), 3, 'Thu, Fri, Mon (the weekend is not counted)');
  assert.strictEqual(Accounts.leaveDays('2026-11-07', '2026-11-08'), 0, 'a weekend alone is no working day');
  assert.strictEqual(Accounts.leaveDays('2026-11-09', '2026-11-11', hol), 2, 'a public holiday in the middle is not counted');
  assert.strictEqual(Accounts.leaveDays('2026-11-09', '2026-11-11', new Set(['2026-11-09'])), 2, 'a Set works too');
  assert.strictEqual(Accounts.leaveDays('2026-11-09', '2026-11-08'), 0, 'dates the wrong way round');
  assert.strictEqual(Accounts.leaveDays('', ''), 0);
  assert.strictEqual(Accounts.leaveDays('2026-12-30', '2027-01-04'), 4, 'over a new year: Wed, Thu, Fri, Mon');
  console.log('  ok  leave working days');

  // the admin actions: the action and the admin code go to the inbox with the rest, and a refusal comes back as an error
  const sent = [];
  globalThis.fetch = async (url, init) => { const b = JSON.parse(init.body); sent.push(b); return { status: 200, json: async () => (b.code === 'right' ? { ok: true, claude: { set: true } } : { ok: false, error: 'Wrong admin code.' }) }; };
  assert.deepStrictEqual((await Accounts.admin('http://x/api', 'adminStatus', 'right')).claude, { set: true });
  assert.deepStrictEqual(sent[0], { action: 'adminStatus', code: 'right' });
  await Accounts.admin('http://x/api', 'adminSetClaudeKey', 'right', { key: 'sk-test' });
  assert.deepStrictEqual(sent[1], { action: 'adminSetClaudeKey', code: 'right', key: 'sk-test' });
  await assert.rejects(Accounts.admin('http://x/api', 'adminStatus', 'nope'), /Wrong admin code/);
  console.log('  ok  admin actions');

  // staff accounts: sign in, check a kept session, change the password; a refusal carries its code (401 = sign in again)
  sent.length = 0;
  globalThis.fetch = async (url, init) => {
    const b = JSON.parse(init.body); sent.push(b);
    if (b.action === 'login') return { status: 200, json: async () => (b.password === 'right-pass-1' ? { ok: true, token: 'T1', user: { email: b.email, name: 'Sarah' } } : { ok: false, error: 'Wrong email or password.', code: 401 }) };
    if (b.action === 'me') return { status: 200, json: async () => (b.token === 'T1' ? { ok: true, user: { email: 'sarah@wfc.com', name: 'Sarah' } } : { ok: false, error: 'Please sign in again.', code: 401 }) };
    return { status: 200, json: async () => ({ ok: true, token: 'T2' }) };
  };
  const li = await Accounts.login('http://x/api', 'sarah@wfc.com', 'right-pass-1');
  assert.deepStrictEqual([li.token, li.user.name], ['T1', 'Sarah']);
  assert.deepStrictEqual(sent[0], { action: 'login', email: 'sarah@wfc.com', password: 'right-pass-1' });
  await assert.rejects(Accounts.login('http://x/api', 'sarah@wfc.com', 'nope'), (e) => /Wrong email or password/.test(e.message) && e.code === 401);
  assert.strictEqual((await Accounts.me('http://x/api', 'T1')).user.email, 'sarah@wfc.com');
  await assert.rejects(Accounts.me('http://x/api', 'old'), (e) => e.code === 401);
  assert.strictEqual((await Accounts.changePassword('http://x/api', 'T1', 'right-pass-1', 'new-pass-22')).token, 'T2');
  assert.deepStrictEqual(sent[sent.length - 1], { action: 'changePassword', token: 'T1', oldPassword: 'right-pass-1', newPassword: 'new-pass-22' });
  console.log('  ok  staff accounts');

  // nobody there
  globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
  await assert.rejects(Accounts.send({ api: 'http://x/api', claim, files: [] }), /couldn't connect/);
  console.log('accounts tests passed');
})().catch((e) => { console.error('FAILED:', e); process.exit(1); });
