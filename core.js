// Rent Manager Pro: data rules. No page access here, so everything can be unit tested
// (node --test).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Core = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
    'August', 'September', 'October', 'November', 'December'];
  const pad = (n) => String(n).padStart(2, '0');
  const same = (a, b) => String(a) === String(b);

  /** Accepts a finite number >= 0; everything else becomes 0. */
  function money(value) {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0;
  }

  // ── Dates. Always local time: toISOString() is UTC, which is "yesterday" in India until 5:30 am.
  const dateStr = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const periodOf = (d = new Date()) => dateStr(d).slice(0, 7);
  const isDate = (s) => /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(s || '');
  const isPeriod = (s) => /^\d{4}-(0[1-9]|1[0-2])$/.test(s || '');
  function shiftPeriod(period, by) {
    const [y, m] = period.split('-').map(Number);
    return periodOf(new Date(y, m - 1 + by, 1));
  }
  function periodLabel(period, short) {
    if (!isPeriod(period)) return '—';
    const [y, m] = period.split('-');
    const name = MONTHS[m - 1];
    return `${short ? name.slice(0, 3) : name} ${y}`;
  }
  function dateLabel(date) {
    if (!isDate(date)) return '—';
    const [y, m, d] = date.split('-');
    return `${Number(d)} ${MONTHS[m - 1].slice(0, 3)} ${y}`;
  }

  // ── Record shape. Unknown fields are kept; known ones are coerced to safe types.
  const text = (v) => (v === null || v === undefined ? '' : String(v));
  function cleanTenant(t) {
    return {
      ...t,
      name: text(t.name), phone: text(t.phone), aadhar: text(t.aadhar),
      altcontact: text(t.altcontact), occupation: text(t.occupation), notes: text(t.notes),
      occupancy: isDate(t.occupancy) ? t.occupancy : '', exit: isDate(t.exit) ? t.exit : '',
      rent: money(t.rent), deposit: money(t.deposit), increment: money(t.increment),
      maintenance: money(t.maintenance), painting: money(t.painting),
    };
  }
  function cleanPayment(p) {
    const out = {
      ...p,
      period: isPeriod(p.period) ? p.period : '', date: isDate(p.date) ? p.date : '',
      rent: money(p.rent), maint: money(p.maint), extra: money(p.extra),
      receiptNo: text(p.receiptNo), notes: text(p.notes),
    };
    if (p.due !== undefined) out.due = money(p.due);
    return out;
  }
  const usable = (r) => r && typeof r === 'object' && !Array.isArray(r) &&
    (typeof r.id === 'number' || typeof r.id === 'string') && r.id !== '';
  function cleanState(raw) {
    const deleted = {};
    const src = raw && raw.deleted && typeof raw.deleted === 'object' ? raw.deleted : {};
    for (const [k, v] of Object.entries(src)) if (/^[tp]:/.test(k) && Number(v) > 0) deleted[k] = Number(v);
    return {
      tenants: ((raw && raw.tenants) || []).filter(usable).map(cleanTenant),
      payments: ((raw && raw.payments) || []).filter(usable).map(cleanPayment),
      deleted,
    };
  }

  // ── Tenancy
  const isCurrent = (t, today = dateStr()) => !t.exit || t.exit >= today;
  /** Did this tenancy cover any part of the month? */
  const coversPeriod = (t, period) =>
    (!t.occupancy || t.occupancy.slice(0, 7) <= period) && (!t.exit || t.exit.slice(0, 7) >= period);
  const monthlyDue = (t) => money(t.rent) + money(t.maintenance);
  const paymentTotal = (p) => money(p.rent) + money(p.maint) + money(p.extra);

  /** What one tenant owes for one month, adding up every payment made for it. */
  function monthStatus(tenant, payments, period) {
    const list = payments.filter((p) => same(p.tenantId, tenant.id) && p.period === period)
      .sort((a, b) => a.id - b.id);
    if (!list.length) {
      const due = monthlyDue(tenant);
      return { state: due > 0 ? 'due' : 'paid', due, received: 0, balance: due, payments: list };
    }
    // Extra charges are not rent, so they never reduce the rent still owed.
    const received = list.reduce((s, p) => s + money(p.rent) + money(p.maint), 0);
    // Older app versions did not store the amount expected; those always counted as paid in full.
    const settled = list.some((p) => p.settled || p.due === undefined);
    const due = settled ? received : list[list.length - 1].due;
    const balance = Math.max(0, Math.round((due - received) * 100) / 100);
    return { state: balance > 0 ? 'partial' : 'paid', due, received, balance, payments: list };
  }

  function monthSummary(tenants, payments, period) {
    const rows = tenants.filter((t) => coversPeriod(t, period))
      .map((tenant) => ({ tenant, ...monthStatus(tenant, payments, period) }));
    const sum = (key) => rows.reduce((s, r) => s + r[key], 0);
    return {
      rows, received: sum('received'), outstanding: sum('balance'),
      paid: rows.filter((r) => r.state === 'paid').length,
      open: rows.filter((r) => r.state !== 'paid').length,
    };
  }

  /** Highest number used so far + 1, so deleting a payment never causes a number to be reused by the next. */
  function nextReceiptNo(payments, lastIssued = 0) {
    const max = payments.reduce((m, p) => {
      const hit = /^RCP-(\d+)$/.exec(p.receiptNo || '');
      return hit ? Math.max(m, Number(hit[1])) : m;
    }, Number(lastIssued) || 0);
    return `RCP-${String(max + 1).padStart(4, '0')}`;
  }

  /** The yearly increase waiting to be confirmed, or null. Never applied automatically. */
  function rentReview(t, today = dateStr()) {
    if (!(t.increment > 0) || !(t.rent > 0) || !t.occupancy || !isCurrent(t, today)) return null;
    const [, m, d] = t.occupancy.split('-');
    let year = Number(today.slice(0, 4));
    if (`${year}-${m}-${d}` > today) year -= 1;
    const anniversary = `${year}-${m}-${d}`;
    if (anniversary <= t.occupancy) return null;
    if (t.rentSince && t.rentSince >= anniversary) return null;
    return { anniversary, from: t.rent, to: Math.round(t.rent * (1 + t.increment / 100)) };
  }

  // ── Sync: merge two copies record by record. The newest edit wins and deletions are remembered,
  //    so an offline phone never loses its changes and never brings deleted records back.
  function mergeList(prefix, mine, theirs, deleted) {
    const byId = new Map();
    for (const r of mine) byId.set(String(r.id), r);
    for (const r of theirs) {
      const old = byId.get(String(r.id));
      if (!old || (Number(r.updatedAt) || 0) >= (Number(old.updatedAt) || 0)) byId.set(String(r.id), r);
    }
    return [...byId.values()]
      .filter((r) => !(deleted[prefix + r.id] >= (Number(r.updatedAt) || 0)))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }
  function mergeStates(local, remote) {
    const a = cleanState(local), b = cleanState(remote);
    const deleted = { ...a.deleted };
    for (const [k, v] of Object.entries(b.deleted)) deleted[k] = Math.max(v, deleted[k] || 0);
    return {
      tenants: mergeList('t:', a.tenants, b.tenants, deleted),
      payments: mergeList('p:', a.payments, b.payments, deleted),
      deleted,
    };
  }
  /** Order-independent text form, for "did anything change?" checks. */
  function fingerprint(state) {
    const stable = (v) => Array.isArray(v) ? v.map(stable)
      : v && typeof v === 'object' ? Object.keys(v).sort().map((k) => [k, stable(v[k])]) : v;
    const c = cleanState(state);
    const sorted = (l) => [...l].sort((x, y) => (String(x.id) < String(y.id) ? -1 : 1));
    return JSON.stringify(stable({ t: sorted(c.tenants), p: sorted(c.payments), d: c.deleted }));
  }

  function parseBackup(json) {
    const data = JSON.parse(json);
    if (!data || !Array.isArray(data.tenants) || !Array.isArray(data.payments)) throw new Error('Not a Rent Manager backup');
    if (!data.tenants.every(usable) || !data.payments.every(usable)) throw new Error('Backup contains damaged records');
    return cleanState({ tenants: data.tenants, payments: data.payments });
  }

  // ── Display helpers
  function maskAadhaar(value) {
    const digits = text(value).replace(/\D/g, '');
    return digits.length >= 4 ? `XXXX XXXX ${digits.slice(-4)}` : '';
  }
  /** Digits for a wa.me link, or '' when the number is not usable. */
  function whatsappNumber(phone) {
    const d = text(phone).replace(/\D/g, '').replace(/^0+/, '');
    if (d.length === 10) return `91${d}`;
    return d.length >= 11 && d.length <= 15 ? d : '';
  }

  /** What the Android reminder needs to work out who owes rent while the app is closed. */
  function reminderData(tenants, payments, today = dateStr()) {
    const now = today.slice(0, 7);
    return tenants.filter((t) => isCurrent(t, today)).map((t) => {
      const balances = {};
      for (let i = 0; i <= 12; i++) {
        const period = shiftPeriod(now, i);
        const s = monthStatus(t, payments, period);
        if (s.payments.length) balances[period] = s.balance;
      }
      return { from: t.occupancy.slice(0, 7), to: t.exit.slice(0, 7), due: monthlyDue(t), balances };
    });
  }

  return {
    MONTHS, same, money, dateStr, periodOf, isDate, isPeriod, shiftPeriod, periodLabel, dateLabel,
    cleanState, isCurrent, coversPeriod, monthlyDue, paymentTotal, monthStatus, monthSummary,
    nextReceiptNo, rentReview, mergeStates, fingerprint, parseBackup, maskAadhaar, whatsappNumber, reminderData,
  };
});
