import { Router } from 'express';
import { z } from 'zod';
import { h, forbidden, today } from '../util.js';
import { ctxEvent, ctxActivity, audit, showFinancials } from '../core.js';
import { eventSummary, readiness, computeAlerts, expensesWithPayments } from '../finance.js';
import { summaryOut, expenseOut } from '../shape.js';
import { analytics } from '../analytics.js';
import { collect, buildWorkbook, buildCsv, buildPdf } from '../export.js';

const r = Router();
const exportBody = z.object({
  format: z.enum(['xlsx', 'csv', 'pdf']).default('xlsx'), sheet: z.string().max(60).optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(), activity_id: z.coerce.number().int().optional(),
});

function requireReports(c) { if (!c.member.isAdmin && !(c.member.perms.viewReports && c.member.perms.viewFinancials)) throw forbidden('You do not have access to reports'); }

r.get('/events/:eventId/reports/summary', h((req, res) => {
  const c = ctxEvent(req, req.params.eventId); requireReports(c);
  const sm = eventSummary(c.ev, c.settings);
  res.json({ summary: summaryOut(sm), readiness: readiness(c.ev, sm, c.settings), alerts: computeAlerts(c.ev, sm, c.settings) });
}));
r.get('/events/:eventId/reports/expenses', h((req, res) => {
  const c = ctxEvent(req, req.params.eventId); requireReports(c);
  const { from, to } = req.query;
  const list = expensesWithPayments(c.ev.id).filter((e) => (!from || e.expense_date >= from) && (!to || e.expense_date <= to));
  res.json({ items: list.map(expenseOut), total: list.length });
}));
r.get('/events/:eventId/reports/budget', h((req, res) => {
  const c = ctxEvent(req, req.params.eventId); requireReports(c);
  res.json(summaryOut(eventSummary(c.ev, c.settings)));
}));

r.get('/events/:eventId/analytics', h((req, res) => {
  const c = ctxEvent(req, req.params.eventId); requireReports(c);
  res.json(analytics(c.ev, c.settings, req.query));
}));

async function send(res, D, b, base) {
  const fname = `${base.replace(/[^a-z0-9]+/gi, '_')}_${today()}`;
  if (b.format === 'xlsx') {
    const wb = await buildWorkbook(D);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${fname}.xlsx"`);
    await wb.xlsx.write(res);
    return res.end();
  }
  if (b.format === 'csv') {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${fname}.csv"`);
    return res.send(buildCsv(D, b.sheet));
  }
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${fname}.pdf"`);
  await buildPdf(D, res);
}

r.post('/events/:eventId/reports/export', h(async (req, res) => {
  const c = ctxEvent(req, req.params.eventId);
  if (!c.member.isAdmin && !(c.member.perms.export && c.member.perms.viewFinancials)) throw forbidden('You do not have permission to export event data');
  const b = exportBody.parse(req.body || {});
  audit(req, c.ev.id, 'report', c.ev.id, 'export_' + b.format, null, { from: b.from, to: b.to });
  await send(res, collect(c.ev, c.settings, { from: b.from, to: b.to, activity_id: b.activity_id }), b, c.ev.name);
}));

r.post('/activities/:activityId/export', h(async (req, res) => {
  const c = ctxActivity(req, req.params.activityId);
  if (!c.member.isAdmin && !(c.member.perms.export && c.access.assigned)) throw forbidden('You do not have permission to export this activity');
  const b = exportBody.parse(req.body || {});
  audit(req, c.ev.id, 'report', c.act.id, 'export_activity_' + b.format, null, null);
  await send(res, collect(c.ev, c.settings, { from: b.from, to: b.to, activity_id: c.act.id }), b, `${c.ev.name}_${c.act.name}`);
}));

export default r;
