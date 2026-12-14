import { all } from './db.js';
import { expensesWithPayments, activitySummaries } from './finance.js';
import { today, addDays, fromMinor } from './util.js';

const weekStart = (d) => {
  const x = new Date(d + 'T00:00:00Z');
  x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7));
  return x.toISOString().slice(0, 10);
};
const group = (rows, keyFn, valFn) => {
  const m = new Map();
  rows.forEach((r) => m.set(keyFn(r), (m.get(keyFn(r)) || 0) + valFn(r)));
  return [...m.entries()].map(([name, value]) => ({ name, value: fromMinor(value) }));
};

export function filterExpenses(exps, f = {}) {
  return exps.filter((e) =>
    e.counts &&
    (!f.activity_id || e.activity_id === Number(f.activity_id)) &&
    (!f.from || e.expense_date >= f.from) && (!f.to || e.expense_date <= f.to) &&
    (!f.category || e.category === f.category) &&
    (!f.vendor_id || e.vendor_id === Number(f.vendor_id)) &&
    (!f.member_id || e.added_by === Number(f.member_id)) &&
    (!f.payment_status || e.payment_status === f.payment_status));
}

export function analytics(ev, settings, f = {}) {
  const sums = activitySummaries(ev.id, settings);
  const acts = all('SELECT * FROM activities WHERE event_id=?', ev.id);
  const exps = filterExpenses(expensesWithPayments(ev.id), f);
  const scoped = acts.filter((a) => (!f.activity_id || a.id === Number(f.activity_id)) && (!f.category || a.category === f.category));
  const byId = new Map(sums.map((s) => [s.id, s]));
  const eBy = (id) => exps.filter((e) => e.activity_id === id);
  const per = scoped.map((a) => {
    const mine = eBy(a.id);
    const E = mine.reduce((s, e) => s + e.total, 0);
    const P = mine.reduce((s, e) => s + e.paid, 0);
    const O = mine.reduce((s, e) => s + e.pending, 0);
    const s = byId.get(a.id);
    return { id: a.id, name: a.name, allocated: a.allocated_budget, actual: E, paid: P, outstanding: O,
      utilization: a.allocated_budget > 0 ? Math.round((E / a.allocated_budget) * 10000) / 100 : 0, task_completion: s.task_completion };
  });
  const gran = f.group === 'month' ? (d) => d.slice(0, 7) : weekStart;
  const trendMap = new Map();
  exps.forEach((e) => trendMap.set(gran(e.expense_date), (trendMap.get(gran(e.expense_date)) || 0) + e.total));
  const trend = [...trendMap.entries()].sort().map(([period, v]) => ({ period, amount: fromMinor(v) }));
  const tf = all(
    `SELECT status, COUNT(*) AS n FROM tasks WHERE event_id=? ${f.activity_id ? 'AND activity_id=' + Number(f.activity_id) : ''} ${f.member_id ? 'AND assignee_id=' + Number(f.member_id) : ''} GROUP BY status`, ev.id);
  const E = exps.reduce((s, e) => s + e.total, 0);
  const P = exps.reduce((s, e) => s + e.paid, 0);
  const O = exps.reduce((s, e) => s + e.pending, 0);
  return {
    totals: { expenses: fromMinor(E), paid: fromMinor(P), outstanding: fromMinor(O), count: exps.length },
    allocation: per.map((p) => ({ name: p.name, value: fromMinor(p.allocated) })).filter((x) => x.value > 0),
    expense_by_activity: per.map((p) => ({ name: p.name, value: fromMinor(p.actual) })).filter((x) => x.value > 0),
    budget_vs_actual: per.map((p) => ({ name: p.name, allocated: fromMinor(p.allocated), actual: fromMinor(p.actual) })),
    paid_vs_outstanding: per.map((p) => ({ name: p.name, paid: fromMinor(p.paid), outstanding: fromMinor(p.outstanding) })),
    activity_completion: per.map((p) => ({ name: p.name, completion: p.task_completion })),
    utilization: per.map((p) => ({ name: p.name, utilization: p.utilization })),
    trend,
    by_vendor: group(exps, (e) => e.vendor_name || e.payee || 'Unassigned', (e) => e.total).sort((a, b) => b.value - a.value),
    by_category: group(exps, (e) => e.category || 'Uncategorised', (e) => e.total).sort((a, b) => b.value - a.value),
    task_status: tf.map((t) => ({ name: t.status, value: t.n })),
    top_activities: [...per].sort((a, b) => b.actual - a.actual).slice(0, 5).map((p) => ({ name: p.name, value: fromMinor(p.actual) })),
  };
}

export function insights(ev, summary, exps, acts) {
  const out = [];
  const money = (m) => `${ev.currency} ${fromMinor(m).toLocaleString('en-IN')}`;
  const counted = exps.filter((e) => e.counts);
  const sums = summary.activity_summaries;
  const name = (id) => acts.find((a) => a.id === id)?.name;
  const top = [...sums].sort((a, b) => b.actual_expense - a.actual_expense)[0];
  if (top && top.actual_expense > 0) out.push(`${name(top.id)} is consuming the most budget (${money(top.actual_expense)}).`);
  const over = sums.filter((s) => s.over_budget);
  if (over.length) out.push(`${over.length} activit${over.length > 1 ? 'ies are' : 'y is'} exceeding allocation: ${over.map((s) => name(s.id)).join(', ')}.`);
  const byVendor = new Map();
  counted.forEach((e) => { const k = e.vendor_name || e.payee; if (k) byVendor.set(k, (byVendor.get(k) || 0) + e.paid); });
  const tv = [...byVendor.entries()].sort((a, b) => b[1] - a[1])[0];
  if (tv && tv[1] > 0) out.push(`${tv[0]} has received the highest payments (${money(tv[1])}).`);
  const t = today();
  const wk = counted.filter((e) => e.expense_date >= addDays(t, -6) && e.expense_date <= t).reduce((s, e) => s + e.total, 0);
  out.push(`${money(wk)} spent in the last 7 days.`);
  const due = counted.filter((e) => e.pending > 0 && e.due_date && e.due_date <= addDays(t, 7));
  if (due.length) out.push(`${due.length} payment(s) due within 7 days or overdue, totalling ${money(due.reduce((s, e) => s + e.pending, 0))}.`);
  const none = sums.filter((s) => s.expense_count === 0 && s.allocated_budget > 0);
  if (none.length) out.push(`${none.length} activit${none.length > 1 ? 'ies have' : 'y has'} no expenses recorded yet.`);
  out.push(`${money(Math.max(0, summary.unallocated_budget))} of budget is still unallocated and available for additional activities.`);
  return out;
}
