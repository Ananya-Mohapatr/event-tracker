import { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';
import { fromMinor } from './util.js';

export const db = new DatabaseSync(config.dbFile);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

const TS = "TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))";

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  created_at ${TS}
);
CREATE TABLE IF NOT EXISTS refresh_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  revoked INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'custom',
  description TEXT,
  start_date TEXT, end_date TEXT, location TEXT,
  budget INTEGER NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'INR',
  status TEXT NOT NULL DEFAULT 'planning',
  cover_image TEXT,
  guests INTEGER, event_days INTEGER, theme TEXT, venue_details TEXT, notes TEXT, contact TEXT,
  settings TEXT NOT NULL DEFAULT '{}',
  version INTEGER NOT NULL DEFAULT 1,
  created_at ${TS}, updated_at ${TS}
);
CREATE TABLE IF NOT EXISTS event_members (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  email TEXT NOT NULL COLLATE NOCASE,
  name TEXT,
  role TEXT NOT NULL DEFAULT 'member',
  permissions TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'invited',
  active INTEGER NOT NULL DEFAULT 1,
  invite_token TEXT UNIQUE,
  created_at ${TS},
  UNIQUE(event_id, email)
);
CREATE TABLE IF NOT EXISTS activities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  name TEXT NOT NULL, category TEXT, description TEXT,
  start_date TEXT, end_date TEXT,
  expected_budget INTEGER NOT NULL DEFAULT 0,
  allocated_budget INTEGER NOT NULL DEFAULT 0,
  priority TEXT NOT NULL DEFAULT 'medium',
  responsible_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  vendor_name TEXT, location TEXT,
  status TEXT NOT NULL DEFAULT 'not_started',
  required_items_note TEXT, notes TEXT,
  alert_settings TEXT NOT NULL DEFAULT '{}',
  version INTEGER NOT NULL DEFAULT 1,
  created_by INTEGER,
  created_at ${TS}, updated_at ${TS}
);
CREATE INDEX IF NOT EXISTS idx_act_event ON activities(event_id);
CREATE TABLE IF NOT EXISTS activity_members (
  activity_id INTEGER NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  can_edit INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (activity_id, user_id)
);
CREATE TABLE IF NOT EXISTS budget_revisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  activity_id INTEGER REFERENCES activities(id) ON DELETE SET NULL,
  activity_name TEXT,
  kind TEXT NOT NULL,
  previous INTEGER NOT NULL DEFAULT 0, new_value INTEGER NOT NULL DEFAULT 0, delta INTEGER NOT NULL DEFAULT 0,
  transfer_activity_id INTEGER, reason TEXT,
  user_id INTEGER, created_at ${TS}
);
CREATE INDEX IF NOT EXISTS idx_rev_event ON budget_revisions(event_id);
CREATE TABLE IF NOT EXISTS vendors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  name TEXT NOT NULL, category TEXT, contact_person TEXT, phone TEXT, email TEXT, address TEXT,
  services TEXT,
  agreed_amount INTEGER NOT NULL DEFAULT 0,
  payment_schedule TEXT,
  status TEXT NOT NULL DEFAULT 'prospect',
  rating INTEGER, feedback TEXT,
  next_contact_date TEXT, contract_end_date TEXT, payment_due_date TEXT,
  created_by INTEGER,
  created_at ${TS}, updated_at ${TS}
);
CREATE TABLE IF NOT EXISTS vendor_activities (
  vendor_id INTEGER NOT NULL REFERENCES vendors(id) ON DELETE CASCADE,
  activity_id INTEGER NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
  PRIMARY KEY (vendor_id, activity_id)
);
CREATE TABLE IF NOT EXISTS expenses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  activity_id INTEGER NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
  title TEXT NOT NULL, category TEXT,
  vendor_id INTEGER REFERENCES vendors(id) ON DELETE SET NULL,
  payee TEXT, bill_number TEXT,
  expense_date TEXT NOT NULL,
  amount INTEGER NOT NULL DEFAULT 0, tax INTEGER NOT NULL DEFAULT 0, discount INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0,
  orig_currency TEXT, exchange_rate REAL, orig_total INTEGER,
  payment_mode TEXT, due_date TEXT, notes TEXT,
  approval_status TEXT NOT NULL DEFAULT 'approved',
  approved_by INTEGER, approval_note TEXT,
  cancelled INTEGER NOT NULL DEFAULT 0,
  idempotency_key TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  added_by INTEGER, updated_by INTEGER,
  created_at ${TS}, updated_at ${TS}
);
CREATE INDEX IF NOT EXISTS idx_exp_event ON expenses(event_id);
CREATE INDEX IF NOT EXISTS idx_exp_act ON expenses(activity_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_exp_idem ON expenses(event_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  expense_id INTEGER NOT NULL REFERENCES expenses(id) ON DELETE CASCADE,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'payment',
  amount INTEGER NOT NULL,
  paid_on TEXT NOT NULL,
  mode TEXT, reference TEXT, notes TEXT,
  idempotency_key TEXT,
  added_by INTEGER,
  created_at ${TS}
);
CREATE INDEX IF NOT EXISTS idx_pay_exp ON payments(expense_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_pay_idem ON payments(event_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  activity_id INTEGER NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
  name TEXT NOT NULL, description TEXT,
  assignee_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  start_date TEXT, due_date TEXT,
  priority TEXT NOT NULL DEFAULT 'medium',
  status TEXT NOT NULL DEFAULT 'not_started',
  completed_by INTEGER, completed_at TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_by INTEGER, created_at ${TS}, updated_at ${TS}
);
CREATE INDEX IF NOT EXISTS idx_task_act ON tasks(activity_id);
CREATE TABLE IF NOT EXISTS task_checklist (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  text TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS required_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  activity_id INTEGER NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  qty_required REAL NOT NULL DEFAULT 1, qty_available REAL NOT NULL DEFAULT 0,
  purchase_status TEXT NOT NULL DEFAULT 'pending',
  responsible_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  expected_cost INTEGER NOT NULL DEFAULT 0, actual_cost INTEGER NOT NULL DEFAULT 0,
  notes TEXT
);
CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  activity_id INTEGER REFERENCES activities(id) ON DELETE CASCADE,
  expense_id INTEGER REFERENCES expenses(id) ON DELETE CASCADE,
  vendor_id INTEGER REFERENCES vendors(id) ON DELETE CASCADE,
  task_id INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'document',
  name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, file TEXT NOT NULL,
  uploaded_by INTEGER, created_at ${TS}
);
CREATE TABLE IF NOT EXISTS comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  activity_id INTEGER REFERENCES activities(id) ON DELETE CASCADE,
  task_id INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
  user_id INTEGER, body TEXT NOT NULL, created_at ${TS}
);
CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_id INTEGER REFERENCES events(id) ON DELETE CASCADE,
  type TEXT NOT NULL, title TEXT NOT NULL, body TEXT, link TEXT,
  is_read INTEGER NOT NULL DEFAULT 0,
  dedupe_key TEXT,
  created_at ${TS}
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_notif_dedupe ON notifications(user_id, dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE TABLE IF NOT EXISTS reminders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  created_by INTEGER, recipient_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_type TEXT, target_id INTEGER,
  remind_at TEXT NOT NULL, frequency TEXT NOT NULL DEFAULT 'once',
  description TEXT NOT NULL, last_sent TEXT, active INTEGER NOT NULL DEFAULT 1,
  created_at ${TS}
);
CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER, user_id INTEGER, user_name TEXT,
  entity TEXT NOT NULL, entity_id INTEGER, action TEXT NOT NULL,
  before TEXT, after TEXT,
  created_at ${TS}
);
CREATE INDEX IF NOT EXISTS idx_audit_event ON audit_logs(event_id);
CREATE TABLE IF NOT EXISTS sync_records (
  op_id TEXT NOT NULL, user_id INTEGER NOT NULL,
  type TEXT, status TEXT NOT NULL, result TEXT,
  created_at ${TS},
  PRIMARY KEY (user_id, op_id)
);
CREATE TABLE IF NOT EXISTS drive_tokens (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  access_token TEXT, refresh_token TEXT, expires_at INTEGER, folder_id TEXT
);
`);

const stmtCache = new Map();
const prep = (sql) => {
  let s = stmtCache.get(sql);
  if (!s) { s = db.prepare(sql); stmtCache.set(sql, s); }
  return s;
};
const clean = (v) =>
  v === undefined ? null
  : typeof v === 'boolean' ? (v ? 1 : 0)
  : v !== null && typeof v === 'object' ? JSON.stringify(v) : v;

export const all = (sql, ...p) => prep(sql).all(...p.map(clean)).map((r) => ({ ...r }));
export const get = (sql, ...p) => { const r = prep(sql).get(...p.map(clean)); return r ? { ...r } : undefined; };
export const run = (sql, ...p) => prep(sql).run(...p.map(clean));

export function insert(table, obj) {
  const keys = Object.keys(obj);
  const r = run(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`, ...keys.map((k) => obj[k]));
  return Number(r.lastInsertRowid);
}
const HAS_UPDATED_AT = new Set(['events', 'activities', 'vendors', 'expenses', 'tasks']);
export function update(table, id, obj, bumpVersion = false) {
  const keys = Object.keys(obj);
  const sets = keys.map((k) => `${k}=?`);
  if (bumpVersion) sets.push('version=version+1');
  if (HAS_UPDATED_AT.has(table) && !keys.includes('updated_at')) sets.push("updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')");
  run(`UPDATE ${table} SET ${sets.join(',')} WHERE id=?`, ...keys.map((k) => obj[k]), id);
}

let depth = 0;
export function tx(fn) {
  if (depth > 0) return fn();
  db.exec('BEGIN IMMEDIATE');
  depth++;
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  } finally {
    depth--;
  }
}

// Money columns per table (stored as integer minor units, exposed as decimals).
const MONEY = {
  events: ['budget'],
  activities: ['expected_budget', 'allocated_budget'],
  budget_revisions: ['previous', 'new_value', 'delta'],
  vendors: ['agreed_amount'],
  expenses: ['amount', 'tax', 'discount', 'total', 'orig_total'],
  payments: ['amount'],
  required_items: ['expected_cost', 'actual_cost'],
};
export const moneyFields = (t) => MONEY[t] || [];
export function ser(table, row) {
  if (!row) return row;
  const o = { ...row };
  for (const f of MONEY[table] || []) if (o[f] !== undefined) o[f] = fromMinor(o[f]);
  for (const f of ['settings', 'permissions', 'alert_settings']) if (typeof o[f] === 'string') { try { o[f] = JSON.parse(o[f]); } catch { o[f] = {}; } }
  return o;
}
