import { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { all, get, run, insert, update, tx, ser } from '../db.js';
import { config } from '../config.js';
import { h, toMinor, pct, today, addDays, daysBetween, paginate, bad, conflict, parseJson, fromMinor } from '../util.js';
import { ctxEvent, requireAdmin, audit, notify, showFinancials, activityAccess, adminIds, eventLink } from '../core.js';
import { templateFor, TEMPLATES, EVENT_TYPES, CATEGORIES } from '../templates.js';
import {
  eventSettings, eventSummary, computeAlerts, readiness, suggestStatus, daysRemaining, expensesWithPayments, DEFAULT_SETTINGS,
} from '../finance.js';
import { summaryOut, actSummaryOut, redactActivity, redactSummary, expenseOut, majorize } from '../shape.js';
import { insights, analytics } from '../analytics.js';
import { scanAlerts } from '../budget.js';

const r = Router();
export const STATUSES = ['draft', 'planning', 'in_progress', 'on_hold', 'completed', 'archived', 'cancelled'];

const d = z.string().regex(/^\d{4}-\d{2}-\d{2}/, 'Use YYYY-MM-DD').nullish();
const s = (n = 1000) => z.string().trim().max(n).nullish();
const money = z.coerce.number().min(0).max(1e12);
const eventBody = z.object({
  name: z.string().trim().min(1).max(200),
  type: z.enum(EVENT_TYPES).default('custom'),
  description: s(5000), start_date: d, end_date: d, location: s(300),
  budget: money.default(0),
  currency: z.string().trim().toUpperCase().length(3).default('INR'),
  status: z.enum(STATUSES).default('planning'),
  cover_image: s(2000), guests: z.coerce.number().int().min(0).nullish(), event_days: z.coerce.number().int().min(1).nullish(),
  theme: s(200), venue_details: s(2000), notes: s(5000), contact: s(500),
});

const eventOut = (ev) => ser('events', ev);

r.get('/templates', h((req, res) => {
  res.json({ types: EVENT_TYPES, categories: CATEGORIES, templates: TEMPLATES });
}));

// ---------- create ----------
r.post('/', h((req, res) => {
  const b = eventBody.extend({ apply_template: z.boolean().default(true), apply_budget_suggestion: z.boolean().default(true) }).parse(req.body);
  if (b.start_date && b.end_date && b.end_date < b.start_date) throw bad('End date cannot be before start date');
  const { apply_template, apply_budget_suggestion, ...fields } = b;
  const id = tx(() => {
    const evId = insert('events', {
      ...fields, budget: toMinor(fields.budget), owner_id: req.user.id, settings: JSON.stringify({}),
      event_days: fields.event_days ?? (fields.start_date && fields.end_date ? daysBetween(fields.start_date, fields.end_date) + 1 : null),
    });
    insert('event_members', { event_id: evId, user_id: req.user.id, email: req.user.email, name: req.user.name, role: 'admin', status: 'active' });
    if (apply_template) {
      const budget = toMinor(fields.budget);
      for (const t of templateFor(fields.type)) {
        const alloc = apply_budget_suggestion ? Math.floor((budget * t.pct) / 100) : 0;
        const actId = insert('activities', {
          event_id: evId, name: t.name, category: t.category, expected_budget: alloc, allocated_budget: alloc,
          start_date: fields.start_date, end_date: fields.end_date, responsible_id: req.user.id, created_by: req.user.id,
        });
        if (alloc > 0) insert('budget_revisions', { event_id: evId, activity_id: actId, activity_name: t.name, kind: 'initial', previous: 0, new_value: alloc, delta: alloc, reason: 'Template suggestion', user_id: req.user.id });
        t.tasks.forEach((n) => insert('tasks', { event_id: evId, activity_id: actId, name: n, created_by: req.user.id }));
        t.items.forEach(([n, q]) => insert('required_items', { event_id: evId, activity_id: actId, name: n, qty_required: q }));
      }
    }
    audit(req, evId, 'event', evId, 'create', null, { name: fields.name, budget: fields.budget });
    return evId;
  });
  res.status(201).json(eventOut(get('SELECT * FROM events WHERE id=?', id)));
}));

// ---------- list ----------
r.get('/', h((req, res) => {
  const { page, limit, offset } = paginate(req, 24);
  const q = `%${(req.query.q || '').toString().trim()}%`;
  const st = req.query.status ? String(req.query.status) : null;
  const rows = all(
    `SELECT e.*, m.role AS my_role FROM events e JOIN event_members m ON m.event_id=e.id
     WHERE m.user_id=? AND m.active=1 AND e.name LIKE ? ${st ? 'AND e.status=?' : ''}
     ORDER BY CASE WHEN e.status IN ('archived','cancelled') THEN 1 ELSE 0 END, e.start_date IS NULL, e.start_date DESC, e.id DESC LIMIT ? OFFSET ?`,
    req.user.id, q, ...(st ? [st] : []), limit, offset);
  const total = get(`SELECT COUNT(*) AS n FROM events e JOIN event_members m ON m.event_id=e.id WHERE m.user_id=? AND m.active=1 AND e.name LIKE ? ${st ? 'AND e.status=?' : ''}`, req.user.id, q, ...(st ? [st] : [])).n;
  const items = rows.map((ev) => {
    const isAdmin = ev.my_role === 'admin';
    const base = { ...eventOut(ev), days_remaining: daysRemaining(ev) };
    delete base.settings;
    const sm = eventSummary(ev);
    if (isAdmin) return { ...base, summary: { total_expenses: fromMinor(sm.total_expenses), utilization: sm.utilization, band: sm.band, activities_total: sm.activities_total, task_completion: sm.task_completion } };
    delete base.budget;
    return { ...base, summary: { activities_total: sm.activities_total, task_completion: sm.task_completion } };
  });
  res.json({ items, total, page, limit });
}));

// ---------- detail ----------
r.get('/:eventId', h((req, res) => {
  const c = ctxEvent(req, req.params.eventId);
  const { ev, member, settings } = c;
  const sm = eventSummary(ev, settings);
  const fin = showFinancials(c);
  const out = {
    event: eventOut(ev), member: { role: member.role, permissions: member.perms, user_id: member.user_id },
    settings, days_remaining: daysRemaining(ev), suggested_status: member.isAdmin ? suggestStatus(ev, sm) : null,
    summary: fin ? summaryOut(sm) : redactSummary(sm),
  };
  if (!fin) { delete out.event.budget; out.settings = { colors: settings.colors, colorBands: settings.colorBands }; }
  res.json(out);
}));

// ---------- update ----------
r.put('/:eventId', h((req, res) => {
  const c = ctxEvent(req, req.params.eventId); requireAdmin(c);
  const { ev } = c;
  const b = eventBody.partial().extend({ version: z.number().int().optional(), force: z.boolean().optional(), reason: s(500) }).parse(req.body);
  if (b.version && b.version !== ev.version) throw conflict('This event was modified by someone else. Reload and try again.', 'VERSION_CONFLICT', { current: eventOut(ev) });
  const { version, force, reason, ...fields } = b;
  const next = { start_date: ev.start_date, end_date: ev.end_date, ...fields };
  if (next.start_date && next.end_date && next.end_date < next.start_date) throw bad('End date cannot be before start date');
  tx(() => {
    const patch = { ...fields };
    if (fields.budget !== undefined) {
      patch.budget = toMinor(fields.budget);
      const A = get('SELECT COALESCE(SUM(allocated_budget),0) AS n FROM activities WHERE event_id=?', ev.id).n;
      if (patch.budget < A && !force) throw conflict(`Budget is lower than the amount already allocated (${A / 100}). Reduce allocations or confirm.`, 'NEEDS_CONFIRM', { warnings: ['Budget is lower than total allocated.'] });
      if (patch.budget !== ev.budget) {
        insert('budget_revisions', { event_id: ev.id, kind: 'event_budget', previous: ev.budget, new_value: patch.budget, delta: patch.budget - ev.budget, reason: reason || null, user_id: req.user.id });
      }
    }
    update('events', ev.id, patch, true);
    audit(req, ev.id, 'event', ev.id, 'update', ser('events', ev), patch);
  });
  const after = get('SELECT * FROM events WHERE id=?', ev.id);
  if (fields.budget !== undefined) scanAlerts(ev.id);
  res.json(eventOut(after));
}));

r.put('/:eventId/settings', h((req, res) => {
  const c = ctxEvent(req, req.params.eventId); requireAdmin(c);
  const b = z.object({
    colorBands: z.object({ green: z.number().min(0).max(200), yellow: z.number().min(0).max(200), orange: z.number().min(0).max(300) }).partial().optional(),
    colors: z.object({ green: z.string(), yellow: z.string(), orange: z.string(), red: z.string() }).partial().optional(),
    activityAlerts: z.object({ warn1: z.number().min(0).max(300), warn2: z.number().min(0).max(300) }).partial().optional(),
    eventAlert: z.number().min(0).max(300).optional(),
    unallocatedMin: z.number().min(0).optional(), outstandingMax: z.number().min(0).optional(),
    requireApproval: z.boolean().optional(), approvalLimit: z.number().min(0).optional(),
    readinessWeights: z.object({ tasks: z.number().min(0), activities: z.number().min(0), payments: z.number().min(0), items: z.number().min(0), vendors: z.number().min(0) }).partial().optional(),
    reminderDays: z.array(z.number().int().min(0).max(365)).max(10).optional(),
    drive: z.object({ enabled: z.boolean() }).partial().optional(),
  }).parse(req.body);
  const cur = parseJson(c.ev.settings, {});
  const merged = { ...cur };
  for (const [k, v] of Object.entries(b)) merged[k] = v && typeof v === 'object' && !Array.isArray(v) ? { ...(cur[k] || {}), ...v } : v;
  tx(() => { update('events', c.ev.id, { settings: merged }, true); audit(req, c.ev.id, 'settings', c.ev.id, 'update', cur, merged); });
  res.json(eventSettings({ settings: merged }));
}));

r.put('/:eventId/status', h((req, res) => {
  const c = ctxEvent(req, req.params.eventId); requireAdmin(c);
  const { status } = z.object({ status: z.enum(STATUSES) }).parse(req.body);
  tx(() => { update('events', c.ev.id, { status }, true); audit(req, c.ev.id, 'event', c.ev.id, 'status', { status: c.ev.status }, { status }); });
  const members = all('SELECT user_id FROM event_members WHERE event_id=? AND user_id IS NOT NULL AND active=1', c.ev.id).map((m) => m.user_id).filter((id) => id !== req.user.id);
  notify(members, { eventId: c.ev.id, type: 'event_status', title: `${c.ev.name} is now ${status.replace('_', ' ')}`, link: eventLink(c.ev.id), email: false });
  res.json({ status });
}));

r.delete('/:eventId', h((req, res) => {
  const c = ctxEvent(req, req.params.eventId); requireAdmin(c);
  const docs = all('SELECT file FROM documents WHERE event_id=?', c.ev.id);
  tx(() => { audit(req, null, 'event', c.ev.id, 'delete', { name: c.ev.name }, null); run('DELETE FROM events WHERE id=?', c.ev.id); });
  docs.forEach((x) => fs.rm(path.join(config.uploadDir, x.file), { force: true }, () => {}));
  res.json({ ok: true });
}));

// ---------- clone as template ----------
r.post('/:eventId/clone', h((req, res) => {
  const c = ctxEvent(req, req.params.eventId); requireAdmin(c);
  const b = z.object({ name: z.string().trim().min(1).max(200), start_date: d, end_date: d }).parse(req.body);
  const id = tx(() => {
    const { id: _i, created_at, updated_at, version, ...rest } = c.ev;
    const newId = insert('events', { ...rest, name: b.name, start_date: b.start_date ?? null, end_date: b.end_date ?? null, owner_id: req.user.id, status: 'planning' });
    insert('event_members', { event_id: newId, user_id: req.user.id, email: req.user.email, name: req.user.name, role: 'admin', status: 'active' });
    const amap = new Map();
    for (const a of all('SELECT * FROM activities WHERE event_id=?', c.ev.id)) {
      const { id: aid, event_id, created_at: ca, updated_at: ua, version: v, ...ar } = a;
      const nid = insert('activities', { ...ar, event_id: newId, status: 'not_started', responsible_id: req.user.id, start_date: b.start_date ?? null, end_date: b.end_date ?? null, created_by: req.user.id });
      amap.set(aid, nid);
      if (ar.allocated_budget > 0) insert('budget_revisions', { event_id: newId, activity_id: nid, activity_name: ar.name, kind: 'initial', previous: 0, new_value: ar.allocated_budget, delta: ar.allocated_budget, reason: `Cloned from ${c.ev.name}`, user_id: req.user.id });
    }
    for (const t of all('SELECT * FROM tasks WHERE event_id=?', c.ev.id)) {
      insert('tasks', { event_id: newId, activity_id: amap.get(t.activity_id), name: t.name, description: t.description, priority: t.priority, created_by: req.user.id });
    }
    for (const it of all('SELECT * FROM required_items WHERE event_id=?', c.ev.id)) {
      insert('required_items', { event_id: newId, activity_id: amap.get(it.activity_id), name: it.name, qty_required: it.qty_required, expected_cost: it.expected_cost, notes: it.notes });
    }
    audit(req, newId, 'event', newId, 'clone', { from: c.ev.id }, { name: b.name });
    return newId;
  });
  res.status(201).json(eventOut(get('SELECT * FROM events WHERE id=?', id)));
}));

// ---------- dashboard ----------
r.get('/:eventId/dashboard', h((req, res) => {
  const c = ctxEvent(req, req.params.eventId);
  const { ev, member, settings } = c;
  const fin = showFinancials(c);
  const sm = eventSummary(ev, settings);
  const acts = all('SELECT a.*, u.name AS responsible_name FROM activities a LEFT JOIN users u ON u.id=a.responsible_id WHERE a.event_id=? ORDER BY a.id', ev.id);
  const sumMap = new Map(sm.activity_summaries.map((x) => [x.id, x]));
  const t = today();
  const cards = acts.map((a) => {
    const access = activityAccess(member, a);
    const x = sumMap.get(a.id);
    const base = ser('activities', { ...a, ...x, id: a.id });
    const out = { ...base, ...actSummaryOut(x), id: a.id, assigned_to_me: access.assigned };
    return fin || access.assigned ? out : redactActivity(out);
  });
  const exps = expensesWithPayments(ev.id);
  const ownExps = fin ? exps : exps.filter((e) => e.added_by === req.user.id || sumMap.get(e.activity_id) && activityAccess(member, acts.find((a) => a.id === e.activity_id)).assigned);
  const visible = (id) => fin || cards.find((x) => x.id === id && !x.restricted);
  const payments = ownExps.filter((e) => e.counts && e.pending > 0 && e.due_date && e.due_date <= addDays(t, 14))
    .sort((a, b) => a.due_date.localeCompare(b.due_date)).slice(0, 8).map((e) => ({ id: e.id, title: e.title, due_date: e.due_date, pending: e.pending / 100, activity_name: e.activity_name, overdue: e.due_date < t }));
  const tasks = all(
    `SELECT t.id,t.name,t.due_date,t.status,t.activity_id,a.name AS activity_name,u.name AS assignee_name FROM tasks t JOIN activities a ON a.id=t.activity_id LEFT JOIN users u ON u.id=t.assignee_id
     WHERE t.event_id=? AND t.status NOT IN ('completed','cancelled') AND t.due_date IS NOT NULL AND t.due_date<=? ORDER BY t.due_date LIMIT 10`, ev.id, addDays(t, 14));
  const alerts = computeAlerts(ev, sm, settings).filter((a) => fin || (a.activity_id && visible(a.activity_id)));
  const recent = member.isAdmin
    ? all('SELECT id,user_name,entity,action,created_at FROM audit_logs WHERE event_id=? ORDER BY id DESC LIMIT 10', ev.id)
    : all('SELECT id,type AS entity,title AS action,created_at FROM notifications WHERE user_id=? AND event_id=? ORDER BY id DESC LIMIT 10', req.user.id, ev.id);
  const counted = ownExps.filter((e) => e.counts);
  const weeks = new Map();
  counted.forEach((e) => { const k = e.expense_date.slice(0, 7); weeks.set(k, (weeks.get(k) || 0) + e.total); });
  const body = {
    event: { ...eventOut(ev), settings: undefined }, member: { role: member.role, permissions: member.perms },
    colors: settings.colors, bands: settings.colorBands,
    days_remaining: daysRemaining(ev), suggested_status: member.isAdmin ? suggestStatus(ev, sm) : null,
    summary: fin ? summaryOut(sm) : redactSummary(sm),
    activities: cards, alerts, upcoming_tasks: tasks, payment_reminders: payments, recent,
    readiness: readiness(ev, sm, settings),
  };
  delete body.summary.activity_summaries;
  if (!fin) delete body.event.budget;
  if (fin) {
    const an = analytics(ev, settings, {});
    body.charts = {
      allocation: an.allocation, expense_by_activity: an.expense_by_activity, budget_vs_actual: an.budget_vs_actual,
      paid_vs_pending: [{ name: 'Paid', value: fromMinor(sm.total_paid) }, { name: 'Outstanding', value: fromMinor(sm.outstanding) }],
      activity_status: [{ name: 'Completed', value: sm.activities_completed }, { name: 'Pending', value: sm.activities_pending }],
      trend: an.trend, top5: an.top_activities,
      overall: [{ name: 'Budget', value: fromMinor(sm.total_budget) }, { name: 'Allocated', value: fromMinor(sm.total_allocated) }, { name: 'Expenses', value: fromMinor(sm.total_expenses) }, { name: 'Paid', value: fromMinor(sm.total_paid) }],
    };
    body.insights = insights(ev, sm, exps, acts);
    body.over_budget = cards.filter((x) => x.over_budget).map((x) => ({ id: x.id, name: x.name, over_by: -x.remaining_budget }));
  }
  res.json(body);
}));

// ---------- settlement ----------
export function buildSettlement(ev, settings) {
  const sm = eventSummary(ev, settings);
  const original = get("SELECT new_value FROM budget_revisions WHERE event_id=? AND kind='event_budget' ORDER BY id LIMIT 1", ev.id);
  const firstPrev = get("SELECT previous FROM budget_revisions WHERE event_id=? AND kind='event_budget' ORDER BY id LIMIT 1", ev.id);
  const originalBudget = firstPrev ? firstPrev.previous : ev.budget;
  void original;
  const exps = expensesWithPayments(ev.id);
  return {
    event: { id: ev.id, name: ev.name, status: ev.status, currency: ev.currency },
    original_budget: fromMinor(originalBudget), final_budget: fromMinor(ev.budget),
    total_expenditure: fromMinor(sm.total_expenses), total_payments: fromMinor(sm.total_paid),
    outstanding_payments: fromMinor(sm.outstanding), refunds: fromMinor(sm.refunds),
    final_remaining_balance: fromMinor(sm.remaining_budget),
    unpaid_bills: exps.filter((e) => e.counts && e.pending > 0).map((e) => ({ id: e.id, title: e.title, vendor: e.vendor_name || e.payee, pending: e.pending / 100 })),
    activities: sm.activity_summaries.map((a) => ({ ...actSummaryOut(a), name: get('SELECT name FROM activities WHERE id=?', a.id).name })),
  };
}
r.get('/:eventId/settlement', h((req, res) => {
  const c = ctxEvent(req, req.params.eventId); requireAdmin(c);
  res.json(buildSettlement(c.ev, c.settings));
}));
r.post('/:eventId/close', h((req, res) => {
  const c = ctxEvent(req, req.params.eventId); requireAdmin(c);
  const { archive } = z.object({ archive: z.boolean().default(false) }).parse(req.body || {});
  const status = archive ? 'archived' : 'completed';
  tx(() => { update('events', c.ev.id, { status }, true); audit(req, c.ev.id, 'event', c.ev.id, 'close', { status: c.ev.status }, { status }); });
  const ev = get('SELECT * FROM events WHERE id=?', c.ev.id);
  res.json({ status, settlement: buildSettlement(ev, c.settings) });
}));

// ---------- audit & budget history ----------
r.get('/:eventId/audit', h((req, res) => {
  const c = ctxEvent(req, req.params.eventId); requireAdmin(c);
  const { limit, offset } = paginate(req, 50);
  const rows = all('SELECT * FROM audit_logs WHERE event_id=? ORDER BY id DESC LIMIT ? OFFSET ?', c.ev.id, limit, offset);
  res.json({ items: rows.map((x) => ({ ...x, before: parseJson(x.before, null), after: parseJson(x.after, null) })), total: get('SELECT COUNT(*) AS n FROM audit_logs WHERE event_id=?', c.ev.id).n });
}));

r.get('/:eventId/calendar', h((req, res) => {
  const c = ctxEvent(req, req.params.eventId);
  const { ev, member } = c;
  const fin = showFinancials(c);
  const items = [];
  if (ev.start_date) items.push({ date: ev.start_date, end: ev.end_date, type: 'event', title: `${ev.name} starts`, link: eventLink(ev.id) });
  if (ev.end_date) items.push({ date: ev.end_date, type: 'event', title: `${ev.name} ends`, link: eventLink(ev.id) });
  for (const a of all('SELECT * FROM activities WHERE event_id=?', ev.id)) {
    if (a.start_date) items.push({ date: a.start_date, end: a.end_date, type: 'activity', title: `Activity: ${a.name}`, link: eventLink(ev.id, `/activities/${a.id}`) });
  }
  for (const t of all("SELECT t.*, a.name AS an FROM tasks t JOIN activities a ON a.id=t.activity_id WHERE t.event_id=? AND t.due_date IS NOT NULL", ev.id)) {
    items.push({ date: t.due_date, type: 'task', title: `Task due: ${t.name}`, status: t.status, link: eventLink(ev.id, `/activities/${t.activity_id}`) });
  }
  if (fin) {
    for (const e of expensesWithPayments(ev.id).filter((x) => x.counts && x.due_date && x.pending > 0)) {
      items.push({ date: e.due_date, type: 'payment', title: `Payment due: ${e.title} (${e.pending / 100})`, link: eventLink(ev.id, '/payments') });
    }
    for (const v of all('SELECT * FROM vendors WHERE event_id=?', ev.id)) {
      if (v.next_contact_date) items.push({ date: v.next_contact_date, type: 'vendor', title: `Contact vendor: ${v.name}`, link: eventLink(ev.id, '/vendors') });
      if (v.contract_end_date) items.push({ date: v.contract_end_date, type: 'vendor', title: `Contract renewal: ${v.name}`, link: eventLink(ev.id, '/vendors') });
    }
  }
  for (const m of all('SELECT * FROM reminders WHERE event_id=? AND recipient_id=? AND active=1', ev.id, req.user.id)) {
    items.push({ date: m.remind_at.slice(0, 10), type: 'reminder', title: `Reminder: ${m.description}`, link: eventLink(ev.id) });
  }
  void member;
  res.json({ items: items.sort((a, b) => a.date.localeCompare(b.date)) });
}));

export default r;
