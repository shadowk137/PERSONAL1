// Rent Manager Pro: screens, storage, sign-in and sync. The data rules live in core.js.
(() => {
  'use strict';
  const C = window.Core;
  const KEYS = {
    tenants: 'rms-tenants-v3', payments: 'rms-payments-v3', agreements: 'rms-agreements-v1', deleted: 'rms-deleted-v1', auth: 'rms-auth',
    property: 'rms-propname', stay: 'rms-stay', backup: 'rms-last-backup',
    receipt: 'rms-last-receipt', reminders: 'rms-reminders',
  };
  /** Present only inside the Android app (see android/…/MainActivity.java). */
  const native = window.NativeApp || null;
  const drive = window.CloudDrive;
  const $ = (id) => document.getElementById(id);

  // ── Safe HTML: every ${value} is escaped unless it is itself html`…`.
  class Safe { constructor(s) { this.s = s; } toString() { return this.s; } }
  const esc = (v) => String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const put = (v) => v instanceof Safe ? v.s : Array.isArray(v) ? v.map(put).join('')
    : v === null || v === undefined || v === false ? '' : esc(v);
  const html = (parts, ...vals) => new Safe(parts.reduce((out, p, i) => out + put(vals[i - 1]) + p));
  const icon = (name) => html`<svg aria-hidden="true"><use href="#i-${name}"/></svg>`;

  const inr = (n) => '₹' + (Number(n) || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
  const compact = (n) => (n >= 1e5 ? `₹${+(n / 1e5).toFixed(1)}L` : n >= 1000 ? `₹${+(n / 1000).toFixed(1)}k` : `₹${Math.round(n)}`);
  const signed = (n) => `${n < 0 ? '−' : '+'}${inr(Math.abs(n))}`;
  const initials = (n) => n.trim().split(/\s+/).slice(0, 2).map((w) => [...w][0] || '').join('').toUpperCase();
  const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const STATE = { paid: 'Paid', partial: 'Part paid', due: 'Due' };

  // ── Storage
  const get = (k) => localStorage.getItem(KEYS[k]) || '';
  const set = (k, v) => localStorage.setItem(KEYS[k], v);
  const nothing = () => ({ tenants: [], payments: [], agreements: [], deleted: {} });
  let data = nothing();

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
    data = C.cleanState({ tenants: readList('tenants'), payments: readList('payments'), agreements: readList('agreements'), deleted: readList('deleted') });
  }
  function writeAll() {
    try {
      set('tenants', JSON.stringify(data.tenants));
      set('payments', JSON.stringify(data.payments));
      set('agreements', JSON.stringify(data.agreements));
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

  // ── Agreement PDFs. The files sit in IndexedDB on this device; their names and owners are ordinary synced records.
  let filesDb;
  function files(mode, work) {
    filesDb = filesDb || new Promise((ok, no) => {
      const q = indexedDB.open('rent-manager', 1);
      q.onupgradeneeded = () => q.result.createObjectStore('files'); q.onsuccess = () => { q.result.onversionchange = () => { q.result.close(); filesDb = null; }; ok(q.result); }; q.onerror = () => { filesDb = null; no(q.error); };
    });
    return filesDb.then((db) => new Promise((ok, no) => {
      const tx = db.transaction('files', mode), q = work(tx.objectStore('files'));
      tx.oncomplete = () => ok(q.result); tx.onerror = tx.onabort = () => no(tx.error);
    }));
  }
  const fileGet = (id) => files('readonly', (s) => s.get(String(id)));
  const filePut = (id, bytes) => files('readwrite', (s) => s.put(bytes, String(id)));
  const fileDrop = (id) => files('readwrite', (s) => s.delete(String(id)));
  const fileIds = () => files('readonly', (s) => s.getAllKeys());
  const toBase64 = (bytes) => new Promise((ok, no) => {
    const r = new FileReader(); r.onload = () => ok(r.result.slice(r.result.indexOf(',') + 1)); r.onerror = () => no(r.error); r.readAsDataURL(new Blob([bytes]));
  });
  const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0)).buffer;
  const isPdf = (bytes) => new TextDecoder('latin1').decode(bytes.slice(0, 1024)).includes('%PDF-');
  const cloudName = (id) => `agreement-${id}.pdf`;
  const MAX_PDF = 10 * 1024 * 1024;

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

  let sheetSubmit = null, sheetStart = '', sheetTenant = null;
  const sheetValues = () => JSON.stringify([...new FormData($('sheet-form'))]);
  function openSheet(title, body, foot, onSubmit) {
    $('sheet-title').textContent = title; $('sheet-body').innerHTML = body; $('sheet-foot').innerHTML = foot;
    $('sheet-error').textContent = ''; sheetSubmit = onSubmit || null; sheetTenant = null;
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
    stopSync(); localStorage.removeItem(KEYS.stay); data = nothing();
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

  function owed(t, now = C.periodOf()) {
    const months = C.backlog(t, data.payments, now), old = C.backlogTotal(months);
    const balance = C.coversPeriod(t, now) && !t.waived.includes(now) ? C.monthStatus(t, data.payments, now).balance : 0;
    return { t, months, old, balance, total: old + balance };
  }
  const monthsText = (months) => (months.length === 1 ? C.periodLabel(months[0].period, true) : `${months.length} earlier months`);
  const owedText = (o) => [o.balance > 0 && `${inr(o.balance)} this month`, o.old > 0 && `${inr(o.old)} from ${monthsText(o.months)}`].filter(Boolean).join(' + ');
  /** Rent increases and move-outs in the next 60 days, plus yearly increases not dealt with yet. */
  function comingUp(today) {
    const limit = C.dateStr(new Date(Date.now() + 60 * 864e5)), out = [];
    for (const t of data.tenants) {
      const late = C.rentReview(t, today), next = C.nextRise(t, today);
      const planned = C.rentTimeline(t).filter((p) => p.index >= 0 && p.date > today);
      if (late) out.push({ t, date: late.anniversary, late: true, act: 'review', text: `Yearly ${t.increment}% increase to ${inr(late.to)}` });
      for (const p of planned) out.push({ t, date: p.date, act: 'tenant', text: `Rent changes to ${inr(p.rent)}` });
      if (!late && !planned.length && next && next.date <= limit) out.push({ t, date: next.date, act: 'tenant', text: `Yearly ${t.increment}% increase to ${inr(next.to)}` });
      if (t.exit && t.exit >= today && t.exit <= limit) out.push({ t, date: t.exit, act: 'tenant', text: t.deposit ? `Moving out, ${inr(t.deposit)} deposit held` : 'Moving out' });
    }
    return out.sort((a, b) => a.date.localeCompare(b.date)).slice(0, 8);
  }
  /** Each column is the month's rent; the solid part is what came in. Tapping one opens that month. */
  function monthsChart(now) {
    const months = [5, 4, 3, 2, 1, 0].map((i) => { const period = C.shiftPeriod(now, -i); return { period, ...C.monthSummary(data.tenants, data.payments, period) }; });
    const top = Math.max(1, ...months.map((m) => m.received + m.outstanding)), H = 110;
    const bar = (v) => (v > 0 ? Math.max(3, Math.round((v / top) * H)) : 0);
    return html`<div class="card chart"><div class="bars">${months.map((m) => {
      const all = bar(m.received + m.outstanding), got = Math.min(all, bar(m.received)), label = `${C.periodLabel(m.period)}: ${inr(m.received)} collected, ${inr(m.outstanding)} not collected`;
      return html`<button data-act="open-month" data-period="${m.period}" title="${label}" aria-label="${label}"><span class="num">${compact(m.received)}</span>
        <svg viewBox="0 0 30 ${H}" width="30" height="${H}" aria-hidden="true"><rect class="track" y="${H - all}" width="30" height="${all}" rx="4"/><rect class="fill" y="${H - got}" width="30" height="${got}" rx="4"/></svg>
        <span class="muted">${C.periodLabel(m.period, true).slice(0, 3)}</span></button>`;
    })}</div><div class="key"><span class="k-in">Collected</span><span>Not collected</span></div></div>`;
  }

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
      const today = C.dateStr(), year = today.slice(0, 4), inState = (st) => sum.rows.filter((r) => r.state === st).length;
      const staying = data.tenants.filter((t) => C.isCurrent(t)), total = sum.received + sum.outstanding;
      const firsts = sum.rows.map((r) => r.tenant.name.trim().split(/\s+/)[0]);
      const shortName = (r, i) => (firsts.filter((f) => f === firsts[i]).length > 1 ? r.tenant.name : firsts[i]);
      const detail = (r) => r.state === 'paid' ? (r.payments.length ? C.dateLabel(r.payments[r.payments.length - 1].date).replace(/ \d{4}$/, '') : 'Paid')
        : r.state === 'partial' ? `${inr(r.balance)} left` : inr(r.balance);
      const owing = data.tenants.map((t) => owed(t, now)).filter((o) => o.total > 0).sort((x, y) => y.total - x.total);
      const earlier = owing.reduce((n, o) => n + o.old, 0);
      const collectedYear = data.payments.filter((p) => p.date.startsWith(year)).reduce((n, p) => n + C.paymentTotal(p), 0);
      const last = Number(get('backup')), stale = data.payments.length > 0 && Date.now() - last > 30 * 864e5;
      const recent = [...data.payments].sort(byNewest).slice(0, 5), soon = comingUp(today);
      return html`<div class="home">
        <section class="building" aria-label="Rent for ${C.periodLabel(now)}">
          <div class="roof"><div><p>Collected, ${C.periodLabel(now, true)}</p><div class="big num">${inr(sum.received)}</div></div>
            <div class="roof-end"><p>${sum.outstanding ? 'Still to come' : 'All in'}</p><strong class="num">${inr(sum.outstanding)}</strong></div></div>
          <progress max="${total || 1}" value="${sum.received}" aria-label="Share of rent collected"></progress>
          <p class="num small">${total ? Math.floor((sum.received / total) * 100) : 100}% of ${inr(total)}${earlier > 0 && html`<br><strong>Plus ${inr(earlier)} owed from earlier months</strong>`}</p>
          <ul class="windows">${sum.rows.map((r, i) => html`<li><button class="${r.state}" data-act="tenant" data-id="${r.tenant.id}"
            aria-label="${r.tenant.name}: ${STATE[r.state]}, ${detail(r)}"><i class="pane"></i><span>${shortName(r, i)}</span><small class="num">${detail(r)}</small></button></li>`)}</ul>
          <div class="legend"><span class="l-paid">${inState('paid')} paid</span><span class="l-partial">${inState('partial')} part paid</span><span>${inState('due')} due</span></div>
        </section>
        <div class="stats">
          <div><span>Tenants staying</span><b class="num">${staying.length}</b></div>
          <div><span>Monthly rent</span><b class="num">${inr(staying.reduce((n, t) => n + C.monthlyDue(t, now), 0))}</b></div>
          <div><span>Received in ${year}</span><b class="num">${inr(collectedYear)}</b></div>
          <div><span>Deposits held</span><b class="num">${inr(staying.reduce((n, t) => n + t.deposit, 0))}</b></div></div>
        <section><div class="block-head"><h2>Rent to collect</h2>${owing.length > 5 && html`<button class="link" data-nav="tenants">See all ${owing.length}</button>`}</div>
          ${owing.length ? html`<ul class="list">${owing.slice(0, 5).map((o) => html`<li class="split"><button class="row" data-act="tenant" data-id="${o.t.id}">
            <span class="main"><strong>${o.t.name}</strong><span class="muted small num">${owedText(o)}</span></span>
            <strong class="num">${inr(o.total)}</strong></button><button class="btn" data-act="add-payment" data-id="${o.t.id}" data-period="${o.balance > 0 ? now : o.months[0].period}" aria-label="Record rent from ${o.t.name}">Record</button></li>`)}</ul>`
            : html`<p class="done">Everyone has paid for ${C.periodLabel(now)}.</p>`}</section>
        <section><div class="block-head"><h2>Last 6 months</h2></div>${monthsChart(now)}</section>
        <section><div class="block-head"><h2>Coming up</h2></div>${soon.length ? html`<ul class="list">${soon.map((e) => html`<li><button class="row" data-act="${e.act}" data-id="${e.t.id}">
            <span class="main"><strong>${e.t.name}</strong><span class="muted small">${e.text}</span></span><span class="end">${e.late ? html`<span class="tag partial">Overdue</span>` : html`<span class="small num">${C.dateLabel(e.date)}</span>`}</span></button></li>`)}</ul>`
          : html`<p class="done">No rent increases or move-outs in the next 60 days.</p>`}</section>
        <section><div class="block-head"><h2>Latest payments</h2>${data.payments.length > 5 && html`<button class="link" data-nav="receipts">See all</button>`}</div>
          ${recent.length ? html`<ul class="list">${recent.map(paymentRow)}</ul>` : html`<p class="done">Payments you record show up here.</p>`}</section>
        ${stale && html`<div class="notice wide-item"><p>${last ? 'Your last backup is over a month old.' : 'You have not made a backup yet.'} Records live only on this device${drive.connected() ? ' and in Google Drive' : ''}.</p>
          <button class="btn" data-act="backup">Back up now</button></div>`}</div>`;
    },
    tenants() {
      return html`${data.tenants.length > 0 && html`<div class="filters"><input type="search" id="search" value="${query}" placeholder="Search name, phone or Aadhaar" aria-label="Search tenants"></div>`}
        <div id="tenant-list">${tenantList()}</div>`;
    },
    rent() {
      const sum = C.monthSummary(data.tenants, data.payments, month);
      const order = { due: 0, partial: 1, paid: 2 }, before = (t) => C.backlogTotal(C.backlog(t, data.payments, month));
      const rows = [...sum.rows].sort((a, b) => order[a.state] - order[b.state] || a.tenant.name.localeCompare(b.tenant.name));
      return html`<div class="month"><button class="icon-btn" data-act="month" data-by="-1" aria-label="Previous month">${icon('left')}</button>
          <strong aria-live="polite">${C.periodLabel(month)}</strong><button class="icon-btn" data-act="month" data-by="1" aria-label="Next month">${icon('right')}</button></div>
        <div class="totals"><div><span class="muted small">Collected</span><b class="num">${inr(sum.received)}</b></div>
          <div><span class="muted small">Outstanding</span><b class="num">${inr(sum.outstanding)}</b></div></div>
        ${!rows.length ? empty('No one to bill this month', 'Tenants appear here for every month they are staying with you.') : html`<ul class="list">${rows.map((r) => html`<li>
          <button class="row" data-act="tenant" data-id="${r.tenant.id}"><span class="avatar" aria-hidden="true">${initials(r.tenant.name)}</span>
            <span class="main"><strong>${r.tenant.name}</strong><span class="muted small num">${r.state === 'partial' ? `${inr(r.received)} of ${inr(r.due)} paid` : r.tenant.phone}</span>${before(r.tenant) > 0 && html`<span class="owes small num">Also owes ${inr(before(r.tenant))} from before</span>`}</span>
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
      const left = C.balanceAfter(p, data.payments), t = payer(p), aadhaar = C.maskAadhaar(t.aadhar), line = (k, v) => v && html`<dt>${k}</dt><dd>${v}</dd>`;
      return html`<article class="receipt"><header><div><h2>${property()}</h2><span class="muted">Rent receipt</span></div>
          <div class="end"><strong>${p.receiptNo}</strong><br><span class="muted">${C.dateLabel(p.date)}</span></div></header>
        <dl class="facts">${line('Received from', t.name)}${line('Phone', t.phone)}${line('Aadhaar', aadhaar)}${line('Rent for', C.periodLabel(p.period))}
          ${t.occupancy && line('Tenant since', C.dateLabel(t.occupancy))}${t.deposit > 0 && line('Deposit held', inr(t.deposit))}</dl>
        <dl class="facts num">${line('Rent', inr(p.rent))}${p.maint > 0 && line('Maintenance', inr(p.maint))}${p.extra > 0 && line('Other charges', inr(p.extra))}${line('Note', p.notes)}</dl>
        <div class="total num"><span>Total received</span><b>${inr(C.paymentTotal(p))}</b></div>
        ${left > 0 && html`<p class="left num">Still owed for ${C.periodLabel(p.period)}: <strong>${inr(left)}</strong></p>`}<div class="sign">Signature</div></article>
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
      <section class="card"><h2>Google Drive</h2><p id="sync-state" role="status"></p>
        <div class="stack" id="drive-off"><label class="field">Client ID<input id="client-id" value="${drive.saved().clientId}" placeholder="…apps.googleusercontent.com" autocapitalize="none" autocomplete="off" spellcheck="false"></label>
          <label class="field">Client secret<input id="client-secret" type="password" value="${drive.saved().secret}" autocapitalize="none" autocomplete="off" spellcheck="false"><small>Use the same ID and secret on both phones.</small></label>
          <div class="actions"><button type="button" class="btn primary" data-act="connect">Connect Google Drive</button></div></div>
        <div class="actions" id="drive-on"><button type="button" class="btn primary" data-act="sync">Sync now</button><button type="button" class="btn" data-act="disconnect">Disconnect</button></div>
        <details><summary>How to set it up</summary><ol><li>Once only: register the app with Google and copy its client ID and secret. The README has the steps.</li><li>On each phone, paste both and tap Connect Google Drive. It shows a code.</li>
          <li>The account owner opens google.com/device, signs in with the Gmail account that holds the records, and enters the code. No password needs to be shared.</li></ol></details></section>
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
  function lastRise(t) {
    const p = C.rentTimeline(t).filter((x) => x.index >= 0 && x.date <= C.dateStr()).pop();
    return p ? `${signed(p.change)} on ${C.dateLabel(p.date)}` : `Same rent since ${C.dateLabel(t.occupancy)}`;
  }
  function tenantList() {
    if (!data.tenants.length) return empty('No tenants yet', 'Add a tenant to start tracking rent and printing receipts.', 'add-tenant', 'Add tenant');
    const q = query.trim().toLowerCase(), digits = q.replace(/\D/g, '');
    const list = data.tenants.filter((t) => !q || t.name.toLowerCase().includes(q) ||
      (digits && (t.phone.replace(/\D/g, '').includes(digits) || t.aadhar.replace(/\D/g, '').includes(digits))))
      .sort((a, b) => Number(C.isCurrent(b)) - Number(C.isCurrent(a)) || a.name.localeCompare(b.name));
    if (!list.length) return empty('No match', 'Check the spelling or search by phone number.');
    return html`<ul class="list">${list.map((t) => html`<li><button class="row" data-act="tenant" data-id="${t.id}"><span class="avatar" aria-hidden="true">${initials(t.name)}</span>
      <span class="main"><strong>${t.name}</strong><span class="muted small num">${lastRise(t)}</span>${owed(t).old > 0 && html`<span class="owes small num">Owes ${inr(owed(t).old)} from ${monthsText(owed(t).months)}</span>`}</span>
      <span class="end">${C.isCurrent(t) ? html`<strong class="num">${inr(C.monthlyDue(t, C.periodOf()))}</strong><span class="muted small">a month</span>` : html`<span class="tag">Moved out</span>`}</span></button></li>`)}</ul>`;
  }
  function remindLink(r, period) {
    const to = C.whatsappNumber(r.tenant.phone);
    if (!to) return '';
    const late = C.backlog(r.tenant, data.payments, period), old = C.backlogTotal(late);
    const text = `Hello ${r.tenant.name}, a reminder that ${inr(r.balance)} rent for ${C.periodLabel(period)} is due${old > 0 ? `, plus ${inr(old)} from ${monthsText(late)}` : ''}. Thank you.${get('property') ? ` ${property()}` : ''}`;
    return html`<a class="btn" href="https://wa.me/${to}?text=${encodeURIComponent(text)}" target="_blank" rel="noopener">Remind on WhatsApp</a>`;
  }
  function refreshSettings() {
    const last = Number(get('backup'));
    $('backup-state').textContent = `${count(data.tenants.length, 'tenant')} and ${count(data.payments.length, 'payment')}. ` +
      (last ? `Last backup: ${C.dateLabel(C.dateStr(new Date(last)))}.` : 'No backup saved yet.');
    const on = drive.connected();
    $('drive-on').hidden = !on; $('drive-off').hidden = on && !signInAgain;
    $('sync-state').textContent = trouble || (signInAgain ? 'Google needs you to sign in again. Your changes are safe on this device.'
      : on ? 'Connected. While the app is open, changes from the other phone show up within a few seconds.'
        : 'Keeps records and agreements in your Google Drive and shares them between two phones.');
    if (native) {
      const f = document.querySelector('[data-form=reminders]'), r = reminders();
      if (!f.contains(document.activeElement)) { f.on.checked = r.on; f.day.value = r.day; f.hour.value = r.hour; }
      $('notify-state').textContent = native.notificationsAllowed() ? '' : 'Notifications are blocked for this app. Allow them in Android settings to get reminders.';
    }
  }

  // ── Tenant sheets
  function span(from, to) {
    const [a, b] = [from, to].map((d) => d.split('-').map(Number));
    const n = (b[0] - a[0]) * 12 + b[1] - a[1] - (b[2] < a[2] ? 1 : 0), y = Math.floor(n / 12), m = n % 12;
    return n < 1 ? 'less than a month' : [y && count(y, 'year'), m && count(m, 'month')].filter(Boolean).join(' ');
  }
  function timeline(t) {
    const today = C.dateStr(), points = C.rentTimeline(t), next = C.nextRise(t, today), first = points[0].rent;
    const nowRent = C.rentOn(t, today), rose = nowRent - first, live = points.filter((p, i) => i === 0 || p.date <= today).pop();
    const planned = points.some((p) => p.index >= 0 && p.date > today);
    const item = (p, i) => {
      const end = points[i + 1] ? points[i + 1].date : (t.exit && t.exit < today ? t.exit : today), future = p.index >= 0 && p.date > today;
      const body = html`<span class="when">${C.dateLabel(p.date)}${p === live && C.isCurrent(t) && html` <span class="tag paid">Now</span>`}${future && html` <span class="tag partial">Planned</span>`}</span>
        <span class="amount num"><strong>${inr(p.rent)}</strong>${p.index >= 0 && html`<span class="${p.change < 0 ? 'down' : 'up'}">${signed(p.change)} (${Math.abs(p.percent)}%)</span>`}</span>
        <span class="muted small">${p.index < 0 ? 'Rent at move-in' : future ? `Counts from ${C.periodLabel(C.firstMonth(p.date))}` : ''}${!future && C.isDate(p.date) && end >= p.date && `${p.index < 0 ? ', lasted ' : 'Lasted '}${span(p.date, end)}${p === live && C.isCurrent(t) ? ' so far' : ''}`}</span>`;
      return html`<li class="${p === live ? 'live' : ''} ${future ? 'future' : ''}">${p.index < 0 ? html`<div>${body}</div>`
        : html`<button type="button" data-act="edit-rise" data-id="${t.id}" data-index="${p.index}" aria-label="Edit change on ${C.dateLabel(p.date)}: ${signed(p.change)} to ${inr(p.rent)}">${body}</button>`}</li>`;
    };
    return html`<section class="block"><div class="block-head"><h2>Rent history</h2><button type="button" class="btn" data-act="add-rise" data-id="${t.id}">Add change</button></div>
      ${rose !== 0 && html`<p class="muted num">${rose > 0 ? 'Up' : 'Down'} ${inr(Math.abs(rose))} (${Math.abs(Math.round((rose / first) * 1000) / 10)}%) since move-in.</p>`}
      <ol class="timeline">${next && !planned && html`<li class="future"><div><span class="when">${C.dateLabel(next.date)}</span><span class="amount num"><strong>${inr(next.to)}</strong><span>+${t.increment}%</span></span>
        <span class="muted small">Next yearly increase, not applied until you confirm it</span></div></li>`}${points.map(item).reverse()}</ol>
      ${points.length === 1 && html`<p class="muted small">Raised the rent before? Tap Add change and enter the date it happened.</p>`}</section>`;
  }
  function riseForm(id, index = -1, preset = {}) {
    const t = find('tenants', id);
    if (!t) return;
    const editing = index >= 0 ? C.rentTimeline(t).find((p) => p.index === index) : null, others = () => C.rentPoints(t).slice(1).filter((_, i) => i !== index);
    const before = (date) => { const p = [C.rentPoints(t)[0], ...others()].filter((x, i) => i === 0 || x.date < date).pop(); return p.rent; };
    const date = editing ? editing.date : preset.date || C.dateStr(), amount = 'type="number" min="1" step="any" inputmode="decimal"';
    const read = () => { const f = $('sheet-form').elements; return { date: f.date.value, before: C.money(f.before.value), rent: C.money(f.rent.value) }; };
    const explain = () => {
      const v = read(), ok = C.isDate(v.date) && v.before && v.rent;
      $('rise-diff').textContent = ok ? `${signed(v.rent - v.before)} (${Math.abs(Math.round((v.rent / v.before - 1) * 1000) / 10)}%)` : '—';
      $('rise-note').textContent = ok ? `Rent for ${C.periodLabel(C.firstMonth(v.date))} onwards is ${inr(v.rent)}.${v.date.endsWith('-01') ? '' : ' To include the month itself, use the 1st.'}` : '';
    };
    openSheet(editing ? 'Edit rent change' : 'Add rent change', html`<div class="grid pair"><p class="full">${t.name}</p>
      <label class="field full">Changed on<input type="date" name="date" value="${date}"></label>
      <label class="field">Rent before (₹)<input name="before" ${new Safe(amount)} value="${before(date)}"></label><label class="field">New rent (₹)<input name="rent" ${new Safe(amount)} value="${editing ? editing.rent : preset.rent || ''}"></label>
      <div class="sum full"><span>Change</span><b id="rise-diff" class="num"></b></div><p id="rise-note" class="full muted small" role="status"></p>
      ${editing && html`<div class="full"><button type="button" class="btn danger" data-act="delete-rise" data-id="${t.id}" data-index="${index}">Delete this change</button></div>`}</div>`,
    html`${preset.review ? html`<button type="button" class="btn" data-act="skip-review" data-id="${t.id}">Keep ${inr(t.rent)}</button>` : html`<button type="button" class="btn" data-act="tenant" data-id="${t.id}">Back</button>`}<button class="btn primary">Save change</button>`, () => {
      const v = read();
      if (outdated(t)) return CHANGED;
      if (!C.isDate(v.date)) return 'Choose the date the rent changed.';
      if (t.occupancy && v.date <= t.occupancy) return `The date must be after they moved in (${C.dateLabel(t.occupancy)}).`;
      if (!v.before || !v.rent) return 'Enter the rent before and after the change.';
      if (v.before === v.rent) return 'The two amounts are the same.';
      if (others().some((p) => p.date === v.date)) return 'There is already a change on that date. Edit that one instead.';
      saveHistory(C.saveRise(t, { ...v, index }), 'Rent change saved');
    });
    const f = $('sheet-form').elements; let typed = false;
    f.before.oninput = () => { typed = true; };
    f.date.onchange = () => { if (!typed && C.isDate(f.date.value)) f.before.value = before(f.date.value); explain(); };
    $('sheet-body').oninput = () => { if ($('rise-diff')) explain(); };
    explain();
  }
  function saveHistory(tenant, message) {
    data.tenants = data.tenants.map((x) => (C.same(x.id, tenant.id) ? { ...tenant, updatedAt: Date.now() } : x));
    const ok = commit(); tenantSheet(tenant.id); if (ok) toast(message);
  }
  async function deleteRise(id, index) {
    const t = find('tenants', id), p = C.rentTimeline(t).find((x) => x.index === index);
    if (await ask('Delete this rent change?', `The ${signed(p.change)} change on ${C.dateLabel(p.date)} is removed from ${t.name}’s history. Receipts are not affected.`, 'Delete change', true)) saveHistory(C.removeRise(t, index), 'Rent change deleted');
  }
  /** What this tenant owes, month by month. Short months stay here until they are paid or written off. */
  function duesSection(t) {
    const now = C.periodOf(), o = owed(t, now), s = C.monthStatus(t, data.payments, now), staying = C.coversPeriod(t, now);
    const rows = [...o.months.map((m) => ({ ...m, old: true })), ...(o.balance > 0 ? [{ period: now, due: s.due, received: s.received, balance: s.balance }] : [])];
    const cleared = C.clearedLate(t, data.payments).reverse();
    return html`<section class="dues ${o.total > 0 ? 'owing' : 'clear'}"><div class="sum"><span>${o.total > 0 ? 'Owes in total' : staying ? `${C.periodLabel(now)} is paid` : 'Nothing owed'}</span><b class="num">${inr(o.total || (staying ? s.received : 0))}</b></div>
      ${rows.length > 0 && html`<ul class="ledger">${rows.map((m) => html`<li><div class="main"><strong>${C.periodLabel(m.period)}</strong>
        <span class="num small">${m.received > 0 ? `Paid ${inr(m.received)} of ${inr(m.due)}. Owes ${inr(m.balance)} more.` : `Nothing paid of ${inr(m.due)}.`}</span>
        ${m.old && html`<span class="small muted">Backlog, carried forward</span>`}</div><b class="num">${inr(m.balance)}</b>
        <div class="actions"><button type="button" class="btn" data-act="add-payment" data-id="${t.id}" data-period="${m.period}" aria-label="Collect ${inr(m.balance)} for ${C.periodLabel(m.period)}">Collect</button>
          ${m.old && html`<button type="button" class="btn" data-act="waive" data-id="${t.id}" data-period="${m.period}">Write off</button>`}</div></li>`)}</ul>`}
      ${cleared.length + t.waived.length > 0 && html`<details><summary>Past backlogs (${cleared.length + t.waived.length})</summary><ul class="past">${cleared.map((c) => html`<li>${C.periodLabel(c.period)}: ${inr(c.short)} short, cleared on ${C.dateLabel(c.clearedOn)}</li>`)}
        ${t.waived.map((p) => html`<li>${C.periodLabel(p)}: written off <button type="button" class="link" data-act="unwaive" data-id="${t.id}" data-period="${p}">Undo</button></li>`)}</ul></details>`}</section>`;
  }
  async function waive(id, period, on) {
    const t = find('tenants', id), m = C.backlog(t, data.payments).find((x) => x.period === period);
    if (on && (!m || !(await ask(`Write off ${inr(m.balance)}?`, `${t.name} will no longer owe anything for ${C.periodLabel(period)}. You can undo this later.`, 'Write off', true)))) return;
    const now = find('tenants', id);
    saveHistory({ ...now, waived: on ? [...now.waived, period].sort() : now.waived.filter((p) => p !== period) }, on ? 'Written off' : 'Added back to the backlog');
  }

  // ── Rental agreements
  const sizeText = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
  function agreementSection(t) {
    const list = data.agreements.filter((a) => C.same(a.tenantId, t.id)).sort((a, b) => b.id - a.id);
    return html`<section class="block"><div class="block-head"><h2>Rental agreement</h2><button type="button" class="btn" data-act="add-pdf" data-id="${t.id}">Add PDF</button></div>
      ${list.length ? html`<ul class="list">${list.map((a) => html`<li class="split"><button type="button" class="row" data-act="open-pdf" data-id="${a.id}"><span class="main"><strong>${a.name}</strong>
        <span class="muted small">${sizeText(a.size)}, added ${C.dateLabel(a.date)}<span data-file="${a.id}"></span></span></span></button>
        <button type="button" class="btn danger" data-act="delete-pdf" data-id="${a.id}" aria-label="Delete ${a.name}">Delete</button></li>`)}</ul>` : html`<p class="muted">No agreement added yet. PDF files up to 10 MB.</p>`}</section>`;
  }
  /** Say where each PDF is, once IndexedDB has answered. */
  async function markFiles() {
    const spots = [...document.querySelectorAll('[data-file]')];
    if (!spots.length) return;
    const here = await fileIds().catch(() => []);
    for (const el of spots) {
      const local = here.includes(el.dataset.file), cloud = cloudFiles && cloudFiles.has(cloudName(el.dataset.file));
      el.textContent = !local ? (cloud ? ', in Google Drive' : ', on the other phone') : drive.connected() && cloudFiles && !cloud ? ', waiting to upload' : '';
    }
  }
  let pdfFor = null;
  async function addPdf(file) {
    const t = find('tenants', pdfFor);
    if (!t) return;
    if (file.size > MAX_PDF) return toast('That PDF is over 10 MB. Scan it at a lower quality and try again.', true);
    try {
      const bytes = await file.arrayBuffer();
      if (!isPdf(bytes)) return toast('That file is not a PDF.', true);
      const a = { id: newId(), tenantId: t.id, name: file.name, size: file.size, date: C.dateStr(), updatedAt: Date.now() };
      await filePut(a.id, bytes);
      data.agreements.push(a);
      const ok = commit(); tenantSheet(t.id); if (ok) toast('Agreement added');
    } catch { toast('The PDF was not saved. This device may be out of storage.', true); }
  }
  async function openPdf(id) {
    const a = find('agreements', id), tab = native ? null : window.open('', '_blank'); // opened now so it is not blocked as a pop-up
    try {
      let bytes = await fileGet(id);
      if (!bytes) {
        const f = cloudFiles && cloudFiles.get(cloudName(id));
        if (!f) throw new Error('missing');
        bytes = await (await drive.download(f)).arrayBuffer();
        await filePut(id, bytes);
      }
      if (native) native.openPdf(a.name, await toBase64(bytes));
      else if (tab) { const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' })); tab.location = url; setTimeout(() => URL.revokeObjectURL(url), 600000); }
    } catch { if (tab) tab.close(); toast('This PDF has not reached this phone yet. Open the app on the phone that added it, with internet on.', true); }
  }
  async function deletePdf(id) {
    const a = find('agreements', id);
    if (!(await ask('Delete this agreement?', `${a.name} is removed from this app${drive.connected() ? ', from Google Drive and from the other phone' : ''}. Only a backup can bring it back.`, 'Delete PDF', true))) return;
    dropAgreements((x) => C.same(x.id, id)); const ok = commit(); tenantSheet(a.tenantId); if (ok) toast('Agreement deleted');
  }
  function dropAgreements(match) {
    for (const a of data.agreements.filter(match)) { data.deleted[`a:${a.id}`] = Date.now(); fileDrop(a.id).catch(() => {}); }
    data.agreements = data.agreements.filter((a) => !match(a));
  }
  const CHANGED = 'This tenant was just changed on the other phone. Close this and open it again.';
  /** True when a synced change arrived after the form was opened. */
  const outdated = (t) => { const now = find('tenants', t.id); return !now || now.updatedAt !== t.updatedAt; };

  function tenantSheet(id) {
    const t = find('tenants', id);
    if (!t) return;
    const review = C.rentReview(t);
    const paid = data.payments.filter((p) => C.same(p.tenantId, t.id)).sort(byNewest);
    const fact = (k, v) => v && html`<dt>${k}</dt><dd>${v}</dd>`;
    openSheet(t.name, html`${duesSection(t)}${timeline(t)}${agreementSection(t)}
      <div class="block-head block"><h2>Details</h2></div><dl class="facts">${fact('Phone', t.phone && html`<a href="tel:${t.phone.replace(/[^\d+]/g, '')}">${t.phone}</a>`)}${fact('Other contact', t.altcontact)}${fact('Aadhaar', t.aadhar)}${fact('Occupation', t.occupation)}
        ${fact('Rent', inr(C.rentOn(t, C.dateStr())))}${t.maintenance > 0 && fact('Maintenance', inr(t.maintenance))}${fact('Deposit', inr(t.deposit))}${t.painting > 0 && fact('Painting charge', inr(t.painting))}
        ${fact('Yearly increase', `${t.increment}%`)}${fact('Moved in', C.dateLabel(t.occupancy))}${t.exit && fact(C.isCurrent(t) ? 'Moving out' : 'Moved out', C.dateLabel(t.exit))}${fact('Notes', t.notes)}</dl>
      ${review && html`<div class="notice"><p>Yearly increase due: ${inr(review.from)} to ${inr(review.to)}.</p><button type="button" class="btn" data-act="review" data-id="${t.id}">Review rent</button></div>`}
      ${paid.length > 0 && html`<div class="block-head"><h2>Payments</h2></div><ul class="list">${paid.slice(0, 12).map(paymentRow)}</ul>`}
      <div class="block"><button type="button" class="btn danger" data-act="delete-tenant" data-id="${t.id}">Delete tenant</button></div>`,
    html`<button type="button" class="btn" data-act="edit-tenant" data-id="${t.id}">Edit</button><button type="button" class="btn primary" data-act="add-payment" data-id="${t.id}">Record rent</button>`);
    sheetTenant = t.id; markFiles();
  }
  const pick = ({ startRent, rises, rent }) => ({ startRent, rises, rent });
  function tenantForm(id) {
    const t = find('tenants', id) || { increment: 5 }, editing = t.id !== undefined;
    const field = (label, name, attrs = '', cls = '') => html`<label class="field ${cls}">${label}<input name="${name}" value="${t[name] === undefined ? '' : t[name]}" ${new Safe(attrs)}></label>`;
    const amount = 'type="number" min="0" step="any" inputmode="decimal"';
    openSheet(editing ? 'Edit tenant' : 'Add tenant', html`<div class="grid two">
      ${field('Full name', 'name', 'autocomplete="off"', 'full')}${field('Phone', 'phone', 'type="tel" autocomplete="off"')}${field('Move-in date', 'occupancy', 'type="date"')}
      ${field('Monthly rent (₹)', 'rent', amount)}${field('Maintenance per month (₹)', 'maintenance', amount)}
      ${editing && html`<div id="rise-row" class="full grid" hidden><label class="check"><input type="checkbox" name="isRise" checked> Add this to the rent history</label>
        <label class="field">Changed on<input type="date" name="riseDate" value="${C.dateStr()}"><small>Untick the box if you are only fixing a typing mistake.</small></label></div>`}${field('Deposit (₹)', 'deposit', amount)}${field('Yearly increase (%)', 'increment', amount + ' max="100"')}
      <h3 class="full">Optional details</h3>${field('Aadhaar number', 'aadhar', 'inputmode="numeric" maxlength="14" data-aadhaar autocomplete="off"')}${field('Occupation', 'occupation')}
      ${field('Other contact', 'altcontact', 'placeholder="Name and phone"')}${field('Painting charge (₹)', 'painting', amount)}${field('Move-out date', 'exit', 'type="date"')}
      <label class="field full">Notes<textarea name="notes" rows="2">${t.notes || ''}</textarea></label></div>`,
    html`<button type="button" class="btn" data-act="close-sheet">Cancel</button><button class="btn primary">Save tenant</button>`, ({ isRise, riseDate, ...f }) => {
      const name = f.name.trim(), phone = f.phone.trim(), aadhaar = f.aadhar.replace(/\D/g, '');
      if (editing && outdated(t)) return CHANGED;
      if (!name) return 'Enter the tenant’s name.';
      if (phone.replace(/\D/g, '').length < 7) return 'Enter a full phone number.';
      if (!C.isDate(f.occupancy)) return 'Choose the move-in date.';
      if (!(Number(f.rent) > 0)) return 'Enter the monthly rent.';
      if (['maintenance', 'deposit', 'increment', 'painting'].some((k) => Number(f[k]) < 0)) return 'Amounts cannot be negative.';
      if (Number(f.increment) > 100) return 'The yearly increase cannot be more than 100%.';
      if (aadhaar && aadhaar.length !== 12) return 'An Aadhaar number has 12 digits.';
      if (f.exit && f.exit < f.occupancy) return 'The move-out date is before the move-in date.';
      const points = editing ? C.rentPoints(t) : [], latest = points[points.length - 1], rent = C.money(f.rent);
      if (points[1] && f.occupancy >= points[1].date) return `The rent history has a change on ${C.dateLabel(points[1].date)}, so the move-in date must be before that.`;
      let next = { ...t, ...f, name, phone, updatedAt: Date.now() };
      if (!editing) { next.id = newId(); next.startRent = rent; next.added = C.periodOf(); } else if (rent !== t.rent && isRise) {
        if (!C.isDate(riseDate) || riseDate <= f.occupancy) return 'The rent change must be dated after the move-in date.';
        if (points[1] && riseDate <= latest.date) return `The last rent change was on ${C.dateLabel(latest.date)}. Choose a later date, or edit the rent history.`;
        next = { ...next, ...pick(C.saveRise(t, { date: riseDate, before: t.rent, rent })) };
      } else if (rent !== t.rent) next = { ...next, ...(points[1] ? pick(C.saveRise(t, { date: latest.date, before: points[points.length - 2].rent, rent, index: points.length - 2 })) : { startRent: rent }) };
      const clean = C.cleanState({ tenants: [next] }).tenants[0];
      if (editing) data.tenants = data.tenants.map((x) => (C.same(x.id, t.id) ? clean : x)); else data.tenants.push(clean);
      $('sheet').close(); if (commit()) toast(editing ? 'Tenant saved' : `${name} added`);
    });
  }
  function reviewRent(id) {
    const t = find('tenants', id), r = t && C.rentReview(t);
    if (r) riseForm(id, -1, { rent: r.to, review: true });
  }
  /** Leave the rent as it is until next year. */
  function skipReview(id) {
    data.tenants = data.tenants.map((x) => (C.same(x.id, id) ? { ...x, rentSince: C.dateStr(), updatedAt: Date.now() } : x));
    $('sheet').close(); if (commit()) toast('Rent left as it is');
  }
  async function deleteTenant(id) {
    const t = find('tenants', id);
    if (!t || !(await ask(`Delete ${t.name}?`, 'Their receipts are kept, but their rental agreement PDFs are deleted. If they are only moving out, set a move-out date instead.', 'Delete tenant', true))) return;
    data.payments = data.payments.map((p) => (C.same(p.tenantId, id) ? { ...p, tenant: snapshot(t), updatedAt: Date.now() } : p));
    data.tenants = data.tenants.filter((x) => !C.same(x.id, id)); data.deleted[`t:${id}`] = Date.now();
    dropAgreements((a) => C.same(a.tenantId, id));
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
      <label class="check full" id="old-row" hidden><input type="checkbox" name="clearOld"><span id="old-text"></span></label>
      <p id="short-note" class="full short num" role="status" hidden></p>
      <label class="check full" id="settle-row" hidden><input type="checkbox" name="settled"><span id="settle-text"></span></label></div>`,
    html`<button type="button" class="btn" data-act="close-sheet">Cancel</button><button class="btn primary">Save and make receipt</button>`, savePayment);
    paymentDefaults(); sheetStart = sheetValues();
  }
  function paymentContext() {
    const f = $('sheet-form').elements, t = find('tenants', f.tenantId.value);
    return { f, t, s: t && C.isPeriod(f.period.value) ? C.monthStatus(t, data.payments, f.period.value) : null };
  }
  let formSaw = 0;
  const otherMonths = (t, period) => C.backlog(t, data.payments).filter((m) => m.period !== period);
  function paymentDefaults() {
    const { f, t, s } = paymentContext();
    f.rent.value = f.maint.value = '';
    if (s) {
      if (!s.payments.length) { f.rent.value = C.rentFor(t, f.period.value); f.maint.value = t.maintenance || ''; } else if (s.balance) f.rent.value = s.balance;
    }
    formSaw = s ? s.payments.length : 0; f.clearOld.checked = false;
    const old = t ? otherMonths(t, f.period.value) : [];
    $('old-row').hidden = !old.length;
    $('old-text').textContent = old.length ? `Also received ${inr(C.backlogTotal(old))} owed from ${monthsText(old)}` : '';
    const note = $('pay-note');
    note.hidden = !(s && s.payments.length);
    if (!note.hidden) note.textContent = s.balance ? `${inr(s.received)} already received for this month. ${inr(s.balance)} is left.`
      : `This month is already paid (${s.payments.map((p) => p.receiptNo).join(', ')}). Saving adds another receipt.`;
    paymentTotals();
  }
  function paymentTotals() {
    const { f, t, s } = paymentContext(), rent = C.money(f.rent.value) + C.money(f.maint.value);
    $('pay-total').textContent = inr(rent + C.money(f.extra.value) + (f.clearOld.checked ? C.backlogTotal(otherMonths(t, f.period.value)) : 0));
    const short = s ? Math.round((s.balance - rent) * 100) / 100 : 0;
    $('settle-row').hidden = !(short > 0 && rent > 0);
    $('settle-text').textContent = `Let the ${inr(short)} go and count the month as fully paid`;
    if ($('settle-row').hidden) f.settled.checked = false;
    $('short-note').hidden = $('settle-row').hidden || f.settled.checked;
    $('short-note').textContent = `${inr(short)} will stay owed for ${C.periodLabel(f.period.value)} and carry forward.`;
  }
  function savePayment(f) {
    const t = find('tenants', f.tenantId);
    if (!t) return 'Choose a tenant.';
    if (!C.isPeriod(f.period)) return 'Choose the month this rent is for.';
    if (!C.isDate(f.date)) return 'Choose the date it was paid.';
    if ([f.rent, f.maint, f.extra].some((v) => Number(v) < 0)) return 'Amounts cannot be negative.';
    const s = C.monthStatus(t, data.payments, f.period);
    if (s.payments.length !== formSaw) { paymentDefaults(); return 'The other phone just recorded a payment for this month. Check the amounts and save again.'; }
    const p = { id: newId(), tenantId: t.id, period: f.period, date: f.date, rent: C.money(f.rent), maint: C.money(f.maint), extra: C.money(f.extra),
      due: s.due, notes: f.notes.trim(), receiptNo: C.nextReceiptNo(data.payments, get('receipt')), tenant: snapshot(t), updatedAt: Date.now() };
    if (f.settled) p.settled = true;
    if (!C.paymentTotal(p)) return 'Enter the amount received.';
    const old = f.clearOld ? otherMonths(t, f.period) : [];
    data.payments.push(p);
    // Each earlier month gets its own payment and receipt, so the records stay with their month.
    old.forEach((m, i) => data.payments.push({ ...p, id: p.id + i + 1, period: m.period, rent: m.balance, maint: 0, extra: 0, due: m.due, settled: undefined, notes: p.notes || 'Backlog', receiptNo: C.nextReceiptNo(data.payments, get('receipt')) }));
    $('sheet').close();
    if (!commit()) return;
    set('receipt', data.payments[data.payments.length - 1].receiptNo.replace(/\D/g, ''));
    toast(old.length ? `Saved with ${count(old.length + 1, 'receipt')}, one for each month` : `Saved as ${p.receiptNo}`); showReceipt(p.id);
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
  async function backup() {
    const pdfs = {};
    let missing = 0;
    for (const a of data.agreements) { const b = await fileGet(a.id).catch(() => null); if (b) pdfs[a.id] = await toBase64(b); else missing++; }
    if (missing && !(await ask('Back up without every PDF?', `${count(missing, 'agreement')} ${missing === 1 ? 'is' : 'are'} not on this phone yet, so the backup will not include ${missing === 1 ? 'it' : 'them'}.`, 'Back up anyway'))) return;
    const name = `RentManager_Backup_${C.dateStr()}.json`;
    const body = JSON.stringify({ version: 6, exportedAt: new Date().toISOString(), property: get('property'), tenants: data.tenants, payments: data.payments, agreements: data.agreements, pdfs });
    if (native) return native.saveFile(name, body); // answers through onNativeEvent
    const url = URL.createObjectURL(new Blob([body], { type: 'application/json' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: name });
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000); backupDone();
  }
  async function restore(file) {
    let next, pdfs;
    try {
      const text = await file.text(), raw = JSON.parse(text);
      next = C.parseBackup(text);
      pdfs = Object.entries(raw.pdfs || {}).filter(([id]) => next.agreements.some((a) => C.same(a.id, id))).map(([id, b]) => [id, fromBase64(b)]);
      if (!pdfs.every(([, b]) => isPdf(b))) throw new Error('damaged');
    } catch { return toast('That file is not a Rent Manager backup.', true); }
    const has = (d) => `${count(d.tenants.length, 'tenant')}, ${count(d.payments.length, 'payment')} and ${count(d.agreements.length, 'agreement')}`;
    if (!(await ask('Restore this backup?', `It has ${has(next)}. They replace the ${has(data)} here now${drive.connected() ? ', and on the other phone too' : ''}.`, 'Restore', true))) return;
    try { for (const [id, bytes] of pdfs) await filePut(id, bytes); } catch { return toast('Not restored: this device is out of storage.', true); }
    replaceAll(next); if (commit()) toast('Backup restored');
  }
  /** Swap in a new set of records so that synced devices follow, instead of merging the old ones back. */
  function replaceAll(next) {
    const now = Date.now(), deleted = { ...data.deleted };
    for (const [k, list] of [['t:', 'tenants'], ['p:', 'payments'], ['a:', 'agreements']]) {
      for (const r of data[list]) deleted[k + r.id] = now;
      for (const r of next[list]) { delete deleted[k + r.id]; r.updatedAt = now + 1; }
    }
    data = { tenants: next.tenants, payments: next.payments, agreements: next.agreements, deleted };
  }
  async function wipe() {
    if (!(await ask('Delete all records?', `${count(data.tenants.length, 'tenant')}, ${count(data.payments.length, 'payment')} and ${count(data.agreements.length, 'agreement')} will be removed${drive.connected() ? ' here, from Google Drive and from the other phone' : ' from this device'}. Only a backup can bring them back.`, 'Delete everything', true))) return;
    for (const a of data.agreements) fileDrop(a.id).catch(() => {});
    replaceAll({ tenants: [], payments: [], agreements: [] }); if (commit()) toast('All records deleted');
  }

  // ── Google Drive sync. Every few seconds while the app is on screen: look at the folder, merge any records file that
  //    changed, and write this device's own file if it knows something none of the files do.
  const EVERY = 3000;
  let syncTimer, looping = false, syncing = null, again = false, signInAgain = false, trouble = '', cloudFiles = null, seen = {}, inCloud = {};
  const pill = (t) => { $('sync').hidden = !drive.connected(); $('sync').textContent = t; };
  function sync() {
    if (!drive.connected() || $('app').hidden) return Promise.resolve(false);
    if (syncing) { again = true; return syncing; }
    syncing = syncOnce().finally(() => { syncing = null; if (again) { again = false; syncSoon(); } });
    return syncing;
  }
  async function syncOnce() {
    try {
      cloudFiles = await drive.list();
      const incoming = [];
      for (const [name, f] of cloudFiles) {
        if (!/^records-[\w-]+\.json$/.test(name) || seen[name] === f.tag) continue;
        const remote = await (await drive.download(f)).json();
        if (!remote || !Array.isArray(remote.tenants) || !Array.isArray(remote.payments)) throw new Error('unexpected file');
        incoming.push([name, f.tag, remote]);
      }
      if ($('app').hidden || !drive.connected()) return false;
      // No waiting between reading `data` and replacing it, so an edit made meanwhile cannot be lost.
      if (incoming.length) {
        const merged = incoming.reduce((d, [, , remote]) => C.mergeStates(d, remote), data);
        if (C.fingerprint(merged) !== C.fingerprint(data)) { data = merged; writeAll(); showRemoteChange(); }
        for (const [name, t, remote] of incoming) { seen[name] = t; inCloud[name] = C.fingerprint(remote); }
      }
      const print = C.fingerprint(data);
      if (!Object.entries(inCloud).some(([name, p]) => p === print && cloudFiles.has(name))) {
        const name = drive.fileName(), f = await drive.upload(name, JSON.stringify({ ...data, savedAt: new Date().toISOString() }), 'application/json', cloudFiles.get(drive.fileName()));
        seen[name] = f.tag; inCloud[name] = print; cloudFiles.set(name, f);
      }
      await syncFiles();
      if (trouble || signInAgain) { trouble = ''; signInAgain = false; if (page === 'settings') refreshSettings(); }
      pill('Synced'); return true;
    } catch (e) {
      const ask = e instanceof drive.SignInNeeded;
      const said = e instanceof drive.Fixable ? e.message : '';
      if (ask !== signInAgain || said !== trouble) { signInAgain = ask; trouble = said; if (page === 'settings' && !$('app').hidden) refreshSettings(); }
      pill(ask ? 'Sign in again' : navigator.onLine ? 'Not synced' : 'Offline'); return false;
    }
  }
  /** Agreements: send what Google Drive lacks, fetch what this phone lacks, and clear out deleted ones. */
  async function syncFiles() {
    const here = new Set(await fileIds());
    let moved = false;
    for (const a of data.agreements) {
      const name = cloudName(a.id), local = here.has(String(a.id)), f = cloudFiles.get(name);
      if (local && !f) { cloudFiles.set(name, await drive.upload(name, await fileGet(a.id), 'application/pdf')); moved = true; }
      if (!local && f) { await filePut(a.id, await (await drive.download(f)).arrayBuffer()); moved = true; }
    }
    for (const [name, f] of cloudFiles) {
      const id = (/^agreement-(.+)\.pdf$/.exec(name) || [])[1];
      if (id && data.deleted[`a:${id}`] && !find('agreements', id)) { await drive.remove(name, f); cloudFiles.delete(name); }
    }
    for (const id of here) if (data.deleted[`a:${id}`] && !find('agreements', id)) await fileDrop(id);
    if (moved) markFiles();
  }
  function showRemoteChange() {
    const typing = document.activeElement && document.activeElement.id === 'search' ? document.activeElement.selectionStart : null;
    render(); pushReminders();
    if (typing !== null && $('search')) { $('search').focus(); $('search').setSelectionRange(typing, typing); }
    if ($('sheet').open && sheetTenant !== null && !$('confirm').open) { // refresh an open tenant page, but never a form being filled in
      const at = $('sheet-body').scrollTop;
      if (find('tenants', sheetTenant)) { tenantSheet(sheetTenant); $('sheet-body').scrollTop = at; } else { $('sheet').close(); toast('This tenant was deleted on the other phone.'); }
    }
  }
  function syncSoon() { if (drive.connected()) { clearTimeout(syncTimer); syncTimer = setTimeout(sync, 200); } }
  async function startSync() {
    pill('Syncing');
    if (looping || !drive.connected()) return;
    looping = true;
    while (drive.connected() && !$('app').hidden) { if (!document.hidden) await sync(); await new Promise((r) => setTimeout(r, EVERY)); }
    looping = false;
  }
  function stopSync() { clearTimeout(syncTimer); }
  async function connect() {
    const id = $('client-id').value.trim();
    const secret = $('client-secret').value.trim();
    if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(id)) return toast('Paste the client ID. It ends in apps.googleusercontent.com.', true);
    if (!secret) return toast('Paste the client secret too.', true);
    if (data.tenants.length && !(await ask('Connect Google Drive?', 'Records on this phone are combined with the ones already in Google Drive. If the same tenants were typed in on both phones, they will appear twice: restore or delete one set first.', 'Connect'))) return;
    let stopped = false;
    openSheet('Connect Google Drive', html`<p>Asking Google for a code…</p>`, html`<button type="button" class="btn" data-act="close-sheet">Cancel</button>`);
    const sheetGone = () => { stopped = stopped || !$('sheet').open || $('sheet-title').textContent !== 'Connect Google Drive'; return stopped; };
    try {
      const done = await drive.connect(id, secret, (code, address) => {
        if (sheetGone()) return;
        $('sheet-body').innerHTML = html`<div class="grid"><p>Open the page below, enter this code, and sign in with the Google account that holds the records. The account owner can do this on their own phone.</p>
          <p class="code" aria-label="Code">${code}</p><p class="muted small">Only enter codes you can see on a phone in front of you or that your partner sends you. Waiting for approval…</p></div>`;
        $('sheet-foot').innerHTML = html`<button type="button" class="btn" data-act="close-sheet">Cancel</button><a class="btn primary" href="${/^https:/.test(address) ? address : 'https://www.google.com/device'}" target="_blank" rel="noopener">Open Google</a>`;
      }, sheetGone);
      if (done) { $('sheet').close(); connected(); }
    } catch (e) { if (!sheetGone()) { $('sheet').close(); toast(e.message === 'offline' ? 'No internet. Connect and try again.' : `Not connected. ${String(e.message).split(/[\r\n]/)[0].slice(0, 160)}`, true); } }
  }
  function connected() {
    seen = {}; inCloud = {}; cloudFiles = null; signInAgain = false; trouble = '';
    if (page === 'settings') refreshSettings();
    toast('Google Drive connected'); startSync();
  }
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
    review: (d) => reviewRent(d.id), 'skip-review': (d) => skipReview(d.id), 'add-rise': (d) => riseForm(d.id), 'edit-rise': (d) => riseForm(d.id, Number(d.index)), 'delete-rise': (d) => deleteRise(d.id, Number(d.index)),
    'open-month': (d) => { month = d.period; go('rent'); },
    'add-payment': (d) => paymentForm(d.id, d.period || (page === 'rent' ? month : undefined)), receipt: (d) => showReceipt(d.id), 'delete-payment': (d) => deletePayment(d.id),
    share: (d) => shareReceipt(d.id), back: () => go(cameFrom), 'close-sheet': closeSheet,
    print: () => (native ? native.print(`${find('payments', receiptId).receiptNo}`) : window.print()),
    month: (d) => { month = C.shiftPeriod(month, Number(d.by)); render(); }, 'clear-filters': () => { filterTenant = filterMonth = ''; render(); },
    backup, wipe, restore: () => { if (page !== 'settings') go('settings'); $('restore-file').click(); }, 'sign-out': signOut,
    sync: async () => { if (signInAgain) return go('settings'); pill('Syncing'); toast((await sync()) ? 'Synced with Google Drive' : 'Could not reach Google Drive. Your changes are safe here.'); },
    connect, disconnect: async () => {
      if (!(await ask('Disconnect Google Drive?', 'Your records stay on this phone and in Google Drive, but changes are no longer shared.', 'Disconnect'))) return;
      drive.disconnect(); stopSync(); seen = {}; inCloud = {}; cloudFiles = null; signInAgain = false; trouble = ''; pill(''); refreshSettings(); toast('Google Drive disconnected');
    },
    waive: (d) => waive(d.id, d.period, true), unwaive: (d) => waive(d.id, d.period, false),
    'add-pdf': (d) => { pdfFor = d.id; $('pdf-file').click(); }, 'open-pdf': (d) => openPdf(d.id), 'delete-pdf': (d) => deletePdf(d.id),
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
    if (['settled', 'clearOld'].includes(el.name)) paymentTotals();
    if (el.name === 'rent' && $('rise-row')) $('rise-row').hidden = Number(el.value) === Number(el.defaultValue);
    if (['rent', 'maint', 'extra'].includes(el.name) && $('pay-total') && $('sheet').open && sheetSubmit === savePayment) paymentTotals();
  });
  document.addEventListener('change', (e) => {
    const el = e.target;
    if (el.id === 'f-tenant') { filterTenant = el.value; render(); }
    if (el.id === 'f-month') { filterMonth = el.value; render(); }
    if (el.id === 'pdf-file' && el.files[0]) { addPdf(el.files[0]); el.value = ''; }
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
    if (!$('app').hidden && [KEYS.tenants, KEYS.payments, KEYS.agreements, KEYS.deleted].includes(e.key)) { readAll(); render(); }
  });
  // Coming back after midnight or a month change must not show old figures.
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !$('app').hidden) { render(); syncSoon(); } });

  let installPrompt;
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installPrompt = e; $('install').hidden = false; });
  if (!native && 'serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});

  if (get('stay') && login()) enter(); else showAuth();
})();
