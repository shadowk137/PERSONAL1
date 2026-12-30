const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../core.js');
const T = (o = {}) => ({ id: 1, name: 'Asha', phone: '98', occupancy: '2025-03-10', exit: '', rent: 10000, maintenance: 500, increment: 5, ...o });
const P = (o = {}) => ({ id: 10, tenantId: 1, period: '2026-12', rent: 10000, maint: 500, extra: 0, due: 10500, receiptNo: 'RCP-0001', ...o });

test('today is the local date just after midnight', () => {
  assert.equal(C.dateStr(new Date(2026, 11, 30, 0, 30)), '2026-12-30');
});
test('part payments stay open and add up', () => {
  const t = C.cleanState({ tenants: [T()] }).tenants[0];
  assert.equal(C.monthStatus(t, [], '2026-12').state, 'due');
  const part = C.monthStatus(t, [P({ rent: 4000, maint: 0 })], '2026-12');
  assert.deepEqual([part.state, part.balance], ['partial', 6500]);
  assert.equal(C.monthStatus(t, [P({ rent: 4000, maint: 0 }), P({ id: 11, rent: 6500, maint: 0 })], '2026-12').state, 'paid');
});
test('extra charges do not reduce rent; old payments and settled months count as paid', () => {
  assert.equal(C.monthStatus(T(), [P({ rent: 9500, extra: 500 })], '2026-12').balance, 500);
  assert.equal(C.monthStatus(T(), [P({ rent: 1, due: undefined })], '2026-12').state, 'paid');
  assert.equal(C.monthStatus(T(), [P({ rent: 1, settled: true })], '2026-12').state, 'paid');
});
test('a later rent increase does not reopen a paid month', () => {
  assert.equal(C.monthStatus(T({ rent: 12000 }), [P()], '2026-12').state, 'paid');
});
test('months outside the tenancy are not billed; future exits are still current', () => {
  assert.equal(C.coversPeriod(T(), '2025-02'), false);
  assert.equal(C.coversPeriod(T({ exit: '2026-11-30' }), '2026-12'), false);
  assert.equal(C.isCurrent(T({ exit: '2027-01-31' }), '2026-12-30'), true);
  assert.equal(C.isCurrent(T({ exit: '2026-12-01' }), '2026-12-30'), false);
});
test('receipt numbers are never reused', () => {
  assert.equal(C.nextReceiptNo([P({ receiptNo: 'RCP-0003' })]), 'RCP-0004');
  assert.equal(C.nextReceiptNo([], 7), 'RCP-0008');
});
test('0% increment stays 0 and rent review appears once a year', () => {
  assert.equal(C.cleanState({ tenants: [T({ increment: 0 })] }).tenants[0].increment, 0);
  assert.equal(C.rentReview(T({ increment: 0 }), '2026-12-30'), null);
  assert.equal(C.rentReview(T({ occupancy: '2026-03-10' }), '2026-12-30'), null);
  assert.deepEqual(C.rentReview(T(), '2026-12-30'), { anniversary: '2026-03-10', from: 10000, to: 10500 });
  assert.equal(C.rentReview(T({ rentSince: '2026-03-10' }), '2026-12-30'), null);
});
test('sync keeps offline edits, never wipes from an empty cloud, and honours deletions', () => {
  const local = { tenants: [T({ name: 'New', updatedAt: 200 }), T({ id: 2, updatedAt: 100 })], payments: [P()], deleted: {} };
  assert.equal(C.mergeStates(local, { tenants: [], payments: [] }).tenants.length, 2);
  const m = C.mergeStates(local, { tenants: [T({ name: 'Old', updatedAt: 150 })], payments: [], deleted: { 't:2': 300 } });
  assert.deepEqual(m.tenants.map((t) => t.name), ['New']);
  assert.equal(m.payments.length, 1);
});
test('two devices converge whatever the order', () => {
  const a = { tenants: [T({ updatedAt: 5 })], payments: [], deleted: {} };
  const b = { tenants: [T({ id: 3, updatedAt: 9 })], payments: [P()], deleted: { 'p:99': 4 } };
  assert.equal(C.fingerprint(C.mergeStates(a, b)), C.fingerprint(C.mergeStates(b, a)));
});
test('bad backups are rejected, old ones accepted', () => {
  assert.throws(() => C.parseBackup('{"tenants":{}}'));
  assert.throws(() => C.parseBackup('{"tenants":[null],"payments":[]}'));
  assert.equal(C.parseBackup(JSON.stringify({ version: 3, tenants: [T()], payments: [P()] })).payments.length, 1);
});
test('Aadhaar is masked and WhatsApp numbers normalised', () => {
  assert.equal(C.maskAadhaar('1234 5678 9012'), 'XXXX XXXX 9012');
  assert.equal(C.whatsappNumber('098765 43210'), '919876543210');
  assert.equal(C.whatsappNumber('+91 98765 43210'), '919876543210');
  assert.equal(C.whatsappNumber('123'), '');
});
test('reminder data carries balances for months already paid', () => {
  const [r] = C.reminderData(C.cleanState({ tenants: [T()] }).tenants, [P({ rent: 5000, maint: 0 })], '2026-12-30');
  assert.deepEqual([r.from, r.to, r.due, r.balances['2026-12'], r.balances['2027-01']], ['2025-03', '', 10500, 5500, 16000]);
});
test('rent changes are dated, measured and billed from the right month', () => {
  let t = C.cleanState({ tenants: [T()] }).tenants[0];
  t = C.saveRise(t, { date: '2026-03-10', before: 9500, rent: 10000 }); // recording one that already happened
  assert.deepEqual([t.startRent, t.rent], [9500, 10000]);
  t = C.saveRise(t, { date: '2027-01-01', before: 10000, rent: 10500 });
  assert.deepEqual(C.rentTimeline(t).map((p) => [p.date, p.rent, p.change, p.percent]),
    [['2025-03-10', 9500, 0, 0], ['2026-03-10', 10000, 500, 5.3], ['2027-01-01', 10500, 500, 5]]);
  assert.deepEqual(['2025-03', '2026-03', '2026-04', '2026-12', '2027-01'].map((p) => C.rentFor(t, p)), [9500, 9500, 10000, 10000, 10500]);
  assert.equal(C.monthStatus(t, [], '2026-02').due, 10000); // 9500 rent + 500 maintenance
  assert.equal(C.firstMonth('2026-03-01'), '2026-03');
  assert.equal(C.firstMonth('2026-12-10'), '2027-01');
});
test('a rent change can be corrected or removed', () => {
  let t = C.saveRise(C.cleanState({ tenants: [T()] }).tenants[0], { date: '2026-03-10', before: 9000, rent: 10000 });
  t = C.saveRise(t, { date: '2026-04-01', before: 9000, rent: 9900, index: 0 });
  assert.deepEqual([t.rises, t.rent], [[{ date: '2026-04-01', rent: 9900 }], 9900]);
  t = C.removeRise(t, 0);
  assert.deepEqual([t.rises, t.rent], [[], 9000]);
});
test('history survives a save, and a rent edit from an older app version is still shown', () => {
  const t = C.saveRise(C.cleanState({ tenants: [T()] }).tenants[0], { date: '2026-03-10', before: 9000, rent: 10000 });
  assert.deepEqual(C.cleanState({ tenants: [t] }).tenants[0], t);
  const old = { ...t, rent: 11000, updatedAt: new Date(2026, 10, 5).getTime() };
  assert.deepEqual(C.rentPoints(old).at(-1), { date: '2026-11-05', rent: 11000 });
});
test('an increase made shortly before the anniversary stops the reminder; the next one is a year on', () => {
  const t = C.saveRise(C.cleanState({ tenants: [T()] }).tenants[0], { date: '2026-03-01', before: 9500, rent: 10000 });
  assert.equal(C.rentReview(t, '2026-12-30'), null);
  assert.deepEqual(C.nextRise(t, '2026-12-30'), { date: '2027-03-10', to: 10500 });
  assert.equal(C.nextRise(T({ exit: '2027-01-31' }), '2026-12-30'), null);
});
test('a short month becomes a backlog under its own month and carries forward until paid', () => {
  const t = C.cleanState({ tenants: [T({ rent: 16000, maintenance: 0, added: '2026-11' })] }).tenants[0];
  const paid = [P({ period: '2026-11', rent: 16000, maint: 0, due: 16000 }), P({ id: 11, rent: 15000, maint: 0, due: 16000 })];
  assert.deepEqual(C.backlog(t, paid, '2026-12'), []); // still the current month
  const dec = { period: '2026-12', due: 16000, received: 15000, balance: 1000 };
  assert.deepEqual(C.backlog(t, paid, '2027-01'), [dec]);
  assert.deepEqual(C.backlog(t, paid, '2027-02'), [dec, { period: '2027-01', due: 16000, received: 0, balance: 16000 }]);
  assert.equal(C.balanceAfter(paid[1], paid), 1000);
  const later = [...paid, P({ id: 12, rent: 1000, maint: 0, due: 16000, date: '2027-01-05' })];
  assert.deepEqual(C.backlog(t, later, '2027-01'), []);
  assert.equal(C.balanceAfter(paid[1], later), 1000); // the first receipt still reads as it did
  assert.deepEqual(C.clearedLate(t, later), [{ period: '2026-12', short: 1000, clearedOn: '2027-01-05' }]);
  assert.deepEqual(C.backlog({ ...t, waived: ['2026-12'] }, paid, '2027-01'), []);
});
test('months before the app was used, or outside the tenancy, are never a backlog', () => {
  const t = C.cleanState({ tenants: [T({ exit: '2026-10-31' })] }).tenants[0];
  assert.deepEqual(C.backlog(t, [], '2026-12'), []);
  assert.deepEqual(C.backlog(t, [P({ period: '2026-08' })], '2027-01').map((m) => m.period), ['2026-09', '2026-10']);
  assert.equal(C.backlog(T({ id: new Date(2026, 9, 5).getTime() }), [], '2026-12').length, 2);
});
test('the same receipt number issued on two phones is resolved identically on both', () => {
  const a = { payments: [P({ id: 1, updatedAt: 1 })] }, b = { payments: [P({ id: 2, updatedAt: 1 })] };
  const x = C.mergeStates(a, b), y = C.mergeStates(b, a);
  assert.deepEqual(x.payments.map((p) => p.receiptNo), ['RCP-0001', 'RCP-0002']);
  assert.equal(C.fingerprint(x), C.fingerprint(y));
  assert.equal(C.fingerprint(C.mergeStates(x, b)), C.fingerprint(x)); // settles
});
test('agreements merge and delete like other records', () => {
  const a = { agreements: [{ id: 5, tenantId: 1, name: 'a.pdf', updatedAt: 1 }] };
  assert.equal(C.mergeStates(a, {}).agreements.length, 1);
  assert.equal(C.mergeStates(a, { deleted: { 'a:5': 2 } }).agreements.length, 0);
});
