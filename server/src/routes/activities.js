import { Router } from 'express';
import { z } from 'zod';
import { all, get, run, insert, update, tx, ser } from '../db.js';
import { h, toMinor, bad, conflict, parseJson, fromMinor, forbidden } from '../util.js';
import {
  ctxEvent, ctxActivity, requireAdmin, audit, notify, showFinancials, activityAccess, eventLink, adminIds, emailInvite,
} from '../core.js';
import { activitySummaries, eventSummary, simulate } from '../finance.js';
import { actSummaryOut, summaryOut, redactActivity } from '../shape.js';
import { setAllocation, transferBudget, scanAlerts } from '../budget.js';

const r = Router();
const d = z.string().regex(/^\d{4}-\d{2}-\d{2}/).nullish();
const s = (n = 1000) => z.string().trim().max(n).nullish();
const money = z.coerce.number().min(0).max(1e12);
const ACT_STATUS = ['not_started', 'in_progress', 'on_hold', 'completed', 'cancelled'];
const actBody = z.object({
  name: z.string().trim().min(1).max(200), category: s(100), description: s(5000), start_date: d, end_date: d,
  expected_budget: money.default(0), allocated_budget: money.default(0),
  priority: z.enum(['low', 'medium', 'high', 'critical']).default('medium'),
  responsible_id: z.coerce.number().int().positive().nullish(), vendor_name: s(200), location: s(300),
  status: z.enum(ACT_STATUS).default('not_started'), required_items_note: s(2000), notes: s(5000),
  alert_settings: z.object({ warn1: z.number().min(0).max(300).optional(), warn2: z.number().min(0).max(300).optional() }).nullish(),
});

function shapeActivity(c, act, sum) {
  const base = { ...ser('activities', act), ...actSummaryOut(sum), id: act.id };
  const access = activityAccess(c.member, act);
  const full = showFinancials(c) || access.assigned;
  return { ...(full ? base : redactActivity(base)), can_edit: access.canEdit, assigned_to_me: access.assigned };
}

function requireMemberOfEvent(eventId, userId) {
  if (!userId) return;
  if (!get('SELECT 1 AS x FROM event_members WHERE event_id=? AND user_id=? AND active=1', eventId, userId)) throw bad('Responsible person must be an active event member');
}

r.post('/events/:eventId/activities', h((req, res) => {
  const c = ctxEvent(req, req.params.eventId);
  if (!c.member.isAdmin && !c.member.perms.createActivity) throw forbidden('You are not allowed to create activities');
  const b = actBody.parse(req.body);
  requireMemberOfEvent(c.ev.id, b.responsible_id);
  const { allocated_budget, expected_budget, alert_settings, ...rest } = b;
  const id = tx(() => {
    const actId = insert('activities', {
      ...rest, event_id: c.ev.id, expected_budget: c.member.isAdmin ? toMinor(expected_budget) : 0,
      alert_settings: c.member.isAdmin ? (alert_settings || {}) : {},
      responsible_id: rest.responsible_id ?? req.user.id, created_by: req.user.id,
    });
    audit(req, c.ev.id, 'activity', actId, 'create', null, { name: rest.name });
    return actId;
  });
  const act = get('SELECT * FROM activities WHERE id=?', id);
  if (c.member.isAdmin && allocated_budget > 0) {
    try { setAllocation(req, c.ev, act, toMinor(allocated_budget), { kind: 'initial', reason: 'Initial allocation', raiseEventBudget: !!req.body.raise_event_budget }); }
    catch (e) { run('DELETE FROM activities WHERE id=?', id); throw e; }
  }
  if (act.responsible_id && act.responsible_id !== req.user.id) {
    notify(act.responsible_id, { eventId: c.ev.id, type: 'activity_assigned', title: `You were assigned to ${act.name}`, link: eventLink(c.ev.id, `/activities/${id}`) });
  }
  const sum = activitySummaries(c.ev.id, c.settings).find((x) => x.id === id);
  res.status(201).json(shapeActivity(c, get('SELECT * FROM activities WHERE id=?', id), sum));
}));

r.get('/events/:eventId/activities', h((req, res) => {
  const c = ctxEvent(req, req.params.eventId);
  const sums = new Map(activitySummaries(c.ev.id, c.settings).map((x) => [x.id, x]));
  const q = `%${(req.query.q || '').toString()}%`;
  let rows = all(
    `SELECT a.*, u.name AS responsible_name FROM activities a LEFT JOIN users u ON u.id=a.responsible_id
     WHERE a.event_id=? AND (a.name LIKE ? OR a.category LIKE ?) ORDER BY a.id`, c.ev.id, q, q);
  if (req.query.status) rows = rows.filter((a) => a.status === req.query.status);
  if (req.query.category) rows = rows.filter((a) => a.category === req.query.category);
  if (req.query.mine === 'true') rows = rows.filter((a) => activityAccess(c.member, a).assigned);
  res.json({ items: rows.map((a) => shapeActivity(c, a, sums.get(a.id))), total: rows.length });
}));

r.get('/activities/:activityId', h((req, res) => {
  const c = ctxActivity(req, req.params.activityId);
  const sum = activitySummaries(c.ev.id, c.settings).find((x) => x.id === c.act.id);
  const members = all('SELECT am.user_id, am.can_edit, u.name, u.email FROM activity_members am JOIN users u ON u.id=am.user_id WHERE am.activity_id=?', c.act.id);
  const resp = c.act.responsible_id ? get('SELECT id,name,email FROM users WHERE id=?', c.act.responsible_id) : null;
  res.json({ ...shapeActivity(c, c.act, sum), members, responsible: resp, event: { id: c.ev.id, name: c.ev.name, currency: c.ev.currency, status: c.ev.status } });
}));

r.put('/activities/:activityId', h((req, res) => {
  const c = ctxActivity(req, req.params.activityId);
  if (!c.access.canEdit) throw forbidden('You can only edit activities assigned to you');
  const full = actBody.partial().extend({ version: z.number().int().optional() }).parse(req.body);
  const { version, allocated_budget, ...fields } = full;
  if (version && version !== c.act.version) throw conflict('This activity was changed by someone else. Reload and re-apply your changes.', 'VERSION_CONFLICT', { current: ser('activities', c.act) });
  if (allocated_budget !== undefined && toMinor(allocated_budget) !== c.act.allocated_budget) throw bad('Use the budget allocation endpoints to change allocated budget', 'USE_BUDGET_ENDPOINT');
  let patch = fields;
  if (!c.member.isAdmin) {
    const allowed = ['description', 'notes', 'status', 'location', 'required_items_note', 'start_date', 'end_date', 'vendor_name'];
    patch = Object.fromEntries(Object.entries(fields).filter(([k]) => allowed.includes(k)));
    if (Object.keys(patch).length !== Object.keys(fields).length) throw forbidden('Only administrators can change those fields');
  }
  if (patch.expected_budget !== undefined) patch.expected_budget = toMinor(patch.expected_budget);
  if (patch.responsible_id) requireMemberOfEvent(c.ev.id, patch.responsible_id);
  const before = ser('activities', c.act);
  tx(() => { update('activities', c.act.id, patch, true); audit(req, c.ev.id, 'activity', c.act.id, 'update', before, patch); });
  if (patch.responsible_id && patch.responsible_id !== c.act.responsible_id && patch.responsible_id !== req.user.id) {
    notify(patch.responsible_id, { eventId: c.ev.id, type: 'activity_assigned', title: `You were assigned to ${c.act.name}`, link: eventLink(c.ev.id, `/activities/${c.act.id}`) });
  }
  if (patch.status === 'completed' && c.act.status !== 'completed') {
    notify(adminIds(c.ev.id).filter((i) => i !== req.user.id), { eventId: c.ev.id, type: 'activity_completed', title: `${c.act.name} was marked completed`, link: eventLink(c.ev.id, `/activities/${c.act.id}`) });
  }
  res.json(ser('activities', get('SELECT * FROM activities WHERE id=?', c.act.id)));
}));

r.delete('/activities/:activityId', h((req, res) => {
  const c = ctxActivity(req, req.params.activityId); requireAdmin(c);
  const n = get('SELECT COUNT(*) AS n FROM expenses WHERE activity_id=?', c.act.id).n;
  if (n > 0 && req.query.force !== 'true') throw conflict(`This activity has ${n} expense record(s) which will be deleted too.`, 'NEEDS_CONFIRM', { warnings: [`${n} expense(s) will be deleted`] });
  tx(() => { audit(req, c.ev.id, 'activity', c.act.id, 'delete', ser('activities', c.act), null); run('DELETE FROM activities WHERE id=?', c.act.id); });
  res.json({ ok: true });
}));

r.put('/activities/:activityId/members', h((req, res) => {
  const c = ctxActivity(req, req.params.activityId); requireAdmin(c);
  const b = z.object({ members: z.array(z.object({ user_id: z.coerce.number().int().positive(), can_edit: z.boolean().default(false) })).max(100) }).parse(req.body);
  b.members.forEach((m) => requireMemberOfEvent(c.ev.id, m.user_id));
  const before = all('SELECT user_id FROM activity_members WHERE activity_id=?', c.act.id).map((x) => x.user_id);
  tx(() => {
    run('DELETE FROM activity_members WHERE activity_id=?', c.act.id);
    b.members.forEach((m) => insert('activity_members', { activity_id: c.act.id, user_id: m.user_id, can_edit: m.can_edit }));
    audit(req, c.ev.id, 'activity', c.act.id, 'members', before, b.members);
  });
  notify(b.members.map((m) => m.user_id).filter((i) => !before.includes(i) && i !== req.user.id), { eventId: c.ev.id, type: 'activity_assigned', title: `You were added to ${c.act.name}`, link: eventLink(c.ev.id, `/activities/${c.act.id}`) });
  res.json({ ok: true });
}));

// ---------- budget ----------
function requireFin(c) { if (!showFinancials(c)) throw forbidden('You do not have access to budget details'); }

r.get('/events/:eventId/budget', h((req, res) => {
  const c = ctxEvent(req, req.params.eventId); requireFin(c);
  const sm = eventSummary(c.ev, c.settings);
  const acts = all('SELECT id,name,category,responsible_id FROM activities WHERE event_id=?', c.ev.id);
  res.json({
    summary: summaryOut(sm),
    allocations: sm.activity_summaries.map((x) => ({ ...actSummaryOut(x), name: acts.find((a) => a.id === x.id)?.name, category: acts.find((a) => a.id === x.id)?.category })),
  });
}));
r.get('/events/:eventId/budget-summary', h((req, res) => {
  const c = ctxEvent(req, req.params.eventId); requireFin(c);
  const o = summaryOut(eventSummary(c.ev, c.settings)); delete o.activity_summaries;
  res.json(o);
}));

r.get('/events/:eventId/budget-revisions', h((req, res) => {
  const c = ctxEvent(req, req.params.eventId); requireAdmin(c);
  const rows = all('SELECT br.*, u.name AS user_name FROM budget_revisions br LEFT JOIN users u ON u.id=br.user_id WHERE br.event_id=? ORDER BY br.id DESC', c.ev.id).map((x) => ser('budget_revisions', x));
  // original vs current comparison per activity
  const acts = all('SELECT id,name,allocated_budget FROM activities WHERE event_id=?', c.ev.id);
  const comparison = acts.map((a) => {
    const first = get("SELECT previous, new_value, kind FROM budget_revisions WHERE activity_id=? AND kind IN ('initial','increase','decrease','transfer_in','transfer_out') ORDER BY id LIMIT 1", a.id);
    const original = first ? (first.kind === 'initial' ? first.new_value : first.previous) : a.allocated_budget;
    return { activity_id: a.id, name: a.name, original: fromMinor(original), current: fromMinor(a.allocated_budget), change: fromMinor(a.allocated_budget - original) };
  });
  const firstEv = get("SELECT previous FROM budget_revisions WHERE event_id=? AND kind='event_budget' ORDER BY id LIMIT 1", c.ev.id);
  res.json({ items: rows, comparison, original_event_budget: fromMinor(firstEv ? firstEv.previous : c.ev.budget), current_event_budget: fromMinor(c.ev.budget) });
}));

const flags = z.object({ reason: s(500), force: z.boolean().default(false), raise_event_budget: z.boolean().default(false) });
r.post('/activities/:activityId/budget-allocations', h((req, res) => {
  const c = ctxActivity(req, req.params.activityId); requireAdmin(c);
  const b = flags.extend({ amount: money }).parse(req.body);
  const out = setAllocation(req, c.ev, c.act, toMinor(b.amount), { reason: b.reason, force: b.force, raiseEventBudget: b.raise_event_budget });
  res.status(201).json({ ...out, allocated_budget: b.amount });
}));

r.post('/activities/:activityId/budget-revisions', h((req, res) => {
  const c = ctxActivity(req, req.params.activityId); requireAdmin(c);
  const b = flags.extend({ type: z.enum(['increase', 'decrease', 'transfer']), amount: money.refine((x) => x > 0, 'Amount must be positive'), from_activity_id: z.coerce.number().int().positive().optional() }).parse(req.body);
  const amt = toMinor(b.amount);
  let out;
  if (b.type === 'transfer') {
    if (!b.from_activity_id) throw bad('from_activity_id is required for a transfer');
    const from = get('SELECT * FROM activities WHERE id=? AND event_id=?', b.from_activity_id, c.ev.id);
    if (!from) throw bad('Source activity not found in this event');
    out = transferBudget(req, c.ev, from, c.act, amt, { reason: b.reason, force: b.force });
  } else {
    const cur = get('SELECT allocated_budget FROM activities WHERE id=?', c.act.id).allocated_budget;
    const next = b.type === 'increase' ? cur + amt : cur - amt;
    if (next < 0) throw bad('Cannot reduce allocation below zero');
    out = setAllocation(req, c.ev, c.act, next, { kind: b.type, reason: b.reason, force: b.force, raiseEventBudget: b.raise_event_budget });
  }
  res.status(201).json(out);
}));

const simBody = z.object({
  changes: z.array(z.object({ activity_id: z.coerce.number().int(), new_allocated: money })).default([]),
  transfers: z.array(z.object({ from_activity_id: z.coerce.number().int(), to_activity_id: z.coerce.number().int(), amount: money })).default([]),
  new_event_budget: money.optional(),
  reason: s(500), force: z.boolean().default(false),
});
const simInput = (b) => ({
  changes: b.changes.map((x) => ({ activity_id: x.activity_id, new_allocated: toMinor(x.new_allocated) })),
  transfers: b.transfers.map((x) => ({ ...x, amount: toMinor(x.amount) })),
  new_event_budget: b.new_event_budget === undefined ? undefined : toMinor(b.new_event_budget),
});
const simOut = (o) => {
  const m = (x) => fromMinor(x);
  return {
    ...o,
    activities: o.activities.map((a) => ({ ...a, current_allocated: m(a.current_allocated), proposed_allocated: m(a.proposed_allocated), change: m(a.change), actual_expense: m(a.actual_expense), outstanding: m(a.outstanding), proposed_remaining: m(a.proposed_remaining) })),
    event: { ...o.event,
      current: Object.fromEntries(Object.entries(o.event.current).map(([k, v]) => [k, k === 'utilization' ? v : m(v)])),
      proposed: Object.fromEntries(Object.entries(o.event.proposed).map(([k, v]) => [k, k === 'utilization' ? v : m(v)])) },
  };
};

// Pure what-if calculation: never writes.
r.post('/events/:eventId/budget-simulate', h((req, res) => {
  const c = ctxEvent(req, req.params.eventId); requireAdmin(c);
  const b = simBody.parse(req.body);
  const sm = eventSummary(c.ev, c.settings);
  res.json(simOut(simulate(c.ev, sm, simInput(b))));
}));

// Apply an accepted simulation atomically.
r.post('/events/:eventId/budget-apply', h((req, res) => {
  const c = ctxEvent(req, req.params.eventId); requireAdmin(c);
  const b = simBody.parse(req.body);
  const inp = simInput(b);
  const warnings = tx(() => {
    const all_w = [];
    if (inp.new_event_budget !== undefined && inp.new_event_budget !== c.ev.budget) {
      insert('budget_revisions', { event_id: c.ev.id, kind: 'event_budget', previous: c.ev.budget, new_value: inp.new_event_budget, delta: inp.new_event_budget - c.ev.budget, reason: b.reason || 'Simulation applied', user_id: req.user.id });
      update('events', c.ev.id, { budget: inp.new_event_budget }, true);
    }
    for (const t of inp.transfers) {
      const from = get('SELECT * FROM activities WHERE id=? AND event_id=?', t.from_activity_id, c.ev.id);
      const to = get('SELECT * FROM activities WHERE id=? AND event_id=?', t.to_activity_id, c.ev.id);
      if (!from || !to) throw bad('Unknown activity in transfer');
      all_w.push(...transferBudget(req, c.ev, from, to, t.amount, { reason: b.reason, force: b.force }).warnings);
    }
    const ordered = [...inp.changes].sort((x, y) => {
      const ax = get('SELECT allocated_budget FROM activities WHERE id=?', x.activity_id)?.allocated_budget ?? 0;
      const ay = get('SELECT allocated_budget FROM activities WHERE id=?', y.activity_id)?.allocated_budget ?? 0;
      return (x.new_allocated - ax) - (y.new_allocated - ay);
    });
    for (const ch of ordered) {
      const act = get('SELECT * FROM activities WHERE id=? AND event_id=?', ch.activity_id, c.ev.id);
      if (!act) throw bad('Unknown activity in change');
      all_w.push(...setAllocation(req, c.ev, act, ch.new_allocated, { reason: b.reason, force: b.force }).warnings);
    }
    return all_w;
  });
  scanAlerts(c.ev.id);
  res.json({ ok: true, warnings });
}));

// ---------- required items ----------
const itemBody = z.object({
  name: z.string().trim().min(1).max(200), qty_required: z.coerce.number().min(0).default(1), qty_available: z.coerce.number().min(0).default(0),
  purchase_status: z.enum(['pending', 'ordered', 'purchased', 'received']).default('pending'),
  responsible_id: z.coerce.number().int().positive().nullish(), expected_cost: money.default(0), actual_cost: money.default(0), notes: s(1000),
});
const itemOut = (i) => ser('required_items', i);
r.get('/activities/:activityId/items', h((req, res) => {
  const c = ctxActivity(req, req.params.activityId);
  res.json({ items: all('SELECT ri.*, u.name AS responsible_name FROM required_items ri LEFT JOIN users u ON u.id=ri.responsible_id WHERE activity_id=? ORDER BY ri.id', c.act.id).map(itemOut) });
}));
r.post('/activities/:activityId/items', h((req, res) => {
  const c = ctxActivity(req, req.params.activityId);
  if (!c.access.canEdit) throw forbidden();
  const b = itemBody.parse(req.body);
  const id = insert('required_items', { ...b, expected_cost: toMinor(b.expected_cost), actual_cost: toMinor(b.actual_cost), event_id: c.ev.id, activity_id: c.act.id });
  audit(req, c.ev.id, 'required_item', id, 'create', null, { name: b.name });
  res.status(201).json(itemOut(get('SELECT * FROM required_items WHERE id=?', id)));
}));
r.put('/items/:itemId', h((req, res) => {
  const it = get('SELECT * FROM required_items WHERE id=?', Number(req.params.itemId));
  if (!it) throw bad('Item not found');
  const c = ctxActivity(req, it.activity_id);
  if (!c.access.canEdit) throw forbidden();
  const b = itemBody.partial().parse(req.body);
  const p = { ...b };
  if (p.expected_cost !== undefined) p.expected_cost = toMinor(p.expected_cost);
  if (p.actual_cost !== undefined) p.actual_cost = toMinor(p.actual_cost);
  update('required_items', it.id, p);
  res.json(itemOut(get('SELECT * FROM required_items WHERE id=?', it.id)));
}));
r.delete('/items/:itemId', h((req, res) => {
  const it = get('SELECT * FROM required_items WHERE id=?', Number(req.params.itemId));
  if (!it) throw bad('Item not found');
  const c = ctxActivity(req, it.activity_id);
  if (!c.access.canEdit) throw forbidden();
  run('DELETE FROM required_items WHERE id=?', it.id);
  res.json({ ok: true });
}));

// ---------- comments & history ----------
r.get('/activities/:activityId/comments', h((req, res) => {
  const c = ctxActivity(req, req.params.activityId);
  res.json({ items: all('SELECT cm.*, u.name AS user_name FROM comments cm LEFT JOIN users u ON u.id=cm.user_id WHERE cm.activity_id=? AND cm.task_id IS NULL ORDER BY cm.id DESC', c.act.id) });
}));
r.post('/activities/:activityId/comments', h((req, res) => {
  const c = ctxActivity(req, req.params.activityId);
  if (!c.access.assigned) throw forbidden();
  const { body } = z.object({ body: z.string().trim().min(1).max(3000) }).parse(req.body);
  const id = insert('comments', { event_id: c.ev.id, activity_id: c.act.id, user_id: req.user.id, body });
  res.status(201).json({ id, body, user_name: req.user.name, user_id: req.user.id });
}));
r.get('/activities/:activityId/history', h((req, res) => {
  const c = ctxActivity(req, req.params.activityId);
  const rows = all("SELECT id,user_name,entity,action,before,after,created_at FROM audit_logs WHERE event_id=? AND entity_id=? AND entity IN ('activity','budget_allocation') ORDER BY id DESC LIMIT 100", c.ev.id, c.act.id);
  res.json({ items: rows.map((x) => ({ ...x, before: parseJson(x.before, null), after: parseJson(x.after, null) })) });
}));

export default r;
