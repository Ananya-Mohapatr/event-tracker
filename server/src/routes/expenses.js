import { Router } from 'express';
import { z } from 'zod';
import { all, get, run, insert, update, tx } from '../db.js';
import { h, toMinor, bad, conflict, forbidden, notFound, paginate, today, fromMinor, pct } from '../util.js';
import { ctxEvent, ctxActivity, ctxExpense, requireAdmin, audit, notify, adminIds, showFinancials, activityAccess, eventLink } from '../core.js';
import { expensesWithPayments, enrich } from '../finance.js';
import { expenseOut, paymentOut } from '../shape.js';
import { scanAlerts } from '../budget.js';

const r = Router();
const d = z.string().regex(/^\d{4}-\d{2}-\d{2}/, 'Use YYYY-MM-DD');
const dn = d.nullish();
const s = (n = 1000) => z.string().trim().max(n).nullish();
const money = z.coerce.number().min(0).max(1e12);
export const PAY_MODES = ['cash', 'upi', 'card', 'bank_transfer', 'cheque', 'online', 'other'];

export const expenseBody = z.object({
  title: z.string().trim().min(1).max(300), category: s(100),
  vendor_id: z.coerce.number().int().positive().nullish(), payee: s(200), bill_number: s(100),
  expense_date: d.default(() => today()),
  amount: money, tax: money.default(0), discount: money.default(0),
  currency: z.string().trim().toUpperCase().length(3).nullish(), exchange_rate: z.coerce.number().positive().nullish(),
  payment_mode: s(40), due_date: dn, notes: s(3000),
  advance_amount: money.default(0), advance_reference: s(200),
  idempotency_key: z.string().trim().max(100).nullish(), confirm_duplicate: z.boolean().default(false),
});

function computeAmounts(b, ev) {
  const foreign = b.currency && b.currency !== ev.currency;
  let rate = 1;
  if (foreign) {
    if (!b.exchange_rate) throw bad(`Exchange rate (${b.currency} → ${ev.currency}) is required for foreign-currency expenses`, 'RATE_REQUIRED');
    rate = b.exchange_rate;
  }
  const origTotal = b.amount + b.tax - b.discount;
  if (origTotal < 0) throw bad('Discount cannot exceed amount plus tax');
  const conv = (v) => toMinor(v * rate);
  const total = conv(origTotal);
  return {
    amount: conv(b.amount), tax: conv(b.tax), discount: conv(b.discount), total,
    orig_currency: foreign ? b.currency : null, exchange_rate: foreign ? rate : null, orig_total: foreign ? toMinor(origTotal) : null,
  };
}

function findDuplicates(eventId, b, total, excludeId = 0) {
  const vendor = (b.payee || '').toLowerCase();
  return expensesWithPayments(eventId).filter((e) => {
    if (e.id === excludeId || e.cancelled || e.total !== total) return false;
    const sameVendor = (b.vendor_id && e.vendor_id === b.vendor_id) || (vendor && (e.payee || '').toLowerCase() === vendor) || (!b.vendor_id && !vendor && !e.vendor_id && !e.payee);
    if (!sameVendor) return false;
    const sameBill = b.bill_number && e.bill_number && b.bill_number.toLowerCase() === e.bill_number.toLowerCase();
    return sameBill || e.expense_date === b.expense_date;
  }).map((e) => ({ id: e.id, title: e.title, expense_date: e.expense_date, bill_number: e.bill_number, total: e.total / 100 }));
}

function needsApproval(c, total) {
  if (c.member.isAdmin || !c.settings.requireApproval) return false;
  return total > toMinor(c.settings.approvalLimit || 0);
}

// Shared by the REST route and the offline sync endpoint.
export function createExpense(req, c, b) {
  if (!c.access.assigned) throw forbidden('You can only add expenses to activities assigned to you');
  if (c.ev.status === 'archived') throw bad('Archived events are read-only');
  return tx(() => {
    if (b.idempotency_key) {
      const ex = get('SELECT * FROM expenses WHERE event_id=? AND idempotency_key=?', c.ev.id, b.idempotency_key);
      if (ex) return { replay: true, expense: ex };
    }
    const amt = computeAmounts(b, c.ev);
    if (toMinor(b.advance_amount) > amt.total) throw bad('Advance cannot exceed the total bill');
    if (!b.confirm_duplicate) {
      const dups = findDuplicates(c.ev.id, b, amt.total);
      if (dups.length) throw conflict('This looks like a duplicate of an existing bill.', 'DUPLICATE_WARNING', { duplicates: dups });
    }
    const pending = needsApproval(c, amt.total);
    const id = insert('expenses', {
      event_id: c.ev.id, activity_id: c.act.id, title: b.title, category: b.category ?? c.act.category,
      vendor_id: b.vendor_id ?? null, payee: b.payee ?? null, bill_number: b.bill_number ?? null, expense_date: b.expense_date,
      ...amt, payment_mode: b.payment_mode ?? null, due_date: b.due_date ?? null, notes: b.notes ?? null,
      approval_status: pending ? 'pending' : 'approved', idempotency_key: b.idempotency_key ?? null,
      added_by: req.user.id, updated_by: req.user.id,
    });
    const adv = toMinor(b.advance_amount);
    if (adv > 0) {
      // The advance is a payment against this bill, never a second expense.
      insert('payments', { expense_id: id, event_id: c.ev.id, kind: 'advance', amount: adv, paid_on: b.expense_date, mode: b.payment_mode ?? null, reference: b.advance_reference ?? null, added_by: req.user.id });
    }
    audit(req, c.ev.id, 'expense', id, 'create', null, { title: b.title, total: amt.total / 100, activity_id: c.act.id });
    return { replay: false, expense: get('SELECT * FROM expenses WHERE id=?', id), pending };
  });
}

function afterExpense(req, c, out) {
  if (out.replay) return;
  const e = out.expense;
  const others = adminIds(c.ev.id).filter((i) => i !== req.user.id);
  if (out.pending) {
    notify(others, { eventId: c.ev.id, type: 'approval_required', title: `Approval needed: ${e.title}`, body: `${req.user.name} recorded ${e.total / 100} in ${c.act.name}`, link: eventLink(c.ev.id, '/expenses') });
  } else {
    notify(others, { eventId: c.ev.id, type: 'expense_added', title: `Expense added: ${e.title}`, body: `${e.total / 100} in ${c.act.name} by ${req.user.name}`, link: eventLink(c.ev.id, '/expenses'), email: false });
  }
  scanAlerts(c.ev.id);
}

const fullExpense = (id) => expenseOut(enrich(all(
  `SELECT e.*, COALESCE(SUM(CASE WHEN p.kind!='refund' THEN p.amount END),0) AS paid_gross,
          COALESCE(SUM(CASE WHEN p.kind='refund' THEN p.amount END),0) AS refunded, COUNT(p.id) AS payment_count,
          (SELECT COUNT(*) FROM documents d WHERE d.expense_id=e.id) AS doc_count,
          (SELECT name FROM activities WHERE id=e.activity_id) AS activity_name, (SELECT name FROM vendors WHERE id=e.vendor_id) AS vendor_name,
          (SELECT name FROM users WHERE id=e.added_by) AS added_by_name
   FROM expenses e LEFT JOIN payments p ON p.expense_id=e.id WHERE e.id=? GROUP BY e.id`, id)[0]));

r.post('/activities/:activityId/expenses', h((req, res) => {
  const c = ctxActivity(req, req.params.activityId);
  const b = expenseBody.parse(req.body);
  const out = createExpense(req, c, b);
  afterExpense(req, c, out);
  res.status(out.replay ? 200 : 201).json({ ...fullExpense(out.expense.id), idempotent_replay: out.replay });
}));

// ---------- listing ----------
function visibleExpenses(c, req, extraFilter = () => true) {
  const fin = showFinancials(c);
  const assignedIds = new Set(all('SELECT * FROM activities WHERE event_id=?', c.ev.id).filter((a) => activityAccess(c.member, a).assigned).map((a) => a.id));
  return expensesWithPayments(c.ev.id).filter((e) => (fin || assignedIds.has(e.activity_id) || e.added_by === req.user.id) && extraFilter(e));
}
function applyFilters(list, q) {
  const text = (q.q || '').toString().toLowerCase();
  return list.filter((e) =>
    (!text || [e.title, e.payee, e.vendor_name, e.bill_number, e.activity_name].some((x) => (x || '').toLowerCase().includes(text))) &&
    (!q.activity_id || e.activity_id === Number(q.activity_id)) && (!q.vendor_id || e.vendor_id === Number(q.vendor_id)) &&
    (!q.category || e.category === q.category) && (!q.payment_status || e.payment_status === q.payment_status) &&
    (!q.approval_status || e.approval_status === q.approval_status) && (!q.added_by || e.added_by === Number(q.added_by)) &&
    (!q.from || e.expense_date >= q.from) && (!q.to || e.expense_date <= q.to));
}

r.get('/events/:eventId/expenses', h((req, res) => {
  const c = ctxEvent(req, req.params.eventId);
  const { page, limit, offset } = paginate(req, 50);
  const list = applyFilters(visibleExpenses(c, req), req.query);
  res.json({ items: list.slice(offset, offset + limit).map(expenseOut), total: list.length, page, limit,
    totals: { total: fromMinor(list.filter((e) => e.counts).reduce((s2, e) => s2 + e.total, 0)), paid: fromMinor(list.filter((e) => e.counts).reduce((s2, e) => s2 + e.paid, 0)), pending: fromMinor(list.filter((e) => e.counts).reduce((s2, e) => s2 + e.pending, 0)) } });
}));
r.get('/activities/:activityId/expenses', h((req, res) => {
  const c = ctxActivity(req, req.params.activityId);
  if (!c.access.assigned && !showFinancials(c)) throw forbidden('You cannot view expenses for this activity');
  const { page, limit, offset } = paginate(req, 100);
  const list = expensesWithPayments(c.ev.id, 'AND e.activity_id=?', [c.act.id]);
  res.json({ items: list.slice(offset, offset + limit).map(expenseOut), total: list.length, page, limit });
}));

r.get('/expenses/:expenseId', h((req, res) => {
  const c = ctxExpense(req, req.params.expenseId);
  const pays = all('SELECT p.*, u.name AS added_by_name FROM payments p LEFT JOIN users u ON u.id=p.added_by WHERE expense_id=? ORDER BY paid_on, id', c.exp.id).map(paymentOut);
  const docs = all('SELECT id,name,mime,size,created_at FROM documents WHERE expense_id=?', c.exp.id);
  res.json({ ...fullExpense(c.exp.id), payments: pays, documents: docs, can_edit: c.member.isAdmin || c.exp.added_by === req.user.id });
}));

// ---------- edit / cancel / approve / delete ----------
r.put('/expenses/:expenseId', h((req, res) => {
  const c = ctxExpense(req, req.params.expenseId);
  if (!c.member.isAdmin && c.exp.added_by !== req.user.id) throw forbidden('You can only edit expenses you recorded');
  if (c.ev.status === 'archived') throw bad('Archived events are read-only');
  const b = expenseBody.partial().extend({ version: z.number().int().optional() }).parse(req.body);
  if (b.version && b.version !== c.exp.version) throw conflict('This expense was changed by someone else. Reload and retry.', 'VERSION_CONFLICT');
  if (c.exp.cancelled) throw bad('Cancelled expenses cannot be edited');
  const merged = {
    amount: c.exp.amount / 100, tax: c.exp.tax / 100, discount: c.exp.discount / 100, currency: c.exp.orig_currency, exchange_rate: c.exp.exchange_rate,
    ...Object.fromEntries(Object.entries(b).filter(([, v]) => v !== undefined)),
  };
  // If money fields untouched keep stored values (avoids re-converting foreign amounts).
  const moneyTouched = ['amount', 'tax', 'discount', 'currency', 'exchange_rate'].some((k) => b[k] !== undefined);
  const amt = moneyTouched ? computeAmounts({ amount: merged.amount, tax: merged.tax, discount: merged.discount, currency: merged.currency, exchange_rate: merged.exchange_rate }, c.ev) : null;
  const net = all("SELECT COALESCE(SUM(CASE WHEN kind!='refund' THEN amount ELSE -amount END),0) AS n FROM payments WHERE expense_id=?", c.exp.id)[0].n;
  const newTotal = amt ? amt.total : c.exp.total;
  if (newTotal < net) throw bad('Total cannot be lower than payments already recorded. Record a refund first.', 'BELOW_PAID');
  const { version, confirm_duplicate, advance_amount, advance_reference, idempotency_key, currency, exchange_rate, amount, tax, discount, ...rest } = b;
  const patch = { ...rest, ...(amt || {}), updated_by: req.user.id };
  if (patch.expense_date || patch.bill_number || patch.vendor_id || patch.payee || amt) {
    if (!confirm_duplicate) {
      const probe = { vendor_id: patch.vendor_id ?? c.exp.vendor_id, payee: patch.payee ?? c.exp.payee, bill_number: patch.bill_number ?? c.exp.bill_number, expense_date: patch.expense_date ?? c.exp.expense_date };
      const dups = findDuplicates(c.ev.id, probe, newTotal, c.exp.id);
      if (dups.length) throw conflict('This looks like a duplicate of an existing bill.', 'DUPLICATE_WARNING', { duplicates: dups });
    }
  }
  if (!c.member.isAdmin && needsApproval(c, newTotal)) { patch.approval_status = 'pending'; patch.approved_by = null; }
  tx(() => { update('expenses', c.exp.id, patch, true); audit(req, c.ev.id, 'expense', c.exp.id, 'update', { total: c.exp.total / 100 }, { total: newTotal / 100, ...rest }); });
  scanAlerts(c.ev.id);
  res.json(fullExpense(c.exp.id));
}));

r.post('/expenses/:expenseId/cancel', h((req, res) => {
  const c = ctxExpense(req, req.params.expenseId);
  if (!c.member.isAdmin && c.exp.added_by !== req.user.id) throw forbidden();
  const { reason } = z.object({ reason: s(500) }).parse(req.body || {});
  tx(() => { update('expenses', c.exp.id, { cancelled: 1, updated_by: req.user.id }, true); audit(req, c.ev.id, 'expense', c.exp.id, 'cancel', { cancelled: false }, { cancelled: true, reason }); });
  res.json(fullExpense(c.exp.id));
}));

r.post('/expenses/:expenseId/approve', h((req, res) => {
  const c = ctxExpense(req, req.params.expenseId); requireAdmin(c);
  const b = z.object({ approve: z.boolean(), note: s(500) }).parse(req.body);
  if (c.exp.approval_status !== 'pending') throw bad('This expense is not awaiting approval');
  if (c.exp.added_by === req.user.id && !c.member.isAdmin) throw forbidden('You cannot approve your own expense');
  const status = b.approve ? 'approved' : 'rejected';
  tx(() => { update('expenses', c.exp.id, { approval_status: status, approved_by: req.user.id, approval_note: b.note ?? null }, true); audit(req, c.ev.id, 'expense', c.exp.id, status, { approval_status: 'pending' }, { approval_status: status, note: b.note }); });
  notify(c.exp.added_by && c.exp.added_by !== req.user.id ? c.exp.added_by : null, { eventId: c.ev.id, type: 'expense_' + status, title: `Your expense "${c.exp.title}" was ${status}`, body: b.note || '', link: eventLink(c.ev.id, '/expenses') });
  scanAlerts(c.ev.id);
  res.json(fullExpense(c.exp.id));
}));

r.delete('/expenses/:expenseId', h((req, res) => {
  const c = ctxExpense(req, req.params.expenseId); requireAdmin(c);
  tx(() => { audit(req, c.ev.id, 'expense', c.exp.id, 'delete', { title: c.exp.title, total: c.exp.total / 100 }, null); run('DELETE FROM expenses WHERE id=?', c.exp.id); });
  res.json({ ok: true });
}));

// ---------- payments ----------
const payBody = z.object({
  amount: money.refine((x) => x > 0, 'Amount must be positive'), kind: z.enum(['payment', 'advance', 'refund']).default('payment'),
  paid_on: d.default(() => today()), mode: s(40), reference: s(200), notes: s(1000), idempotency_key: z.string().trim().max(100).nullish(),
});

export function addPayment(req, c, b) {
  if (!c.access.assigned) throw forbidden('You can only record payments for activities assigned to you');
  return tx(() => {
    if (b.idempotency_key) {
      const ex = get('SELECT * FROM payments WHERE event_id=? AND idempotency_key=?', c.ev.id, b.idempotency_key);
      if (ex) return { replay: true, payment: ex };
    }
    const exp = get('SELECT * FROM expenses WHERE id=?', c.exp.id);
    const sums = get("SELECT COALESCE(SUM(CASE WHEN kind!='refund' THEN amount END),0) AS paid, COALESCE(SUM(CASE WHEN kind='refund' THEN amount END),0) AS refunded FROM payments WHERE expense_id=?", exp.id);
    const net = sums.paid - sums.refunded;
    const amt = toMinor(b.amount);
    if (b.kind === 'refund') {
      if (amt > net) throw bad(`Refund cannot exceed the net amount paid (${net / 100})`, 'REFUND_TOO_LARGE');
    } else {
      if (exp.cancelled) throw bad('This expense is cancelled; only refunds can be recorded', 'CANCELLED');
      if (exp.approval_status !== 'approved') throw bad('This expense is not approved yet', 'NOT_APPROVED');
      if (amt > exp.total - net) throw bad(`Payment exceeds the outstanding amount (${(exp.total - net) / 100})`, 'EXCEEDS_OUTSTANDING', { outstanding: (exp.total - net) / 100 });
    }
    const id = insert('payments', { expense_id: exp.id, event_id: c.ev.id, kind: b.kind, amount: amt, paid_on: b.paid_on, mode: b.mode ?? null, reference: b.reference ?? null, notes: b.notes ?? null, idempotency_key: b.idempotency_key ?? null, added_by: req.user.id });
    audit(req, c.ev.id, 'payment', id, b.kind, null, { expense_id: exp.id, amount: amt / 100 });
    return { replay: false, payment: get('SELECT * FROM payments WHERE id=?', id) };
  });
}

r.post('/expenses/:expenseId/payments', h((req, res) => {
  const c = ctxExpense(req, req.params.expenseId);
  if (c.ev.status === 'archived') throw bad('Archived events are read-only');
  const out = addPayment(req, c, payBody.parse(req.body));
  if (!out.replay) scanAlerts(c.ev.id);
  res.status(out.replay ? 200 : 201).json({ payment: paymentOut(out.payment), expense: fullExpense(c.exp.id), idempotent_replay: out.replay });
}));
r.get('/expenses/:expenseId/payments', h((req, res) => {
  const c = ctxExpense(req, req.params.expenseId);
  res.json({ items: all('SELECT p.*, u.name AS added_by_name FROM payments p LEFT JOIN users u ON u.id=p.added_by WHERE expense_id=? ORDER BY paid_on, id', c.exp.id).map(paymentOut) });
}));
r.delete('/payments/:paymentId', h((req, res) => {
  const p = get('SELECT * FROM payments WHERE id=?', Number(req.params.paymentId));
  if (!p) throw notFound('Payment not found');
  const c = ctxExpense(req, p.expense_id); requireAdmin(c);
  tx(() => { audit(req, c.ev.id, 'payment', p.id, 'delete', { amount: p.amount / 100, kind: p.kind }, null); run('DELETE FROM payments WHERE id=?', p.id); });
  res.json({ ok: true });
}));

r.get('/events/:eventId/payments', h((req, res) => {
  const c = ctxEvent(req, req.params.eventId);
  const vis = new Set(visibleExpenses(c, req).map((e) => e.id));
  const { page, limit, offset } = paginate(req, 50);
  let rows = all(`SELECT p.*, e.title AS expense_title, e.activity_id AS activity_id, a.name AS activity_name, COALESCE(v.name,e.payee) AS vendor, u.name AS added_by_name
    FROM payments p JOIN expenses e ON e.id=p.expense_id JOIN activities a ON a.id=e.activity_id LEFT JOIN vendors v ON v.id=e.vendor_id LEFT JOIN users u ON u.id=p.added_by
    WHERE p.event_id=? ORDER BY p.paid_on DESC, p.id DESC`, c.ev.id).filter((p) => vis.has(p.expense_id));
  const q = req.query;
  if (q.kind) rows = rows.filter((p) => p.kind === q.kind);
  if (q.activity_id) rows = rows.filter((p) => p.activity_id === Number(q.activity_id));
  if (q.vendor) rows = rows.filter((p) => (p.vendor || '').toLowerCase().includes(String(q.vendor).toLowerCase()));
  if (q.from) rows = rows.filter((p) => p.paid_on >= q.from);
  if (q.to) rows = rows.filter((p) => p.paid_on <= q.to);
  res.json({ items: rows.slice(offset, offset + limit).map(paymentOut), total: rows.length, page, limit });
}));

r.get('/events/:eventId/payment-summary', h((req, res) => {
  const c = ctxEvent(req, req.params.eventId);
  const list = visibleExpenses(c, req).filter((e) => e.counts);
  const sum = (f) => list.reduce((s2, e) => s2 + f(e), 0);
  const t = today();
  const byStatus = {};
  list.forEach((e) => { byStatus[e.payment_status] = (byStatus[e.payment_status] || 0) + 1; });
  const total = sum((e) => e.total);
  res.json({
    total_liability: fromMinor(total), total_paid: fromMinor(sum((e) => e.paid)), outstanding: fromMinor(sum((e) => e.pending)),
    payment_pct: pct(sum((e) => e.paid), total), by_status: byStatus,
    overdue: list.filter((e) => e.payment_status === 'overdue').map((e) => ({ id: e.id, title: e.title, due_date: e.due_date, pending: e.pending / 100, vendor: e.vendor_name || e.payee })),
    upcoming: list.filter((e) => e.pending > 0 && e.due_date && e.due_date >= t).sort((a, b) => a.due_date.localeCompare(b.due_date)).slice(0, 10).map((e) => ({ id: e.id, title: e.title, due_date: e.due_date, pending: e.pending / 100, vendor: e.vendor_name || e.payee })),
  });
}));

export default r;
