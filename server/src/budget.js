// Budget allocation engine. Allocation (plan) is kept strictly separate from expenses (actuals).
import { get, run, insert, update, tx, all } from './db.js';
import { activitySummaries, eventSummary, computeAlerts, eventSettings } from './finance.js';
import { audit, notify, adminIds, eventLink } from './core.js';
import { bad, conflict } from './util.js';

const sumAllocated = (eventId) => get('SELECT COALESCE(SUM(allocated_budget),0) AS n FROM activities WHERE event_id=?', eventId).n;
const incurred = (eventId, actId) => {
  const s = activitySummaries(eventId, eventSettings(get('SELECT * FROM events WHERE id=?', eventId))).find((x) => x.id === actId);
  return s ? s.actual_expense : 0;
};

function logRevision(req, ev, act, kind, prev, next, reason, transferId = null) {
  insert('budget_revisions', {
    event_id: ev.id, activity_id: act?.id ?? null, activity_name: act?.name ?? null, kind,
    previous: prev, new_value: next, delta: next - prev, transfer_activity_id: transferId, reason: reason || null, user_id: req.user.id,
  });
}

// Set an activity's allocation to an absolute amount (initial allocation / increase / decrease).
export function setAllocation(req, ev, act, newAlloc, { kind, reason, raiseEventBudget = false, force = false }) {
  if (!Number.isInteger(newAlloc) || newAlloc < 0) throw bad('Allocation must be zero or positive');
  return tx(() => {
    const fresh = get('SELECT * FROM activities WHERE id=?', act.id);
    const evNow = get('SELECT * FROM events WHERE id=?', ev.id);
    const total = sumAllocated(ev.id) - fresh.allocated_budget + newAlloc;
    const warnings = [];
    if (total > evNow.budget && !raiseEventBudget) {
      throw bad('Allocation would exceed the total event budget. Increase the event budget or reduce another allocation.', 'BUDGET_EXCEEDED',
        { shortfall: (total - evNow.budget) / 100, event_budget: evNow.budget / 100, allocated_after: total / 100 });
    }
    const spent = incurred(ev.id, act.id);
    if (newAlloc < spent) warnings.push(`New allocation is below expenses already recorded (${spent / 100}).`);
    if (warnings.length && !force) throw conflict(warnings.join(' '), 'NEEDS_CONFIRM', { warnings });
    if (total > evNow.budget) {
      update('events', ev.id, { budget: total }, true);
      logRevision(req, ev, null, 'event_budget', evNow.budget, total, reason || 'Raised to cover allocation');
      audit(req, ev.id, 'event', ev.id, 'budget_raised', { budget: evNow.budget }, { budget: total });
    }
    update('activities', act.id, { allocated_budget: newAlloc }, true);
    const k = kind || (fresh.allocated_budget === 0 ? 'initial' : newAlloc > fresh.allocated_budget ? 'increase' : 'decrease');
    logRevision(req, ev, fresh, k, fresh.allocated_budget, newAlloc, reason);
    audit(req, ev.id, 'budget_allocation', act.id, k, { allocated: fresh.allocated_budget }, { allocated: newAlloc, reason });
    afterBudgetChange(req, ev, fresh, `${fresh.name}: allocation ${fresh.allocated_budget / 100} → ${newAlloc / 100}`);
    return { warnings };
  });
}

export function transferBudget(req, ev, fromAct, toAct, amount, { reason, force = false }) {
  if (!Number.isInteger(amount) || amount <= 0) throw bad('Transfer amount must be positive');
  if (fromAct.id === toAct.id) throw bad('Choose two different activities');
  return tx(() => {
    const from = get('SELECT * FROM activities WHERE id=?', fromAct.id);
    const to = get('SELECT * FROM activities WHERE id=?', toAct.id);
    if (from.allocated_budget < amount) throw bad('Source activity does not have enough allocated budget', 'INSUFFICIENT_ALLOCATION');
    const spent = incurred(ev.id, from.id);
    const warnings = from.allocated_budget - amount < spent ? [`${from.name} would fall below expenses already recorded.`] : [];
    if (warnings.length && !force) throw conflict(warnings.join(' '), 'NEEDS_CONFIRM', { warnings });
    update('activities', from.id, { allocated_budget: from.allocated_budget - amount }, true);
    update('activities', to.id, { allocated_budget: to.allocated_budget + amount }, true);
    logRevision(req, ev, from, 'transfer_out', from.allocated_budget, from.allocated_budget - amount, reason, to.id);
    logRevision(req, ev, to, 'transfer_in', to.allocated_budget, to.allocated_budget + amount, reason, from.id);
    audit(req, ev.id, 'budget_allocation', from.id, 'transfer', { from: from.allocated_budget, to: to.allocated_budget }, { amount, to_activity: to.id, reason });
    afterBudgetChange(req, ev, from, `${amount / 100} moved from ${from.name} to ${to.name}`);
    return { warnings };
  });
}

function afterBudgetChange(req, ev, act, msg) {
  const targets = [...adminIds(ev.id), act.responsible_id].filter((id) => id && id !== req.user.id);
  notify(targets, { eventId: ev.id, type: 'budget_modified', title: 'Budget allocation modified', body: msg, link: eventLink(ev.id, '/budget') });
  scanAlerts(ev.id);
}

// Evaluate thresholds and raise in-app/email notifications (deduplicated per alert).
export function scanAlerts(eventId) {
  const ev = get('SELECT * FROM events WHERE id=?', eventId);
  if (!ev) return [];
  const settings = eventSettings(ev);
  const summary = eventSummary(ev, settings);
  const alerts = computeAlerts(ev, summary, settings);
  const admins = adminIds(eventId);
  const acts = new Map(all('SELECT id,responsible_id FROM activities WHERE event_id=?', eventId).map((a) => [a.id, a.responsible_id]));
  for (const a of alerts) {
    if (['no_owner', 'no_bill', 'approval_pending'].includes(a.type)) continue; // informational only on dashboards
    const to = a.scope === 'activity' ? [...admins, acts.get(a.activity_id)] : admins;
    const type = a.type === 'activity_over_budget' || a.type === 'event_over_budget' ? 'budget_exceeded' : a.type === 'payment_overdue' ? 'payment_overdue' : 'budget_threshold';
    notify(to, { eventId, type, title: a.message, link: eventLink(eventId, a.activity_id ? `/activities/${a.activity_id}` : ''), dedupeKey: `alert:${eventId}:${a.key}` });
  }
  return alerts;
}
