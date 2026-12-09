/* Flow: the Quotations function (Sales), laid out like the Quotation page of the Yutech admin dashboard: one form (client, attention, number, date, delivery,
   mark-up, tax, terms, an items table, totals, Save / Preview / print) and the saved quotations, Clients and Company details as dialogs.
   The rules live in js/quotation.js (tested in Node); this file is only the screen. Everything stays on this device: localStorage "quo-list:<email>",
   "quo-clients:<email>" and "quo-settings:<email>". Nothing is sent anywhere (the PDF and the email draft come in later steps). */
(function (root) {
  'use strict';
  const Q = root.Quotation, doc = root.document, view = doc && doc.getElementById('viewQuotes');
  if (!Q || !view) return;
  const esc = Q.esc, money = Q.money;
  const ty = (extra) => (/\btype=/.test(extra || '') ? '' : 'type="text"');          // Flow styles text, email, date and number fields: a field with no type, or a tel one, would come out unstyled
  const LABEL = { draft: 'Draft', sent: 'Sent', won: 'Won (PO received)', lost: 'Lost' };
  const S = { d: null, id: null, auto: true, list: [], clients: [], set: Q.withDefaults({}), owner: null };
  let dlg = null, D = {};                                                      // the open dialog and what it is working on

  /* ---------- kept on this device ---------- */
  const owner = () => ((root.Auth && root.Auth.get()) || {}).email || '';
  const read = (k, fallback) => { try { const v = JSON.parse(root.localStorage.getItem(k)); return v == null ? fallback : v; } catch (e) { return fallback; } };
  const write = (k, v) => { try { root.localStorage.setItem(k, JSON.stringify(v)); if (root.FlowSync) root.FlowSync.soon(); return true; } catch (e) { return false; } };
  const KL = () => 'quo-list:' + owner(), KC = () => 'quo-clients:' + owner(), KS = () => 'quo-settings:' + owner();
  const load = () => { S.list = read(KL(), []).filter((q) => q && q.data); S.clients = read(KC(), []).filter((c) => c && c.name); S.set = Q.withDefaults(read(KS(), {})); if (prof().name) S.set.signer = prof().name; };
  const rec = (id) => S.list.find((q) => q.id === Number(id));
  const clientById = (id) => S.clients.find((c) => String(c.id) === String(id));
  const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
  const logo = () => (doc.getElementById('brandLogo') || {}).src || '';
  /* the person's own name and mobile number come from Settings > Your profile (js/cards.js), not from this page */
  const prof = () => { const p = (root.Cards && root.Cards.profile && root.Cards.profile()) || {}; return { name: String(p.name || '').trim(), phone: String(p.phone || '').trim() }; };
  const FULL = 'Could not save on this device (the browser\'s storage is full or blocked).';

  /* ---------- small helpers ---------- */
  const $ = (s) => view.querySelector(s);
  let msgTimer = 0;
  function say(msg, ok) {
    if (root.Tip) return root.Tip.toast(msg, ok ? 'ok' : 'warn');
    const m = $('#qtMsg'); if (!m) return; root.clearTimeout(msgTimer);
    m.textContent = msg || ''; m.hidden = !msg; m.className = 'note ' + (ok ? 'ok' : 'warn');
    if (msg) { m.scrollIntoView({ block: 'nearest' }); if (ok) msgTimer = root.setTimeout(() => { m.hidden = true; }, 4000); }
  }
  // the number follows the client and the date until it is typed by hand
  function renumber() {
    if (!S.auto || !/^\d{4}-\d{2}-\d{2}$/.test(S.d.date)) return;
    const c = clientById(S.d.client_id);
    S.d.quo_no = Q.autoNo(c ? c.code : '', S.d.date, S.set.quo_seq);
    const el = $('[data-k=quo_no]'); if (el) el.value = S.d.quo_no;
  }
  const taxOpts = () => Q.TAXES.map((t) => `<option value="${esc(t[0])}">${esc(t[0])}</option>`).join('');
  const clientOpts = () => `<option value="">Choose the client company</option>${S.clients.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}<option value="__new">+ New client...</option>`;

  /* ---------- the page ---------- */
  function shell() {
    const tip = (t) => (root.Tip ? root.Tip.html(t) : '');
    const k = (label, key, extra) => `<label class="f">${label}<input ${ty(extra)} data-k="${key}" ${extra || ''}></label>`;
    const ta = (label, key, ph) => `<label class="f">${label}<textarea data-k="${key}" rows="2" ${ph ? `placeholder="${ph}"` : ''}></textarea></label>`;
    return `<div class="qt-wrap"><div class="qt-main"><section class="card"><h2><span id="qtTitle">New quotation</span>${tip('Quotations are kept on this phone or computer only. Prices and customer names are not sent anywhere. If the browser data is cleared, they are gone.')}<span class="qt-grow"></span>
        <div class="qt-more"><button type="button" class="qt-dots" data-act="menu" id="qtDots" aria-label="More options" aria-haspopup="menu" aria-expanded="false"><svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden="true"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></svg></button>
          <div class="qt-menu" id="qtMenu" role="menu" hidden><button type="button" role="menuitem" data-act="saved" id="qtSavedBtn">Saved quotations</button><button type="button" role="menuitem" data-act="company">Company details</button><button type="button" role="menuitem" data-act="clients">Clients</button><button type="button" role="menuitem" data-act="clear">Clear</button></div></div></h2>
      <p class="note warn" id="qtMsg" role="status" hidden></p>
      <div class="qt-fgrid qt-q1"><label class="f">Client<select data-k="client_id" id="qtClient"></select></label>${k('Attention', 'attn', 'placeholder="e.g. Mr. Fujimoto"')}${k('<span class="qt-ll">Quotation no.' + tip('Filled in for you. Type to change it, and add R at the end for a revision.') + '</span>', 'quo_no', 'autocomplete="off"')}${k('Date', 'date', 'type="date"')}</div>
      <div class="qt-fgrid qt-four"><label class="f">Delivery from<input type="text" data-k="delivery_from" inputmode="decimal" placeholder="3" autocomplete="off"></label><label class="f">Delivery to<input type="text" data-k="delivery_to" inputmode="decimal" placeholder="optional" autocomplete="off"></label><label class="f">Unit<select data-k="delivery_unit"><option value="weeks">weeks</option><option value="days">days</option></select></label>
        ${k('<span class="qt-ll">Mark-up (%)' + tip('Unit price = supplier cost + mark-up. Change it and the prices follow. The cost and the mark-up never print on the quotation.') + '</span>', 'markup', 'type="number" min="0" step="0.5"')}</div>
      <details class="qt-fold" id="qtMore"><summary>Terms and contact</summary>
        <div class="qt-fgrid"><label class="f">Currency<select data-k="currency">${Q.CURRENCIES.map((x) => `<option>${x}</option>`).join('')}</select></label>
          <label class="f">Valid for<select data-k="validity_days"><option value="7">7 days</option><option value="14">14 days</option><option value="30">30 days</option></select><small id="qtValid"></small></label><label class="f">Tax<select data-k="tax">${taxOpts()}</select></label></div>
        <div class="qt-fgrid qt-two">${k('Delivery terms', 'delivery_terms', 'list="qtDelList"')}<datalist id="qtDelList"><option value="DDP to your factory"><option value="Ex-works, Seri Kembangan"><option value="FOB"><option value="Delivery to site by us"></datalist>
          ${ta('Payment terms', 'payment_terms', 'e.g. Pre-Payment')}${ta('Warranty', 'warranty', 'e.g. 1-year warranty on manufacturing defects')}${ta('Other terms', 'other_terms')}${ta('Notes', 'notes')}</div></details>
      <div class="qt-tbl"><table class="qt-items"><thead><tr><th>#</th><th>Description</th><th>Qty</th><th>Unit</th><th class="qt-r" title="What the supplier charges per unit. Only you see it.">Cost</th><th class="qt-r">Unit price</th><th class="qt-r">Total</th><th></th></tr></thead><tbody id="qtItems"></tbody></table></div>
      <div class="qt-row"><button class="ghost qt-sm" type="button" data-act="add-item">+ Add item</button></div>
      <div class="qt-tot" id="qtTot" aria-live="polite"></div><div class="qt-internal" id="qtInt" hidden></div>
      <div class="qt-actions"><button class="primary" type="button" data-act="save">Save</button><button class="ghost" type="button" data-act="preview">Preview / print</button></div></section></div></div>`;
  }

  function fillForm() {
    $('#qtClient').innerHTML = clientOpts();
    view.querySelectorAll('[data-k]').forEach((el) => {
      const k = el.dataset.k, v = k === 'tax' ? S.d.tax_label : k === 'client_id' ? (clientById(S.d.client_id) ? S.d.client_id : '') : S.d[k];
      if (k === 'validity_days' && v && ![...el.options].some((o) => o.value === String(v))) el.add(new Option(`${v} days`, String(v)));      // an older quotation may have another number of days
      el.value = v == null ? '' : v;
    });
    $('#qtTitle').textContent = S.id ? 'Edit quotation' : 'New quotation';
    $('#qtMore').open = !!(S.d.warranty || S.d.other_terms || S.d.notes || S.d.tax_rate);          // folded unless it holds something that was written
    validNote(); renderItems(); recalc(); renderList();
  }
  const validNote = () => { const t = Q.validUntil(S.d.date, S.d.validity_days); $('#qtValid').textContent = t ? 'Valid until ' + t : ''; };

  /* the items are a table on a computer and cards on a phone (css/quotes.css): the same rows, drawn differently */
  const rowHtml = (it, i) => {
    const t = Q.splitDesc(it.desc).title;
    return `<tr data-i="${i}"><td class="qt-n" data-label="">${i + 1}</td>
      <td class="qt-dc"><button class="qt-desc${t ? '' : ' empty'}" type="button" data-act="desc"><span class="qt-dt">${esc(t || 'Add the title and description')}</span><span class="qt-de">Edit</span></button></td>
      <td data-label="Qty"><input data-f="qty" type="number" min="0" step="any" value="${esc(it.qty)}" aria-label="Quantity"></td>
      <td data-label="Unit"><input type="text" data-f="uom" value="${esc(it.uom)}" placeholder="LOT" aria-label="Unit"></td>
      <td class="qt-co" data-label="Cost (only you see this)"><input data-f="cost" type="number" min="0" step="0.01" value="${esc(it.cost == null ? '' : it.cost)}" placeholder="-" aria-label="Supplier cost per unit"></td>
      <td class="qt-pr" data-label="Unit price"><input data-f="price" type="number" min="0" step="0.01" value="${esc(it.price || '')}" placeholder="0.00" aria-label="Unit price"><button class="link qt-reset" type="button" data-act="reset" hidden>Auto price</button></td>
      <td class="qt-r qt-to" data-label="Total" data-line></td>
      <td class="qt-x"><button class="ghost qt-sm" type="button" data-act="del-item" aria-label="Remove item" ${S.d.items.length < 2 ? 'disabled' : ''}>&#10005;</button></td></tr>`;
  };
  function renderItems() { $('#qtItems').innerHTML = S.d.items.map(rowHtml).join(''); S.d.items.forEach((it, i) => paintItem(i)); }
  function paintItem(i) {
    const it = S.d.items[i], el = $(`#qtItems tr[data-i="${i}"]`); if (!el) return;
    el.querySelector('[data-line]').textContent = money(Q.n0(it.qty) * Q.n0(it.price));
    el.querySelector('.qt-reset').hidden = !(it.manual && Q.n0(it.cost) > 0);
    el.querySelector('[data-f=price]').classList.toggle('qt-auto', Q.autoOn(it));
  }
  function recalc() {
    const t = Q.totals(S.d), c = esc(S.d.currency), m = Q.internal(S.d), tot = $('#qtTot'), int = $('#qtInt');
    tot.innerHTML = `<div><span class="qt-muted">Subtotal</span><span>${c} ${money(t.sub)}</span></div>${S.d.tax_rate ? `<div><span class="qt-muted">${esc(S.d.tax_label)}</span><span>${c} ${money(t.tax)}</span></div>` : ''}<div class="qt-grand"><span>Total</span><span>${c} ${money(t.total)}</span></div>`;
    int.hidden = !m;
    if (m) int.innerHTML = `Supplier cost <b>${c} ${money(m.cost)}</b> &middot; profit <b>${c} ${money(m.profit)}</b> &middot; margin ${m.margin.toFixed(1)}% of the selling price <span class="qt-dim">(only you see this)</span>`;
    S.d.items.forEach((it, i) => paintItem(i));
  }
  /* the saved quotations are not on the page: the "Saved quotations" button opens them in a dialog */
  function renderList() {
    $('#qtSavedBtn').textContent = S.list.length ? `Saved quotations (${S.list.length})` : 'Saved quotations';
    const box = dlg && dlg.open && D.saved && dlg.querySelector('#qtList'); if (box) box.innerHTML = listHtml();
  }
  const savedDialog = () => { D = { saved: true }; modal('Saved quotations', `<div id="qtList">${listHtml()}</div>`, '<button class="ghost" type="button" data-d="close">Close</button>', true); };
  function listHtml() {
    const list = S.list.slice().sort((a, b) => String(b.created).localeCompare(String(a.created)));
    return list.length ? list.map((q) => `<div class="qt-q" data-id="${q.id}"><div class="qt-row"><b>${esc(q.quo_no)}</b><span class="qt-grow"></span><span>${esc(q.data.currency)} ${money(q.total)}</span></div>
      <div class="qt-muted">${esc(q.data.client.name || 'No client')} &middot; ${esc(Q.dmy(q.date))}</div>
      <div class="qt-row qt-acts"><select data-status aria-label="Status">${Q.STATUSES.map((s) => `<option value="${s}" ${s === q.status ? 'selected' : ''}>${esc(LABEL[s])}</option>`).join('')}</select>
        <button class="ghost qt-sm" type="button" data-act="edit">Edit</button><button class="ghost qt-sm" type="button" data-act="print">Print</button><button class="ghost qt-sm" type="button" data-act="revise" title="Copy as a new revision (adds R to the number)">Revise</button><button class="link qt-del" type="button" data-act="del" aria-label="Delete quotation">&#10005;</button></div></div>`).join('')
      : '<div class="empty-state"><span class="es-ico"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5M10 13h6M10 17h6"/></svg></span><b>Nothing saved yet</b><span>Your saved quotations will appear here.</span></div>';
  }

  /* ---------- dialogs ---------- */
  function modal(title, body, foot, wide) {
    if (!dlg) {
      dlg = doc.createElement('dialog'); doc.body.append(dlg);
      dlg.addEventListener('click', (e) => {
        if (e.target === dlg) return dlg.close();
        const a = e.target.closest('[data-d]'); if (a && DACT[a.dataset.d]) return DACT[a.dataset.d](a);
        const x = D.saved && e.target.closest('[data-act]');                    // a button in the saved list does what it does on the page; editing or revising also closes the list
        if (x && ACT[x.dataset.act]) { ACT[x.dataset.act](x); if (x.dataset.act === 'edit' || x.dataset.act === 'revise') dlg.close(); }
      });
      dlg.addEventListener('change', (e) => { const t = e.target; if (D.saved && t.hasAttribute('data-status')) { rowOf(t).status = t.value; if (!write(KL(), S.list)) say(FULL); } });
      dlg.addEventListener('close', () => { dlg.innerHTML = ''; D = {}; });
    }
    dlg.className = 'qt-dlg' + (wide ? ' wide' : '');
    dlg.innerHTML = `<div class="qt-dh"><h2>${esc(title)}</h2><button class="qt-close" type="button" data-d="close" aria-label="Close"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div><div class="qt-db">${body}</div><div class="qt-df">${foot}</div>`;
    if (!dlg.open) dlg.showModal();
  }
  const dmsg = '<p class="note warn" id="qtDmsg" role="status" hidden></p>';
  const dsay = (m) => { const e = dlg && dlg.querySelector('#qtDmsg'); if (e) { e.textContent = m; e.hidden = !m; } };
  const dval = (name) => { const e = dlg.querySelector(`[name=${name}]`); return e ? e.value : ''; };

  /* ---------- the description editor: bold, italic, underline, a box, highlight, text colour, bullets and numbers (as in the Yutech dashboard) ---------- */
  const PALETTE = ['#000000', '#7f7f7f', '#c00000', '#ff0000', '#ff9900', '#ffff00', '#92d050', '#00b050', '#00b0f0', '#0070c0', '#002060', '#7030a0'];
  const hexOf = (c) => {
    if (/^#[0-9a-f]{6}$/i.test(c || '')) return c.toLowerCase();
    const r = /rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/.exec(c || '');
    return !r || (r[4] !== undefined && +r[4] === 0) ? '' : '#' + [r[1], r[2], r[3]].map((n) => (+n).toString(16).padStart(2, '0')).join('');
  };
  const runStyle = (r) => [r.b && 'font-weight:bold', r.i && 'font-style:italic', r.u && 'text-decoration:underline', hexOf(r.c) && `color:${hexOf(r.c)}`, hexOf(r.h) && `background-color:${hexOf(r.h)}`].filter(Boolean).join(';');
  /* the editor's content for some details: plain text, or the formatted pieces */
  const editorHtml = (details, runs) => (runs && runs.length ? runs : [{ t: details }]).map((r) => {
    const h = esc(r.t).replace(/\n/g, '<br>'), inner = r.x ? `<span data-box="1" style="border:1px solid #000;padding:0 2px">${h}</span>` : h, st = runStyle(r);
    return st ? `<span style="${st}">${inner}</span>` : inner;
  }).join('');
  /* what the editor holds -> pieces of text with their marks (the shape js/quotation.js keeps and the printed sheet draws) */
  function runsFromEditor(ed) {
    const out = [];
    const marks = (n) => {
      const s = { b: false, i: false, u: false, x: false, c: '', h: '' };
      for (let e = n.parentNode; e && e !== ed; e = e.parentNode) {
        if (e.nodeType !== 1) continue;
        const st = e.style || {}, tag = e.tagName;
        if (tag === 'B' || tag === 'STRONG' || /^(bold|[6-9]00)$/.test(st.fontWeight)) s.b = true;
        if (tag === 'I' || tag === 'EM' || st.fontStyle === 'italic') s.i = true;
        if (tag === 'U' || /underline/.test(st.textDecorationLine || st.textDecoration || '')) s.u = true;
        if (e.dataset && e.dataset.box) s.x = true;
        if (!s.c && st.color) s.c = hexOf(st.color);
        if (!s.h && st.backgroundColor) s.h = hexOf(st.backgroundColor);
      }
      if (s.c === '#000000') s.c = '';                                          // black is what the paper already is
      return s;
    };
    const push = (t, s) => {
      if (!t) return;
      const run = { t }; ['b', 'i', 'u', 'x'].forEach((k) => { if (s[k]) run[k] = true; }); if (s.c) run.c = s.c; if (s.h) run.h = s.h;
      const last = out[out.length - 1];
      if (last && ['b', 'i', 'u', 'x', 'c', 'h'].every((k) => last[k] === run[k])) last.t += t; else out.push(run);
    };
    const walk = (n) => {
      if (n.nodeType === 3) return push(n.nodeValue.replace(/ /g, ' '), marks(n));
      if (n.nodeType !== 1) return;
      if (n.tagName === 'BR') return push('\n', marks(n));
      if (/^(DIV|P)$/.test(n.tagName) && out.length && !out[out.length - 1].t.endsWith('\n')) push('\n', marks(n));
      n.childNodes.forEach(walk);
    };
    ed.childNodes.forEach(walk);
    while (out.length && /^\s*$/.test(out[0].t)) out.shift();                   // no blank lines at the start, no spaces or blank lines at the end
    if (out.length) out[0].t = out[0].t.replace(/^(\s*\n)+/, '');
    while (out.length && /^\s*$/.test(out[out.length - 1].t)) out.pop();
    if (out.length) out[out.length - 1].t = out[out.length - 1].t.replace(/\s+$/, '');
    return out;
  }
  /* a box around the selected text (again to take it away) */
  function toggleBox(ed) {
    const sel = root.getSelection(); if (!sel.rangeCount) return;
    const r = sel.getRangeAt(0); if (!ed.contains(r.commonAncestorContainer)) return;
    const at = r.commonAncestorContainer, inBox = (at.nodeType === 1 ? at : at.parentElement).closest('[data-box]');
    if (inBox && ed.contains(inBox)) { while (inBox.firstChild) inBox.parentNode.insertBefore(inBox.firstChild, inBox); inBox.remove(); return; }
    if (r.collapsed) return;
    const span = doc.createElement('span'); span.dataset.box = '1'; span.style.cssText = 'border:1px solid #000;padding:0 2px';
    span.appendChild(r.extractContents()); r.insertNode(span);
    sel.removeAllRanges(); const nr = doc.createRange(); nr.selectNodeContents(span); sel.addRange(nr);
  }
  /* bullets and numbers: a mark typed at the start of each line the selection touches (or taken away when every line already has one of this kind) */
  function listApply(ed, kind, style, force) {
    const sel = root.getSelection();
    if (!sel.rangeCount || !ed.contains(sel.getRangeAt(0).commonAncestorContainer)) { const r0 = doc.createRange(); r0.selectNodeContents(ed); r0.collapse(false); sel.removeAllRanges(); sel.addRange(r0); }
    let parts, text;
    const scan = () => { parts = []; text = ''; (function walk(n) { if (n.nodeType === 3) { parts.push({ n, s: text.length, l: n.nodeValue.length }); text += n.nodeValue; } else if (n.nodeName === 'BR') { parts.push({ n, s: text.length, l: 1 }); text += '\n'; } else n.childNodes.forEach(walk); })(ed); };
    scan();
    const flat = (n, o) => { const r = doc.createRange(); r.setStart(ed, 0); r.setEnd(n, o); const f = r.cloneContents(); return f.textContent.length + f.querySelectorAll('br').length; };
    const rg = sel.getRangeAt(0), a = flat(rg.startContainer, rg.startOffset), b = flat(rg.endContainer, rg.endOffset);
    const spot = (pos) => {                                                     // a position in the text -> a collapsed range in the page
      const r = doc.createRange(), e = parts.find((x) => pos >= x.s && pos < x.s + (x.n.nodeType === 3 ? x.n.nodeValue.length : 1));
      if (!e) { r.selectNodeContents(ed); r.collapse(false); } else if (e.n.nodeType === 3) r.setStart(e.n, pos - e.s); else r.setStartBefore(e.n);
      r.collapse(true); return r;
    };
    const lines = []; let p = a ? text.lastIndexOf('\n', a - 1) + 1 : 0;
    for (;;) {
      const nl = text.indexOf('\n', p), end = nl < 0 ? text.length : nl;
      lines.push({ p, t: text.slice(p, end) });
      if (nl < 0 || nl + 1 > b || (nl + 1 === b && b > a)) break;
      p = nl + 1;
    }
    const todo = lines.length > 1 ? lines.filter((l) => l.t.trim()) : lines;
    const kindOf = (t) => { const m = Q.LIST_MARK.exec(t); return m ? (Q.BULLETS.includes(m[0][0]) ? 'bullet' : 'number') : ''; };
    const off = !force && todo.every((l) => kindOf(l.t) === kind);
    todo.forEach((l, k) => { l.mark = off ? '' : Q.listMark(style, k + 1) + ' '; });
    ed.focus();
    let delta = 0;
    todo.slice().reverse().forEach((l) => {                                     // from the last line up, so the earlier positions stay valid
      const old = Q.LIST_MARK.exec(l.t), len = old ? old[0].length : 0;
      if (!len && !l.mark) return;
      const r = spot(l.p), e = spot(l.p + len); if (len) r.setEnd(e.startContainer, e.startOffset);
      sel.removeAllRanges(); sel.addRange(r);
      doc.execCommand(l.mark ? 'insertText' : 'delete', false, l.mark || undefined);
      delta += l.mark.length - len;
    });
    scan();                                                                     // keep the lines selected, so the button can be pressed again (to undo, or to change the style)
    const last = todo[todo.length - 1], from = spot(todo[0].p), to = spot(last.p + last.t.length + delta);
    from.setEnd(to.startContainer, to.startOffset); sel.removeAllRanges(); sel.addRange(from);
  }
  const ICO = {
    box: '<svg class="qt-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="1"/><path d="M4 12h16M12 4v16" stroke-dasharray="2 2"/></svg>',
    fill: '<svg class="qt-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 13l7-7 8 8-7 7z"/><path d="M5 20h14M20 14c1.5 2 2 3 2 4a2 2 0 0 1-4 0c0-1 .5-2 2-4z"/></svg>',
    bullet: '<svg class="qt-ico" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="6" r="1.8"/><circle cx="5" cy="12" r="1.8"/><circle cx="5" cy="18" r="1.8"/><path d="M10 6h11M10 12h11M10 18h11" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
    number: '<svg class="qt-ico" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><text x="2" y="8" font-size="7" font-weight="700">1</text><text x="2" y="14.5" font-size="7" font-weight="700">2</text><text x="2" y="21" font-size="7" font-weight="700">3</text><path d="M10 6h11M10 12h11M10 18h11" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  };
  const split = (cmd, title, inner, pal, bar) => `<span class="qt-split"><button type="button" data-cmd="${cmd}" title="${title}">${inner}${bar ? `<i class="qt-bar" id="qt-${cmd}" style="background:${bar}"></i>` : ''}</button><button type="button" class="qt-arrow" data-pal="${pal}" title="Other choices" aria-label="Other choices">&#9662;</button></span>`;
  const rteBar = (hl, fg) => `<div class="qt-tb" role="toolbar" aria-label="Formatting">
    <button type="button" data-cmd="bold" title="Bold (Ctrl+B)"><b>B</b></button><button type="button" data-cmd="italic" title="Italic (Ctrl+I)"><i>I</i></button><button type="button" data-cmd="underline" title="Underline (Ctrl+U)"><u>U</u></button>
    <span class="qt-sep"></span><button type="button" data-cmd="box" title="Box around the selected text (click again to remove it)">${ICO.box}</button>
    <span class="qt-sep"></span>${split('hilite', 'Highlight the selected text', ICO.fill, 'hilite', hl)}${split('fore', 'Colour of the selected text', '<b>A</b>', 'fore', fg)}
    <span class="qt-sep"></span>${split('bullet', 'Bullet list (click again to remove it)', ICO.bullet, 'bullet')}${split('number', 'Numbered list (click again to remove it)', ICO.number, 'number')}
    <div class="qt-pop" hidden></div></div>`;
  function wireRte(bar, ed) {
    const pop = bar.querySelector('.qt-pop'), pick = (k) => read('quo-' + k, null);
    const st = { hilite: pick('hl') || '#ffff00', fore: pick('fg') || '#ff0000', bullet: pick('bl') || Q.BULLETS[0], number: pick('nl') || Q.NUMBERS[0] };
    const KEY = { hilite: 'hl', fore: 'fg', bullet: 'bl', number: 'nl' };
    let which = '';
    const run = (cmd, val) => { ed.focus(); doc.execCommand('styleWithCSS', false, true); doc.execCommand(cmd, false, val); };
    const colour = (kind, c) => {                                               // c '' = no colour
      if (kind === 'hilite') run('hiliteColor', c || 'transparent'); else run('foreColor', c || '#000000');
      if (c) { st[kind] = c; write('quo-' + KEY[kind], c); bar.querySelector('#qt-' + kind).style.background = c; }
    };
    const menu = (k) => k === 'hilite' || k === 'fore'
      ? PALETTE.map((c) => `<button type="button" data-c="${c}" style="background:${c}" aria-label="${c}"></button>`).join('') + '<button type="button" data-c="" class="none">No colour</button>'
      : (k === 'bullet' ? Q.BULLETS : Q.NUMBERS).map((s) => `<button type="button" class="qt-ls" data-ls="${esc(s)}">${esc(Q.listMark(s, 1))} First &nbsp; ${esc(Q.listMark(s, 2))} Second</button>`).join('');
    bar.addEventListener('mousedown', (e) => e.preventDefault());               // pressing a button must not take the selection away from the text
    bar.addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.pal) {                                                      // the little arrow: the choices
        which = b.dataset.pal === which && !pop.hidden ? '' : b.dataset.pal;
        pop.hidden = !which;
        if (which) { pop.className = 'qt-pop ' + (which === 'hilite' || which === 'fore' ? 'qt-colours' : 'qt-lists'); pop.innerHTML = menu(which); b.parentNode.appendChild(pop); }
        return;
      }
      if (b.closest('.qt-pop')) {
        if (b.dataset.c !== undefined) colour(which, b.dataset.c);
        else if (b.dataset.ls) { st[which] = b.dataset.ls; write('quo-' + KEY[which], b.dataset.ls); listApply(ed, which, b.dataset.ls, true); }
        pop.hidden = true; return;
      }
      const c = b.dataset.cmd;
      if (c === 'box') { ed.focus(); toggleBox(ed); }
      else if (c === 'hilite' || c === 'fore') colour(c, st[c]);
      else if (c === 'bullet' || c === 'number') listApply(ed, c, st[c], false);
      else if (c) run(c);
    });
    ed.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doc.execCommand('insertLineBreak'); } });    // a plain line break, not a new block
    ed.addEventListener('paste', (e) => { e.preventDefault(); doc.execCommand('insertText', false, (e.clipboardData || root.clipboardData).getData('text/plain')); });   // text only: no formatting from other programs
    const show = () => {                                                        // B, I and U look pressed while the cursor is in text that has them
      if (!bar.isConnected) return doc.removeEventListener('selectionchange', show);
      ['bold', 'italic', 'underline'].forEach((c) => bar.querySelector(`[data-cmd=${c}]`).classList.toggle('on', doc.queryCommandState(c)));
    };
    doc.addEventListener('selectionchange', show);
    dlg.addEventListener('mousedown', (e) => { if (!pop.hidden && !e.target.closest('.qt-pop') && !e.target.closest('[data-pal]')) pop.hidden = true; });
  }
  function descDialog(i) {
    D = { i };
    const it = S.d.items[i], p = Q.splitDesc(it.desc), pick = (k, d) => read('quo-' + k, d);
    modal(`Item ${i + 1}`, `${dmsg}<label class="f">Title<input type="text" name="title" maxlength="200" value="${esc(p.title)}" placeholder="e.g. Installation &amp; Commissioning of 3 AMRs" autocomplete="off"></label>
      <div style="margin-top:14px"><span class="qt-lbl" id="qtDl">Description</span>${rteBar(pick('hl', '#ffff00'), pick('fg', '#ff0000'))}
        <div id="qtDet" class="qt-rte" contenteditable="true" role="textbox" aria-multiline="true" aria-labelledby="qtDl" data-ph="One point per line, for example:&#10;i) Complete installation and commissioning&#10;ii) Supply of charging stations">${editorHtml(p.details, it.runs)}</div></div>
      <p class="qt-muted qt-note">Select text, then use the buttons above to format it. The title prints in bold and underlined, with the description under it. Leave the description empty for a plain one-line item.</p>`,
      '<button class="primary" type="button" data-d="save-desc">Save</button><button class="ghost" type="button" data-d="close">Cancel</button>', true);
    const ed = dlg.querySelector('#qtDet');
    wireRte(dlg.querySelector('.qt-tb'), ed);
    dlg.querySelector('[name=title]').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); ed.focus(); } });
  }
  function companyDialog() {
    const s = S.set, g = (label, key, extra) => `<label class="f">${label}<input ${ty(extra)} name="${key}" value="${esc(s[key])}" ${extra || ''}></label>`;
    modal('Company details', `${dmsg}<h3>Letterhead (printed at the top)</h3><div class="qt-fgrid qt-two">${g('Company name', 'company_name')}${g('Legal name (for the signature)', 'legal_name')}
        <label class="f qt-span2">Address<textarea name="company_address" rows="3">${esc(s.company_address)}</textarea></label>${g('Telephone (optional)', 'company_tel', 'type="text" inputmode="tel"')}${g('Email', 'company_email', 'type="email"')}</div>
      <h3>Defaults for a new quotation</h3><div class="qt-fgrid qt-three">${g('Offer valid (days)', 'validity_days', 'inputmode="numeric"')}${g('Payment terms (days)', 'credit_days', 'inputmode="numeric"')}${g('Mark-up on cost (%)', 'default_markup', 'inputmode="decimal"')}<div class="qt-span2">${g('Delivery terms', 'delivery_terms')}</div>${g('Next quotation number', 'quo_seq', 'inputmode="numeric"')}</div>
      <p class="qt-muted qt-note">The running number is kept on this device. Another tool that also numbers quotations (such as the Yutech dashboard) does not share it, so set it to the next number that is still free. Your name and mobile number come from Settings &gt; Your profile.</p>`,
      '<button class="primary" type="button" data-d="save-company">Save</button><button class="ghost" type="button" data-d="close">Cancel</button>', true);
  }
  function clientsDialog() {
    const rows = S.clients.length ? `<table class="qt-ctable"><thead><tr><th>Company</th><th>Code</th><th>Attn</th><th></th></tr></thead><tbody>${S.clients.map((c) => `<tr><td>${esc(c.name)}</td><td>${esc(c.code)}</td><td>${esc(c.attn)}</td><td class="qt-r"><button class="ghost qt-sm" type="button" data-d="edit-client" data-id="${c.id}">Edit</button> <button class="link qt-del" type="button" data-d="del-client" data-id="${c.id}" aria-label="Delete client">&#10005;</button></td></tr>`).join('')}</tbody></table>` : '<div class="empty-state"><span class="es-ico"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2.5"/><circle cx="9" cy="11" r="2"/><path d="M6.5 16c.6-1.5 1.7-2.2 2.5-2.2s1.9.7 2.5 2.2M14 10h4M14 13.5h3"/></svg></span><b>No clients yet</b><span>Add the first one with the button below.</span></div>';
    modal('Clients', `${rows}`, '<button class="primary" type="button" data-d="new-client">+ New client</button><button class="ghost" type="button" data-d="close">Close</button>');
  }
  function clientDialog(c, then) {
    D = { id: c && c.id, then };
    c = c || {};
    const g = (label, key, extra) => `<label class="f">${label}<input ${ty(extra)} name="${key}" value="${esc(c[key])}" ${extra || ''}></label>`;
    modal(c.id ? 'Edit client' : 'New client', `${dmsg}<div class="qt-fgrid">${g('Company name *', 'name')}${g('Quotation code', 'code', 'placeholder="auto, e.g. KONICA"')}
        <label class="f qt-span2">Address<textarea name="address" rows="3">${esc(c.address)}</textarea></label>${g('Tel', 'phone', 'type="text" inputmode="tel"')}${g('Attn (contact person)', 'attn', 'placeholder="e.g. Mr. Fujimoto"')}
        ${g('Purchaser email', 'email', 'type="email"')}${g('Default payment terms', 'payment_terms')}${g('Default delivery terms', 'delivery_terms')}</div>`,
      '<button class="primary" type="button" data-d="save-client">Save client</button><button class="ghost" type="button" data-d="close">Cancel</button>');
  }
  /* the sheet is drawn for paper (about 780 px wide): on a phone it is scaled down to fit, so nothing scrolls sideways */
  function fit() {
    const w = dlg && dlg.querySelector('#qtSheetWrap'), s = dlg && dlg.querySelector('#qtSheet'); if (!w || !s) return;
    const k = Math.min(1, w.clientWidth / s.offsetWidth);
    s.style.transform = `scale(${k})`; w.style.height = Math.ceil(s.offsetHeight * k) + 'px';
  }
  function sheetDialog(q) {
    D = { id: q.id };
    modal(q.quo_no, `<div class="qt-sheetwrap" id="qtSheetWrap"><div id="qtSheet">${Q.sheet(q.data, S.set, logo())}</div></div><p class="qt-muted qt-note">This is how it prints. The supplier cost and the mark-up are never on it.</p>`,
      '<button class="primary" type="button" data-d="print">Print / save as PDF</button><button class="ghost" type="button" data-d="close">Close</button>', true);
    fit(); const img = dlg.querySelector('#qtSheet img'); if (img) img.addEventListener('load', fit); root.setTimeout(fit, 300);
  }
  /* the sheet alone on A4, through a hidden page: the browser's print box offers "Save as PDF" */
  function printSheet(q) {
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(Q.pdfName(q.data).replace(/\.pdf$/, ''))}</title><style>@page{size:A4;margin:12mm 14mm}html,body{margin:0;background:#fff}</style></head><body>${Q.sheet(q.data, S.set, logo())}</body></html>`;
    const f = doc.createElement('iframe'); f.setAttribute('aria-hidden', 'true'); f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
    f.onload = () => { try { f.contentWindow.focus(); f.contentWindow.print(); } catch (e) { say('Printing did not start in this browser.'); } root.setTimeout(() => f.remove(), 60000); };
    f.srcdoc = html; doc.body.append(f);
  }

  /* ---------- saving ---------- */
  function save() {
    const d = S.d, c = clientById(d.client_id);
    if (!c) { say('Choose the client company first.'); return null; }
    d.client = { name: c.name, address: c.address, phone: c.phone };
    { const p = prof(); if (p.name) d.contact_name = p.name; if (p.phone) d.contact_phone = p.phone; }
    const prev = S.id ? (rec(S.id) || {}).data : null;
    let r; try { r = Q.clean(d, prev); } catch (e) { say(e.message); return null; }
    if (Q.numberTaken(S.list, r.data.quo_no, S.id)) { say(`Quotation number ${r.data.quo_no} is already used. Change the number (add R for a revision).`); return null; }
    const before = JSON.stringify(S.list), q = rec(S.id);
    if (q) Object.assign(q, { quo_no: r.data.quo_no, date: r.data.date, total: r.total, data: r.data });
    else { S.id = S.list.reduce((m, x) => Math.max(m, x.id), 0) + 1; S.list.push({ id: S.id, status: 'draft', quo_no: r.data.quo_no, date: r.data.date, total: r.total, created: new Date().toISOString(), data: r.data }); }
    if (!write(KL(), S.list)) { S.list = JSON.parse(before); say(FULL); return null; }
    S.set.quo_seq = String(Q.nextSeq(r.data.quo_no, S.set.quo_seq)); write(KS(), S.set); S.auto = false;
    $('#qtTitle').textContent = 'Edit quotation'; renderList(); const p = prof(); say(p.name && p.phone ? 'Quotation saved.' : 'Quotation saved. Add your name and mobile number in Settings > Your profile so they print on it.', true);
    return rec(S.id);
  }
  const SD = Q.SETTINGS_DEFAULTS;
  function saveCompany() {
    const next = Object.assign({}, S.set);
    dlg.querySelectorAll('[name]').forEach((el) => { next[el.name] = el.value.trim(); });
    ['validity_days', 'credit_days', 'quo_seq'].forEach((k) => { next[k] = String(next[k]).replace(/\D/g, '') || SD[k]; });
    next.default_markup = String(Q.n0(next.default_markup) >= 0 ? Q.n0(next.default_markup) : SD.default_markup);
    if (!write(KS(), next)) return dsay(FULL);
    S.set = Q.withDefaults(next);
    if (!S.id) renumber();
    dlg.close(); fillForm();
  }
  function saveClient() {
    let c; try { c = Q.cleanClient({ id: D.id, name: dval('name'), code: dval('code'), address: dval('address'), phone: dval('phone'), attn: dval('attn'), email: dval('email'), payment_terms: dval('payment_terms'), delivery_terms: dval('delivery_terms') }); } catch (e) { return dsay(e.message); }
    const before = JSON.stringify(S.clients), at = S.clients.findIndex((x) => x.id === c.id);
    if (at >= 0) S.clients[at] = c; else { c.id = S.clients.reduce((m, x) => Math.max(m, x.id), 0) + 1; S.clients.push(c); }
    if (!write(KC(), S.clients)) { S.clients = JSON.parse(before); return dsay(FULL); }
    const then = D.then; dlg.close(); fillForm(); if (then) then(c);
  }
  function pickClient(c) { Object.assign(S.d, Q.applyClient(S.d, c)); renumber(); fillForm(); }

  /* ---------- what the buttons do ---------- */
  const rowOf = (el) => rec(el.closest('[data-id]').dataset.id);
  const ACT = {
    saved: savedDialog,
    menu: () => { const m = $('#qtMenu'); m.hidden = !m.hidden; $('#qtDots').setAttribute('aria-expanded', String(!m.hidden)); },
    company: companyDialog,
    clients: clientsDialog,
    clear: () => { S.d = Q.blank(S.set, today()); S.id = null; S.auto = true; renumber(); fillForm(); say(''); },
    'add-item': () => { S.d.items.push(Q.blank({}, '').items[0]); renderItems(); recalc(); const t = view.querySelectorAll('.qt-desc'); if (t.length) t[t.length - 1].focus(); },
    'del-item': (el) => { if (S.d.items.length > 1) { S.d.items.splice(Number(el.closest('tr').dataset.i), 1); renderItems(); recalc(); } },
    reset: (el) => { const tr = el.closest('tr'), it = S.d.items[Number(tr.dataset.i)]; it.manual = false; Q.autoPrice(it, S.d.markup); tr.querySelector('[data-f=price]').value = it.price || ''; recalc(); },
    desc: (el) => descDialog(Number(el.closest('tr').dataset.i)),
    save: () => { save(); },
    preview: () => { const q = save(); if (q) sheetDialog(q); },
    edit: (el) => { const q = rowOf(el); S.d = Object.assign(Q.blank(S.set, today()), q.data, Q.legacyDelivery(q.data)); S.id = q.id; S.auto = false; fillForm(); say(''); $('#qtTitle').scrollIntoView({ block: 'start' }); },
    print: (el) => sheetDialog(rowOf(el)),
    revise: (el) => { const q = rowOf(el); S.d = Object.assign(Q.blank(S.set, today()), Q.revise(q.data, today())); S.id = null; S.auto = false; fillForm(); say('Revision started. Save it to keep it.', true); $('#qtTitle').scrollIntoView({ block: 'start' }); },
    del: (el) => {
      const q = rowOf(el); if (!root.confirm(`Delete quotation ${q.quo_no} from this device? This cannot be undone.`)) return;
      S.list = S.list.filter((x) => x.id !== q.id); write(KL(), S.list); if (S.id === q.id) { S.id = null; S.auto = false; $('#qtTitle').textContent = 'New quotation'; } renderList();
    },
  };
  const DACT = {
    close: () => dlg.close(),
    'save-desc': () => {
      const t = dval('title').replace(/\s*\r?\n\s*/g, ' ').trim(), runs = runsFromEditor(dlg.querySelector('#qtDet')), det = runs.map((r) => r.t).join(''), it = S.d.items[D.i];
      if (det.trim() && !t) return dsay('Add a title for this item');
      it.desc = det.trim() ? t + '\n' + det : t;
      it.runs = det.trim() && runs.some((r) => r.b || r.i || r.u || r.x || r.c || r.h) ? runs : null;       // kept only when something is formatted
      dlg.close(); renderItems(); recalc();
    },
    'save-company': saveCompany,
    'new-client': () => clientDialog(null),
    'edit-client': (el) => clientDialog(clientById(el.dataset.id)),
    'del-client': (el) => {
      if (!root.confirm('Delete this client? Saved quotations keep their printed details.')) return;
      S.clients = S.clients.filter((c) => String(c.id) !== el.dataset.id); write(KC(), S.clients); clientsDialog(); fillForm();
    },
    'save-client': saveClient,
    print: () => { const q = rec(D.id); if (q) printSheet(q); },
  };
  const shutMenu = () => { const m = $('#qtMenu'); if (m && !m.hidden) { m.hidden = true; $('#qtDots').setAttribute('aria-expanded', 'false'); } };
  view.addEventListener('click', (e) => { const el = e.target.closest('[data-act]'); if (!el || !el.closest('.qt-more') || el.dataset.act !== 'menu') shutMenu(); if (el && ACT[el.dataset.act]) ACT[el.dataset.act](el); });
  doc.addEventListener('click', (e) => { if (!e.target.closest('.qt-more')) shutMenu(); });
  view.addEventListener('change', (e) => {
    const t = e.target;
    if (t.hasAttribute('data-status')) { const q = rowOf(t); q.status = t.value; if (!write(KL(), S.list)) say(FULL); return; }
    if (t.dataset.k === 'client_id') {
      if (t.value === '__new') { t.value = clientById(S.d.client_id) ? S.d.client_id : ''; return clientDialog(null, pickClient); }
      pickClient(clientById(t.value));
    }
  });
  view.addEventListener('input', (e) => {
    const t = e.target, v = t.value;
    if (t.dataset.f) {                                                       // a line: typing a price by hand stops the mark-up setting it
      const tr = t.closest('tr'), it = S.d.items[Number(tr.dataset.i)], k = t.dataset.f;
      it[k] = k === 'uom' ? v : k === 'cost' && v === '' ? null : Q.n0(v);
      if (k === 'price') it.manual = Q.n0(it.cost) > 0;
      if (k === 'cost') { Q.autoPrice(it, S.d.markup); if (Q.autoOn(it)) tr.querySelector('[data-f=price]').value = it.price || ''; }
      return recalc();
    }
    const k = t.dataset.k; if (!k || k === 'client_id') return;
    if (k === 'tax') { const x = Q.TAXES.find((y) => y[0] === v) || Q.TAXES[0]; S.d.tax_label = x[0]; S.d.tax_rate = x[1]; }
    else if (k === 'markup') {
      S.d.markup = Q.n0(v);
      S.d.items.forEach((it, i) => { Q.autoPrice(it, S.d.markup); if (Q.autoOn(it)) { const p = $(`#qtItems tr[data-i="${i}"] [data-f=price]`); if (p) p.value = it.price || ''; } });
    } else {
      S.d[k] = v;
      if (k.indexOf('delivery_') === 0) S.d.delivery_period = '';          // the printed words are made from the boxes when it is saved
      if (k === 'quo_no') S.auto = false;
      if (k === 'date') renumber();
      if (k === 'date' || k === 'validity_days') validNote();
    }
    recalc();
  });
  root.addEventListener('resize', () => { if (dlg && dlg.open) fit(); });

  /* ---------- the tab opens ---------- */
  function show() {
    if (S.owner !== owner()) { S.owner = owner(); S.d = null; S.id = null; view.innerHTML = ''; }       // a different person: their own list
    load();
    if (!view.firstChild) { view.innerHTML = shell(); S.d = Q.blank(S.set, today()); S.auto = true; S.id = null; renumber(); }
    else if (S.id && !rec(S.id)) S.id = null;
    fillForm();                                                    // the form is drawn from S.d, so a half-filled quotation is left as it was
  }

  // another device changed something: take it in without touching the form that is being typed in
  root.addEventListener('flow-synced', () => {
    if (!view.firstChild || !$('#qtClient')) return;
    const v = $('#qtClient').value; load();
    $('#qtClient').innerHTML = clientOpts(); $('#qtClient').value = clientById(v) ? v : '';
    renderList();
  });

  root.Quotes = { show };
})(typeof self !== 'undefined' ? self : globalThis);
