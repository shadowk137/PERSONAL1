// Rent Manager Pro: screens, storage, sign-in and sync. The data rules live in core.js.
(() => {
  'use strict';
  const C = window.Core;
  const KEYS = {
    tenants: 'rms-tenants-v3', payments: 'rms-payments-v3', deleted: 'rms-deleted-v1', auth: 'rms-auth',
    property: 'rms-propname', api: 'rms-api-url', stay: 'rms-stay', backup: 'rms-last-backup',
    receipt: 'rms-last-receipt', reminders: 'rms-reminders',
  };
  /** Present only inside the Android app (see android/…/MainActivity.java). */
  const native = window.NativeApp || null;
  const $ = (id) => document.getElementById(id);

  // ── Safe HTML: every ${value} is escaped unless it is itself html`…`.
  class Safe { constructor(s) { this.s = s; } toString() { return this.s; } }
  const esc = (v) => String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const put = (v) => v instanceof Safe ? v.s : Array.isArray(v) ? v.map(put).join('')
    : v === null || v === undefined || v === false ? '' : esc(v);
  const html = (parts, ...vals) => new Safe(parts.reduce((out, p, i) => out + put(vals[i - 1]) + p));
  const icon = (name) => html`<svg aria-hidden="true"><use href="#i-${name}"/></svg>`;

  const inr = (n) => '₹' + (Number(n) || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
  const initials = (n) => n.trim().split(/\s+/).slice(0, 2).map((w) => [...w][0] || '').join('').toUpperCase();
  const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const STATE = { paid: 'Paid', partial: 'Part paid', due: 'Due' };

  // ── Storage
  const get = (k) => localStorage.getItem(KEYS[k]) || '';
  const set = (k, v) => localStorage.setItem(KEYS[k], v);
  let data = { tenants: [], payments: [], deleted: {} };

  function readList(key) {
    const raw = get(key);
    if (!raw) return key === 'deleted' ? {} : [];
    try { return JSON.parse(raw); } catch {
      // Keep the unreadable text so it can be recovered, instead of overwriting it on the next save.
      localStorage.setItem(`${KEYS[key]}-damaged-${Date.now()}`, raw);
      toast('Some saved data could not be read. A copy was kept on this device.', true);
      return key === 'deleted' ? {} : [];
    }
  }
  function readAll() {
    data = C.cleanState({ tenants: readList('tenants'), payments: readList('payments'), deleted: readList('deleted') });
  }
  function writeAll() {
    try {
      set('tenants', JSON.stringify(data.tenants));
      set('payments', JSON.stringify(data.payments));
      set('deleted', JSON.stringify(data.deleted));
      return true;
    } catch {
      toast('Not saved: this device is out of storage. Download a backup now.', true);
      return false;
    }
  }
  /** Save a local change, redraw, and send it on. */
  function commit() {
    const ok = writeAll();
    render(); pushReminders(); syncSoon();
    return ok;
  }
  const newId = () => Date.now() * 1000 + Math.floor(Math.random() * 1000);
  const find = (list, id) => data[list].find((r) => C.same(r.id, id));
  const property = () => get('property') || 'Rent Manager Pro';
  /** Tenant for a payment, falling back to the details stored on the payment itself. */
  const payer = (p) => find('tenants', p.tenantId) || p.tenant || { name: 'Former tenant' };
  const snapshot = ({ name, phone, aadhar, occupancy, deposit }) => ({ name, phone, aadhar, occupancy, deposit });

  // ── Messages and dialogs
  let toastTimer;
  function toast(message, bad) {
    const el = $('toast');
    el.textContent = message; el.classList.toggle('bad', !!bad);
    if (el.showPopover) { if (el.matches(':popover-open')) el.hidePopover(); el.showPopover(); }
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.hidePopover && el.matches(':popover-open') && el.hidePopover(), bad ? 6000 : 3200);
  }
  function ask(title, message, yes, danger) {
    const d = $('confirm');
    $('confirm-title').textContent = title; $('confirm-text').textContent = message;
    $('confirm-yes').textContent = yes; $('confirm-yes').className = `btn ${danger ? 'danger solid' : 'primary'}`;
    d.returnValue = ''; d.showModal(); $('confirm-no').focus();
    return new Promise((done) => d.addEventListener('close', () => done(d.returnValue === 'yes'), { once: true }));
  }
  $('confirm-yes').onclick = () => $('confirm').close('yes');
  $('confirm-no').onclick = () => $('confirm').close('');

  let sheetSubmit = null, sheetStart = '';
  const sheetValues = () => JSON.stringify([...new FormData($('sheet-form'))]);
  function openSheet(title, body, foot, onSubmit) {
    $('sheet-title').textContent = title; $('sheet-body').innerHTML = body; $('sheet-foot').innerHTML = foot;
    $('sheet-error').textContent = ''; sheetSubmit = onSubmit || null;
    if (!$('sheet').open) $('sheet').showModal();
    $('sheet-body').scrollTop = 0; sheetStart = sheetValues();
  }
  async function closeSheet() {
    if (sheetSubmit && sheetValues() !== sheetStart &&
      !(await ask('Discard your changes?', 'What you typed has not been saved.', 'Discard', true))) return;
    $('sheet').close();
  }
  $('sheet').addEventListener('cancel', (e) => { e.preventDefault(); closeSheet(); });
  $('sheet-form').addEventListener('submit', (e) => {
    e.preventDefault();
    if (!sheetSubmit) return;
    const problem = sheetSubmit(Object.fromEntries(new FormData(e.target)));
    $('sheet-error').textContent = problem || '';
  });

  // ── Sign in. Only a salted hash is stored. This is a screen lock; it does not encrypt the records.
  const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  async function hash(pass, salt, iter) {
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pass), 'PBKDF2', false, ['deriveBits']);
    const bytes = Uint8Array.from(salt.match(/../g), (h) => parseInt(h, 16));
    return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: bytes, iterations: iter }, key, 256));
  }
  async function storeLogin(user, pass) {
    const salt = hex(crypto.getRandomValues(new Uint8Array(16))), iter = 250000;
    set('auth', JSON.stringify({ v: 2, user, salt, iter, hash: await hash(pass, salt, iter) }));
  }
  function login() { try { return JSON.parse(get('auth')); } catch { return null; } }
  async function checkLogin(user, pass) {
    const a = login();
    if (!a || user !== a.user) return false;
    if (a.v !== 2) { // saved by an older version in plain text: check it, then replace it with a hash
      if (pass !== a.pass) return false;
      await storeLogin(user, pass);
      return true;
    }
    return (await hash(pass, a.salt, a.iter)) === a.hash;
  }
  function showAuth() {
    const setup = !login();
    $('app').hidden = true; $('auth').hidden = false; $('view').innerHTML = '';
    $('auth-title').textContent = setup ? 'Choose your login' : 'Rent Manager Pro';
    $('auth-text').textContent = setup
      ? 'This locks the app on this device. There is no password reset, so note it down somewhere safe. Records already on this device are kept.'
      : 'Sign in to see your tenants and rent.';
    $('auth-again-row').hidden = !setup; $('auth-submit').textContent = setup ? 'Save and continue' : 'Sign in';
    $('auth-pass').autocomplete = setup ? 'new-password' : 'current-password';
    $('auth-form').reset(); $('auth-error').textContent = ''; $('auth-user').focus();
  }
  $('auth-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const user = $('auth-user').value.trim(), pass = $('auth-pass').value, btn = $('auth-submit');
    const fail = (m) => { $('auth-error').textContent = m; };
    if (!user || !pass) return fail('Enter your username and password.');
    btn.disabled = true;
    try {
      if (!login()) {
        if (pass.length < 6) return fail('Use at least 6 characters for the password.');
        if (pass !== $('auth-again').value) return fail('The two passwords do not match.');
        await storeLogin(user, pass);
      } else if (!(await checkLogin(user, pass))) {
        $('auth-pass').value = ''; $('auth-pass').focus();
        return fail('That username or password is not right.');
      }
      if ($('auth-stay').checked) set('stay', '1');
      $('auth-form').reset(); enter();
    } catch { fail('Sign-in did not work. Open the app from its https address or the installed app.'); }
    finally { btn.disabled = false; }
  });
  function enter() {
    $('auth').hidden = true; $('app').hidden = false;
    readAll(); go('home'); startSync(); pushReminders();
    if (native && !get('reminders')) { saveReminders({ on: true, day: 5, hour: 10 }); native.requestNotifications(); }
  }
  function signOut() {
    stopSync(); localStorage.removeItem(KEYS.stay); data = { tenants: [], payments: [], deleted: {} };
    if ($('sheet').open) $('sheet').close();
    showAuth();
  }

  // ── Screens
  let page = 'home', receiptId = null, cameFrom = 'receipts', month = C.periodOf(), query = '', filterTenant = '', filterMonth = '';
  const TITLES = { home: 'Home', tenants: 'Tenants', rent: 'Rent', receipts: 'Receipts', settings: 'Settings', receipt: 'Receipt' };
  function go(name) {
    page = name;
    document.querySelectorAll('[data-nav]').forEach((b) => {
      if (b.dataset.nav === (name === 'receipt' ? 'receipts' : name)) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    });
    $('title').textContent = TITLES[name];
    render(); window.scrollTo(0, 0); $('title').focus({ preventScroll: true });
  }
  function render() {
    const top = $('top-action');
    top.hidden = page === 'settings' || page === 'receipt';
    top.dataset.act = page === 'tenants' ? 'add-tenant' : 'add-payment';
    top.innerHTML = html`${icon('plus')}${page === 'tenants' ? 'Add tenant' : 'Record rent'}`;
    if (page === 'settings' && $('view').querySelector('[data-page=settings]')) return refreshSettings();
    $('view').innerHTML = VIEWS[page]();
    if (page === 'settings') refreshSettings();
  }
  const empty = (title, text, act, label) => html`<div class="empty"><h2>${title}</h2><p>${text}</p>
    ${act && html`<button class="btn primary" data-act="${act}">${label}</button>`}</div>`;
  const tag = (s) => html`<span class="tag ${s}">${STATE[s]}</span>`;
  const byNewest = (a, b) => b.date.localeCompare(a.date) || b.id - a.id;
  const paymentRow = (p) => html`<li><button class="row" data-act="receipt" data-id="${p.id}">
    <span class="main"><strong>${payer(p).name}</strong><span class="muted small">${C.periodLabel(p.period, true)}, ${p.receiptNo}</span></span>
    <span class="end"><strong class="num">${inr(C.paymentTotal(p))}</strong><span class="muted small">${C.dateLabel(p.date)}</span></span></button></li>`;

  const VIEWS = {
    home() {
      const now = C.periodOf(), sum = C.monthSummary(data.tenants, data.payments, now);
      if (!data.tenants.length) {
        return html`<section class="building"><p>${C.periodLabel(now)}</p><div class="big">No tenants yet</div>
          <p>Each tenant becomes a window here. It lights up when their rent is paid.</p>
          <ul class="windows" aria-hidden="true">${[1, 2, 3, 4].map(() => html`<li><span class="pane"></span></li>`)}</ul></section>
          <div class="block actions"><button class="btn primary" data-act="add-tenant">Add your first tenant</button>
          <button class="btn" data-act="restore">Restore a backup</button></div>`;
      }
      const reviews = data.tenants.map((t) => [t, C.rentReview(t)]).filter(([, r]) => r);
      const inState = (s) => sum.rows.filter((r) => r.state === s).length;
      const last = Number(get('backup')), stale = data.payments.length > 0 && Date.now() - last > 30 * 864e5;
      const recent = [...data.payments].sort(byNewest).slice(0, 5);
      return html`<section class="building" aria-label="Rent for ${C.periodLabel(now)}">
          <p>Collected for ${C.periodLabel(now)}</p><div class="big num">${inr(sum.received)}</div>
          <p class="num">${sum.outstanding ? `${inr(sum.outstanding)} still to come` : 'Everyone has paid'}</p>
          <ul class="windows">${sum.rows.map((r) => html`<li><button class="${r.state}" data-act="tenant" data-id="${r.tenant.id}"
            aria-label="${r.tenant.name}: ${STATE[r.state]}"><i class="pane"></i><span>${r.tenant.name}</span></button></li>`)}</ul>
          <div class="legend"><span class="l-paid">${inState('paid')} paid</span>
            ${inState('partial') > 0 && html`<span class="l-partial">${inState('partial')} part paid</span>`}<span>${inState('due')} due</span></div>
        </section>
        ${reviews.map(([t, r]) => html`<div class="notice"><p><strong>${t.name}</strong>: yearly ${t.increment}% increase was due on ${C.dateLabel(r.anniversary)}.</p>
          <button class="btn" data-act="review" data-id="${t.id}">Review rent</button></div>`)}
        ${stale && html`<div class="notice"><p>${last ? 'Your last backup is over a month old.' : 'You have not made a backup yet.'} Records live only on this device${get('api') ? ' and in your Drive sync' : ''}.</p>
          <button class="btn" data-act="backup">Back up now</button></div>`}
        <section class="block"><div class="block-head"><h2>Latest payments</h2></div>
          ${recent.length ? html`<ul class="list">${recent.map(paymentRow)}</ul>` : empty('No payments yet', 'Record rent when a tenant pays, and a receipt is made for you.', 'add-payment', 'Record rent')}</section>`;
    },
    tenants() {
      return html`${data.tenants.length > 0 && html`<div class="filters"><input type="search" id="search" value="${query}" placeholder="Search name, phone or Aadhaar" aria-label="Search tenants"></div>`}
        <div id="tenant-list">${tenantList()}</div>`;
    },
    rent() {
      const sum = C.monthSummary(data.tenants, data.payments, month);
      const order = { due: 0, partial: 1, paid: 2 };
      const rows = [...sum.rows].sort((a, b) => order[a.state] - order[b.state] || a.tenant.name.localeCompare(b.tenant.name));
      return html`<div class="month"><button class="icon-btn" data-act="month" data-by="-1" aria-label="Previous month">${icon('left')}</button>
          <strong aria-live="polite">${C.periodLabel(month)}</strong><button class="icon-btn" data-act="month" data-by="1" aria-label="Next month">${icon('right')}</button></div>
        <div class="totals"><div><span class="muted small">Collected</span><b class="num">${inr(sum.received)}</b></div>
          <div><span class="muted small">Outstanding</span><b class="num">${inr(sum.outstanding)}</b></div></div>
        ${!rows.length ? empty('No one to bill this month', 'Tenants appear here for every month they are staying with you.') : html`<ul class="list">${rows.map((r) => html`<li>
          <button class="row" data-act="tenant" data-id="${r.tenant.id}"><span class="avatar" aria-hidden="true">${initials(r.tenant.name)}</span>
            <span class="main"><strong>${r.tenant.name}</strong><span class="muted small num">${r.state === 'partial' ? `${inr(r.received)} of ${inr(r.due)} paid` : r.tenant.phone}</span></span>
            <span class="end"><strong class="num">${inr(r.state === 'paid' ? r.received : r.balance)}</strong>${tag(r.state)}</span></button>
          ${r.state !== 'paid' && html`<div class="row-actions"><button class="btn" data-act="add-payment" data-id="${r.tenant.id}" data-period="${month}">Record rent</button>
            ${remindLink(r, month)}</div>`}</li>`)}</ul>`}`;
    },
    receipts() {
      const list = data.payments.filter((p) => (!filterTenant || C.same(p.tenantId, filterTenant)) && (!filterMonth || p.period === filterMonth)).sort(byNewest);
      if (!data.payments.length) return empty('No receipts yet', 'Every rent payment you record gets a numbered receipt.', 'add-payment', 'Record rent');
      return html`<div class="filters"><select id="f-tenant" aria-label="Tenant"><option value="">All tenants</option>${options(data.tenants, filterTenant)}</select>
          <input type="month" id="f-month" value="${filterMonth}" aria-label="Rent month">
          ${(filterTenant || filterMonth) && html`<button class="btn" data-act="clear-filters">Clear</button>`}</div>
        ${list.length ? html`<ul class="list">${list.map(paymentRow)}</ul>` : empty('Nothing matches', 'Try another tenant or month.')}`;
    },
    receipt() {
      const p = find('payments', receiptId);
      if (!p) return empty('Receipt not found', 'It may have been deleted on another device.');
      const t = payer(p), aadhaar = C.maskAadhaar(t.aadhar), line = (k, v) => v && html`<dt>${k}</dt><dd>${v}</dd>`;
      return html`<article class="receipt"><header><div><h2>${property()}</h2><span class="muted">Rent receipt</span></div>
          <div class="end"><strong>${p.receiptNo}</strong><br><span class="muted">${C.dateLabel(p.date)}</span></div></header>
        <dl class="facts">${line('Received from', t.name)}${line('Phone', t.phone)}${line('Aadhaar', aadhaar)}${line('Rent for', C.periodLabel(p.period))}
          ${t.occupancy && line('Tenant since', C.dateLabel(t.occupancy))}${t.deposit > 0 && line('Deposit held', inr(t.deposit))}</dl>
        <dl class="facts num">${line('Rent', inr(p.rent))}${p.maint > 0 && line('Maintenance', inr(p.maint))}${p.extra > 0 && line('Other charges', inr(p.extra))}${line('Note', p.notes)}</dl>
        <div class="total num"><span>Total received</span><b>${inr(C.paymentTotal(p))}</b></div><div class="sign">Signature</div></article>
        <div class="actions receipt-actions"><button class="btn" data-act="back">Back</button><button class="btn primary" data-act="print">Print or save PDF</button>
          ${(native || navigator.share) && html`<button class="btn" data-act="share" data-id="${p.id}">Share</button>`}
          <button class="btn danger" data-act="delete-payment" data-id="${p.id}">Delete</button></div>`;
    },
    settings: () => html`<div data-page="settings">
      <section class="card"><h2>Receipt name</h2><p>Printed at the top of every receipt.</p>
        <form data-form="property"><label class="field">Property or owner name<input name="name" maxlength="80" value="${get('property')}" placeholder="Sharma Properties"></label>
        <div><button class="btn primary">Save name</button></div></form></section>
      ${native && html`<section class="card"><h2>Rent reminders</h2><p>A notification each day while rent is unpaid, even when the app is closed. Android may show it up to an hour after the time you choose.</p>
        <form data-form="reminders" class="two"><label class="check full"><input type="checkbox" name="on"> Remind me about unpaid rent</label>
        <label class="field">Start on day of month<input name="day" type="number" min="1" max="28" inputmode="numeric"></label>
        <label class="field">Time<select name="hour">${Array.from({ length: 16 }, (_, i) => i + 6).map((h) => html`<option value="${h}">${h % 12 || 12} ${h < 12 ? 'am' : 'pm'}</option>`)}</select></label>
        <p id="notify-state" class="full muted" role="status"></p>
        <div class="actions full"><button class="btn primary">Save reminders</button><button type="button" class="btn" data-act="test-notify">Send a test</button></div></form></section>`}
      <section class="card"><h2>Backup</h2><p id="backup-state"></p><div class="actions"><button class="btn primary" data-act="backup">Save a backup</button>
        <button class="btn" data-act="restore">Restore a backup</button></div></section>
      <section class="card"><h2>Google Drive sync</h2><p id="sync-state"></p>
        <form data-form="sync"><label class="field">Apps Script web app link<input name="url" type="url" value="${get('api')}" placeholder="https://script.google.com/macros/s/…/exec">
          <small>Anyone with this link can read and change your records. Share it only with people you trust.</small></label>
        <div class="actions"><button class="btn primary">Connect</button><button type="button" class="btn" data-act="disconnect">Disconnect</button></div></form>
        <details><summary>How to set it up</summary><ol><li>Open script.google.com and create a new project.</li><li>Paste in the Code.gs file that comes with this app.</li>
          <li>Choose Deploy, then Web app. Run it as you, with access for anyone.</li><li>Copy the link ending in /exec and paste it above.</li></ol></details></section>
      <section class="card"><h2>Login</h2><p>There is no password reset, so note the new one down.</p>
        <form data-form="login" class="two"><label class="field">Username<input name="user" value="${(login() || {}).user || ''}" autocomplete="username" autocapitalize="none"></label>
        <label class="field">Current password<input name="old" type="password" autocomplete="current-password"></label>
        <label class="field">New password<input name="pass" type="password" autocomplete="new-password"></label>
        <label class="field">Repeat new password<input name="again" type="password" autocomplete="new-password"></label>
        <div class="actions full"><button class="btn primary">Change login</button><button type="button" class="btn" data-act="sign-out">Sign out</button></div></form></section>
      <section class="card"><h2>Delete everything</h2><p>Removes every tenant and payment. Save a backup first.</p>
        <button class="btn danger" data-act="wipe">Delete all records</button></section>
      <input type="file" id="restore-file" accept=".json,application/json" hidden></div>`,
  };
  const options = (list, chosen) => [...list].sort((a, b) => a.name.localeCompare(b.name))
    .map((t) => html`<option value="${t.id}" ${C.same(t.id, chosen) && new Safe('selected')}>${t.name}</option>`);
  function tenantList() {
    if (!data.tenants.length) return empty('No tenants yet', 'Add a tenant to start tracking rent and printing receipts.', 'add-tenant', 'Add tenant');
    const q = query.trim().toLowerCase(), digits = q.replace(/\D/g, '');
    const list = data.tenants.filter((t) => !q || t.name.toLowerCase().includes(q) ||
      (digits && (t.phone.replace(/\D/g, '').includes(digits) || t.aadhar.replace(/\D/g, '').includes(digits))))
      .sort((a, b) => Number(C.isCurrent(b)) - Number(C.isCurrent(a)) || a.name.localeCompare(b.name));
    if (!list.length) return empty('No match', 'Check the spelling or search by phone number.');
    return html`<ul class="list">${list.map((t) => html`<li><button class="row" data-act="tenant" data-id="${t.id}"><span class="avatar" aria-hidden="true">${initials(t.name)}</span>
      <span class="main"><strong>${t.name}</strong><span class="muted small">${t.phone || 'No phone'}</span></span>
      <span class="end">${C.isCurrent(t) ? html`<strong class="num">${inr(C.monthlyDue(t))}</strong><span class="muted small">a month</span>` : html`<span class="tag">Moved out</span>`}</span></button></li>`)}</ul>`;
  }
  function remindLink(r, period) {
    const to = C.whatsappNumber(r.tenant.phone);
    if (!to) return '';
    const text = `Hello ${r.tenant.name}, a reminder that ${inr(r.balance)} rent for ${C.periodLabel(period)} is due. Thank you.${get('property') ? ` ${property()}` : ''}`;
    return html`<a class="btn" href="https://wa.me/${to}?text=${encodeURIComponent(text)}" target="_blank" rel="noopener">Remind on WhatsApp</a>`;
  }
  function refreshSettings() {
    const last = Number(get('backup')), url = get('api');
    $('backup-state').textContent = `${count(data.tenants.length, 'tenant')} and ${count(data.payments.length, 'payment')}. ` +
      (last ? `Last backup: ${C.dateLabel(C.dateStr(new Date(last)))}.` : 'No backup saved yet.');
    $('sync-state').textContent = url ? 'Connected. Changes are combined with your other devices every 30 seconds while the app is open.'
      : 'Optional. Use the same records on more than one device.';
    if (native) {
      const f = document.querySelector('[data-form=reminders]'), r = reminders();
      if (!f.contains(document.activeElement)) { f.on.checked = r.on; f.day.value = r.day; f.hour.value = r.hour; }
      $('notify-state').textContent = native.notificationsAllowed() ? '' : 'Notifications are blocked for this app. Allow them in Android settings to get reminders.';
    }
  }

  // ── Tenant sheets
  function tenantSheet(id) {
    const t = find('tenants', id);
    if (!t) return;
    const now = C.periodOf(), s = C.monthStatus(t, data.payments, now), review = C.rentReview(t);
    const paid = data.payments.filter((p) => C.same(p.tenantId, t.id)).sort(byNewest);
    const fact = (k, v) => v && html`<dt>${k}</dt><dd>${v}</dd>`;
    openSheet(t.name, html`${C.coversPeriod(t, now) && html`<div class="sum"><span>${C.periodLabel(now)} ${tag(s.state)}</span><b class="num">${inr(s.state === 'paid' ? s.received : s.balance)}</b></div>`}
      <dl class="facts">${fact('Phone', t.phone && html`<a href="tel:${t.phone.replace(/[^\d+]/g, '')}">${t.phone}</a>`)}${fact('Other contact', t.altcontact)}${fact('Aadhaar', t.aadhar)}${fact('Occupation', t.occupation)}
        ${fact('Rent', inr(t.rent))}${t.maintenance > 0 && fact('Maintenance', inr(t.maintenance))}${fact('Deposit', inr(t.deposit))}${t.painting > 0 && fact('Painting charge', inr(t.painting))}
        ${fact('Yearly increase', `${t.increment}%`)}${fact('Moved in', C.dateLabel(t.occupancy))}${t.exit && fact(C.isCurrent(t) ? 'Moving out' : 'Moved out', C.dateLabel(t.exit))}${fact('Notes', t.notes)}</dl>
      ${review && html`<div class="notice"><p>Yearly increase due: ${inr(review.from)} to ${inr(review.to)}.</p><button type="button" class="btn" data-act="review" data-id="${t.id}">Review rent</button></div>`}
      ${paid.length > 0 && html`<div class="block-head"><h2>Payments</h2></div><ul class="list">${paid.slice(0, 12).map(paymentRow)}</ul>`}
      <div class="block"><button type="button" class="btn danger" data-act="delete-tenant" data-id="${t.id}">Delete tenant</button></div>`,
    html`<button type="button" class="btn" data-act="edit-tenant" data-id="${t.id}">Edit</button><button type="button" class="btn primary" data-act="add-payment" data-id="${t.id}">Record rent</button>`);
  }
  function tenantForm(id) {
    const t = find('tenants', id) || { increment: 5 }, editing = t.id !== undefined;
    const field = (label, name, attrs = '', cls = '') => html`<label class="field ${cls}">${label}<input name="${name}" value="${t[name] === undefined ? '' : t[name]}" ${new Safe(attrs)}></label>`;
    const amount = 'type="number" min="0" step="any" inputmode="decimal"';
    openSheet(editing ? 'Edit tenant' : 'Add tenant', html`<div class="grid two">
      ${field('Full name', 'name', 'autocomplete="off"', 'full')}${field('Phone', 'phone', 'type="tel" autocomplete="off"')}${field('Move-in date', 'occupancy', 'type="date"')}
      ${field('Monthly rent (₹)', 'rent', amount)}${field('Maintenance per month (₹)', 'maintenance', amount)}${field('Deposit (₹)', 'deposit', amount)}${field('Yearly increase (%)', 'increment', amount + ' max="100"')}
      <h3 class="full">Optional details</h3>${field('Aadhaar number', 'aadhar', 'inputmode="numeric" maxlength="14" data-aadhaar autocomplete="off"')}${field('Occupation', 'occupation')}
      ${field('Other contact', 'altcontact', 'placeholder="Name and phone"')}${field('Painting charge (₹)', 'painting', amount)}${field('Move-out date', 'exit', 'type="date"')}
      <label class="field full">Notes<textarea name="notes" rows="2">${t.notes || ''}</textarea></label></div>`,
    html`<button type="button" class="btn" data-act="close-sheet">Cancel</button><button class="btn primary">Save tenant</button>`, (f) => {
      const name = f.name.trim(), phone = f.phone.trim(), aadhaar = f.aadhar.replace(/\D/g, '');
      if (!name) return 'Enter the tenant’s name.';
      if (phone.replace(/\D/g, '').length < 7) return 'Enter a full phone number.';
      if (!C.isDate(f.occupancy)) return 'Choose the move-in date.';
      if (!(Number(f.rent) > 0)) return 'Enter the monthly rent.';
      if (['maintenance', 'deposit', 'increment', 'painting'].some((k) => Number(f[k]) < 0)) return 'Amounts cannot be negative.';
      if (Number(f.increment) > 100) return 'The yearly increase cannot be more than 100%.';
      if (aadhaar && aadhaar.length !== 12) return 'An Aadhaar number has 12 digits.';
      if (f.exit && f.exit < f.occupancy) return 'The move-out date is before the move-in date.';
      const next = { ...t, ...f, name, phone, updatedAt: Date.now() };
      if (editing && Number(f.rent) !== t.rent) next.rentSince = C.dateStr();
      if (!editing) next.id = newId();
      const clean = C.cleanState({ tenants: [next] }).tenants[0];
      if (editing) data.tenants = data.tenants.map((x) => (C.same(x.id, t.id) ? clean : x)); else data.tenants.push(clean);
      $('sheet').close(); if (commit()) toast(editing ? 'Tenant saved' : `${name} added`);
    });
  }
  async function reviewRent(id) {
    const t = find('tenants', id), r = t && C.rentReview(t);
    if (!r) return;
    openSheet('Review rent', html`<div class="grid"><p>${t.name} pays ${inr(r.from)}. A ${t.increment}% increase makes it ${inr(r.to)}. It applies to months you record from now on.</p>
      <label class="field">New monthly rent (₹)<input name="rent" type="number" min="1" step="any" inputmode="decimal" value="${r.to}"></label></div>`,
    html`<button type="button" class="btn" data-act="skip-review" data-id="${t.id}">Keep ${inr(r.from)}</button><button class="btn primary">Update rent</button>`, (f) => {
      if (!(Number(f.rent) > 0)) return 'Enter the new rent.';
      setRent(id, C.money(f.rent));
    });
  }
  function setRent(id, rent) {
    data.tenants = data.tenants.map((x) => (C.same(x.id, id) ? { ...x, rent, rentSince: C.dateStr(), updatedAt: Date.now() } : x));
    $('sheet').close(); if (commit()) toast('Rent saved');
  }
  async function deleteTenant(id) {
    const t = find('tenants', id);
    if (!t || !(await ask(`Delete ${t.name}?`, 'Their receipts are kept. If they are only moving out, set a move-out date instead.', 'Delete tenant', true))) return;
    data.payments = data.payments.map((p) => (C.same(p.tenantId, id) ? { ...p, tenant: snapshot(t), updatedAt: Date.now() } : p));
    data.tenants = data.tenants.filter((x) => !C.same(x.id, id)); data.deleted[`t:${id}`] = Date.now();
    $('sheet').close(); if (commit()) toast('Tenant deleted');
  }

  // ── Payment sheet
  function paymentForm(id, period = C.periodOf()) {
    if (!data.tenants.length) { toast('Add a tenant first'); return tenantForm(); }
    const now = data.tenants.filter((t) => C.isCurrent(t)), past = data.tenants.filter((t) => !C.isCurrent(t));
    const amount = 'type="number" min="0" step="any" inputmode="decimal"';
    openSheet('Record rent', html`<div class="grid pair">
      <label class="field full">Tenant<select name="tenantId"><option value="">Choose a tenant</option>${options(now, id)}${past.length > 0 && html`<optgroup label="Moved out">${options(past, id)}</optgroup>`}</select></label>
      <label class="field">Rent for<input type="month" name="period" value="${period}"></label><label class="field">Paid on<input type="date" name="date" value="${C.dateStr()}"></label>
      <p id="pay-note" class="full muted" role="status" hidden></p>
      <label class="field">Rent (₹)<input name="rent" ${new Safe(amount)}></label><label class="field">Maintenance (₹)<input name="maint" ${new Safe(amount)}></label>
      <label class="field">Other charges (₹)<input name="extra" ${new Safe(amount)}></label><label class="field">Note<input name="notes" maxlength="200" placeholder="UPI, cash"></label>
      <div class="sum full"><span>Total received</span><b id="pay-total" class="num"></b></div>
      <label class="check full" id="settle-row" hidden><input type="checkbox" name="settled"><span id="settle-text"></span></label></div>`,
    html`<button type="button" class="btn" data-act="close-sheet">Cancel</button><button class="btn primary">Save and make receipt</button>`, savePayment);
    paymentDefaults(); sheetStart = sheetValues();
  }
  function paymentContext() {
    const f = $('sheet-form').elements, t = find('tenants', f.tenantId.value);
    return { f, t, s: t && C.isPeriod(f.period.value) ? C.monthStatus(t, data.payments, f.period.value) : null };
  }
  function paymentDefaults() {
    const { f, t, s } = paymentContext();
    f.rent.value = f.maint.value = '';
    if (s) {
      if (!s.payments.length) { f.rent.value = t.rent; f.maint.value = t.maintenance || ''; } else if (s.balance) f.rent.value = s.balance;
    }
    const note = $('pay-note');
    note.hidden = !(s && s.payments.length);
    if (!note.hidden) note.textContent = s.balance ? `${inr(s.received)} already received for this month. ${inr(s.balance)} is left.`
      : `This month is already paid (${s.payments.map((p) => p.receiptNo).join(', ')}). Saving adds another receipt.`;
    paymentTotals();
  }
  function paymentTotals() {
    const { f, s } = paymentContext(), rent = C.money(f.rent.value) + C.money(f.maint.value);
    $('pay-total').textContent = inr(rent + C.money(f.extra.value));
    const short = s ? Math.round((s.balance - rent) * 100) / 100 : 0;
    $('settle-row').hidden = !(short > 0 && rent > 0);
    $('settle-text').textContent = `Treat the month as fully paid (${inr(short)} less)`;
    if ($('settle-row').hidden) f.settled.checked = false;
  }
  function savePayment(f) {
    const t = find('tenants', f.tenantId);
    if (!t) return 'Choose a tenant.';
    if (!C.isPeriod(f.period)) return 'Choose the month this rent is for.';
    if (!C.isDate(f.date)) return 'Choose the date it was paid.';
    if ([f.rent, f.maint, f.extra].some((v) => Number(v) < 0)) return 'Amounts cannot be negative.';
    const s = C.monthStatus(t, data.payments, f.period);
    const p = { id: newId(), tenantId: t.id, period: f.period, date: f.date, rent: C.money(f.rent), maint: C.money(f.maint), extra: C.money(f.extra),
      due: s.due, notes: f.notes.trim(), receiptNo: C.nextReceiptNo(data.payments, get('receipt')), tenant: snapshot(t), updatedAt: Date.now() };
    if (f.settled) p.settled = true;
    if (!C.paymentTotal(p)) return 'Enter the amount received.';
    data.payments.push(p); $('sheet').close();
    if (!commit()) return;
    set('receipt', p.receiptNo.replace(/\D/g, ''));
    toast(`Saved as ${p.receiptNo}`); showReceipt(p.id);
  }
  function showReceipt(id) {
    if (page !== 'receipt') cameFrom = page;
    receiptId = id; if ($('sheet').open) $('sheet').close(); go('receipt');
  }
  async function deletePayment(id) {
    const p = find('payments', id);
    if (!p || !(await ask(`Delete ${p.receiptNo}?`, `${inr(C.paymentTotal(p))} from ${payer(p).name} will no longer count as received. The receipt number is not used again.`, 'Delete payment', true))) return;
    set('receipt', String(Math.max(Number(get('receipt')) || 0, Number(C.nextReceiptNo(data.payments).replace(/\D/g, '')) - 1)));
    data.payments = data.payments.filter((x) => !C.same(x.id, id)); data.deleted[`p:${id}`] = Date.now();
    page = cameFrom; if (commit()) toast('Payment deleted'); go(cameFrom);
  }
  function shareReceipt(id) {
    const p = find('payments', id), text = `${property()}\nRent receipt ${p.receiptNo}\n${payer(p).name}, ${C.periodLabel(p.period)}\nReceived ${inr(C.paymentTotal(p))} on ${C.dateLabel(p.date)}`;
    if (native) native.shareText(text); else navigator.share({ text }).catch(() => {});
  }

  // ── Backup
  function backupDone() { set('backup', String(Date.now())); toast('Backup saved'); render(); }
  function backup() {
    const name = `RentManager_Backup_${C.dateStr()}.json`;
    const body = JSON.stringify({ version: 4, exportedAt: new Date().toISOString(), property: get('property'), tenants: data.tenants, payments: data.payments }, null, 2);
    if (native) return native.saveFile(name, body); // answers through onNativeEvent
    const url = URL.createObjectURL(new Blob([body], { type: 'application/json' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: name });
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000); backupDone();
  }
  async function restore(file) {
    let next;
    try { next = C.parseBackup(await file.text()); } catch { return toast('That file is not a Rent Manager backup.', true); }
    if (!(await ask('Restore this backup?', `It has ${count(next.tenants.length, 'tenant')} and ${count(next.payments.length, 'payment')}. They replace the ${count(data.tenants.length, 'tenant')} and ${count(data.payments.length, 'payment')} here now${get('api') ? ', and on every synced device' : ''}.`, 'Restore', true))) return;
    replaceAll(next); if (commit()) toast('Backup restored');
  }
  /** Swap in a new set of records so that synced devices follow, instead of merging the old ones back. */
  function replaceAll(next) {
    const now = Date.now(), deleted = { ...data.deleted };
    for (const [k, list] of [['t:', 'tenants'], ['p:', 'payments']]) {
      for (const r of data[list]) deleted[k + r.id] = now;
      for (const r of next[list]) { delete deleted[k + r.id]; r.updatedAt = now + 1; }
    }
    data = { tenants: next.tenants, payments: next.payments, deleted };
  }
  async function wipe() {
    if (!(await ask('Delete all records?', `${count(data.tenants.length, 'tenant')} and ${count(data.payments.length, 'payment')} will be removed${get('api') ? ' here and on every synced device' : ' from this device'}. Only a backup can bring them back.`, 'Delete everything', true))) return;
    replaceAll({ tenants: [], payments: [] }); if (commit()) toast('All records deleted');
  }

  // ── Google Drive sync: read, merge, and write back only when something differs
  let syncTimer, pollTimer, syncing = false, again = false;
  const pill = (t) => { $('sync').hidden = !get('api'); $('sync').textContent = t; };
  async function sync() {
    const url = get('api');
    if (!url || $('app').hidden) return false;
    if (syncing) { again = true; return false; }
    syncing = true; pill('Syncing');
    try {
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) throw new Error(res.status);
      const remote = await res.json();
      // A brand-new file may be {} or null. Anything else without both lists is an error page, not data.
      const blank = remote === null || (typeof remote === 'object' && !Object.keys(remote).length);
      if (!blank && !(Array.isArray(remote.tenants) && Array.isArray(remote.payments))) throw new Error('unexpected reply');
      if ($('app').hidden || get('api') !== url) return false;
      const before = C.fingerprint(data), merged = C.mergeStates(data, remote || {});
      if (C.fingerprint(merged) !== before) { data = merged; writeAll(); render(); pushReminders(); }
      if (blank || C.fingerprint(remote) !== C.fingerprint(merged)) {
        const saved = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ ...merged, updatedAt: new Date().toISOString() }) });
        if (!saved.ok) throw new Error(saved.status);
      }
      pill('Synced'); return true;
    } catch { pill(navigator.onLine ? 'Sync failed' : 'Offline'); return false; } finally {
      syncing = false; if (again) { again = false; syncSoon(); }
    }
  }
  function syncSoon() { if (get('api')) { clearTimeout(syncTimer); syncTimer = setTimeout(sync, 800); } }
  function startSync() { stopSync(); pill(''); if (get('api')) { sync(); pollTimer = setInterval(() => document.hidden || sync(), 30000); } }
  function stopSync() { clearInterval(pollTimer); clearTimeout(syncTimer); }
  window.addEventListener('online', syncSoon);

  // ── Android reminders
  function reminders() { try { return { on: false, day: 5, hour: 10, ...JSON.parse(get('reminders') || '{}') }; } catch { return { on: false, day: 5, hour: 10 }; } }
  function saveReminders(r) { set('reminders', JSON.stringify(r)); pushReminders(); }
  function pushReminders() { if (native) native.setReminders(JSON.stringify({ ...reminders(), tenants: C.reminderData(data.tenants, data.payments) })); }
  window.onNativeEvent = (type, ok) => {
    if (type === 'saved') { if (ok) backupDone(); else toast('The backup was not saved.', true); }
    if (type === 'notifications') { if (page === 'settings') refreshSettings(); if (!ok) toast('Notifications are off. You can allow them in Settings.', true); }
  };
  /** Android back button. Returns false when the app itself should close. */
  window.appBack = () => {
    if ($('confirm').open) $('confirm').close(''); else if ($('sheet').open) closeSheet();
    else if ($('app').hidden || page === 'home') return false; else go(page === 'receipt' ? cameFrom : 'home');
    return true;
  };

  // ── Events
  const ACTIONS = {
    'add-tenant': () => tenantForm(), tenant: (d) => tenantSheet(d.id), 'edit-tenant': (d) => tenantForm(d.id), 'delete-tenant': (d) => deleteTenant(d.id),
    review: (d) => reviewRent(d.id), 'skip-review': (d) => setRent(d.id, find('tenants', d.id).rent),
    'add-payment': (d) => paymentForm(d.id, d.period || (page === 'rent' ? month : undefined)), receipt: (d) => showReceipt(d.id), 'delete-payment': (d) => deletePayment(d.id),
    share: (d) => shareReceipt(d.id), back: () => go(cameFrom), 'close-sheet': closeSheet,
    print: () => (native ? native.print(`${find('payments', receiptId).receiptNo}`) : window.print()),
    month: (d) => { month = C.shiftPeriod(month, Number(d.by)); render(); }, 'clear-filters': () => { filterTenant = filterMonth = ''; render(); },
    backup, wipe, restore: () => { if (page !== 'settings') go('settings'); $('restore-file').click(); }, 'sign-out': signOut,
    sync: async () => toast((await sync()) ? 'Synced with Google Drive' : 'Could not reach Google Drive. Your changes are safe here.'),
    disconnect: async () => {
      if (!get('api') || !(await ask('Disconnect sync?', 'Your records stay on this device and in Drive.', 'Disconnect'))) return;
      localStorage.removeItem(KEYS.api); stopSync(); pill(''); document.querySelector('[data-form=sync]').url.value = ''; refreshSettings(); toast('Sync disconnected');
    },
    'test-notify': () => native.testNotification(), install: () => { installPrompt.prompt(); $('install').hidden = true; },
  };
  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-act],[data-nav]');
    if (!el) return;
    if (el.dataset.nav) go(el.dataset.nav); else ACTIONS[el.dataset.act](el.dataset);
  });
  document.addEventListener('input', (e) => {
    const el = e.target;
    if (el.id === 'search') { query = el.value; $('tenant-list').innerHTML = tenantList(); }
    if ('aadhaar' in el.dataset) el.value = el.value.replace(/\D/g, '').slice(0, 12).replace(/(\d{4})(?=\d)/g, '$1 ');
    if (['rent', 'maint', 'extra'].includes(el.name) && $('pay-total') && $('sheet').open && sheetSubmit === savePayment) paymentTotals();
  });
  document.addEventListener('change', (e) => {
    const el = e.target;
    if (el.id === 'f-tenant') { filterTenant = el.value; render(); }
    if (el.id === 'f-month') { filterMonth = el.value; render(); }
    if (el.id === 'restore-file' && el.files[0]) { restore(el.files[0]); el.value = ''; }
    if (['tenantId', 'period'].includes(el.name) && sheetSubmit === savePayment) paymentDefaults();
  });
  const FORMS = {
    property(f) { set('property', f.name.trim()); toast('Name saved'); },
    reminders(f) {
      const day = Math.round(Number(f.day));
      if (!(day >= 1 && day <= 28)) return toast('Choose a day from 1 to 28.', true);
      saveReminders({ on: !!f.on, day, hour: Number(f.hour) });
      if (f.on && !native.notificationsAllowed()) native.requestNotifications(); else toast('Reminders saved');
    },
    async sync(f) {
      if (!/^https:\/\/script\.google\.com\/macros\/.+\/exec$/.test(f.url.trim())) return toast('Paste the script.google.com link that ends in /exec.', true);
      const old = get('api');
      set('api', f.url.trim());
      if (await sync()) { startSync(); refreshSettings(); toast('Connected to Google Drive'); } else {
        if (old) set('api', old); else localStorage.removeItem(KEYS.api);
        pill(''); toast('Could not connect. Check the link and your internet.', true);
      }
    },
    async login(f, form) {
      const user = f.user.trim();
      if (!user || !f.pass) return toast('Fill in every box.', true);
      if (f.pass.length < 6) return toast('Use at least 6 characters for the new password.', true);
      if (f.pass !== f.again) return toast('The new passwords do not match.', true);
      if (!(await checkLogin(login().user, f.old))) return toast('The current password is not right.', true);
      await storeLogin(user, f.pass); form.reset(); form.user.value = user; toast('Login changed');
    },
  };
  document.addEventListener('submit', (e) => {
    const name = e.target.dataset.form;
    if (name) { e.preventDefault(); FORMS[name](Object.fromEntries(new FormData(e.target)), e.target); }
  });
  // Another tab of the app changed the records: use its copy.
  window.addEventListener('storage', (e) => {
    if (!$('app').hidden && [KEYS.tenants, KEYS.payments, KEYS.deleted].includes(e.key)) { readAll(); render(); }
  });
  // Coming back after midnight or a month change must not show old figures.
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !$('app').hidden) { render(); syncSoon(); } });

  let installPrompt;
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installPrompt = e; $('install').hidden = false; });
  if (!native && 'serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});

  if (get('stay') && login()) enter(); else showAuth();
})();
