// Seeds a demo workspace through the public API (server must be running).
//   node server/scripts/seed.mjs            (defaults to http://localhost:4000)
const BASE = process.env.BASE_URL || 'http://localhost:4000';
export const DEMO = { admin: { name: 'Demo Admin', email: 'demo.admin@example.com', password: 'DemoPass123!' }, member: { name: 'Riya Member', email: 'riya.member@example.com', password: 'DemoPass123!' } };

async function call(token, method, url, body) {
  const res = await fetch(BASE + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${url} -> ${res.status} ${j.error || ''} ${JSON.stringify(j.details || '')}`);
  return j;
}
async function auth(u) {
  try { return (await call(null, 'POST', '/api/auth/login', u)); }
  catch { return await call(null, 'POST', '/api/auth/register', u); }
}
const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

const admin = await auth(DEMO.admin), member = await auth(DEMO.member);
const A = admin.access_token, M = member.access_token;
const ev = await call(A, 'POST', '/api/events', { name: 'Sharma–Verma Wedding (demo)', type: 'wedding', budget: 500000, currency: 'INR', start_date: day(45), end_date: day(47), location: 'Jaipur', guests: 300, theme: 'Royal Rajasthani', status: 'planning' });
const E = ev.id;
const acts = (await call(A, 'GET', `/api/events/${E}/activities`)).items;
const by = (n) => acts.find((a) => a.name === n);
await call(A, 'PUT', `/api/events/${E}/settings`, { requireApproval: true, approvalLimit: 20000, unallocatedMin: 1000, outstandingMax: 150000 });
await call(A, 'POST', `/api/events/${E}/members`, { email: DEMO.member.email, name: DEMO.member.name, role: 'member', permissions: { export: true } });
await call(A, 'PUT', `/api/activities/${by('Photography').id}/members`, { members: [{ user_id: member.user.id, can_edit: true }] });
await call(A, 'PUT', `/api/activities/${by('Decoration').id}`, { responsible_id: member.user.id });
const v1 = await call(A, 'POST', `/api/events/${E}/vendors`, { name: 'Lens & Light Studio', category: 'Photography', contact_person: 'Karan', phone: '+91 98765 43210', email: 'karan@lens.example', agreed_amount: 40000, status: 'confirmed', rating: 5, activity_ids: [by('Photography').id], payment_schedule: '25% advance, 50% before event, balance after delivery', next_contact_date: day(5), contract_end_date: day(60) });
const v2 = await call(A, 'POST', `/api/events/${E}/vendors`, { name: 'Royal Caterers', category: 'Food and Catering', contact_person: 'Meena', phone: '+91 91234 56789', agreed_amount: 140000, status: 'confirmed', rating: 4, activity_ids: [by('Catering').id] });
await call(A, 'POST', `/api/events/${E}/vendors`, { name: 'Bloom Decorators', category: 'Decoration', agreed_amount: 55000, status: 'quoted', activity_ids: [by('Decoration').id] });
// Photography: ₹40,000 bill, advance + staged payments (the example from the spec)
const ph = await call(A, 'POST', `/api/activities/${by('Photography').id}/expenses`, { title: 'Photography package', amount: 40000, vendor_id: v1.id, bill_number: 'LL-1042', expense_date: day(-10), advance_amount: 10000, advance_reference: 'UPI-8841', payment_mode: 'upi', due_date: day(20) });
await call(A, 'POST', `/api/expenses/${ph.id}/payments`, { amount: 15000, mode: 'bank_transfer', reference: 'NEFT-2231', paid_on: day(-5) });
await call(A, 'POST', `/api/expenses/${ph.id}/payments`, { amount: 5000, mode: 'upi', paid_on: day(-1) });
const ct = await call(A, 'POST', `/api/activities/${by('Catering').id}/expenses`, { title: 'Catering advance & menu', amount: 130000, tax: 6500, vendor_id: v2.id, bill_number: 'RC-77', expense_date: day(-7), advance_amount: 50000, due_date: day(-2), payment_mode: 'cheque' });
await call(A, 'POST', `/api/activities/${by('Venue Booking').id}/expenses`, { title: 'Venue booking', amount: 80000, payee: 'Jaipur Palace', expense_date: day(-20), advance_amount: 80000, bill_number: 'JP-2' });
await call(A, 'POST', `/api/activities/${by('Transportation').id}/expenses`, { title: 'Guest buses', amount: 24000, payee: 'City Travels', expense_date: day(-3), due_date: day(10) });
// member activity: needs approval above ₹20,000
await call(M, 'POST', `/api/activities/${by('Photography').id}/expenses`, { title: 'Drone shoot add-on', amount: 6000, payee: 'SkyView', expense_date: day(-1) });
await call(M, 'POST', `/api/activities/${by('Decoration').id}/expenses`, { title: 'Stage flowers', amount: 52000, payee: 'Bloom Decorators', expense_date: day(-2), due_date: day(14) });
// tasks
await call(A, 'POST', `/api/activities/${by('Photography').id}/tasks`, { name: 'Share shot list with Lens & Light', assignee_id: member.user.id, due_date: day(7), checklist: ['Family groups', 'Rituals', 'Candid list'] });
await call(A, 'POST', `/api/activities/${by('Catering').id}/tasks`, { name: 'Final headcount to caterer', assignee_id: admin.user.id, due_date: day(-1), priority: 'high' });
const tasks = (await call(A, 'GET', `/api/events/${E}/tasks`)).items;
for (const t of tasks.slice(0, 6)) await call(A, 'PUT', `/api/tasks/${t.id}`, { status: 'completed' });
for (const t of tasks.slice(6, 9)) await call(A, 'PUT', `/api/tasks/${t.id}`, { status: 'in_progress' });
await call(A, 'PUT', `/api/activities/${by('Venue Booking').id}`, { status: 'completed' });
await call(A, 'PUT', `/api/activities/${by('Photography').id}`, { status: 'in_progress' });
await call(A, 'POST', '/api/reminders', { event_id: E, remind_at: new Date(Date.now() + 86400000 * 3).toISOString(), description: 'Confirm band booking', offsets_days: [1] });
console.log(`Seeded event #${E}. Sign in as ${DEMO.admin.email} (admin) or ${DEMO.member.email} (team member); password: ${DEMO.admin.password}`);
