import { Router } from 'express';
import { z } from 'zod';
import { all, get, run, insert, update, tx, ser } from '../db.js';
import { h, toMinor, bad, forbidden, fromMinor } from '../util.js';
import { ctxEvent, ctxVendor, requireAdmin, audit, showFinancials } from '../core.js';
import { expensesWithPayments } from '../finance.js';
import { expenseOut } from '../shape.js';

const r = Router();
const d = z.string().regex(/^\d{4}-\d{2}-\d{2}/).nullish();
const s = (n = 1000) => z.string().trim().max(n).nullish();
const vendorBody = z.object({
  name: z.string().trim().min(1).max(200), category: s(100), contact_person: s(200), phone: s(40), email: s(200),
  address: s(500), services: s(1000), agreed_amount: z.coerce.number().min(0).default(0), payment_schedule: s(1000),
  status: z.enum(['prospect', 'contacted', 'quoted', 'confirmed', 'active', 'completed', 'rejected']).default('prospect'),
  rating: z.coerce.number().int().min(1).max(5).nullish(), feedback: s(2000),
  next_contact_date: d, contract_end_date: d, payment_due_date: d, activity_ids: z.array(z.coerce.number().int()).optional(),
});

function vendorStats(eventId) {
  const exps = expensesWithPayments(eventId).filter((e) => e.counts && e.vendor_id);
  const m = new Map();
  for (const e of exps) {
    const x = m.get(e.vendor_id) || { billed: 0, paid: 0, outstanding: 0, advance: 0, bills: 0 };
    x.billed += e.total; x.paid += e.paid; x.outstanding += e.pending; x.bills += 1;
    m.set(e.vendor_id, x);
  }
  const adv = all("SELECT e.vendor_id, SUM(p.amount) AS n FROM payments p JOIN expenses e ON e.id=p.expense_id WHERE p.event_id=? AND p.kind='advance' AND e.vendor_id IS NOT NULL GROUP BY e.vendor_id", eventId);
  adv.forEach((a) => { const x = m.get(a.vendor_id); if (x) x.advance = a.n; });
  return m;
}
function shape(v, stats, acts, fin) {
  const base = ser('vendors', v);
  const st = stats.get(v.id) || { billed: 0, paid: 0, outstanding: 0, advance: 0, bills: 0 };
  const out = { ...base, activities: acts.filter((a) => a.vendor_id === v.id).map((a) => ({ id: a.activity_id, name: a.name })) };
  if (!fin) { delete out.agreed_amount; return out; }
  return { ...out, billed: fromMinor(st.billed), paid: fromMinor(st.paid), outstanding: fromMinor(st.outstanding), advance_paid: fromMinor(st.advance), bill_count: st.bills };
}
const links = (eventId) => all('SELECT va.vendor_id, va.activity_id, a.name FROM vendor_activities va JOIN activities a ON a.id=va.activity_id WHERE a.event_id=?', eventId);

r.get('/events/:eventId/vendors', h((req, res) => {
  const c = ctxEvent(req, req.params.eventId);
  const stats = vendorStats(c.ev.id), acts = links(c.ev.id), fin = showFinancials(c);
  const q = `%${(req.query.q || '').toString()}%`;
  const rows = all('SELECT * FROM vendors WHERE event_id=? AND (name LIKE ? OR category LIKE ? OR services LIKE ?) ORDER BY name', c.ev.id, q, q, q);
  res.json({ items: rows.map((v) => shape(v, stats, acts, fin)), total: rows.length });
}));

r.post('/events/:eventId/vendors', h((req, res) => {
  const c = ctxEvent(req, req.params.eventId);
  const { activity_ids, ...b } = vendorBody.parse(req.body);
  if (!c.member.isAdmin) b.agreed_amount = 0;
  const id = tx(() => {
    const vid = insert('vendors', { ...b, agreed_amount: toMinor(b.agreed_amount), event_id: c.ev.id, created_by: req.user.id });
    (activity_ids || []).forEach((a) => { if (get('SELECT 1 AS x FROM activities WHERE id=? AND event_id=?', a, c.ev.id)) run('INSERT OR IGNORE INTO vendor_activities VALUES (?,?)', vid, a); });
    audit(req, c.ev.id, 'vendor', vid, 'create', null, { name: b.name });
    return vid;
  });
  res.status(201).json(shape(get('SELECT * FROM vendors WHERE id=?', id), vendorStats(c.ev.id), links(c.ev.id), showFinancials(c)));
}));

r.get('/vendors/:vendorId', h((req, res) => {
  const c = ctxVendor(req, req.params.vendorId);
  const fin = showFinancials(c);
  const out = shape(c.vendor, vendorStats(c.ev.id), links(c.ev.id), fin);
  const history = fin ? expensesWithPayments(c.ev.id, 'AND e.vendor_id=?', [c.vendor.id]).map(expenseOut) : [];
  const payments = fin ? all(`SELECT p.*, e.title AS expense_title FROM payments p JOIN expenses e ON e.id=p.expense_id WHERE e.vendor_id=? ORDER BY p.paid_on DESC`, c.vendor.id).map((p) => ({ ...p, amount: p.amount / 100 })) : [];
  const docs = all('SELECT id,name,mime,size,kind,created_at FROM documents WHERE vendor_id=?', c.vendor.id);
  res.json({ ...out, expenses: history, payments, documents: docs });
}));

r.put('/vendors/:vendorId', h((req, res) => {
  const c = ctxVendor(req, req.params.vendorId);
  const { activity_ids, ...b } = vendorBody.partial().parse(req.body);
  if (!c.member.isAdmin) {
    if (c.vendor.created_by !== req.user.id) {
      const mine = all('SELECT 1 AS x FROM vendor_activities va JOIN activities a ON a.id=va.activity_id LEFT JOIN activity_members am ON am.activity_id=a.id WHERE va.vendor_id=? AND (a.responsible_id=? OR am.user_id=?)', c.vendor.id, req.user.id, req.user.id);
      if (!mine.length) throw forbidden('You can only update vendors linked to your activities');
    }
    delete b.agreed_amount;
  }
  if (b.agreed_amount !== undefined) b.agreed_amount = toMinor(b.agreed_amount);
  tx(() => {
    if (Object.keys(b).length) update('vendors', c.vendor.id, b);
    if (activity_ids) {
      run('DELETE FROM vendor_activities WHERE vendor_id=?', c.vendor.id);
      activity_ids.forEach((a) => { if (get('SELECT 1 AS x FROM activities WHERE id=? AND event_id=?', a, c.ev.id)) run('INSERT OR IGNORE INTO vendor_activities VALUES (?,?)', c.vendor.id, a); });
    }
    audit(req, c.ev.id, 'vendor', c.vendor.id, 'update', ser('vendors', c.vendor), b);
  });
  res.json(shape(get('SELECT * FROM vendors WHERE id=?', c.vendor.id), vendorStats(c.ev.id), links(c.ev.id), showFinancials(c)));
}));

r.delete('/vendors/:vendorId', h((req, res) => {
  const c = ctxVendor(req, req.params.vendorId); requireAdmin(c);
  tx(() => { audit(req, c.ev.id, 'vendor', c.vendor.id, 'delete', { name: c.vendor.name }, null); run('DELETE FROM vendors WHERE id=?', c.vendor.id); });
  res.json({ ok: true });
}));

export default r;
