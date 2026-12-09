/* node tests/inbox-accounts.test.js - the staff-account functions of the inbox (docs/inbox-accounts.gs), run here with stand-ins for Google's
   Utilities, PropertiesService and CacheService (the real thing only exists inside Apps Script). */
'use strict';
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const vm = require('vm');

const store = new Map(), cache = new Map();
const props = {
  getProperty: (k) => (store.has(k) ? store.get(k) : null), setProperty: (k, v) => store.set(k, String(v)),
  deleteProperty: (k) => store.delete(k), getProperties: () => Object.fromEntries(store),
};
const bytes = (v) => (typeof v === 'string' ? Buffer.from(v, 'utf8') : Buffer.from(v));
const toSigned = (buf) => Array.from(buf, (b) => (b > 127 ? b - 256 : b));          // Apps Script bytes are signed
const web = (b64) => b64.replace(/\+/g, '-').replace(/\//g, '_');
const sandbox = {
  console,
  Date,
  fail_: (m, code) => { const e = new Error(m); e.userMessage = m; e.code = code || 400; return e; },
  PropertiesService: { getScriptProperties: () => props },
  CacheService: { getScriptCache: () => ({ get: (k) => (cache.has(k) ? cache.get(k) : null), put: (k, v) => cache.set(k, v), remove: (k) => cache.delete(k) }) },
  Utilities: {
    sleep() {}, getUuid: () => crypto.randomUUID(), Charset: { UTF_8: 'UTF_8' },
    newBlob: (s) => ({ getBytes: () => toSigned(bytes(s)), getDataAsString: () => Buffer.from(s).toString('utf8') }),
    computeHmacSha256Signature: (v, k) => {
      if (typeof v !== typeof k) throw new Error('Apps Script takes (string, string) or (bytes, bytes), not a mix');
      return toSigned(crypto.createHmac('sha256', bytes(k)).update(bytes(v)).digest());
    },
    base64Encode: (b) => Buffer.from(b).toString('base64'),
    base64EncodeWebSafe: (v) => web(bytes(v).toString('base64')),
    base64DecodeWebSafe: (s) => toSigned(Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64')),
  },
};
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(__dirname + '/../docs/inbox-accounts.gs', 'utf8'), sandbox);
const plain = (v) => JSON.parse(JSON.stringify(v));      // values made inside the sandbox are from another realm
const run = (name, arg) => plain(sandbox[name](arg));
const throws = (fn, re) => assert.throws(fn, (e) => re.test(e.userMessage));
const admin = (action, extra) => plain(sandbox.adminAccounts_(Object.assign({ action }, extra), props));

// create: an account needs a good email, a name and an 8-character password; the password itself is never kept
let r = admin('adminCreateAccount', { email: ' Sarah@WFC.com ', name: 'Sarah Lim', password: 'blue-river-42' });
assert.deepStrictEqual(r.accounts.map((a) => [a.email, a.name, a.status]), [['sarah@wfc.com', 'Sarah Lim', 'active']]);
assert.ok(![...store.values()].some((v) => v.includes('blue-river-42')), 'the password is not stored');
throws(() => admin('adminCreateAccount', { email: 'sarah@wfc.com', name: 'Again', password: 'blue-river-42' }), /already has an account/);
throws(() => admin('adminCreateAccount', { email: 'nope', name: 'X', password: 'blue-river-42' }), /email address/);
throws(() => admin('adminCreateAccount', { email: 'b@wfc.com', name: '', password: 'blue-river-42' }), /their name/);
throws(() => admin('adminCreateAccount', { email: 'b@wfc.com', name: 'B', password: 'short' }), /at least 8/);

// sign in: the right password gives a session; the same email in other letters is the same account
let s = run('login_', { email: 'SARAH@wfc.com', password: 'blue-river-42' });
assert.strictEqual(s.user.email, 'sarah@wfc.com'); assert.strictEqual(s.user.name, 'Sarah Lim');
assert.deepStrictEqual(run('me_', { token: s.token }).user, s.user);
throws(() => run('login_', { email: 'sarah@wfc.com', password: 'wrong-password' }), /Wrong email or password/);
throws(() => run('login_', { email: 'nobody@wfc.com', password: 'blue-river-42' }), /Wrong email or password/);

// a damaged or forged session is refused
throws(() => run('me_', { token: s.token + 'x' }), /sign in again/);
throws(() => run('me_', { token: 'abc' }), /sign in again/);
throws(() => run('me_', {}), /sign in again/);
const [payload] = s.token.split('.');
const forged = Buffer.from(Buffer.from(payload.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString().replace('sarah@wfc.com', 'boss@wfc.com')).toString('base64');
throws(() => run('me_', { token: forged + '.' + s.token.split('.')[1] }), /sign in again/);

// five wrong tries lock that email for a while, even for the right password
for (let i = 0; i < 4; i++) throws(() => run('login_', { email: 'sarah@wfc.com', password: 'wrong-password' }), /Wrong email or password/);
throws(() => run('login_', { email: 'sarah@wfc.com', password: 'blue-river-42' }), /Too many tries/);
cache.clear();
s = run('login_', { email: 'sarah@wfc.com', password: 'blue-river-42' });

// a session ends after 30 days
const real = Date.now; Date.now = () => real() + 31 * 864e5; throws(() => run('me_', { token: s.token }), /sign in again/); Date.now = real;

// change password: needs the old one; every older session stops working, the new one works
throws(() => run('changePassword_', { token: s.token, oldPassword: 'nope-nope-1', newPassword: 'green-lake-77' }), /not right/);
throws(() => run('changePassword_', { token: s.token, oldPassword: 'blue-river-42', newPassword: 'short' }), /at least 8/);
const c = run('changePassword_', { token: s.token, oldPassword: 'blue-river-42', newPassword: 'green-lake-77' });
throws(() => run('me_', { token: s.token }), /sign in again/);
assert.strictEqual(run('me_', { token: c.token }).user.email, 'sarah@wfc.com');
throws(() => run('login_', { email: 'sarah@wfc.com', password: 'blue-river-42' }), /Wrong email or password/);
s = run('login_', { email: 'sarah@wfc.com', password: 'green-lake-77' });

// the admin resets a password: the old sessions end, the new password works
admin('adminResetPassword', { email: 'sarah@wfc.com', password: 'fresh-start-9' });
throws(() => run('me_', { token: s.token }), /sign in again/);
s = run('login_', { email: 'sarah@wfc.com', password: 'fresh-start-9' });
throws(() => admin('adminResetPassword', { email: 'ghost@wfc.com', password: 'fresh-start-9' }), /no account/);

// turn off: no sign-in and the open session ends; turn on: back again
r = admin('adminSetAccount', { email: 'sarah@wfc.com', status: 'off' }); assert.strictEqual(r.accounts[0].status, 'off');
throws(() => run('me_', { token: s.token }), /sign in again/);
throws(() => run('login_', { email: 'sarah@wfc.com', password: 'fresh-start-9' }), /Wrong email or password/);
cache.clear();
admin('adminSetAccount', { email: 'sarah@wfc.com', status: 'active' });
assert.ok(run('login_', { email: 'sarah@wfc.com', password: 'fresh-start-9' }).token);
throws(() => admin('adminSetAccount', { email: 'sarah@wfc.com', status: 'whatever' }), /Unknown status/);

// list is sorted by name; remove deletes
admin('adminCreateAccount', { email: 'amy@wfc.com', name: 'amy tan', password: 'sunny-day-123' });
assert.deepStrictEqual(admin('adminAccounts').accounts.map((a) => a.email), ['amy@wfc.com', 'sarah@wfc.com']);
r = admin('adminSetAccount', { email: 'amy@wfc.com', status: 'removed' });
assert.deepStrictEqual(r.accounts.map((a) => a.email), ['sarah@wfc.com']);
throws(() => run('login_', { email: 'amy@wfc.com', password: 'sunny-day-123' }), /Wrong email or password/);

// which account saved a claim: the email of a good session, '' for none, a forged or ended one
s = run('login_', { email: 'sarah@wfc.com', password: 'fresh-start-9' });
assert.strictEqual(run('accountOf_', s.token), 'sarah@wfc.com');
assert.strictEqual(run('accountOf_', undefined), '', 'no token: an older page');
assert.strictEqual(run('accountOf_', s.token + 'x'), '', 'a forged token records nobody');
admin('adminSetAccount', { email: 'sarah@wfc.com', status: 'off' });
assert.strictEqual(run('accountOf_', s.token), '', 'a turned-off account records nobody');
admin('adminSetAccount', { email: 'sarah@wfc.com', status: 'active' });

// the admin changes the admin code: at least 10 characters, and it is only a setting of the script
throws(() => admin('adminChangeCode', { newCode: 'short' }), /at least 10/);
throws(() => admin('adminChangeCode', { newCode: 'x'.repeat(101) }), /too long/);
assert.deepStrictEqual(admin('adminChangeCode', { newCode: 'a-long-new-admin-code' }), { ok: true });
assert.strictEqual(props.getProperty('ADMIN_CODE'), 'a-long-new-admin-code');

console.log('inbox-accounts.test.js: all checks passed');
