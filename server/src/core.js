// Cross-cutting services: audit trail, notifications (+email), RBAC context loaders.
import fs from 'node:fs';
import path from 'node:path';
import { all, get, run, insert } from './db.js';
import { config } from './config.js';
import { HttpError, forbidden, notFound, parseJson, today } from './util.js';
import { eventSettings } from './finance.js';

// ---------- audit ----------
export function audit(req, eventId, entity, entityId, action, before = null, after = null) {
  const u = req?.user;
  insert('audit_logs', {
    event_id: eventId, user_id: u?.id ?? null, user_name: u?.name ?? null, entity, entity_id: entityId, action,
    before: before ? JSON.stringify(before) : null, after: after ? JSON.stringify(after) : null,
  });
}

// ---------- email ----------
let transporter = null;
async function sendMail(to, subject, text) {
  try {
    if (config.smtp) {
      if (!transporter) {
        const nm = await import('nodemailer');
        transporter = nm.default.createTransport(config.smtp);
      }
      await transporter.sendMail({ from: config.smtp.from, to, subject, text });
    } else {
      // No SMTP configured: keep an outbox log so emails are inspectable in development.
      fs.appendFileSync(path.join(config.dataDir, 'outbox.log'), `[${new Date().toISOString()}] TO: ${to}\nSUBJECT: ${subject}\n${text}\n\n`);
    }
  } catch (e) {
    console.error('email failed:', e.message);
  }
}
export const emailInvite = (to, subject, text) => sendMail(to, subject, text);

// ---------- notifications ----------
export function notify(userIds, { eventId = null, type, title, body = '', link = null, dedupeKey = null, email = true }) {
  const ids = [...new Set((Array.isArray(userIds) ? userIds : [userIds]).filter(Boolean))];
  for (const uid of ids) {
    const r = run(
      'INSERT OR IGNORE INTO notifications (user_id,event_id,type,title,body,link,dedupe_key) VALUES (?,?,?,?,?,?,?)',
      uid, eventId, type, title, body, link, dedupeKey);
    if (r.changes && email) {
      const u = get('SELECT email FROM users WHERE id=?', uid);
      if (u) sendMail(u.email, title, `${body}\n\n${config.appUrl}${link || ''}`);
    }
  }
}
export const adminIds = (eventId) =>
  all("SELECT user_id FROM event_members WHERE event_id=? AND role='admin' AND active=1 AND user_id IS NOT NULL", eventId).map((r) => r.user_id);

// ---------- RBAC ----------
export const DEFAULT_MEMBER_PERMS = { createActivity: false, viewFinancials: false, viewReports: false, export: false };

export function memberOf(eventId, userId) {
  const m = get('SELECT * FROM event_members WHERE event_id=? AND user_id=? AND active=1', eventId, userId);
  if (!m) return null;
  const stored = parseJson(m.permissions, {});
  m.perms = m.role === 'admin'
    ? { createActivity: true, viewFinancials: true, viewReports: true, export: true }
    : { ...DEFAULT_MEMBER_PERMS, ...stored };
  m.isAdmin = m.role === 'admin';
  return m;
}

// Every route resolves the event through here, so authorization is enforced server-side.
export function ctxEvent(req, eventId) {
  const ev = get('SELECT * FROM events WHERE id=?', Number(eventId));
  const member = ev && memberOf(ev.id, req.user.id);
  if (!ev || !member) throw notFound('Event not found');
  return { ev, member, settings: eventSettings(ev) };
}
export function requireAdmin(c) { if (!c.member.isAdmin) throw forbidden('Only event administrators can do this'); }
export function requirePerm(c, perm) { if (!c.member.isAdmin && !c.member.perms[perm]) throw forbidden(`Missing permission: ${perm}`); }

export function activityAccess(member, act) {
  if (member.isAdmin) return { assigned: true, canEdit: true };
  const uid = member.user_id;
  const row = get('SELECT can_edit FROM activity_members WHERE activity_id=? AND user_id=?', act.id, uid);
  const assigned = act.responsible_id === uid || !!row;
  return { assigned, canEdit: assigned && (act.responsible_id === uid || !!row?.can_edit) };
}

export function ctxActivity(req, id) {
  const act = get('SELECT * FROM activities WHERE id=?', Number(id));
  if (!act) throw notFound('Activity not found');
  const c = ctxEvent(req, act.event_id);
  return { ...c, act, access: activityAccess(c.member, act) };
}
export function ctxExpense(req, id) {
  const exp = get('SELECT * FROM expenses WHERE id=?', Number(id));
  if (!exp) throw notFound('Expense not found');
  const c = ctxActivity(req, exp.activity_id);
  if (!c.access.assigned && !c.member.perms.viewFinancials && exp.added_by !== req.user.id) throw notFound('Expense not found');
  return { ...c, exp };
}
export function ctxTask(req, id) {
  const task = get('SELECT * FROM tasks WHERE id=?', Number(id));
  if (!task) throw notFound('Task not found');
  const c = ctxActivity(req, task.activity_id);
  return { ...c, task, canUpdate: c.member.isAdmin || task.assignee_id === req.user.id || c.access.assigned };
}
export function ctxVendor(req, id) {
  const vendor = get('SELECT * FROM vendors WHERE id=?', Number(id));
  if (!vendor) throw notFound('Vendor not found');
  return { ...ctxEvent(req, vendor.event_id), vendor };
}

export const showFinancials = (c) => c.member.isAdmin || c.member.perms.viewFinancials;

export function errorHandler(err, req, res, _next) {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, code: err.code, details: err.details });
  if (err?.name === 'ZodError') {
    return res.status(400).json({ error: 'Validation failed', code: 'VALIDATION', details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });
  }
  if (err?.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'File too large (max 10 MB)', code: 'FILE_TOO_LARGE' });
  if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON body' });
  if (String(err?.message || '').includes('UNIQUE constraint failed')) return res.status(409).json({ error: 'Duplicate record', code: 'DUPLICATE' });
  console.error(err);
  res.status(500).json({ error: 'Internal server error' });
}

export const eventLink = (id, sub = '') => `/#/events/${id}${sub}`;
export { today };
