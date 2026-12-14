import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, newUser, near, stop } from './helpers.js';

let ctx, admin, ev, acts;
before(async () => {
  ctx = await start();
  admin = await newUser(ctx.base, 'Admin');
  const r = await admin.post('/api/events', { name: 'Test Wedding', type: 'wedding', budget: 500000, start_date: '2027-02-01', end_date: '2027-02-03', currency: 'INR' });
  assert.equal(r.status, 201);
  ev = r.data;
  acts = (await admin.get(`/api/events/${ev.id}/activities`)).data.items;
});
after(() => stop(ctx.server));
const dash = async () => (await admin.get(`/api/events/${ev.id}/dashboard`)).data.summary;
const act = (name) => acts.find((a) => a.name === name);

test('wedding template creates 15 activities with suggested allocation that never exceeds the budget', async () => {
  assert.equal(acts.length, 15);
  const s = await dash();
  assert.ok(s.total_allocated <= 500000 && s.total_allocated > 499000);
  assert.ok(near(s.unallocated_budget, 500000 - s.total_allocated));
  assert.equal(s.total_expenses, 0);
  assert.equal(act('Catering').allocated_budget, 125000); // 25%
});

test('allocation above total budget is rejected unless the admin raises the event budget', async () => {
  const cat = act('Catering');
  const bad = await admin.post(`/api/activities/${cat.id}/budget-allocations`, { amount: 900000, reason: 'big' });
  assert.equal(bad.status, 400);
  assert.equal(bad.data.code, 'BUDGET_EXCEEDED');
  const s0 = await dash();
  assert.equal(s0.total_budget, 500000); // unchanged
  const ok = await admin.post(`/api/activities/${cat.id}/budget-allocations`, { amount: 120000, reason: 'ok' });
  assert.equal(ok.status, 201);
  const raised = await admin.post(`/api/activities/${cat.id}/budget-revisions`, { type: 'increase', amount: 400000, raise_event_budget: true, reason: 'raise' });
  assert.equal(raised.status, 201);
  const s = await dash();
  assert.ok(s.total_budget > 500000);
  assert.ok(s.unallocated_budget >= 0);
  // restore for later tests
  await admin.post(`/api/activities/${cat.id}/budget-revisions`, { type: 'decrease', amount: 400000, reason: 'back' });
});

test('bill with advance + later payments: advance is not double counted, outstanding is exact', async () => {
  const ph = act('Photography');
  const before = await dash();
  const r = await admin.post(`/api/activities/${ph.id}/expenses`, { title: 'Photography bill', amount: 40000, advance_amount: 10000, payee: 'Studio X', bill_number: 'B-1', expense_date: '2026-12-01' });
  assert.equal(r.status, 201);
  assert.equal(r.data.total, 40000);
  assert.equal(r.data.paid, 10000);
  assert.equal(r.data.pending, 30000);
  assert.equal(r.data.payment_status, 'partially_paid');
  const p1 = await admin.post(`/api/expenses/${r.data.id}/payments`, { amount: 15000, mode: 'upi', reference: 'UTR1' });
  assert.equal(p1.status, 201);
  const p2 = await admin.post(`/api/expenses/${r.data.id}/payments`, { amount: 5000 });
  assert.equal(p2.data.expense.pending, 10000);
  assert.equal(p2.data.expense.paid, 30000);
  const s = await dash();
  assert.equal(s.total_expenses - before.total_expenses, 40000); // one expense, not two
  assert.equal(s.total_paid - before.total_paid, 30000);
  assert.equal(s.outstanding - before.outstanding, 10000);
  assert.ok(near(s.remaining_budget, s.total_budget - s.total_expenses));
  const over = await admin.post(`/api/expenses/${r.data.id}/payments`, { amount: 10000.01 });
  assert.equal(over.status, 400);
  assert.equal(over.data.code, 'EXCEEDS_OUTSTANDING');
  const fin = await admin.post(`/api/expenses/${r.data.id}/payments`, { amount: 10000 });
  assert.equal(fin.data.expense.payment_status, 'fully_paid');
  const pays = await admin.get(`/api/expenses/${r.data.id}/payments`);
  assert.equal(pays.data.items.length, 4);
});

test('partial refund lowers net paid and keeps maths consistent', async () => {
  const ph = act('Videography');
  const e = (await admin.post(`/api/activities/${ph.id}/expenses`, { title: 'Video', amount: 20000, advance_amount: 20000, payee: 'V1' })).data;
  assert.equal(e.payment_status, 'fully_paid');
  const tooBig = await admin.post(`/api/expenses/${e.id}/payments`, { amount: 25000, kind: 'refund' });
  assert.equal(tooBig.status, 400);
  const rf = await admin.post(`/api/expenses/${e.id}/payments`, { amount: 5000, kind: 'refund', notes: 'partial' });
  assert.equal(rf.data.expense.paid, 15000);
  assert.equal(rf.data.expense.pending, 5000);
  assert.equal(rf.data.expense.payment_status, 'partially_paid');
});

test('tax and discount compute the total bill', async () => {
  const d = act('Decoration');
  const e = (await admin.post(`/api/activities/${d.id}/expenses`, { title: 'Flowers', amount: 1000, tax: 180, discount: 80, payee: 'Florist' })).data;
  assert.equal(e.total, 1100);
  assert.equal(e.payment_status, 'not_paid');
});

test('overdue status is derived from due date', async () => {
  const d = act('Decoration');
  const e = (await admin.post(`/api/activities/${d.id}/expenses`, { title: 'Late bill', amount: 500, due_date: '2020-01-01', payee: 'Late Co' })).data;
  assert.equal(e.payment_status, 'overdue');
});

test('duplicate bills trigger a warning that can be confirmed', async () => {
  const v = act('Makeup');
  const body = { title: 'Makeup', amount: 7000, payee: 'Glam', bill_number: 'G-77', expense_date: '2026-12-05' };
  assert.equal((await admin.post(`/api/activities/${v.id}/expenses`, body)).status, 201);
  const dup = await admin.post(`/api/activities/${v.id}/expenses`, body);
  assert.equal(dup.status, 409);
  assert.equal(dup.data.code, 'DUPLICATE_WARNING');
  assert.equal(dup.data.details.duplicates.length, 1);
  assert.equal((await admin.post(`/api/activities/${v.id}/expenses`, { ...body, confirm_duplicate: true })).status, 201);
});

test('idempotency key prevents duplicate records, even when sent concurrently', async () => {
  const v = act('Jewellery');
  const body = { title: 'Idem', amount: 123, payee: 'Idem Co', idempotency_key: 'key-abc-123' };
  const rs = await Promise.all([1, 2, 3, 4].map(() => admin.post(`/api/activities/${v.id}/expenses`, body)));
  const ids = new Set(rs.map((r) => r.data.id));
  assert.equal(ids.size, 1);
  const list = (await admin.get(`/api/activities/${v.id}/expenses`)).data.items;
  assert.equal(list.filter((e) => e.title === 'Idem').length, 1);
});

test('reducing allocation below recorded expenses needs confirmation', async () => {
  const ph = act('Photography');
  const r = await admin.post(`/api/activities/${ph.id}/budget-revisions`, { type: 'decrease', amount: ph.allocated_budget - 1000, reason: 'cut' });
  assert.equal(r.status, 409);
  assert.equal(r.data.code, 'NEEDS_CONFIRM');
  const forced = await admin.post(`/api/activities/${ph.id}/budget-revisions`, { type: 'decrease', amount: ph.allocated_budget - 1000, reason: 'cut', force: true });
  assert.equal(forced.status, 201);
  const d = (await admin.get(`/api/events/${ev.id}/dashboard`)).data;
  const card = d.activities.find((a) => a.id === ph.id);
  assert.equal(card.over_budget, true);
  assert.ok(d.alerts.some((a) => a.type === 'activity_over_budget' && a.activity_id === ph.id));
});

test('transfer moves budget between activities without changing the total', async () => {
  const a = act('Entertainment'), b = act('Transportation');
  const before = await dash();
  const t = await admin.post(`/api/activities/${b.id}/budget-revisions`, { type: 'transfer', from_activity_id: a.id, amount: 5000, reason: 'move' });
  assert.equal(t.status, 201);
  const after = await dash();
  assert.ok(near(before.total_allocated, after.total_allocated));
  const list = (await admin.get(`/api/events/${ev.id}/activities`)).data.items;
  assert.equal(list.find((x) => x.id === b.id).allocated_budget, b.allocated_budget + 5000);
  const hist = await admin.get(`/api/events/${ev.id}/budget-revisions`);
  assert.ok(hist.data.items.some((r) => r.kind === 'transfer_in' && r.delta === 5000));
  const tooMuch = await admin.post(`/api/activities/${b.id}/budget-revisions`, { type: 'transfer', from_activity_id: a.id, amount: 99999999 });
  assert.equal(tooMuch.status, 400);
});

test('simulator reports impact without writing anything', async () => {
  const c = act('Catering'), m = act('Miscellaneous Expenses');
  const before = (await admin.get(`/api/events/${ev.id}/activities`)).data.items.find((x) => x.id === c.id).allocated_budget;
  const sim = await admin.post(`/api/events/${ev.id}/budget-simulate`, { transfers: [{ from_activity_id: m.id, to_activity_id: c.id, amount: 20000 }] });
  assert.equal(sim.status, 200);
  const row = sim.data.activities.find((x) => x.activity_id === c.id);
  assert.equal(row.proposed_allocated, before + 20000);
  assert.equal(sim.data.event.exceeds_event_budget, false);
  const after = (await admin.get(`/api/events/${ev.id}/activities`)).data.items.find((x) => x.id === c.id).allocated_budget;
  assert.equal(after, before);
  const big = await admin.post(`/api/events/${ev.id}/budget-simulate`, { changes: [{ activity_id: c.id, new_allocated: 9999999 }] });
  assert.equal(big.data.event.exceeds_event_budget, true);
  assert.ok(big.data.warnings.length > 0);
});

test('event budget can be increased after activities exist and is recorded in history', async () => {
  const s0 = await dash();
  const r = await admin.put(`/api/events/${ev.id}`, { budget: s0.total_budget + 100000, reason: 'More money' });
  assert.equal(r.status, 200);
  const s1 = await dash();
  assert.ok(near(s1.unallocated_budget, s0.unallocated_budget + 100000));
  const low = await admin.put(`/api/events/${ev.id}`, { budget: 1000 });
  assert.equal(low.status, 409);
});

test('two users editing the same activity: stale version is rejected', async () => {
  const a = (await admin.get(`/api/activities/${act('Venue Booking').id}`)).data;
  const first = await admin.put(`/api/activities/${a.id}`, { notes: 'one', version: a.version });
  assert.equal(first.status, 200);
  const second = await admin.put(`/api/activities/${a.id}`, { notes: 'two', version: a.version });
  assert.equal(second.status, 409);
  assert.equal(second.data.code, 'VERSION_CONFLICT');
});

test('utilisation bands follow configurable thresholds', async () => {
  const d = (await admin.get(`/api/events/${ev.id}/dashboard`)).data;
  assert.ok(['green', 'yellow', 'orange', 'red'].includes(d.summary.band));
  const set = await admin.put(`/api/events/${ev.id}/settings`, { colorBands: { green: 1, yellow: 2, orange: 3 } });
  assert.equal(set.status, 200);
  const d2 = (await admin.get(`/api/events/${ev.id}/dashboard`)).data;
  assert.equal(d2.summary.band, 'red'); // utilisation is above 3%
  await admin.put(`/api/events/${ev.id}/settings`, { colorBands: { green: 70, yellow: 85, orange: 100 } });
});

test('dashboard percentages use their own denominators', async () => {
  const s = await dash();
  assert.ok(near(s.utilization, Math.round((s.total_expenses / s.total_budget) * 10000) / 100));
  assert.ok(near(s.allocation_pct, Math.round((s.total_allocated / s.total_budget) * 10000) / 100));
  assert.ok(near(s.payment_pct, Math.round((s.total_paid / s.total_expenses) * 10000) / 100));
  assert.ok(near(s.outstanding, s.total_expenses - s.total_paid));
});

test('amounts are stored as exact decimals (no float drift)', async () => {
  const v = act('Invitations');
  const e = (await admin.post(`/api/activities/${v.id}/expenses`, { title: 'Cents', amount: 0.1, tax: 0.2, payee: 'Float' })).data;
  assert.equal(e.total, 0.3);
  const p = await admin.post(`/api/expenses/${e.id}/payments`, { amount: 0.1 });
  const p2 = await admin.post(`/api/expenses/${e.id}/payments`, { amount: 0.2 });
  assert.equal(p2.data.expense.pending, 0);
  assert.equal(p2.data.expense.payment_status, 'fully_paid');
});

test('foreign-currency expenses require an explicit rate and keep the original', async () => {
  const v = act('Accommodation');
  const noRate = await admin.post(`/api/activities/${v.id}/expenses`, { title: 'Hotel', amount: 100, currency: 'USD', payee: 'H' });
  assert.equal(noRate.status, 400);
  const ok = await admin.post(`/api/activities/${v.id}/expenses`, { title: 'Hotel', amount: 100, currency: 'USD', exchange_rate: 83.5, payee: 'H' });
  assert.equal(ok.data.total, 8350);
  assert.equal(ok.data.orig_currency, 'USD');
  assert.equal(ok.data.orig_total, 100);
  assert.equal(ok.data.exchange_rate, 83.5);
});
