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
  assert.deepEqual(r, { from: '2025-03', to: '', due: 10500, balances: { '2026-12': 5500 } });
});
