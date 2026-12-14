import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, newUser, client, stop } from './helpers.js';

let ctx, admin, member, outsider, ev, acts, inviteLink;
before(async () => {
  ctx = await start();
  admin = await newUser(ctx.base, 'Boss');
  member = await newUser(ctx.base, 'Helper');
  outsider = await newUser(ctx.base, 'Outsider');
  ev = (await admin.post('/api/events', { name: 'Corp Meet', type: 'corporate', budget: 200000 })).data;
  acts = (await admin.get(`/api/events/${ev.id}/activities`)).data.items;
  const add = await admin.post(`/api/events/${ev.id}/members`, { email: member.email, role: 'member' });
  assert.equal(add.status, 201);
  await admin.put(`/api/activities/${acts[0].id}/members`, { members: [{ user_id: member.user.id, can_edit: true }] });
});
after(() => stop(ctx.server));

test('unauthenticated requests are rejected', async () => {
  const r = await client(ctx.base).get(`/api/events/${ev.id}`);
  assert.equal(r.status, 401);
  assert.equal((await client(ctx.base).get('/api/events')).status, 401);
});

test('users who are not on the event cannot see it at all', async () => {
  assert.equal((await outsider.get(`/api/events/${ev.id}`)).status, 404);
  assert.equal((await outsider.get(`/api/events/${ev.id}/dashboard`)).status, 404);
  assert.equal((await outsider.get(`/api/activities/${acts[0].id}`)).status, 404);
  assert.equal((await outsider.get(`/api/events`)).data.total, 0);
});

test('member cannot change budget, allocation, members or delete the event (enforced server-side)', async () => {
  assert.equal((await member.put(`/api/events/${ev.id}`, { budget: 9999999 })).status, 403);
  assert.equal((await member.post(`/api/activities/${acts[0].id}/budget-allocations`, { amount: 1 })).status, 403);
  assert.equal((await member.post(`/api/activities/${acts[0].id}/budget-revisions`, { type: 'increase', amount: 1 })).status, 403);
  assert.equal((await member.post(`/api/events/${ev.id}/members`, { email: 'x@y.com' })).status, 403);
  assert.equal((await member.put(`/api/events/${ev.id}/settings`, { eventAlert: 1 })).status, 403);
  assert.equal((await member.del(`/api/events/${ev.id}`)).status, 403);
  assert.equal((await member.post(`/api/events/${ev.id}/budget-simulate`, {})).status, 403);
  assert.equal((await member.get(`/api/events/${ev.id}/audit`)).status, 403);
  assert.equal((await member.put(`/api/activities/${acts[0].id}`, { expected_budget: 5 })).status, 403);
  assert.equal((await member.put(`/api/activities/${acts[0].id}`, { allocated_budget: 5 })).status, 400);
  assert.equal((await member.post(`/api/events/${ev.id}/activities`, { name: 'Sneaky' })).status, 403);
});

test('member sees restricted financial information only where assigned', async () => {
  const d = (await member.get(`/api/events/${ev.id}/dashboard`)).data;
  assert.equal(d.summary.total_budget, undefined);
  assert.equal(d.event.budget, undefined);
  assert.equal(d.charts, undefined);
  const mine = d.activities.find((a) => a.id === acts[0].id);
  const other = d.activities.find((a) => a.id === acts[1].id);
  assert.notEqual(mine.allocated_budget, undefined);
  assert.equal(other.allocated_budget, undefined);
  assert.equal(other.restricted, true);
  assert.equal((await member.get(`/api/events/${ev.id}/budget`)).status, 403);
  assert.equal((await member.get(`/api/events/${ev.id}/analytics`)).status, 403);
  assert.equal((await member.get(`/api/activities/${acts[1].id}/expenses`)).status, 403);
  assert.equal((await member.post(`/api/events/${ev.id}/reports/export`, { format: 'xlsx' })).status, 403);
});

test('member can record expenses and payments on assigned activity but not on others', async () => {
  const ok = await member.post(`/api/activities/${acts[0].id}/expenses`, { title: 'Snacks', amount: 500, payee: 'Shop' });
  assert.equal(ok.status, 201);
  assert.equal((await member.post(`/api/expenses/${ok.data.id}/payments`, { amount: 200 })).status, 201);
  assert.equal((await member.post(`/api/activities/${acts[1].id}/expenses`, { title: 'Nope', amount: 5, payee: 'x' })).status, 403);
  assert.equal((await member.del(`/api/expenses/${ok.data.id}`)).status, 403);
  assert.equal((await member.post(`/api/expenses/${ok.data.id}/approve`, { approve: true })).status, 403);
  const adminExpense = (await admin.post(`/api/activities/${acts[1].id}/expenses`, { title: 'Secret', amount: 9, payee: 'x' })).data;
  assert.equal((await member.get(`/api/expenses/${adminExpense.id}`)).status, 404);
  const list = (await member.get(`/api/events/${ev.id}/expenses`)).data;
  assert.ok(list.items.every((e) => e.activity_id === acts[0].id));
  const n = (await admin.get('/api/notifications')).data;
  assert.ok(n.items.some((x) => x.type === 'expense_added'));
});

test('approval workflow: member expense waits for admin; member cannot self-approve; payments blocked until approved', async () => {
  await admin.put(`/api/events/${ev.id}/settings`, { requireApproval: true, approvalLimit: 1000 });
  const small = await member.post(`/api/activities/${acts[0].id}/expenses`, { title: 'Small', amount: 900, payee: 'a' });
  assert.equal(small.data.approval_status, 'approved');
  const big = await member.post(`/api/activities/${acts[0].id}/expenses`, { title: 'Big', amount: 5000, payee: 'b' });
  assert.equal(big.data.approval_status, 'pending');
  const before = (await admin.get(`/api/events/${ev.id}/dashboard`)).data.summary;
  assert.equal(before.pending_approval, 5000);
  assert.equal((await member.post(`/api/expenses/${big.data.id}/approve`, { approve: true })).status, 403);
  assert.equal((await member.post(`/api/expenses/${big.data.id}/payments`, { amount: 100 })).status, 400);
  assert.ok((await admin.get('/api/notifications')).data.items.some((x) => x.type === 'approval_required'));
  const a = await admin.post(`/api/expenses/${big.data.id}/approve`, { approve: true, note: 'fine' });
  assert.equal(a.data.approval_status, 'approved');
  const after = (await admin.get(`/api/events/${ev.id}/dashboard`)).data.summary;
  assert.equal(after.total_expenses - before.total_expenses, 5000);
  assert.ok((await member.get('/api/notifications')).data.items.some((x) => x.type === 'expense_approved'));
  const rej = (await member.post(`/api/activities/${acts[0].id}/expenses`, { title: 'Rejectme', amount: 7000, payee: 'c' })).data;
  const r2 = await admin.post(`/api/expenses/${rej.id}/approve`, { approve: false, note: 'no' });
  assert.equal(r2.data.approval_status, 'rejected');
  const s3 = (await admin.get(`/api/events/${ev.id}/dashboard`)).data.summary;
  assert.equal(s3.total_expenses, after.total_expenses); // rejected not counted
});

test('tasks: assignee can update status but not reassign; others cannot touch them', async () => {
  const t = (await admin.post(`/api/activities/${acts[0].id}/tasks`, { name: 'Book hall', assignee_id: member.user.id, checklist: ['call', 'pay'] })).data;
  assert.equal(t.checklist.length, 2);
  assert.ok((await member.get('/api/notifications')).data.items.some((x) => x.type === 'task_assigned'));
  const up = await member.put(`/api/tasks/${t.id}`, { status: 'completed' });
  assert.equal(up.data.status, 'completed');
  assert.equal((await member.put(`/api/tasks/${t.id}`, { assignee_id: admin.user.id })).status, 403);
  const t2 = (await admin.post(`/api/activities/${acts[1].id}/tasks`, { name: 'Other' })).data;
  assert.equal((await member.put(`/api/tasks/${t2.id}`, { status: 'completed' })).status, 403);
  const stats = (await admin.get(`/api/events/${ev.id}/tasks`)).data.stats;
  assert.ok(stats.completed >= 1);
  const d = (await admin.get(`/api/events/${ev.id}/dashboard`)).data;
  assert.ok(d.summary.task_completion > 0);
});

test('invitation by email: pending invite is claimed when the invitee registers', async () => {
  const email = `newbie_${Date.now()}@example.com`;
  const inv = await admin.post(`/api/events/${ev.id}/members`, { email, name: 'Newbie' });
  assert.equal(inv.status, 201);
  assert.ok(inv.data.invite_link.includes('/#/invite/'));
  inviteLink = inv.data.invite_link;
  const token = inviteLink.split('/invite/')[1];
  assert.equal((await client(ctx.base).get(`/api/invites/${token}`)).status, 200);
  const reg = await client(ctx.base).post('/api/auth/register', { name: 'Newbie', email, password: 'Passw0rd!x' });
  const nb = client(ctx.base, reg.data.access_token);
  assert.equal((await nb.get(`/api/events/${ev.id}`)).status, 200);
  assert.equal((await admin.post(`/api/events/${ev.id}/members`, { email })).status, 400);
});

test('deactivated members lose access immediately; the owner cannot be removed', async () => {
  const members = (await admin.get(`/api/events/${ev.id}/members`)).data.items;
  const m = members.find((x) => x.user_id === member.user.id);
  assert.equal((await admin.put(`/api/events/${ev.id}/members/${m.id}`, { active: false })).status, 200);
  assert.equal((await member.get(`/api/events/${ev.id}`)).status, 404);
  const owner = members.find((x) => x.user_id === admin.user.id);
  assert.equal((await admin.put(`/api/events/${ev.id}/members/${owner.id}`, { active: false })).status, 400);
  assert.equal((await admin.del(`/api/events/${ev.id}/members/${owner.id}`)).status, 400);
});

test('input validation returns structured 400s and SQL-ish input is stored inertly', async () => {
  const r = await admin.post('/api/events', { name: '', budget: -5 });
  assert.equal(r.status, 400);
  assert.equal(r.data.code, 'VALIDATION');
  const ok = await admin.post('/api/events', { name: "x'); DROP TABLE events;--", budget: 10 });
  assert.equal(ok.status, 201);
  assert.equal((await admin.get('/api/events')).status, 200);
  const bad = await admin.post('/api/events', { name: 'A', budget: 1, end_date: '2020-01-01', start_date: '2021-01-01' });
  assert.equal(bad.status, 400);
});

test('login, refresh-token rotation and logout', async () => {
  const email = `auth_${Date.now()}@example.com`;
  const reg = await fetch(ctx.base + '/api/auth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'A', email, password: 'Passw0rd!x' }) });
  const cookie = reg.headers.get('set-cookie');
  assert.ok(cookie.includes('HttpOnly'));
  const rt = cookie.split(';')[0];
  const r1 = await fetch(ctx.base + '/api/auth/refresh', { method: 'POST', headers: { Cookie: rt } });
  assert.equal(r1.status, 200);
  const r2 = await fetch(ctx.base + '/api/auth/refresh', { method: 'POST', headers: { Cookie: rt } });
  assert.equal(r2.status, 401); // old token was rotated
  const bad = await client(ctx.base).post('/api/auth/login', { email, password: 'wrongpass' });
  assert.equal(bad.status, 401);
  const weak = await client(ctx.base).post('/api/auth/register', { name: 'A', email: 'w@e.com', password: 'short' });
  assert.equal(weak.status, 400);
});
