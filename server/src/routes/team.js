import { Router } from 'express';
import crypto from 'node:crypto';
import { z } from 'zod';
import { all, get, run, insert, update, tx, ser } from '../db.js';
import { config } from '../config.js';
import { h, bad, forbidden, notFound, today, addDays, fromMinor } from '../util.js';
import { ctxEvent, requireAdmin, audit, notify, emailInvite, activityAccess, eventLink, DEFAULT_MEMBER_PERMS, adminIds } from '../core.js';
import { expensesWithPayments } from '../finance.js';
import { expenseOut } from '../shape.js';

const r = Router();
const permsSchema = z.object({
  createActivity: z.boolean().optional(), viewFinancials: z.boolean().optional(), viewReports: z.boolean().optional(), export: z.boolean().optional(),
}).partial();

function memberOut(m, withContact = true) {
  const o = ser('event_members', m);
  delete o.invite_token;
  if (!withContact) { delete o.email; delete o.permissions; }
  return o;
}

r.get('/events/:eventId/members', h((req, res) => {
  const c = ctxEvent(req, req.params.eventId);
  const rows = all(
    `SELECT m.*, (SELECT COUNT(*) FROM activities a WHERE a.event_id=m.event_id AND (a.responsible_id=m.user_id OR a.id IN (SELECT activity_id FROM activity_members WHERE user_id=m.user_id))) AS activity_count,
            (SELECT COUNT(*) FROM tasks t WHERE t.event_id=m.event_id AND t.assignee_id=m.user_id AND t.status NOT IN ('completed','cancelled')) AS pending_tasks,
            (SELECT COUNT(*) FROM tasks t WHERE t.event_id=m.event_id AND t.completed_by=m.user_id) AS completed_tasks,
            (SELECT COUNT(*) FROM expenses e WHERE e.event_id=m.event_id AND e.added_by=m.user_id) AS expenses_recorded
     FROM event_members m WHERE m.event_id=? ORDER BY m.role, m.id`, c.ev.id);
  const out = rows.map((m) => ({ ...memberOut(m, c.member.isAdmin), activity_count: m.activity_count, pending_tasks: m.pending_tasks, completed_tasks: m.completed_tasks, expenses_recorded: m.expenses_recorded, is_owner: m.user_id === c.ev.owner_id }));
  res.json({ items: c.member.isAdmin ? out : out.filter((m) => m.active) });
}));

r.post('/events/:eventId/members', h(async (req, res) => {
  const c = ctxEvent(req, req.params.eventId); requireAdmin(c);
  const b = z.object({
    email: z.string().trim().toLowerCase().email(), name: z.string().trim().max(100).nullish(),
    role: z.enum(['admin', 'member']).default('member'), permissions: permsSchema.optional(), activity_ids: z.array(z.coerce.number().int()).optional(),
  }).parse(req.body);
  if (get('SELECT 1 AS x FROM event_members WHERE event_id=? AND email=?', c.ev.id, b.email)) throw bad('This person is already on the team', 'ALREADY_MEMBER');
  const user = get('SELECT * FROM users WHERE email=?', b.email);
  const token = crypto.randomBytes(24).toString('hex');
  const id = tx(() => {
    const mid = insert('event_members', {
      event_id: c.ev.id, user_id: user?.id ?? null, email: b.email, name: b.name ?? user?.name ?? null, role: b.role,
      permissions: { ...DEFAULT_MEMBER_PERMS, ...(b.permissions || {}) }, status: user ? 'active' : 'invited', invite_token: user ? null : token,
    });
    if (user) (b.activity_ids || []).forEach((a) => { if (get('SELECT 1 AS x FROM activities WHERE id=? AND event_id=?', a, c.ev.id)) run('INSERT OR IGNORE INTO activity_members (activity_id,user_id,can_edit) VALUES (?,?,0)', a, user.id); });
    audit(req, c.ev.id, 'member', mid, 'add', null, { email: b.email, role: b.role });
    return mid;
  });
  const link = `${config.appUrl}/#/invite/${token}`;
  if (user) notify(user.id, { eventId: c.ev.id, type: 'invitation', title: `You were added to ${c.ev.name}`, body: `${req.user.name} added you as ${b.role}.`, link: eventLink(c.ev.id) });
  else emailInvite(b.email, `Invitation: ${c.ev.name}`, `${req.user.name} invited you to collaborate on "${c.ev.name}".\nCreate an account or log in with this email address, then open: ${link}`);
  res.status(201).json({ ...memberOut(get('SELECT * FROM event_members WHERE id=?', id)), invite_link: user ? null : link });
}));

r.put('/events/:eventId/members/:memberId', h((req, res) => {
  const c = ctxEvent(req, req.params.eventId); requireAdmin(c);
  const m = get('SELECT * FROM event_members WHERE id=? AND event_id=?', Number(req.params.memberId), c.ev.id);
  if (!m) throw notFound('Member not found');
  const b = z.object({
    name: z.string().trim().max(100).nullish(), role: z.enum(['admin', 'member']).optional(), permissions: permsSchema.optional(),
    active: z.boolean().optional(), activity_ids: z.array(z.coerce.number().int()).optional(),
  }).parse(req.body);
  if (m.user_id === c.ev.owner_id && ((b.role && b.role !== 'admin') || b.active === false)) throw bad('The event owner cannot be demoted or deactivated');
  const patch = {};
  if (b.name !== undefined) patch.name = b.name;
  if (b.role) patch.role = b.role;
  if (b.active !== undefined) patch.active = b.active;
  if (b.permissions) patch.permissions = { ...DEFAULT_MEMBER_PERMS, ...ser('event_members', m).permissions, ...b.permissions };
  tx(() => {
    if (Object.keys(patch).length) update('event_members', m.id, patch);
    if (b.activity_ids && m.user_id) {
      run('DELETE FROM activity_members WHERE user_id=? AND activity_id IN (SELECT id FROM activities WHERE event_id=?)', m.user_id, c.ev.id);
      b.activity_ids.forEach((a) => { if (get('SELECT 1 AS x FROM activities WHERE id=? AND event_id=?', a, c.ev.id)) run('INSERT OR IGNORE INTO activity_members (activity_id,user_id,can_edit) VALUES (?,?,0)', a, m.user_id); });
    }
    audit(req, c.ev.id, 'member', m.id, 'update', { role: m.role, active: !!m.active }, patch);
  });
  if (b.activity_ids && m.user_id) notify(m.user_id, { eventId: c.ev.id, type: 'activity_assigned', title: 'Your activity assignments were updated', link: eventLink(c.ev.id) , email: false });
  res.json(memberOut(get('SELECT * FROM event_members WHERE id=?', m.id)));
}));

r.delete('/events/:eventId/members/:memberId', h((req, res) => {
  const c = ctxEvent(req, req.params.eventId); requireAdmin(c);
  const m = get('SELECT * FROM event_members WHERE id=? AND event_id=?', Number(req.params.memberId), c.ev.id);
  if (!m) throw notFound('Member not found');
  if (m.user_id === c.ev.owner_id) throw bad('The event owner cannot be removed');
  tx(() => {
    if (m.user_id) run('DELETE FROM activity_members WHERE user_id=? AND activity_id IN (SELECT id FROM activities WHERE event_id=?)', m.user_id, c.ev.id);
    run('UPDATE activities SET responsible_id=NULL WHERE event_id=? AND responsible_id=?', c.ev.id, m.user_id);
    run('UPDATE tasks SET assignee_id=NULL WHERE event_id=? AND assignee_id=?', c.ev.id, m.user_id);
    run('DELETE FROM event_members WHERE id=?', m.id);
    audit(req, c.ev.id, 'member', m.id, 'remove', { email: m.email }, null);
  });
  res.json({ ok: true });
}));

// ---------- invitations ----------
r.get('/invites/:token', h((req, res) => {
  const m = get('SELECT m.*, e.name AS event_name FROM event_members m JOIN events e ON e.id=m.event_id WHERE m.invite_token=?', req.params.token);
  if (!m) throw notFound('Invitation not found or already used');
  res.json({ event_name: m.event_name, email: m.email, role: m.role });
}));
r.post('/invites/:token/accept', h((req, res) => {
  const m = get('SELECT * FROM event_members WHERE invite_token=?', req.params.token);
  if (!m) throw notFound('Invitation not found or already used');
  if (m.email.toLowerCase() !== req.user.email.toLowerCase()) throw forbidden('This invitation was sent to a different email address');
  run("UPDATE event_members SET user_id=?, status='active', invite_token=NULL WHERE id=?", req.user.id, m.id);
  notify(adminIds(m.event_id), { eventId: m.event_id, type: 'member_joined', title: `${req.user.name} accepted the invitation`, link: eventLink(m.event_id, '/team') });
  res.json({ event_id: m.event_id });
}));

// ---------- member workspace ----------
r.get('/events/:eventId/my', h((req, res) => {
  const c = ctxEvent(req, req.params.eventId);
  const uid = req.user.id, t = today();
  const acts = all('SELECT a.*, u.name AS responsible_name FROM activities a LEFT JOIN users u ON u.id=a.responsible_id WHERE a.event_id=?', c.ev.id)
    .filter((a) => activityAccess(c.member, a).assigned);
  const tasks = all('SELECT t.*, a.name AS activity_name FROM tasks t JOIN activities a ON a.id=t.activity_id WHERE t.event_id=? AND t.assignee_id=? ORDER BY t.due_date IS NULL, t.due_date', c.ev.id, uid);
  const myExp = expensesWithPayments(c.ev.id, 'AND e.added_by=?', [uid]);
  res.json({
    activities: acts.map((a) => ({ id: a.id, name: a.name, status: a.status, end_date: a.end_date, responsible_name: a.responsible_name })),
    pending_tasks: tasks.filter((x) => !['completed', 'cancelled'].includes(x.status)),
    completed_tasks: tasks.filter((x) => x.status === 'completed'),
    upcoming_deadlines: tasks.filter((x) => !['completed', 'cancelled'].includes(x.status) && x.due_date && x.due_date <= addDays(t, 14)),
    my_expenses: myExp.slice(0, 20).map(expenseOut),
    my_expense_total: fromMinor(myExp.filter((e) => e.counts).reduce((s, e) => s + e.total, 0)),
    pending_updates: [
      ...tasks.filter((x) => x.status === 'not_started').map((x) => `Start task: ${x.name}`),
      ...acts.filter((a) => a.status === 'not_started').map((a) => `Update status of ${a.name}`),
      ...myExp.filter((e) => e.approval_status === 'pending').map((e) => `Awaiting approval: ${e.title}`),
      ...myExp.filter((e) => e.approval_status === 'rejected').map((e) => `Rejected: ${e.title}`),
    ],
    notifications: all('SELECT * FROM notifications WHERE user_id=? AND event_id=? ORDER BY id DESC LIMIT 10', uid, c.ev.id),
  });
}));

export default r;
