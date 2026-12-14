// Output shaping: integer minor units -> decimals, and redaction for restricted members.
import { fromMinor } from './util.js';

const SUMMARY_MONEY = ['total_budget', 'total_allocated', 'total_expenses', 'total_paid', 'outstanding', 'committed_unpaid',
  'pending_approval', 'remaining_budget', 'unallocated_budget', 'refunds'];
const ACT_MONEY = ['expected_budget', 'allocated_budget', 'actual_expense', 'amount_paid', 'outstanding', 'pending_approval', 'remaining_budget'];

export function majorize(o, keys) {
  const r = { ...o };
  for (const k of keys) if (typeof r[k] === 'number') r[k] = fromMinor(r[k]);
  return r;
}
export const actSummaryOut = (s) => majorize(s, ACT_MONEY);
export function summaryOut(s) {
  const o = majorize(s, SUMMARY_MONEY);
  o.activity_summaries = s.activity_summaries.map(actSummaryOut);
  return o;
}
export const FIN_ACT_FIELDS = ['expected_budget', 'allocated_budget', 'actual_expense', 'amount_paid', 'outstanding', 'pending_approval',
  'remaining_budget', 'utilization', 'band', 'payment_completion', 'over_budget', 'expense_count', 'overdue_payments', 'without_bill'];

export function expenseOut(e) {
  const o = majorize(e, ['amount', 'tax', 'discount', 'total', 'orig_total', 'paid', 'pending', 'paid_gross', 'refunded']);
  delete o.counts;
  return o;
}
export const paymentOut = (p) => majorize(p, ['amount']);

// Remove money/finance details a member is not allowed to see.
export function redactActivity(a) {
  const o = { ...a };
  for (const k of ['expected_budget', 'allocated_budget', ...FIN_ACT_FIELDS]) delete o[k];
  o.restricted = true;
  return o;
}

export const redactSummary = (s) => {
  const keep = ['activities_total', 'activities_completed', 'activities_pending', 'tasks_total', 'tasks_completed', 'tasks_blocked', 'tasks_overdue', 'task_completion'];
  return Object.fromEntries(keep.map((k) => [k, s[k]]));
};
