/* WFC Claims inbox: staff accounts for Flow. The admin makes them on Flow's admin page (#/admin); staff sign in with email and password.
   Added to the inbox's Code.gs (deployed as version 10). Needs no new setup beyond docs/inbox-admin.gs (the ADMIN_CODE script property).

   In route_, add to `known`:
        login: login_, me: me_, changePassword: changePassword_, adminAccounts: admin_, adminCreateAccount: admin_, adminResetPassword: admin_, adminSetAccount: admin_, adminChangeCode: admin_
   and to OPEN_ACTIONS (these check the password, the session or ADMIN_CODE themselves):
        login: 1, me: 1, changePassword: 1, adminAccounts: 1, adminCreateAccount: 1, adminResetPassword: 1, adminSetAccount: 1, adminChangeCode: 1
   In admin_ (docs/inbox-admin.gs), right after  cache.remove('admin-fails');  add:
        if (ACC_ADMIN[b.action]) return adminAccounts_(b, props);

   Where things are kept: one script property per account, "ACC:<email>" = { name, salt, hash, status, tv, created,
   kind ('freelance' = a freelancer: only To-do list, Projects and Appointments; missing = WFC staff), pm (false = may not edit projects) } (private to the script, not in the shared sheet).
   A password is never stored: only a salted, repeated hash of it. A session is a signed token (email, expiry, tv); changing a password or turning an account off
   raises `tv`, so every old session stops working at once. Five wrong passwords for one email lock that email for 15 minutes. */

var ACC_PREFIX = 'ACC:';
var SESSION_DAYS = 30;
var ACC_ROUNDS = 400;
var ACC_ADMIN = { adminAccounts: 1, adminCreateAccount: 1, adminResetPassword: 1, adminSetAccount: 1, adminChangeCode: 1 };

function accEmail_(s) { return String(s || '').trim().toLowerCase(); }
function accGet_(props, email) {
  var raw = props.getProperty(ACC_PREFIX + email);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (e) { return null; }
}
function accSave_(props, email, a) { props.setProperty(ACC_PREFIX + email, JSON.stringify(a)); }
function accHash_(password, salt) {
  var h = Utilities.newBlob(salt + ':' + password).getBytes(), key = Utilities.newBlob(salt).getBytes();       // bytes with bytes: the function does not mix text and bytes
  for (var i = 0; i < ACC_ROUNDS; i++) h = Utilities.computeHmacSha256Signature(h, key);
  return Utilities.base64Encode(h);
}
function pwOk_(p) {
  p = String(p == null ? '' : p);
  if (p.length < 8) throw fail_('Use at least 8 characters for the password.');
  if (p.length > 100) throw fail_('That password is too long.');
  return p;
}
function accSecret_(props) {
  var s = props.getProperty('SESSION_SECRET');
  if (!s) { s = Utilities.getUuid() + Utilities.getUuid(); props.setProperty('SESSION_SECRET', s); }
  return s;
}
function accSign_(props, payload) { return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(payload, accSecret_(props))); }
function accToken_(props, email, a) {
  var p = email + '|' + (Date.now() + SESSION_DAYS * 864e5) + '|' + (a.tv || 1);
  return Utilities.base64EncodeWebSafe(p, Utilities.Charset.UTF_8) + '.' + accSign_(props, p);
}
function accCheck_(props, token) {
  var again = function () { return fail_('Please sign in again.', 401); };
  var parts = String(token || '').split('.');
  if (parts.length !== 2) throw again();
  var p;
  try { p = Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0])).getDataAsString(); } catch (e) { throw again(); }
  if (accSign_(props, p) !== parts[1]) throw again();
  var f = p.split('|'), a = accGet_(props, f[0]);
  if (Number(f[1]) < Date.now() || !a || a.status !== 'active' || (a.tv || 1) !== Number(f[2])) throw again();
  return { email: f[0], a: a };
}

/* ---------- which account saved a claim ----------
   In submit_, right after  var claim = ...cleanLeave_/cleanClaim_...:   claim.account = accountOf_(b.token);
   finish_ copies every field of the claim into the saved record, so the record (and the dashboard's list) carries { account: 'sarah@wfc.com' }.
   The email comes from the verified session, never from what the page says; '' when there is no token (an older page) or it is no longer good. */
function accountOf_(token) {
  if (!token) return '';
  try { return accCheck_(PropertiesService.getScriptProperties(), token).email; } catch (e) { return ''; }
}

/* ---------- what staff call ---------- */
function login_(b) {
  var props = PropertiesService.getScriptProperties(), cache = CacheService.getScriptCache();
  var email = accEmail_(b.email), fk = 'login-fails:' + email;
  if (Number(cache.get(fk) || 0) >= 5) throw fail_('Too many tries. Try again in 15 minutes.', 429);
  var a = accGet_(props, email);
  if (!a || a.status !== 'active' || accHash_(String(b.password || ''), a.salt) !== a.hash) {
    cache.put(fk, String(Number(cache.get(fk) || 0) + 1), 15 * 60);
    Utilities.sleep(800);
    throw fail_('Wrong email or password.', 401);
  }
  cache.remove(fk);
  return { ok: true, token: accToken_(props, email, a), user: { email: email, name: a.name, free: a.kind === 'freelance' } };
}
function me_(b) {
  var s = accCheck_(PropertiesService.getScriptProperties(), b.token);
  return { ok: true, user: { email: s.email, name: s.a.name, free: s.a.kind === 'freelance' } };
}
function changePassword_(b) {
  var props = PropertiesService.getScriptProperties(), s = accCheck_(props, b.token);
  if (accHash_(String(b.oldPassword || ''), s.a.salt) !== s.a.hash) throw fail_('The current password is not right.', 401);
  var a = s.a;
  a.salt = Utilities.getUuid(); a.hash = accHash_(pwOk_(b.newPassword), a.salt); a.tv = (a.tv || 1) + 1;     // other devices sign out
  accSave_(props, s.email, a);
  return { ok: true, token: accToken_(props, s.email, a) };
}

/* ---------- what the admin calls (admin_ has already checked ADMIN_CODE) ---------- */
function accList_(props) {
  var all = props.getProperties(), out = [];
  Object.keys(all).forEach(function (k) {
    if (k.indexOf(ACC_PREFIX) !== 0) return;
    try { var a = JSON.parse(all[k]); out.push({ email: k.slice(ACC_PREFIX.length), name: a.name || '', status: a.status || 'active', created: a.created || '', pm: a.pm !== false, free: a.kind === 'freelance' }); } catch (e) { /* skip a damaged one */ }
  });
  out.sort(function (x, y) { return (x.name || x.email).toLowerCase() < (y.name || y.email).toLowerCase() ? -1 : 1; });
  return out;
}
/* the people someone may see and pick in Flow: WFC sees everyone; a freelancer sees WFC and the freelancers they already share something with (shared = emails) */
function flowPeople_(accounts, s, shared) {
  return accounts.filter(function (a) { return s.a.kind !== 'freelance' || !a.free || a.email === s.email || shared.indexOf(a.email) >= 0; })
    .map(function (a) { return a.free ? { email: a.email, name: a.name, free: true } : { email: a.email, name: a.name }; });
}
function adminAccounts_(b, props) {
  if (b.action === 'adminChangeCode') {                       // the admin changes the admin code (admin_ has already checked the old one)
    var nc = String(b.newCode == null ? '' : b.newCode);
    if (nc.length < 10) throw fail_('Use at least 10 characters for the admin code.');
    if (nc.length > 100) throw fail_('That admin code is too long.');
    props.setProperty('ADMIN_CODE', nc);
    return { ok: true };
  }
  var email = accEmail_(b.email), a;
  if (b.action === 'adminCreateAccount') {
    if (!/^[^\s@]+@[^\s@]+$/.test(email)) throw fail_('Enter the email address they will sign in with.');
    if (accGet_(props, email)) throw fail_('That email already has an account.');
    var name = String(b.name || '').trim().slice(0, 60);
    if (!name) throw fail_('Enter their name.');
    a = { name: name, salt: Utilities.getUuid(), tv: 1, status: 'active', created: new Date().toISOString().slice(0, 10) };
    if (b.free === true) a.kind = 'freelance';
    a.hash = accHash_(pwOk_(b.password), a.salt);
    accSave_(props, email, a);
  } else if (b.action === 'adminResetPassword') {
    a = accGet_(props, email);
    if (!a) throw fail_('There is no account for that email.');
    a.salt = Utilities.getUuid(); a.hash = accHash_(pwOk_(b.password), a.salt); a.tv = (a.tv || 1) + 1;
    accSave_(props, email, a);
  } else if (b.action === 'adminSetAccount') {
    a = accGet_(props, email);
    if (!a) throw fail_('There is no account for that email.');
    if (typeof b.pm === 'boolean') { a.pm = b.pm; accSave_(props, email, a); }       // Can edit projects (docs/inbox-projects.gs); nobody is signed out
    else if (typeof b.free === 'boolean') { if (b.free) a.kind = 'freelance'; else delete a.kind; accSave_(props, email, a); }       // WFC staff or freelancer; Flow notices at its next start
    else if (b.status === 'removed') props.deleteProperty(ACC_PREFIX + email);
    else if (b.status === 'active' || b.status === 'off') { a.status = b.status; a.tv = (a.tv || 1) + 1; accSave_(props, email, a); }
    else throw fail_('Unknown status.');
  }
  return { ok: true, accounts: accList_(props) };
}
