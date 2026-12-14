import { Router } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import crypto from 'node:crypto';
import { z } from 'zod';
import { config } from '../config.js';
import { get, run, insert, all } from '../db.js';
import { HttpError, h } from '../util.js';
import { notify, adminIds } from '../core.js';

const r = Router();
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const publicUser = (u) => ({ id: u.id, name: u.name, email: u.email });

export function signAccess(u) {
  return jwt.sign({ sub: u.id, email: u.email, name: u.name }, config.jwtSecret, { expiresIn: config.accessTtl });
}
function issueRefresh(res, userId) {
  const token = crypto.randomBytes(40).toString('hex');
  const exp = new Date(Date.now() + config.refreshDays * 86400000).toISOString();
  run('INSERT INTO refresh_tokens (token_hash,user_id,expires_at) VALUES (?,?,?)', sha(token), userId, exp);
  res.cookie('rt', token, {
    httpOnly: true, sameSite: 'strict', secure: config.appUrl.startsWith('https'), path: '/api/auth',
    maxAge: config.refreshDays * 86400000,
  });
}

export function authenticate(req, _res, next) {
  const hdr = req.headers.authorization || '';
  const tok = hdr.startsWith('Bearer ') ? hdr.slice(7) : null;
  if (!tok) return next(new HttpError(401, 'Authentication required', 'UNAUTHENTICATED'));
  try {
    const p = jwt.verify(tok, config.jwtSecret);
    req.user = { id: p.sub, email: p.email, name: p.name };
    next();
  } catch {
    next(new HttpError(401, 'Session expired', 'TOKEN_EXPIRED'));
  }
}

// Link pending invitations to a freshly authenticated account.
export function claimInvites(user) {
  const pend = all('SELECT * FROM event_members WHERE email=? AND user_id IS NULL', user.email);
  for (const m of pend) {
    run("UPDATE event_members SET user_id=?, status='active', name=COALESCE(name,?) WHERE id=?", user.id, user.name, m.id);
    notify(adminIds(m.event_id), { eventId: m.event_id, type: 'member_joined', title: `${user.name} joined the event`, link: `/#/events/${m.event_id}/team` });
    notify(user.id, { eventId: m.event_id, type: 'invitation', title: 'You were added to an event', link: `/#/events/${m.event_id}` });
  }
}

const pw = z.string().min(8, 'Password must be at least 8 characters').max(128);
r.post('/register', h(async (req, res) => {
  const b = z.object({ name: z.string().trim().min(1).max(100), email: z.string().trim().toLowerCase().email(), password: pw }).parse(req.body);
  if (get('SELECT id FROM users WHERE email=?', b.email)) throw new HttpError(409, 'An account with this email already exists', 'EMAIL_TAKEN');
  const id = insert('users', { name: b.name, email: b.email, password_hash: await bcrypt.hash(b.password, 10) });
  const user = get('SELECT * FROM users WHERE id=?', id);
  claimInvites(user);
  issueRefresh(res, id);
  res.status(201).json({ user: publicUser(user), access_token: signAccess(user) });
}));

r.post('/login', h(async (req, res) => {
  const b = z.object({ email: z.string().trim().toLowerCase(), password: z.string() }).parse(req.body);
  const user = get('SELECT * FROM users WHERE email=?', b.email);
  const ok = user ? await bcrypt.compare(b.password, user.password_hash) : await bcrypt.compare(b.password, '$2a$10$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvali');
  if (!user || !ok) throw new HttpError(401, 'Invalid email or password', 'BAD_CREDENTIALS');
  claimInvites(user);
  issueRefresh(res, user.id);
  res.json({ user: publicUser(user), access_token: signAccess(user) });
}));

r.post('/refresh', h((req, res) => {
  const tok = req.cookies?.rt;
  if (!tok) throw new HttpError(401, 'No refresh token', 'NO_REFRESH');
  const row = get('SELECT * FROM refresh_tokens WHERE token_hash=?', sha(tok));
  if (!row || row.revoked || row.expires_at < new Date().toISOString()) throw new HttpError(401, 'Refresh token invalid', 'BAD_REFRESH');
  run('UPDATE refresh_tokens SET revoked=1 WHERE token_hash=?', row.token_hash); // rotation
  const user = get('SELECT * FROM users WHERE id=?', row.user_id);
  if (!user) throw new HttpError(401, 'User no longer exists', 'BAD_REFRESH');
  issueRefresh(res, user.id);
  res.json({ user: publicUser(user), access_token: signAccess(user) });
}));

r.post('/logout', h((req, res) => {
  const tok = req.cookies?.rt;
  if (tok) run('UPDATE refresh_tokens SET revoked=1 WHERE token_hash=?', sha(tok));
  res.clearCookie('rt', { path: '/api/auth' });
  res.json({ ok: true });
}));

export default r;
