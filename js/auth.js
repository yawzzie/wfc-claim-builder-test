/* Who is using the page: the login page's memory. For convenience (the right "From" and the right draft button), not security: the claim is built
   on the person's own PC either way, and only the name and email are kept, never a token or a password.
   Two places: this browser tab (sessionStorage: a refresh does not ask again, closing the tab signs out) and, when the person ticks "Keep me signed in",
   this device (localStorage, 30 days from the last visit, so the next visit goes straight in).
   provider: 'account' (email and password, made by the admin on the Flow Admin site). Nothing else is a login any more: an older Google, Microsoft or
   "without signing in" login is ignored, so the person is asked to sign in with an account.
   An 'account' login also keeps its session token (signed by the inbox, it ends after 30 days, when the password changes or when the account is turned off). */
(function (root) {
  'use strict';
  const KEY = 'wfc-login', KEEP = 'wfc-login-keep', PREF = 'wfc-login-keep-pref';
  const DAYS = 30;

  const store = (kind) => { try { return root[kind] || null; } catch (e) { return null; } };      // private browsing can refuse storage: the page still works
  const read = (kind, key) => { try { const s = store(kind); return s ? JSON.parse(s.getItem(key)) : null; } catch (e) { return null; } };
  const write = (kind, key, v) => { try { const s = store(kind); if (s) s.setItem(key, JSON.stringify(v)); } catch (e) { /* nothing kept */ } };
  const drop = (kind, key) => { try { const s = store(kind); if (s) s.removeItem(key); } catch (e) { /* nothing kept */ } };

  // a stored login is only a login when it has the right shape
  function clean(u) {
    if (u && u.provider === 'account' && /@/.test(u.email || '') && u.token) return Object.assign({ provider: 'account', email: u.email, name: u.name || '', token: String(u.token) }, u.free ? { free: true } : null);          // free: a freelancer, who sees only Project management
    return null;
  }

  function get() {
    const tab = clean(read('sessionStorage', KEY));
    if (tab) return tab;
    const kept = read('localStorage', KEEP);
    if (kept && typeof kept.at === 'number' && Date.now() - kept.at < DAYS * 864e5) {
      const u = clean(kept.user);
      if (u) { write('localStorage', KEEP, { user: u, at: Date.now() }); write('sessionStorage', KEY, u); return u; }       // each visit renews the 30 days
    }
    if (kept) drop('localStorage', KEEP);                                                    // expired or unreadable
    return null;
  }
  // keep = true also remembers it on this device; false forgets any earlier memory of it
  function set(u, keep) {
    write('sessionStorage', KEY, u);
    if (keep && clean(u)) write('localStorage', KEEP, { user: u, at: Date.now() }); else drop('localStorage', KEEP);
  }
  function clear() { drop('sessionStorage', KEY); drop('localStorage', KEEP); }

  // the tick box on the login page: on the first visit it is ticked, afterwards it stays as the person left it
  function keepPref() { const v = read('localStorage', PREF); return v === null || v === undefined ? true : !!v; }
  function setKeepPref(on) { write('localStorage', PREF, !!on); }

  function signOut() {
    clear();
    if (root.Gmail && root.Gmail.forget) root.Gmail.forget();
    if (root.Outlook && root.Outlook.forget) root.Outlook.forget();
  }

  // WFC staff or freelancer, when the admin changed it after this person signed in
  function setFree(free) {
    const put = (u) => { const n = Object.assign({}, u); delete n.free; return free ? Object.assign(n, { free: true }) : n; };
    const u = read('sessionStorage', KEY); if (u) write('sessionStorage', KEY, put(u));
    const k = read('localStorage', KEEP); if (k && k.user) write('localStorage', KEEP, Object.assign({}, k, { user: put(k.user) }));
  }

  // a new session token after the password was changed: kept wherever the login is kept
  function setToken(token) {
    const u = read('sessionStorage', KEY); if (u && u.provider === 'account') write('sessionStorage', KEY, Object.assign({}, u, { token }));
    const k = read('localStorage', KEEP); if (k && k.user && k.user.provider === 'account') write('localStorage', KEEP, Object.assign({}, k, { user: Object.assign({}, k.user, { token }) }));
  }

  const api = { get, set, clear, signOut, keepPref, setKeepPref, setToken, setFree };
  root.Auth = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
