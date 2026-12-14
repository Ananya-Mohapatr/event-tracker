// Finance engine: every figure is derived from expenses/payments/allocations, never stored.
// All values here are integer minor units; routes convert on the way out.
import { all, get } from './db.js';
import { pct, today, parseJson, daysBetween } from './util.js';

export const DEFAULT_SETTINGS = {
  colorBands: { green: 70, yellow: 85, orange: 100 },
  colors: { green: '#2e9e5b', yellow: '#e0b400', orange: '#f08a24', red: '#d64545' },
  activityAlerts: { warn1: 75, warn2: 90 },
  eventAlert: 80,
  unallocatedMin: 0,
  outstandingMax: 0,
  requireApproval: false,
  approvalLimit: 0,
  readinessWeights: { tasks: 35, activities: 30, payments: 15, items: 10, vendors: 10 },
  reminderDays: [7, 3, 1],
  drive: { enabled: false },
};

export function eventSettings(ev) {
  const s = parseJson(ev.settings, {});
  return {
    ...DEFAULT_SETTINGS, ...s,
    colorBands: { ...DEFAULT_SETTINGS.colorBands, ...(s.colorBands || {}) },
    colors: { ...DEFAULT_SETTINGS.colors, ...(s.colors || {}) },
    activityAlerts: { ...DEFAULT_SETTINGS.activityAlerts, ...(s.activityAlerts || {}) },
    readinessWeights: { ...DEFAULT_SETTINGS.readinessWeights, ...(s.readinessWeights || {}) },
  };
}

export function utilBand(util, settings) {
  const b = settings.colorBands;
  if (util > b.orange) return 'red';
  if (util >= b.yellow) return 'orange';
  if (util >= b.green) return 'yellow';
  return 'green';
}

// Payment status derived from the bill and its payment ledger.
export function expenseStatus(e, paidGross, refunded, t = today()) {
  const net = paidGross - refunded;
  if (e.cancelled) return 'cancelled';
  if (paidGross > 0 && net <= 0 && refunded > 0) return 'refunded';
  if (e.total > 0 && net >= e.total) return 'fully_paid';
  if (e.due_date && e.due_date < t && net < e.total) return 'overdue';
  if (net > 0) return 'partially_paid';
  return 'not_paid';
}

export function expensesWithPayments(eventId, where = '', params = []) {
  const rows = all(
    `SELECT e.*,
       COALESCE(SUM(CASE WHEN p.kind!='refund' THEN p.amount END),0) AS paid_gross,
       COALESCE(SUM(CASE WHEN p.kind='refund' THEN p.amount END),0) AS refunded,
       COUNT(p.id) AS payment_count,
       (SELECT COUNT(*) FROM documents d WHERE d.expense_id=e.id) AS doc_count,
       a.name AS activity_name, v.name AS vendor_name, u.name AS added_by_name
     FROM expenses e
     LEFT JOIN payments p ON p.expense_id=e.id
     LEFT JOIN activities a ON a.id=e.activity_id
     LEFT JOIN vendors v ON v.id=e.vendor_id
     LEFT JOIN users u ON u.id=e.added_by
     WHERE e.event_id=? ${where}
     GROUP BY e.id ORDER BY e.expense_date DESC, e.id DESC`, eventId, ...params);
  return rows.map((r) => enrich(r));
}

export function enrich(e, t = today()) {
  const net = e.paid_gross - e.refunded;
  const counts = !e.cancelled && e.approval_status === 'approved';
  return {
    ...e,
    paid: net,
    pending: e.cancelled ? 0 : Math.max(0, e.total - net),
    payment_status: expenseStatus(e, e.paid_gross, e.refunded, t),
    counts,
  };
}

export function activityTaskStats(eventId) {
  const rows = all(
    `SELECT activity_id,
        SUM(status!='cancelled') AS total,
        SUM(status='completed') AS done,
        SUM(status='blocked') AS blocked,
        SUM(status NOT IN ('completed','cancelled') AND due_date IS NOT NULL AND due_date < ?) AS overdue
     FROM tasks WHERE event_id=? GROUP BY activity_id`, today(), eventId);
  const m = new Map();
  rows.forEach((r) => m.set(r.activity_id, r));
  return m;
}

export function activitySummaries(eventId, settings) {
  const acts = all('SELECT * FROM activities WHERE event_id=? ORDER BY id', eventId);
  const exps = expensesWithPayments(eventId);
  const ts = activityTaskStats(eventId);
  const t = today();
  return acts.map((a) => {
    const mine = exps.filter((e) => e.activity_id === a.id);
    const counted = mine.filter((e) => e.counts);
    const E = counted.reduce((s, e) => s + e.total, 0);
    const P = counted.reduce((s, e) => s + e.paid, 0);
    const O = counted.reduce((s, e) => s + e.pending, 0);
    const pendingApproval = mine.filter((e) => !e.cancelled && e.approval_status === 'pending').reduce((s, e) => s + e.total, 0);
    const k = ts.get(a.id) || { total: 0, done: 0, blocked: 0, overdue: 0 };
    const util = pct(E, a.allocated_budget);
    const taskPct = pct(k.done || 0, k.total || 0);
    const over = a.allocated_budget > 0 ? E > a.allocated_budget : E > 0;
    return {
      id: a.id,
      expected_budget: a.expected_budget,
      allocated_budget: a.allocated_budget,
      actual_expense: E,
      amount_paid: P,
      outstanding: O,
      pending_approval: pendingApproval,
      remaining_budget: a.allocated_budget - E,
      utilization: util,
      band: utilBand(util, settings),
      payment_completion: pct(P, E),
      task_completion: taskPct,
      tasks_total: k.total || 0,
      tasks_completed: k.done || 0,
      tasks_pending: (k.total || 0) - (k.done || 0),
      tasks_blocked: k.blocked || 0,
      tasks_overdue: k.overdue || 0,
      over_budget: over,
      expense_count: counted.length,
      overdue_payments: counted.filter((e) => e.payment_status === 'overdue').length,
      without_bill: counted.filter((e) => !e.doc_count).length,
      is_overdue: !!(a.end_date && a.end_date < t && !['completed', 'cancelled'].includes(a.status)),
    };
  });
}

export function eventSummary(ev, settings = eventSettings(ev)) {
  const sums = activitySummaries(ev.id, settings);
  const acts = all('SELECT * FROM activities WHERE event_id=?', ev.id);
  const B = ev.budget;
  const A = sums.reduce((s, x) => s + x.allocated_budget, 0);
  const E = sums.reduce((s, x) => s + x.actual_expense, 0);
  const P = sums.reduce((s, x) => s + x.amount_paid, 0);
  const O = sums.reduce((s, x) => s + x.outstanding, 0);
  const pendingApproval = sums.reduce((s, x) => s + x.pending_approval, 0);
  const util = pct(E, B);
  const completed = acts.filter((a) => a.status === 'completed').length;
  const refunds = get('SELECT COALESCE(SUM(amount),0) AS n FROM payments WHERE event_id=? AND kind=\'refund\'', ev.id).n;
  const tasks = get(
    `SELECT SUM(status!='cancelled') AS total, SUM(status='completed') AS done, SUM(status='blocked') AS blocked,
        SUM(status NOT IN ('completed','cancelled') AND due_date IS NOT NULL AND due_date < ?) AS overdue,
        SUM(status IN ('not_started','in_progress')) AS open
     FROM tasks WHERE event_id=?`, today(), ev.id);
  return {
    total_budget: B,
    total_allocated: A,
    total_expenses: E,
    total_paid: P,
    outstanding: O,
    committed_unpaid: O,
    pending_approval: pendingApproval,
    remaining_budget: B - E,
    unallocated_budget: B - A,
    utilization: util,
    allocation_pct: pct(A, B),
    remaining_pct: B > 0 ? Math.round(((B - E) / B) * 10000) / 100 : 0,
    payment_pct: pct(P, E),
    band: utilBand(util, settings),
    refunds,
    activities_total: acts.length,
    activities_completed: completed,
    activities_pending: acts.filter((a) => !['completed', 'cancelled'].includes(a.status)).length,
    activities_over_budget: sums.filter((s) => s.over_budget).length,
    tasks_total: tasks.total || 0,
    tasks_completed: tasks.done || 0,
    tasks_blocked: tasks.blocked || 0,
    tasks_overdue: tasks.overdue || 0,
    task_completion: pct(tasks.done || 0, tasks.total || 0),
    activity_summaries: sums,
  };
}

export function readiness(ev, summary, settings) {
  const w = settings.readinessWeights;
  const acts = all('SELECT * FROM activities WHERE event_id=? AND status!=\'cancelled\'', ev.id);
  const taskScore = summary.tasks_total ? summary.tasks_completed / summary.tasks_total : 0;
  const actScore = acts.length
    ? acts.reduce((s, a) => {
        const x = summary.activity_summaries.find((y) => y.id === a.id);
        if (a.status === 'completed') return s + 1;
        if (x && x.tasks_total) return s + x.tasks_completed / x.tasks_total;
        return s + (a.status === 'in_progress' ? 0.5 : 0);
      }, 0) / acts.length
    : 0;
  const payScore = summary.total_expenses > 0 ? Math.min(1, summary.total_paid / summary.total_expenses) : 0;
  const it = get('SELECT COALESCE(SUM(MIN(qty_available,qty_required)),0) AS have, COALESCE(SUM(qty_required),0) AS need FROM required_items WHERE event_id=?', ev.id);
  const itemScore = it.need > 0 ? it.have / it.need : 0;
  const vs = get(`SELECT COUNT(*) AS n, SUM(status IN ('confirmed','active','completed')) AS ok FROM vendors WHERE event_id=?`, ev.id);
  const vendorScore = vs.n ? (vs.ok || 0) / vs.n : 0;
  const wTotal = w.tasks + w.activities + w.payments + w.items + w.vendors || 1;
  const score = (taskScore * w.tasks + actScore * w.activities + payScore * w.payments + itemScore * w.items + vendorScore * w.vendors) / wTotal;
  return {
    score: Math.round(score * 100),
    components: {
      tasks: Math.round(taskScore * 100), activities: Math.round(actScore * 100),
      payments: Math.round(payScore * 100), items: Math.round(itemScore * 100), vendors: Math.round(vendorScore * 100),
    },
    weights: w,
  };
}

// Financial alerts are evaluated live from current data.
export function computeAlerts(ev, summary, settings) {
  const alerts = [];
  const names = new Map(all('SELECT id,name,responsible_id,alert_settings,status FROM activities WHERE event_id=?', ev.id).map((a) => [a.id, a]));
  for (const s of summary.activity_summaries) {
    const a = names.get(s.id);
    if (!a || a.status === 'cancelled') continue;
    const o = parseJson(a.alert_settings, {});
    const w1 = o.warn1 ?? settings.activityAlerts.warn1;
    const w2 = o.warn2 ?? settings.activityAlerts.warn2;
    if (s.over_budget) alerts.push({ key: `act-over-${s.id}`, severity: 'critical', scope: 'activity', activity_id: s.id, type: 'activity_over_budget', message: `${a.name} has exceeded its allocated budget` });
    else if (s.allocated_budget > 0 && s.utilization >= w2) alerts.push({ key: `act-w2-${s.id}`, severity: 'high', scope: 'activity', activity_id: s.id, type: 'activity_threshold', message: `${a.name} has used ${s.utilization}% of its budget (threshold ${w2}%)` });
    else if (s.allocated_budget > 0 && s.utilization >= w1) alerts.push({ key: `act-w1-${s.id}`, severity: 'medium', scope: 'activity', activity_id: s.id, type: 'activity_threshold', message: `${a.name} has used ${s.utilization}% of its budget (threshold ${w1}%)` });
    if (!a.responsible_id) alerts.push({ key: `act-noowner-${s.id}`, severity: 'low', scope: 'activity', activity_id: s.id, type: 'no_owner', message: `${a.name} has no assigned owner` });
    if (s.without_bill > 0) alerts.push({ key: `act-nobill-${s.id}`, severity: 'low', scope: 'activity', activity_id: s.id, type: 'no_bill', message: `${s.without_bill} expense(s) in ${a.name} have no bill attached` });
    if (s.overdue_payments > 0) alerts.push({ key: `act-overdue-${s.id}`, severity: 'high', scope: 'activity', activity_id: s.id, type: 'payment_overdue', message: `${s.overdue_payments} overdue payment(s) in ${a.name}` });
  }
  if (ev.budget > 0 && summary.utilization > 100) alerts.push({ key: 'ev-over', severity: 'critical', scope: 'event', type: 'event_over_budget', message: `Total expenses exceed the event budget (${summary.utilization}%)` });
  else if (ev.budget > 0 && summary.utilization >= settings.eventAlert) alerts.push({ key: 'ev-thr', severity: 'high', scope: 'event', type: 'event_threshold', message: `Event budget is ${summary.utilization}% utilised (threshold ${settings.eventAlert}%)` });
  const minU = Math.round((settings.unallocatedMin || 0) * 100);
  if (settings.unallocatedMin > 0 && summary.unallocated_budget < minU) alerts.push({ key: 'ev-unalloc', severity: 'medium', scope: 'event', type: 'unallocated_low', message: 'Unallocated budget has fallen below the configured minimum' });
  if (summary.unallocated_budget < 0) alerts.push({ key: 'ev-overalloc', severity: 'high', scope: 'event', type: 'over_allocated', message: 'Allocated budget exceeds the total event budget' });
  const maxO = Math.round((settings.outstandingMax || 0) * 100);
  if (settings.outstandingMax > 0 && summary.outstanding > maxO) alerts.push({ key: 'ev-outstanding', severity: 'medium', scope: 'event', type: 'outstanding_high', message: 'Outstanding payments exceed the configured limit' });
  if (summary.pending_approval > 0) alerts.push({ key: 'ev-approval', severity: 'low', scope: 'event', type: 'approval_pending', message: 'Expenses are awaiting approval' });
  const order = { critical: 0, high: 1, medium: 2, low: 3 };
  return alerts.sort((a, b) => order[a.severity] - order[b.severity]);
}

// What-if simulator: pure calculation, never writes.
export function simulate(ev, summary, input) {
  const { changes = [], transfers = [], new_event_budget } = input; // major->minor already applied by caller
  const alloc = new Map(summary.activity_summaries.map((s) => [s.id, s.allocated_budget]));
  for (const c of changes) if (alloc.has(c.activity_id)) alloc.set(c.activity_id, c.new_allocated);
  for (const t of transfers) {
    if (alloc.has(t.from_activity_id)) alloc.set(t.from_activity_id, alloc.get(t.from_activity_id) - t.amount);
    if (alloc.has(t.to_activity_id)) alloc.set(t.to_activity_id, alloc.get(t.to_activity_id) + t.amount);
  }
  const B = new_event_budget ?? ev.budget;
  const names = new Map(all('SELECT id,name FROM activities WHERE event_id=?', ev.id).map((a) => [a.id, a.name]));
  const rows = summary.activity_summaries.map((s) => {
    const next = alloc.get(s.id);
    return {
      activity_id: s.id, name: names.get(s.id), current_allocated: s.allocated_budget, proposed_allocated: next,
      change: next - s.allocated_budget, actual_expense: s.actual_expense, outstanding: s.outstanding,
      current_utilization: s.utilization, proposed_utilization: pct(s.actual_expense, next),
      proposed_remaining: next - s.actual_expense,
      below_incurred: next < s.actual_expense, below_commitments: next < s.actual_expense,
      negative: next < 0, affected: next !== s.allocated_budget,
    };
  });
  const A = rows.reduce((s, r) => s + r.proposed_allocated, 0);
  return {
    activities: rows,
    event: {
      current: { budget: ev.budget, allocated: summary.total_allocated, unallocated: summary.unallocated_budget, remaining: summary.remaining_budget, utilization: summary.utilization },
      proposed: { budget: B, allocated: A, unallocated: B - A, remaining: B - summary.total_expenses, utilization: pct(summary.total_expenses, B) },
      exceeds_event_budget: A > B,
    },
    warnings: [
      ...rows.filter((r) => r.negative).map((r) => `${r.name}: allocation would be negative`),
      ...rows.filter((r) => r.below_incurred && !r.negative).map((r) => `${r.name}: allocation is below expenses already recorded`),
      ...(A > B ? ['Total allocation would exceed the event budget'] : []),
    ],
  };
}

// Suggest a status from dates & completion; admin keeps control.
export function suggestStatus(ev, summary) {
  const t = today();
  if (['archived', 'cancelled', 'on_hold'].includes(ev.status)) return null;
  let s = ev.status;
  if (ev.end_date && t > ev.end_date) s = 'completed';
  else if (summary.activities_total > 0 && summary.activities_completed === summary.activities_total) s = 'completed';
  else if (ev.start_date && ev.end_date && t >= ev.start_date && t <= ev.end_date) s = 'in_progress';
  else if (ev.status === 'draft' && summary.activities_total > 0) s = 'planning';
  return s !== ev.status ? s : null;
}

export const daysRemaining = (ev) => (ev.start_date ? daysBetween(today(), ev.start_date) : null);
