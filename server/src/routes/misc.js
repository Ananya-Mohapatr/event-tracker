import { Router } from 'express';
import { z } from 'zod';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { all, get, run, insert, update, tx, db } from '../db.js';
import { config } from '../config.js';
import { h, bad, forbidden, notFound, paginate, parseJson, today } from '../util.js';
import { ctxEvent, ctxActivity, requireAdmin, audit, memberOf } from '../core.js';
import { createExpense, addPayment, expenseBody } from './expenses.js';
import { scanAlerts } from '../budget.js';

const r = Router();

// ---------- notifications ----------
r.get('/notifications', h((req, res) => {
  const { limit, offset } = paginate(req, 50);
  const unreadOnly = req.query.unread === 'true';
  const rows = all(`SELECT n.*, e.name AS event_name FROM notifications n LEFT JOIN events e ON e.id=n.event_id WHERE n.user_id=? ${unreadOnly ? 'AND n.is_read=0' : ''} ${req.query.event_id ? 'AND n.event_id=' + Number(req.query.event_id) : ''} ORDER BY n.id DESC LIMIT ? OFFSET ?`, req.user.id, limit, offset);
  res.json({ items: rows.map((n) => ({ ...n, is_read: !!n.is_read })), unread: get('SELECT COUNT(*) AS n FROM notifications WHERE user_id=? AND is_read=0', req.user.id).n });
}));
r.put('/notifications/read-all', h((req, res) => { run('UPDATE notifications SET is_read=1 WHERE user_id=?', req.user.id); res.json({ ok: true }); }));
r.put('/notifications/:notificationId/read', h((req, res) => {
  const x = run('UPDATE notifications SET is_read=1 WHERE id=? AND user_id=?', Number(req.params.notificationId), req.user.id);
  if (!x.changes) throw notFound();
  res.json({ ok: true });
}));

// ---------- reminders ----------
const remBody = z.object({
  event_id: z.coerce.number().int(), recipient_id: z.coerce.number().int().optional(),
  target_type: z.enum(['event', 'activity', 'task', 'payment']).nullish(), target_id: z.coerce.number().int().nullish(),
  remind_at: z.string().min(10), frequency: z.enum(['once', 'daily', 'weekly', 'monthly']).default('once'),
  description: z.string().trim().min(1).max(500),
  offsets_days: z.array(z.number().int().min(0).max(365)).max(5).optional(), // e.g. [7,3,1] days before remind_at
});
r.post('/reminders', h((req, res) => {
  const b = remBody.parse(req.body);
  const c = ctxEvent(req, b.event_id);
  const recipient = b.recipient_id ?? req.user.id;
  if (recipient !== req.user.id && !c.member.isAdmin) throw forbidden('Only admins can set reminders for others');
  if (!memberOf(c.ev.id, recipient)) throw bad('Recipient is not an active member of this event');
  const base = new Date(b.remind_at);
  if (isNaN(base)) throw bad('Invalid reminder date');
  const when = [base];
  (b.offsets_days || []).forEach((dd) => when.push(new Date(base.getTime() - dd * 86400000)));
  const ids = when.filter((w) => w.getTime() > Date.now() - 60000 || b.frequency !== 'once').map((w) => insert('reminders', {
    event_id: c.ev.id, created_by: req.user.id, recipient_id: recipient, target_type: b.target_type ?? null, target_id: b.target_id ?? null,
    remind_at: w.toISOString(), frequency: b.frequency, description: b.description,
  }));
  res.status(201).json({ ids });
}));
r.get('/reminders', h((req, res) => {
  const rows = all('SELECT r.*, e.name AS event_name FROM reminders r JOIN events e ON e.id=r.event_id WHERE r.recipient_id=? AND r.active=1 ORDER BY r.remind_at', req.user.id);
  res.json({ items: rows });
}));
r.delete('/reminders/:reminderId', h((req, res) => {
  run('UPDATE reminders SET active=0 WHERE id=? AND (recipient_id=? OR created_by=?)', Number(req.params.reminderId), req.user.id, req.user.id);
  res.json({ ok: true });
}));

// ---------- offline sync ----------
// The client queues operations while offline; each op carries a unique op_id so replays never duplicate records.
r.post('/sync', h((req, res) => {
  const { ops } = z.object({ ops: z.array(z.object({
    op_id: z.string().min(8).max(100), type: z.enum(['expense.create', 'payment.create', 'task.status', 'activity.status']),
    activity_id: z.coerce.number().int().optional(), expense_id: z.coerce.number().int().optional(), task_id: z.coerce.number().int().optional(),
    payload: z.record(z.any()).default({}), base_version: z.number().int().optional(), client_time: z.string().optional(),
  })).max(200) }).parse(req.body);
  const results = [];
  for (const op of ops) {
    const prior = get('SELECT * FROM sync_records WHERE user_id=? AND op_id=?', req.user.id, op.op_id);
    if (prior) { results.push({ op_id: op.op_id, ...parseJson(prior.result, {}), status: prior.status, replay: true }); continue; }
    let out;
    try {
      out = tx(() => {
        if (op.type === 'expense.create') {
          const c = ctxActivity(req, op.activity_id);
          const body = expenseBody.parse({ ...op.payload, idempotency_key: op.op_id });
          const x = createExpense(req, c, body);
          return { status: 'applied', id: x.expense.id };
        }
        if (op.type === 'payment.create') {
          const exp = get('SELECT * FROM expenses WHERE id=?', op.expense_id);
          if (!exp) throw notFound('Expense not found');
          const c = { ...ctxActivity(req, exp.activity_id), exp };
          const pb = z.object({ amount: z.coerce.number().positive(), kind: z.enum(['payment', 'advance', 'refund']).default('payment'), paid_on: z.string().default(today()), mode: z.string().nullish(), reference: z.string().nullish(), notes: z.string().nullish() }).parse(op.payload);
          const x = addPayment(req, c, { ...pb, idempotency_key: op.op_id });
          return { status: 'applied', id: x.payment.id };
        }
        if (op.type === 'task.status') {
          const t = get('SELECT * FROM tasks WHERE id=?', op.task_id);
          if (!t) throw notFound('Task not found');
          const c = ctxActivity(req, t.activity_id);
          if (!(c.member.isAdmin || t.assignee_id === req.user.id || c.access.assigned)) throw forbidden();
          const status = z.enum(['not_started', 'in_progress', 'blocked', 'completed', 'cancelled']).parse(op.payload.status);
          if (op.base_version && op.base_version !== t.version) return { status: 'conflict', message: 'Task changed on the server since you went offline', server: { status: t.status, version: t.version } };
          update('tasks', t.id, { status, completed_at: status === 'completed' ? new Date().toISOString() : null, completed_by: status === 'completed' ? req.user.id : null }, true);
          audit(req, c.ev.id, 'task', t.id, 'sync_status', { status: t.status }, { status });
          return { status: 'applied', id: t.id };
        }
        const a = ctxActivity(req, op.activity_id);
        if (!a.access.canEdit) throw forbidden();
        if (op.base_version && op.base_version !== a.act.version) return { status: 'conflict', message: 'Activity changed on the server', server: { status: a.act.status, version: a.act.version } };
        update('activities', a.act.id, { status: z.enum(['not_started', 'in_progress', 'on_hold', 'completed', 'cancelled']).parse(op.payload.status) }, true);
        return { status: 'applied', id: a.act.id };
      });
    } catch (e) {
      const body = e.status ? { status: e.code === 'DUPLICATE_WARNING' ? 'duplicate' : 'rejected', error: e.message, code: e.code, details: e.details } : e.name === 'ZodError' ? { status: 'rejected', error: 'Validation failed', details: e.issues } : null;
      if (!body) throw e;
      out = body;
    }
    run('INSERT OR REPLACE INTO sync_records (user_id,op_id,type,status,result) VALUES (?,?,?,?,?)', req.user.id, op.op_id, op.type, out.status, JSON.stringify(out));
    results.push({ op_id: op.op_id, ...out });
  }
  const eventIds = [...new Set(ops.map((o) => o.activity_id).filter(Boolean).map((a) => get('SELECT event_id FROM activities WHERE id=?', a)?.event_id).filter(Boolean))];
  eventIds.forEach((e) => scanAlerts(e));
  res.json({ results, server_time: new Date().toISOString() });
}));

// ---------- backup / restore / account ----------
const BACKUP_TABLES = [
  { t: 'activities', fk: { event_id: 'events' } },
  { t: 'vendors', fk: { event_id: 'events' } },
  { t: 'vendor_activities', fk: { vendor_id: 'vendors', activity_id: 'activities' }, noId: true },
  { t: 'activity_members', fk: { activity_id: 'activities' }, noId: true },
  { t: 'expenses', fk: { event_id: 'events', activity_id: 'activities', vendor_id: 'vendors' } },
  { t: 'payments', fk: { event_id: 'events', expense_id: 'expenses' } },
  { t: 'tasks', fk: { event_id: 'events', activity_id: 'activities' } },
  { t: 'task_checklist', fk: { task_id: 'tasks' } },
  { t: 'required_items', fk: { event_id: 'events', activity_id: 'activities' } },
  { t: 'budget_revisions', fk: { event_id: 'events', activity_id: 'activities' } },
  { t: 'comments', fk: { event_id: 'events', activity_id: 'activities', task_id: 'tasks' } },
];
const SCOPE = {
  activities: 'event_id=?', vendors: 'event_id=?', vendor_activities: 'vendor_id IN (SELECT id FROM vendors WHERE event_id=?)',
  activity_members: 'activity_id IN (SELECT id FROM activities WHERE event_id=?)', expenses: 'event_id=?', payments: 'event_id=?', tasks: 'event_id=?',
  task_checklist: 'task_id IN (SELECT id FROM tasks WHERE event_id=?)', required_items: 'event_id=?', budget_revisions: 'event_id=?', comments: 'event_id=?',
};
export function buildBackup(eventId) {
  const ev = get('SELECT * FROM events WHERE id=?', eventId);
  const data = { version: 1, exported_at: new Date().toISOString(), event: ev, tables: {} };
  for (const { t } of BACKUP_TABLES) data.tables[t] = all(`SELECT * FROM ${t} WHERE ${SCOPE[t]}`, eventId);
  data.tables.members = all('SELECT id,user_id,email,name,role,permissions,status,active FROM event_members WHERE event_id=?', eventId);
  data.documents_index = all('SELECT id,name,mime,size,kind,expense_id,activity_id FROM documents WHERE event_id=?', eventId);
  return data;
}
r.get('/events/:eventId/backup', h((req, res) => {
  const c = ctxEvent(req, req.params.eventId); requireAdmin(c);
  audit(req, c.ev.id, 'backup', c.ev.id, 'export', null, null);
  res.setHeader('Content-Disposition', `attachment; filename="event_${c.ev.id}_backup_${today()}.json"`);
  res.json(buildBackup(c.ev.id));
}));

r.post('/events/restore', h((req, res) => {
  const data = req.body;
  if (!data || data.version !== 1 || !data.event || !data.tables) throw bad('Not a valid Event Tracker backup file');
  const maps = { events: new Map() };
  const newId = tx(() => {
    const { id: oldEv, created_at, updated_at, version, ...evRow } = data.event;
    const evId = insert('events', { ...evRow, owner_id: req.user.id, name: `${evRow.name} (restored)` });
    maps.events.set(oldEv, evId);
    insert('event_members', { event_id: evId, user_id: req.user.id, email: req.user.email, name: req.user.name, role: 'admin', status: 'active' });
    for (const { t, fk, noId } of BACKUP_TABLES) {
      maps[t] = new Map();
      for (const row of data.tables[t] || []) {
        const { id, ...rest } = row;
        const o = { ...rest };
        for (const [col, parent] of Object.entries(fk)) {
          if (o[col] == null) continue;
          const m = maps[parent]?.get(o[col]);
          if (m === undefined) { if (['vendor_id', 'activity_id', 'task_id'].includes(col) && t !== 'vendor_activities' && t !== 'activity_members') { o[col] = null; continue; } throw bad(`Backup is inconsistent (${t}.${col})`); }
          o[col] = m;
        }
        for (const ucol of ['responsible_id', 'assignee_id', 'completed_by', 'created_by', 'added_by', 'updated_by', 'approved_by', 'user_id', 'uploaded_by']) {
          if (o[ucol] != null && !(t === 'activity_members' && ucol === 'user_id') && !get('SELECT 1 AS x FROM users WHERE id=?', o[ucol])) o[ucol] = null;
        }
        if (t === 'activity_members' && !get('SELECT 1 AS x FROM users WHERE id=?', o.user_id)) continue;
        if (t === 'expenses') o.idempotency_key = null;
        if (t === 'payments') o.idempotency_key = null;
        const nid = insert(t, o);
        if (!noId) maps[t].set(id, nid);
      }
    }
    audit(req, evId, 'event', evId, 'restore', null, { from_event: oldEv });
    return evId;
  });
  res.status(201).json({ event_id: newId });
}));

r.get('/me/export', h((req, res) => {
  const events = all("SELECT event_id FROM event_members WHERE user_id=? AND role='admin' AND active=1", req.user.id).map((x) => buildBackup(x.event_id));
  res.setHeader('Content-Disposition', 'attachment; filename="my_data.json"');
  res.json({ user: get('SELECT id,name,email,created_at FROM users WHERE id=?', req.user.id), events, notifications: all('SELECT * FROM notifications WHERE user_id=?', req.user.id) });
}));
r.delete('/me', h(async (req, res) => {
  const { password } = z.object({ password: z.string() }).parse(req.body);
  const u = get('SELECT * FROM users WHERE id=?', req.user.id);
  if (!(await bcrypt.compare(password, u.password_hash))) return res.status(401).json({ error: 'Password incorrect' });
  tx(() => {
    // Owned events and everything inside them go with the account; other references are anonymised.
    run('DELETE FROM events WHERE owner_id=?', u.id);
    run("UPDATE audit_logs SET user_name='(deleted user)', user_id=NULL WHERE user_id=?", u.id);
    run('DELETE FROM users WHERE id=?', u.id);
  });
  res.json({ ok: true });
}));
r.get('/me', h((req, res) => res.json({ user: req.user })));
r.get('/me/events/pending-invites', h((req, res) => {
  res.json({ items: all('SELECT m.id, m.event_id, e.name FROM event_members m JOIN events e ON e.id=m.event_id WHERE m.email=? AND m.user_id IS NULL', req.user.email) });
}));

// ---------- Google Drive (optional; needs GOOGLE_CLIENT_ID/SECRET) ----------
const driveReady = () => !!(config.google.clientId && config.google.clientSecret);
r.get('/drive/status', h((req, res) => {
  const t = get('SELECT folder_id, expires_at FROM drive_tokens WHERE user_id=?', req.user.id);
  res.json({ configured: driveReady(), connected: !!t, folder_id: t?.folder_id || null });
}));
const pendingStates = new Map();
r.get('/drive/auth-url', h((req, res) => {
  if (!driveReady()) throw bad('Google Drive integration is not configured on this server (set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET).', 'DRIVE_NOT_CONFIGURED');
  const state = crypto.randomBytes(16).toString('hex');
  pendingStates.set(state, { uid: req.user.id, exp: Date.now() + 600000 });
  const p = new URLSearchParams({
    client_id: config.google.clientId, redirect_uri: config.google.redirectUri, response_type: 'code', access_type: 'offline', prompt: 'consent', state,
    scope: 'https://www.googleapis.com/auth/drive.file', // minimum scope: only files this app creates
  });
  res.json({ url: `https://accounts.google.com/o/oauth2/v2/auth?${p}` });
}));
export const driveCallback = h(async (req, res) => {
  const st = pendingStates.get(String(req.query.state));
  pendingStates.delete(String(req.query.state));
  if (!st || st.exp < Date.now() || !req.query.code) return res.status(400).send('Invalid or expired authorization request.');
  const tok = await (await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code: String(req.query.code), client_id: config.google.clientId, client_secret: config.google.clientSecret, redirect_uri: config.google.redirectUri, grant_type: 'authorization_code' }),
  })).json();
  if (!tok.access_token) return res.status(400).send('Google authorization failed.');
  run('INSERT OR REPLACE INTO drive_tokens (user_id,access_token,refresh_token,expires_at,folder_id) VALUES (?,?,?,?,(SELECT folder_id FROM drive_tokens WHERE user_id=?))', st.uid, tok.access_token, tok.refresh_token ?? null, Date.now() + (tok.expires_in - 60) * 1000, st.uid);
  res.redirect('/#/settings?drive=connected');
});
async function driveToken(uid) {
  const t = get('SELECT * FROM drive_tokens WHERE user_id=?', uid);
  if (!t) throw bad('Google Drive is not connected', 'DRIVE_NOT_CONNECTED');
  if (t.expires_at > Date.now()) return t;
  if (!t.refresh_token) throw bad('Drive authorization expired; reconnect Google Drive', 'DRIVE_EXPIRED');
  const j = await (await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: config.google.clientId, client_secret: config.google.clientSecret, refresh_token: t.refresh_token, grant_type: 'refresh_token' }) })).json();
  if (!j.access_token) throw bad('Could not refresh Drive authorization; reconnect Google Drive', 'DRIVE_EXPIRED');
  run('UPDATE drive_tokens SET access_token=?, expires_at=? WHERE user_id=?', j.access_token, Date.now() + (j.expires_in - 60) * 1000, uid);
  return { ...t, access_token: j.access_token };
}
r.post('/events/:eventId/drive/backup', h(async (req, res) => {
  const c = ctxEvent(req, req.params.eventId); requireAdmin(c);
  if (!driveReady()) throw bad('Google Drive integration is not configured on this server', 'DRIVE_NOT_CONFIGURED');
  const t = await driveToken(req.user.id);
  const hdr = { Authorization: `Bearer ${t.access_token}` };
  let folder = t.folder_id;
  if (!folder) {
    const f = await (await fetch('https://www.googleapis.com/drive/v3/files', { method: 'POST', headers: { ...hdr, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Event Tracker Backups', mimeType: 'application/vnd.google-apps.folder' }) })).json();
    if (!f.id) throw bad('Could not create Drive folder', 'DRIVE_ERROR');
    folder = f.id;
    run('UPDATE drive_tokens SET folder_id=? WHERE user_id=?', folder, req.user.id);
  }
  const boundary = 'b' + crypto.randomBytes(8).toString('hex');
  const meta = JSON.stringify({ name: `${c.ev.name}_backup_${today()}.json`, parents: [folder] });
  const body = `--${boundary}\r\nContent-Type: application/json\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(buildBackup(c.ev.id))}\r\n--${boundary}--`;
  const up = await (await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart', { method: 'POST', headers: { ...hdr, 'Content-Type': `multipart/related; boundary=${boundary}` }, body })).json();
  if (!up.id) throw bad('Drive upload failed', 'DRIVE_ERROR');
  audit(req, c.ev.id, 'backup', c.ev.id, 'drive_upload', null, { file: up.id });
  res.json({ ok: true, file_id: up.id });
}));
r.delete('/drive', h((req, res) => { run('DELETE FROM drive_tokens WHERE user_id=?', req.user.id); res.json({ ok: true }); }));

export default r;
