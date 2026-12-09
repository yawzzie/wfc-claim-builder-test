/* Flow: the admin page. Open it by adding #/admin to the address. It asks for the admin code; the inbox (the company's Google script) checks the code and
   does the work, so nothing here is a lock by itself: a wrong code gets "no" from the inbox, whatever this page shows.
   It sets the company Claude key (kept inside the inbox; the phones never see it) and the team's daily limit. Staff do not see the Claude panel at all.
   "This device" only decides whether the Claude button and menu item show on this device (js/aipanel.js reads flow-admin). */
(function (root) {
  'use strict';
  const doc = root.document; if (!doc) return;
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  let dlg = null, code = '', status = null, msg = '', bad = false, busy = false;
  let accounts = null;                         // the staff accounts (null: the inbox has no account functions yet)
  const ALPHA = 'abcdefghjkmnpqrstuvwxyz23456789';             // no look-alike letters, so a password can be read out over the phone
  const gen = () => { const b = new Uint32Array(10); (root.crypto || {}).getRandomValues && root.crypto.getRandomValues(b); return Array.from(b, (x) => ALPHA[x % ALPHA.length]).join(''); };
  let form = { name: '', email: '', pw: gen() };

  const flag = (on) => { try { if (on) root.localStorage.setItem('flow-admin', '1'); else root.localStorage.removeItem('flow-admin'); } catch (e) { /* storage blocked */ } if (root.AiPanel) root.AiPanel.refresh(); };
  const api = () => (root.FlowDashApi ? root.FlowDashApi() : '');
  const plain = (e) => {
    const m = (e && e.message) || String(e);
    return /unknown action|not supported|no such action/i.test(m) ? 'The inbox does not have the admin functions yet. Add the admin script (docs/inbox-admin.gs) to it and deploy it again.' : m;
  };
  const say = (m, isBad) => { msg = m || ''; bad = !!isBad; draw(); };

  function claudeLine(c) {
    if (!c || !c.set) return '<span class="ad-pill off">No key set</span> The company connection is off, so photos are read on each phone only.';
    const used = c.limit ? ` &middot; used today ${esc(c.usedToday || 0)} of ${esc(c.limit)}` : '';
    return `<span class="ad-pill on">Connected</span> Key ending ${esc(c.last4 || '····')}${c.model ? ` &middot; ${esc(c.model)}` : ''}${used}`;
  }
  function accountsHtml() {
    if (!accounts) return '<h3>Staff accounts</h3><p class="ad-note">The inbox has no account functions yet. Add docs/inbox-accounts.gs to it and deploy again.</p>';
    const rows = accounts.length ? accounts.map((a) => `<li class="ad-acc${a.status === 'off' ? ' off' : ''}">
        <div class="ad-who"><b>${esc(a.name || a.email)}</b><span>${esc(a.email)}${a.status === 'off' ? ' &middot; turned off' : ''}</span></div>
        <div class="ad-acts"><button class="link" type="button" data-a="resetpw" data-e="${esc(a.email)}">New password</button>
        <button class="link" type="button" data-a="toggle" data-e="${esc(a.email)}" data-s="${a.status === 'off' ? 'active' : 'off'}">${a.status === 'off' ? 'Turn on' : 'Turn off'}</button>
        <button class="link bad" type="button" data-a="remove" data-e="${esc(a.email)}">Remove</button></div></li>`).join('') : '<li class="ad-none">No accounts yet. Add the first one below.</li>';
    return `<h3>Staff accounts</h3><p class="ad-note">Staff sign in to Flow with the email and password you set here.</p>
      <ul class="ad-accs">${rows}</ul>
      <div class="ad-add"><label class="ad-f">Name<input type="text" id="adName" autocomplete="off" value="${esc(form.name)}" placeholder="e.g. Sarah Lim"></label>
      <label class="ad-f">Email<input type="email" id="adEmail" autocomplete="off" spellcheck="false" value="${esc(form.email)}" placeholder="sarah@company.com"></label>
      <label class="ad-f">Password<span class="ad-pw"><input type="text" id="adPw" autocomplete="off" spellcheck="false" value="${esc(form.pw)}"><button class="ghost" type="button" data-a="genpw">Make one</button></span></label>
      <div class="ad-row"><button class="primary" type="button" data-a="addacc"${busy ? ' disabled' : ''}>Create account</button></div></div>`;
  }
  function draw() {
    if (!dlg) return;
    const m = msg ? `<p class="ad-msg ${bad ? 'bad' : 'ok'}" role="status">${esc(msg)}</p>` : '';
    const body = !status
      ? `<p class="ad-note">Enter the admin code to manage the company settings.</p>${m}
         ${api() ? '' : `<label class="ad-f">Inbox address<input type="text" id="adApi" autocomplete="off" spellcheck="false" placeholder="https://script.google.com/macros/s/…/exec"></label>
         <p class="ad-note">This copy of Flow has no inbox address (a test copy has none on purpose). Paste it once to try the admin page and sign-in here; it stays on this device.</p>`}
         <label class="ad-f">Admin code<input type="password" id="adCode" autocomplete="off" spellcheck="false"></label>`
      : `${m}<h3>Company Claude connection</h3><p class="ad-line">${claudeLine(status.claude)}</p>
         <label class="ad-f">New key<input type="password" id="adKey" autocomplete="off" spellcheck="false" placeholder="Paste the key here"></label>
         <div class="ad-row"><button class="primary" type="button" data-a="setkey"${busy ? ' disabled' : ''}>${busy ? 'Testing…' : 'Save and test'}</button></div>
         <h3>Daily limit for the whole team</h3>
         <label class="ad-f">Calls a day<input type="text" id="adLimit" inputmode="numeric" value="${esc((status.claude && status.claude.limit) || '')}" placeholder="e.g. 300"></label>
         <div class="ad-row"><button class="ghost" type="button" data-a="setlimit"${busy ? ' disabled' : ''}>Save limit</button></div>
         ${accountsHtml()}
         <h3>Flow settings</h3>
         <p class="ad-note">Save folder, email greeting and sign-off, receipt reading, public holidays, and the Google, Microsoft and dashboard connections.</p>
         <div class="ad-row"><button class="ghost" type="button" data-a="settings">Open Flow settings</button></div>
         <h3>This device</h3>
         <p class="ad-note">A key of your own, for testing on this device only. It is not shared.</p>
         <div class="ad-row"><button class="ghost" type="button" data-a="device">Open the Claude panel</button></div>`;
    const foot = status
      ? '<button class="ghost" type="button" data-a="lock">Lock admin</button><button class="primary" type="button" data-a="close">Done</button>'
      : `<button class="primary" type="button" data-a="unlock"${busy ? ' disabled' : ''}>${busy ? 'Checking…' : 'Unlock'}</button><button class="ghost" type="button" data-a="close">Cancel</button>`;
    dlg.innerHTML = `<div class="ad-h"><h2>Admin</h2><button class="ad-x" type="button" data-a="close" aria-label="Close"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div><div class="ad-b">${body}</div><div class="ad-foot">${foot}</div>`;
  }

  async function call(action, extra) {
    if (!api()) throw new Error('This copy of Flow has no inbox address, so there is nothing to manage.');
    return root.Accounts.admin(api(), action, code, extra);
  }
  async function run(fn) { if (busy) return; busy = true; draw(); try { await fn(); } catch (e) { say(plain(e), true); } busy = false; draw(); }

  const ACT = {
    close: () => dlg.close(),
    unlock: () => {
      const c = (dlg.querySelector('#adCode').value || '').trim(); if (!c) return say('Enter the admin code.', true);      // read the box before run() redraws the dialog
      const box = dlg.querySelector('#adApi');
      if (box) {                                          // a copy without an inbox address: take one, but only a Google script address (the code goes there)
        const a = (box.value || '').trim();
        if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(a)) return say('That is not an inbox address. It looks like https://script.google.com/macros/s/…/exec', true);
        if (root.FlowSetDashApi) root.FlowSetDashApi(a);
      }
      run(async () => {
        code = c; try { status = await call('adminStatus'); } catch (e) { code = ''; throw e; }
        flag(true); msg = '';
        try { accounts = (await call('adminAccounts')).accounts; } catch (e) { accounts = null; }          // an inbox without the account functions: the section says so
      });
    },
    genpw: () => { form.name = dlg.querySelector('#adName').value; form.email = dlg.querySelector('#adEmail').value; form.pw = gen(); draw(); },
    addacc: () => {
      form = { name: dlg.querySelector('#adName').value.trim(), email: dlg.querySelector('#adEmail').value.trim(), pw: dlg.querySelector('#adPw').value };      // read before run() redraws
      const made = form;
      run(async () => {
        accounts = (await call('adminCreateAccount', { name: made.name, email: made.email, password: made.pw })).accounts;
        form = { name: '', email: '', pw: gen() };
        say(`Account made. Give them this now, it is not shown again: ${made.email.toLowerCase()} / ${made.pw}`, false);
      });
    },
    resetpw: (el) => {
      const email = el.dataset.e, pw = gen();
      run(async () => { accounts = (await call('adminResetPassword', { email, password: pw })).accounts; say(`New password for ${email}: ${pw} (they are signed out everywhere; it is not shown again)`, false); });
    },
    toggle: (el) => { const email = el.dataset.e, s = el.dataset.s; run(async () => { accounts = (await call('adminSetAccount', { email, status: s })).accounts; say(`${email} is ${s === 'off' ? 'turned off and signed out' : 'turned on'}.`, false); }); },
    remove: (el) => {
      const email = el.dataset.e; if (!root.confirm(`Remove the account for ${email}? They can no longer sign in.`)) return;
      run(async () => { accounts = (await call('adminSetAccount', { email, status: 'removed' })).accounts; say(`${email} was removed.`, false); });
    },
    setkey: () => {
      const key = (dlg.querySelector('#adKey').value || '').trim(); if (!key) return say('Paste the key first.', true);
      run(async () => { status = await call('adminSetClaudeKey', { key }); say('Saved. The company connection is working.', false); });
    },
    setlimit: () => {
      const n = Number((dlg.querySelector('#adLimit').value || '').replace(/D/g, '')); if (!(n > 0)) return say('Enter a number of calls a day.', true);
      run(async () => { status = await call('adminSetLimit', { limit: n }); say('Limit saved.', false); });
    },
    settings: () => { dlg.close(); if (root.FlowOpenSettings) root.FlowOpenSettings(); },
    device: () => { dlg.close(); const b = doc.getElementById('btnAi'); if (b) b.click(); },
    lock: () => { code = ''; status = null; accounts = null; msg = ''; flag(false); dlg.close(); },
  };

  function open() {
    if (!root.Accounts || !root.Accounts.admin) return;
    if (!dlg) {
      dlg = doc.createElement('dialog'); dlg.className = 'ad-dlg'; doc.body.append(dlg);
      dlg.addEventListener('click', (e) => { if (e.target === dlg) return dlg.close(); const a = e.target.closest('[data-a]'); if (a && ACT[a.dataset.a]) ACT[a.dataset.a](a); });
      dlg.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.id === 'adCode') { e.preventDefault(); ACT.unlock(); } });
      dlg.addEventListener('close', () => { msg = ''; });
    }
    draw(); if (!dlg.open) dlg.showModal();
    const f = dlg.querySelector('#adCode'); if (f) f.focus();
  }

  /* #/admin opens the page and puts the address back to where the person was */
  let before = '#/home';
  function check() {
    if (root.location.hash === '#/admin') { root.location.hash = before; open(); } else if (root.location.hash) before = root.location.hash;
  }
  root.addEventListener('hashchange', check);
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', check); else check();
  root.AdminPanel = { open };
})(typeof window !== 'undefined' ? window : this);
