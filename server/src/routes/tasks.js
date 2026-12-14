import { Router } from 'express';
import { z } from 'zod';
import { all, get, run, insert, update, tx } from '../db.js';
import { h, bad, forbidden, notFound, today, pct, paginate } from '../util.js';
import { ctxEvent, ctxActivity, ctxTask, audit, notify, adminIds, activityAccess, eventLink } from '../core.js';

const r = Router();
const d = z.string().regex(/^\d{4}-\d{2}-\d{2}/).nullish();
const s = (n = 1000) => z.string().trim().max(n).nullish();
export const TASK_STATUS = ['not_started', 'in_progress', 'blocked', 'completed', 'cancelled'];
const taskBody = z.object({
  name: z.string().trim().min(1).max(300), description: s(3000), assignee_id: z.coerce.number().int().positive().nullish(),
  start_date: d, due_date: d, priority: z.enum(['low', 'medium', 'high', 'critical']).default('medium'),
  status: z.enum(TASK_STATUS).default('not_started'), checklist: z.array(z.string().trim().min(1).max(300)).max(50).optional(),
  version: z.number().int().optional(),
});

function withExtras(rows) {
  if (!rows.length) return [];
  const ids = rows.map((t) => t.id).join(',');
  const cl = all(`SELECT * FROM task_checklist WHERE task_id IN (${ids}) ORDER BY id`);
  const docs = all(`SELECT task_id, COUNT(*) AS n FROM documents WHERE task_id IN (${ids}) GROUP BY task_id`);
  const t = today();
  return rows.map((x) => ({
    ...x, checklist: cl.filter((c) => c.task_id === x.id).map((c) => ({ ...c, done: !!c.done })),
    attachments: docs.find((dd) => dd.task_id === x.id)?.n || 0,
    overdue: !!(x.due_date && x.due_date < t && !['completed', 'cancelled'].includes(x.status)),
  }));
}
const baseSql = `SELECT t.*, a.name AS activity_name, u.name AS assignee_name,
  (SELECT COUNT(*) FROM comments c WHERE c.task_id=t.id) AS comment_count
  FROM tasks t JOIN activities a ON a.id=t.activity_id LEFT JOIN users u ON u.id=t.assignee_id`;

function checkAssignee(eventId, uid) {
  if (uid && !get('SELECT 1 AS x FROM event_members WHERE event_id=? AND user_id=? AND active=1', eventId, uid)) throw bad('Assignee must be an active event member');
}

r.post('/activities/:activityId/tasks', h((req, res) => {
  const c = ctxActivity(req, req.params.activityId);
  if (!c.access.assigned) throw forbidden('Only people assigned to this activity can add tasks');
  const b = taskBody.parse(req.body);
  checkAssignee(c.ev.id, b.assignee_id);
  const { checklist, version, ...f } = b;
  const id = tx(() => {
    const tid = insert('tasks', { ...f, event_id: c.ev.id, activity_id: c.act.id, created_by: req.user.id, completed_at: f.status === 'completed' ? new Date().toISOString() : null, completed_by: f.status === 'completed' ? req.user.id : null });
    (checklist || []).forEach((t) => insert('task_checklist', { task_id: tid, text: t }));
    audit(req, c.ev.id, 'task', tid, 'create', null, { name: f.name });
    return tid;
  });
  if (b.assignee_id && b.assignee_id !== req.user.id) notify(b.assignee_id, { eventId: c.ev.id, type: 'task_assigned', title: `New task: ${b.name}`, body: `In ${c.act.name}${b.due_date ? ', due ' + b.due_date : ''}`, link: eventLink(c.ev.id, `/activities/${c.act.id}`) });
  res.status(201).json(withExtras(all(`${baseSql} WHERE t.id=?`, id))[0]);
}));

r.get('/activities/:activityId/tasks', h((req, res) => {
  const c = ctxActivity(req, req.params.activityId);
  res.json({ items: withExtras(all(`${baseSql} WHERE t.activity_id=? ORDER BY t.id`, c.act.id)) });
}));

r.get('/events/:eventId/tasks', h((req, res) => {
  const c = ctxEvent(req, req.params.eventId);
  const q = req.query;
  let rows = all(`${baseSql} WHERE t.event_id=? ORDER BY t.due_date IS NULL, t.due_date, t.id`, c.ev.id);
  if (!c.member.isAdmin) {
    const mine = new Set(all('SELECT * FROM activities WHERE event_id=?', c.ev.id).filter((a) => activityAccess(c.member, a).assigned).map((a) => a.id));
    rows = rows.filter((t) => mine.has(t.activity_id) || t.assignee_id === req.user.id);
  }
  if (q.mine === 'true') rows = rows.filter((t) => t.assignee_id === req.user.id);
  if (q.status) rows = rows.filter((t) => t.status === q.status);
  if (q.assignee_id) rows = rows.filter((t) => t.assignee_id === Number(q.assignee_id));
  if (q.activity_id) rows = rows.filter((t) => t.activity_id === Number(q.activity_id));
  if (q.q) rows = rows.filter((t) => t.name.toLowerCase().includes(String(q.q).toLowerCase()));
  const { page, limit, offset } = paginate(req, 200);
  const t = today();
  const live = rows.filter((x) => x.status !== 'cancelled');
  res.json({
    items: withExtras(rows.slice(offset, offset + limit)), total: rows.length,
    stats: {
      total: live.length, completed: live.filter((x) => x.status === 'completed').length,
      pending: live.filter((x) => x.status !== 'completed').length,
      overdue: live.filter((x) => x.status !== 'completed' && x.due_date && x.due_date < t).length,
      blocked: live.filter((x) => x.status === 'blocked').length,
      completion: pct(live.filter((x) => x.status === 'completed').length, live.length),
    },
  });
}));

r.put('/tasks/:taskId', h((req, res) => {
  const c = ctxTask(req, req.params.taskId);
  if (!c.canUpdate) throw forbidden('You can only update tasks assigned to you');
  const b = taskBody.partial().parse(req.body);
  if (b.version && b.version !== c.task.version) throw bad('Task was changed by someone else. Reload.', 'VERSION_CONFLICT');
  const { checklist, version, ...f } = b;
  let patch = f;
  const manager = c.member.isAdmin || c.act.responsible_id === req.user.id;
  if (!manager) {
    patch = Object.fromEntries(Object.entries(f).filter(([k]) => ['status', 'description'].includes(k)));
    if (Object.keys(patch).length !== Object.keys(f).length) throw forbidden('You can only update status and description');
  }
  if (patch.assignee_id) checkAssignee(c.ev.id, patch.assignee_id);
  if (patch.status === 'completed' && c.task.status !== 'completed') { patch.completed_at = new Date().toISOString(); patch.completed_by = req.user.id; }
  if (patch.status && patch.status !== 'completed') { patch.completed_at = null; patch.completed_by = null; }
  tx(() => {
    update('tasks', c.task.id, patch, true);
    if (checklist && manager) { run('DELETE FROM task_checklist WHERE task_id=?', c.task.id); checklist.forEach((t) => insert('task_checklist', { task_id: c.task.id, text: t })); }
    audit(req, c.ev.id, 'task', c.task.id, 'update', { status: c.task.status, assignee_id: c.task.assignee_id }, patch);
  });
  if (patch.assignee_id && patch.assignee_id !== c.task.assignee_id && patch.assignee_id !== req.user.id) {
    notify(patch.assignee_id, { eventId: c.ev.id, type: 'task_assigned', title: `New task: ${c.task.name}`, link: eventLink(c.ev.id, `/activities/${c.act.id}`) });
  }
  if (patch.status === 'completed' && c.task.status !== 'completed') {
    const left = get("SELECT COUNT(*) AS n FROM tasks WHERE activity_id=? AND status NOT IN ('completed','cancelled')", c.act.id).n;
    if (left === 0) notify(adminIds(c.ev.id).filter((i) => i !== req.user.id), { eventId: c.ev.id, type: 'activity_completed', title: `All tasks done in ${c.act.name}`, body: 'You can mark the activity as completed.', link: eventLink(c.ev.id, `/activities/${c.act.id}`), email: false });
  }
  res.json(withExtras(all(`${baseSql} WHERE t.id=?`, c.task.id))[0]);
}));

r.delete('/tasks/:taskId', h((req, res) => {
  const c = ctxTask(req, req.params.taskId);
  if (!c.member.isAdmin && c.task.created_by !== req.user.id) throw forbidden();
  tx(() => { audit(req, c.ev.id, 'task', c.task.id, 'delete', { name: c.task.name }, null); run('DELETE FROM tasks WHERE id=?', c.task.id); });
  res.json({ ok: true });
}));

// checklist items
r.post('/tasks/:taskId/checklist', h((req, res) => {
  const c = ctxTask(req, req.params.taskId);
  if (!c.canUpdate) throw forbidden();
  const { text } = z.object({ text: z.string().trim().min(1).max(300) }).parse(req.body);
  const id = insert('task_checklist', { task_id: c.task.id, text });
  res.status(201).json({ id, text, done: false });
}));
r.put('/checklist/:itemId', h((req, res) => {
  const it = get('SELECT * FROM task_checklist WHERE id=?', Number(req.params.itemId));
  if (!it) throw notFound();
  const c = ctxTask(req, it.task_id);
  if (!c.canUpdate) throw forbidden();
  const b = z.object({ done: z.boolean().optional(), text: z.string().trim().min(1).max(300).optional() }).parse(req.body);
  update('task_checklist', it.id, b);
  res.json({ ok: true });
}));
r.delete('/checklist/:itemId', h((req, res) => {
  const it = get('SELECT * FROM task_checklist WHERE id=?', Number(req.params.itemId));
  if (!it) throw notFound();
  const c = ctxTask(req, it.task_id);
  if (!c.canUpdate) throw forbidden();
  run('DELETE FROM task_checklist WHERE id=?', it.id);
  res.json({ ok: true });
}));

// task comments
r.get('/tasks/:taskId/comments', h((req, res) => {
  const c = ctxTask(req, req.params.taskId);
  res.json({ items: all('SELECT cm.*, u.name AS user_name FROM comments cm LEFT JOIN users u ON u.id=cm.user_id WHERE cm.task_id=? ORDER BY cm.id', c.task.id) });
}));
r.post('/tasks/:taskId/comments', h((req, res) => {
  const c = ctxTask(req, req.params.taskId);
  if (!c.canUpdate) throw forbidden();
  const { body } = z.object({ body: z.string().trim().min(1).max(3000) }).parse(req.body);
  const id = insert('comments', { event_id: c.ev.id, activity_id: c.act.id, task_id: c.task.id, user_id: req.user.id, body });
  res.status(201).json({ id, body, user_name: req.user.name });
}));

export default r;
