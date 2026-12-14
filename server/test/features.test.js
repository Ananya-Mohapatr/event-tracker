import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { start, newUser, client, stop, runScheduler } from './helpers.js';
import { TEMPLATES } from '../src/templates.js';

let ctx, admin, member, ev, acts, exp1;
before(async () => {
  ctx = await start();
  admin = await newUser(ctx.base, 'Planner');
  member = await newUser(ctx.base, 'Crew');
  ev = (await admin.post('/api/events', { name: 'Conference 27', type: 'conference', budget: 1000000, start_date: '2027-03-10', end_date: '2027-03-12' })).data;
  acts = (await admin.get(`/api/events/${ev.id}/activities`)).data.items;
  await admin.post(`/api/events/${ev.id}/members`, { email: member.email, permissions: { export: true, viewFinancials: false } });
  await admin.put(`/api/activities/${acts[0].id}/members`, { members: [{ user_id: member.user.id }] });
  exp1 = (await admin.post(`/api/activities/${acts[0].id}/expenses`, { title: 'Hall', amount: 50000, advance_amount: 20000, payee: 'Hall Co', due_date: '2020-01-01' })).data;
});
after(() => stop(ctx.server));

test('every template suggests exactly 100% of the budget', () => {
  for (const [type, list] of Object.entries(TEMPLATES)) assert.equal(list.reduce((s, a) => s + a.pct, 0), 100, type);
  assert.equal(Object.keys(TEMPLATES).length, 12);
});

test('bills: PDF/JPG/PNG accepted; other types and spoofed content rejected', async () => {
  const send = async (name, type, bytes, who = admin) => {
    const fd = new FormData();
    fd.append('file', new Blob([bytes], { type }), name);
    fd.append('expense_id', String(exp1.id));
    return who.post(`/api/events/${ev.id}/documents`, fd);
  };
  const pdf = await send('bill.pdf', 'application/pdf', Buffer.from('%PDF-1.4 test'));
  assert.equal(pdf.status, 201);
  const png = await send('r.png', 'image/png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]));
  assert.equal(png.status, 201);
  assert.equal((await send('x.exe', 'application/octet-stream', Buffer.from('MZ'))).status, 400);
  assert.equal((await send('fake.pdf', 'application/pdf', Buffer.from('<script>alert(1)</script>'))).status, 400);
  assert.equal((await send('x.pdf', 'image/png', Buffer.from('%PDF'))).status, 400);
  const big = await send('big.pdf', 'application/pdf', Buffer.concat([Buffer.from('%PDF'), Buffer.alloc(11 * 1024 * 1024)]));
  assert.equal(big.status, 413);
  const dl = await admin.get(`/api/documents/${pdf.data.id}/download`, { raw: true });
  assert.equal(dl.status, 200);
  assert.ok(dl.data.toString().startsWith('%PDF'));
  assert.equal((await client(ctx.base).get(`/api/documents/${pdf.data.id}/download`)).status, 401);
  const stranger = await newUser(ctx.base, 'Stranger');
  assert.equal((await stranger.get(`/api/documents/${pdf.data.id}/download`)).status, 404);
  const list = (await admin.get(`/api/events/${ev.id}/expenses`)).data.items.find((e) => e.id === exp1.id);
  assert.equal(list.doc_count, 2);
});

test('Excel export has all 12 sheets, formulas, filters and totals', async () => {
  const r = await admin.post(`/api/events/${ev.id}/reports/export`, { format: 'xlsx' }, { raw: true });
  assert.equal(r.status, 200);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(r.data);
  const names = wb.worksheets.map((w) => w.name);
  for (const n of ['Event Summary', 'Budget Allocation', 'Activity Details', 'Expense Register', 'Payment Register', 'Outstanding Payments', 'Vendor Details', 'Task Tracker', 'Team Members', 'Required Items', 'Budget Modification History', 'Audit Log']) assert.ok(names.includes(n), n);
  const alloc = wb.getWorksheet('Budget Allocation');
  assert.ok(alloc.getCell('E2').value.formula.includes('SUMIFS'));
  assert.ok(alloc.autoFilter);
  const sum = wb.getWorksheet('Event Summary');
  assert.equal(sum.getCell('B10').value, 1000000);
  assert.ok(sum.getCell('B17').value.formula);
  const reg = wb.getWorksheet('Expense Register');
  assert.equal(reg.getCell('K2').value, 50000);
});

test('CSV export and PDF report (with custom date range)', async () => {
  const csv = await admin.post(`/api/events/${ev.id}/reports/export`, { format: 'csv', sheet: 'Expense Register' });
  assert.equal(csv.status, 200);
  assert.ok(csv.data.includes('Hall'));
  const pdf = await admin.post(`/api/events/${ev.id}/reports/export`, { format: 'pdf', from: '2020-01-01', to: '2030-12-31' }, { raw: true });
  assert.equal(pdf.status, 200);
  assert.equal(pdf.data.slice(0, 4).toString(), '%PDF');
  assert.ok(pdf.data.length > 2000);
  const one = await admin.post(`/api/activities/${acts[0].id}/export`, { format: 'xlsx' }, { raw: true });
  assert.equal(one.status, 200);
});

test('spreadsheet formula injection is neutralised in exports', async () => {
  await admin.post(`/api/activities/${acts[1].id}/expenses`, { title: '=HYPERLINK("http://evil","x")', amount: 1, payee: '+cmd' });
  const csv = (await admin.post(`/api/events/${ev.id}/reports/export`, { format: 'csv' })).data;
  assert.ok(csv.includes("'=HYPERLINK"));
  assert.ok(!/(^|,)=HYPERLINK/.test(csv));
});

test('export permission is enforced: member without financial view cannot export the event', async () => {
  assert.equal((await member.post(`/api/events/${ev.id}/reports/export`, { format: 'xlsx' })).status, 403);
  assert.equal((await member.post(`/api/activities/${acts[0].id}/export`, { format: 'csv' })).status, 200);
  assert.equal((await member.post(`/api/activities/${acts[2].id}/export`, { format: 'csv' })).status, 403);
});

test('offline sync: replaying the same operations never duplicates expenses or payments', async () => {
  const op = { op_id: 'offline-op-0001', type: 'expense.create', activity_id: acts[0].id, payload: { title: 'Offline snack', amount: 300, payee: 'Cafe' } };
  const first = await member.post('/api/sync', { ops: [op] });
  assert.equal(first.data.results[0].status, 'applied');
  const again = await member.post('/api/sync', { ops: [op, op] });
  assert.ok(again.data.results.every((r) => r.replay));
  const list = (await admin.get(`/api/activities/${acts[0].id}/expenses`)).data.items.filter((e) => e.title === 'Offline snack');
  assert.equal(list.length, 1);
  const pay = { op_id: 'offline-op-0002', type: 'payment.create', expense_id: list[0].id, payload: { amount: 100 } };
  const p = await member.post('/api/sync', { ops: [pay, pay] });
  assert.equal(p.data.results[0].status, 'applied');
  assert.equal((await admin.get(`/api/expenses/${list[0].id}/payments`)).data.items.length, 1);
  const bad = await member.post('/api/sync', { ops: [{ op_id: 'offline-op-0003', type: 'expense.create', activity_id: acts[3].id, payload: { title: 'x', amount: 1 } }] });
  assert.equal(bad.data.results[0].status, 'rejected');
});

test('sync reports a conflict when a task changed on the server', async () => {
  const t = (await admin.post(`/api/activities/${acts[0].id}/tasks`, { name: 'Sync me', assignee_id: member.user.id })).data;
  await admin.put(`/api/tasks/${t.id}`, { status: 'in_progress' });
  const r = await member.post('/api/sync', { ops: [{ op_id: 'offline-op-0004', type: 'task.status', task_id: t.id, base_version: t.version, payload: { status: 'completed' } }] });
  assert.equal(r.data.results[0].status, 'conflict');
});

test('scheduler raises overdue-payment, task and event-countdown notifications once', async () => {
  const t = (await admin.post(`/api/activities/${acts[0].id}/tasks`, { name: 'Late one', assignee_id: member.user.id, due_date: '2020-05-05' })).data;
  runScheduler();
  runScheduler();
  const n = (await admin.get('/api/notifications?limit=200')).data.items;
  assert.equal(n.filter((x) => x.type === 'payment_overdue' && x.title.startsWith('Payment overdue: Hall')).length, 1);
  const mn = (await member.get('/api/notifications?limit=200')).data.items;
  assert.equal(mn.filter((x) => x.type === 'task_overdue' && x.title.includes('Late one')).length, 1);
  const read = await member.put(`/api/notifications/${mn[0].id}/read`);
  assert.equal(read.status, 200);
  assert.equal((await member.put('/api/notifications/read-all')).status, 200);
  assert.equal((await member.get('/api/notifications')).data.unread, 0);
});

test('reminders fire at their time and support multi-offset (7/3/1 days before)', async () => {
  const soon = new Date(Date.now() - 1000).toISOString();
  const r = await admin.post('/api/reminders', { event_id: ev.id, remind_at: soon, description: 'Call caterer', frequency: 'once' });
  assert.equal(r.status, 201);
  runScheduler();
  const n = (await admin.get('/api/notifications?limit=200')).data.items;
  assert.ok(n.some((x) => x.type === 'reminder' && x.title.includes('Call caterer')));
  const future = new Date(Date.now() + 30 * 86400000).toISOString();
  const multi = await admin.post('/api/reminders', { event_id: ev.id, remind_at: future, description: 'Pay vendor', offsets_days: [7, 3, 1] });
  assert.equal(multi.data.ids.length, 4);
  assert.equal((await member.post('/api/reminders', { event_id: ev.id, recipient_id: admin.user.id, remind_at: future, description: 'x' })).status, 403);
});

test('analytics respond to filters', async () => {
  const all = (await admin.get(`/api/events/${ev.id}/analytics`)).data;
  assert.ok(all.totals.expenses >= 50000);
  const one = (await admin.get(`/api/events/${ev.id}/analytics?activity_id=${acts[0].id}`)).data;
  assert.equal(one.budget_vs_actual.length, 1);
  const paid = (await admin.get(`/api/events/${ev.id}/analytics?payment_status=overdue`)).data;
  assert.ok(paid.by_vendor.some((v) => v.name === 'Hall Co'));
  const none = (await admin.get(`/api/events/${ev.id}/analytics?from=2000-01-01&to=2000-01-02`)).data;
  assert.equal(none.totals.count, 0);
  const monthly = (await admin.get(`/api/events/${ev.id}/analytics?group=month`)).data;
  assert.ok(monthly.trend.length >= 1);
});

test('vendors: stats come from linked expenses; member cannot see agreed amounts', async () => {
  const v = (await admin.post(`/api/events/${ev.id}/vendors`, { name: 'Hall Co', category: 'Venue', agreed_amount: 60000, activity_ids: [acts[0].id], status: 'confirmed' })).data;
  const e = (await admin.post(`/api/activities/${acts[0].id}/expenses`, { title: 'Hall 2', amount: 1000, vendor_id: v.id, advance_amount: 400 })).data;
  const d = (await admin.get(`/api/vendors/${v.id}`)).data;
  assert.equal(d.billed, 1000); assert.equal(d.paid, 400); assert.equal(d.outstanding, 600); assert.equal(d.advance_paid, 400);
  const mv = (await member.get(`/api/events/${ev.id}/vendors`)).data.items[0];
  assert.equal(mv.agreed_amount, undefined);
  assert.equal((await member.del(`/api/vendors/${v.id}`)).status, 403);
  assert.ok(e.id);
});

test('backup export and restore round-trips financial data into a new event', async () => {
  const sm = (await admin.get(`/api/events/${ev.id}/dashboard`)).data.summary;
  const bk = (await admin.get(`/api/events/${ev.id}/backup`)).data;
  assert.equal(bk.version, 1);
  const res = await admin.post('/api/events/restore', bk);
  assert.equal(res.status, 201);
  const sm2 = (await admin.get(`/api/events/${res.data.event_id}/dashboard`)).data.summary;
  assert.equal(sm2.total_expenses, sm.total_expenses);
  assert.equal(sm2.total_paid, sm.total_paid);
  assert.equal(sm2.total_allocated, sm.total_allocated);
  assert.equal((await member.get(`/api/events/${ev.id}/backup`)).status, 403);
});

test('clone copies structure but not expenses or payments', async () => {
  const c = await admin.post(`/api/events/${ev.id}/clone`, { name: 'Conference 28', start_date: '2028-03-10', end_date: '2028-03-12' });
  assert.equal(c.status, 201);
  const d = (await admin.get(`/api/events/${c.data.id}/dashboard`)).data;
  assert.equal(d.summary.total_expenses, 0);
  assert.equal(d.summary.activities_total, acts.length);
  assert.ok(d.summary.total_allocated > 0);
});

test('calendar, readiness, insights, audit trail and settlement', async () => {
  const cal = (await admin.get(`/api/events/${ev.id}/calendar`)).data.items;
  assert.ok(cal.some((x) => x.type === 'event') && cal.some((x) => x.type === 'payment') && cal.some((x) => x.type === 'task'));
  const d = (await admin.get(`/api/events/${ev.id}/dashboard`)).data;
  assert.ok(d.readiness.score >= 0 && d.readiness.score <= 100);
  assert.ok(d.insights.length > 0);
  const audit = (await admin.get(`/api/events/${ev.id}/audit`)).data;
  assert.ok(audit.items.some((a) => a.entity === 'expense' && a.action === 'create'));
  const st = (await admin.get(`/api/events/${ev.id}/settlement`)).data;
  assert.equal(st.final_budget, 1000000);
  assert.ok(st.activities.length > 0);
  const closed = await admin.post(`/api/events/${ev.id}/close`, { archive: true });
  assert.equal(closed.data.status, 'archived');
  const blocked = await admin.post(`/api/activities/${acts[0].id}/expenses`, { title: 'late', amount: 1, payee: 'z' });
  assert.equal(blocked.status, 400);
});

test('account export and deletion remove owned data', async () => {
  const u = await newUser(ctx.base, 'Leaver');
  const e = (await u.post('/api/events', { name: 'Mine', budget: 5 })).data;
  assert.equal((await u.get('/api/me/export')).status, 200);
  assert.equal((await u.del('/api/me', { password: 'wrong' })).status, 401);
  assert.equal((await u.del('/api/me', { password: 'Passw0rd!x' })).status, 200);
  assert.equal((await admin.get(`/api/events/${e.id}`)).status, 404);
});
