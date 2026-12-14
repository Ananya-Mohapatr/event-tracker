import { all, get } from './db.js';
import { eventSummary, expensesWithPayments, computeAlerts, readiness } from './finance.js';
import { fromMinor, spreadsheetSafe, today, pct } from './util.js';

const M = fromMinor;

export function collect(ev, settings, opt = {}) {
  const { from, to, activity_id } = opt;
  const sm = eventSummary(ev, settings);
  let acts = all('SELECT a.*, u.name AS responsible_name FROM activities a LEFT JOIN users u ON u.id=a.responsible_id WHERE a.event_id=? ORDER BY a.id', ev.id);
  if (activity_id) acts = acts.filter((a) => a.id === Number(activity_id));
  const ids = new Set(acts.map((a) => a.id));
  const inRange = (d) => (!from || d >= from) && (!to || d <= to);
  const exps = expensesWithPayments(ev.id).filter((e) => ids.has(e.activity_id) && inRange(e.expense_date));
  const eids = new Set(exps.map((e) => e.id));
  const pays = all(`SELECT p.*, e.title AS expense_title, a.name AS activity_name, e.activity_id AS activity_id, COALESCE(v.name,e.payee) AS vendor, u.name AS by_name
     FROM payments p JOIN expenses e ON e.id=p.expense_id JOIN activities a ON a.id=e.activity_id LEFT JOIN vendors v ON v.id=e.vendor_id LEFT JOIN users u ON u.id=p.added_by
     WHERE p.event_id=? ORDER BY p.paid_on, p.id`, ev.id).filter((p) => inRange(p.paid_on) && (!activity_id || ids.has(p.activity_id)));
  const sums = new Map(sm.activity_summaries.map((s) => [s.id, s]));
  const vendors = all('SELECT * FROM vendors WHERE event_id=?', ev.id);
  const tasks = all('SELECT t.*, a.name AS activity_name, u.name AS assignee_name FROM tasks t JOIN activities a ON a.id=t.activity_id LEFT JOIN users u ON u.id=t.assignee_id WHERE t.event_id=? ORDER BY t.id', ev.id).filter((t) => ids.has(t.activity_id));
  const items = all('SELECT i.*, a.name AS activity_name, u.name AS responsible_name FROM required_items i JOIN activities a ON a.id=i.activity_id LEFT JOIN users u ON u.id=i.responsible_id WHERE i.event_id=?', ev.id).filter((i) => ids.has(i.activity_id));
  const members = all('SELECT * FROM event_members WHERE event_id=?', ev.id);
  const revisions = all('SELECT br.*, u.name AS user_name FROM budget_revisions br LEFT JOIN users u ON u.id=br.user_id WHERE br.event_id=? ORDER BY br.id', ev.id);
  const audit = all('SELECT * FROM audit_logs WHERE event_id=? ORDER BY id DESC LIMIT 2000', ev.id);
  return { ev, sm, acts, sums, exps, pays, vendors, tasks, items, members, revisions, audit, settings, from, to };
}

// Each sheet: {name, columns:[{header,key,width,type?}], rows:[...]}
export function buildSheets(D) {
  const { ev, sm, acts, sums, exps, pays, vendors, tasks, items, members, revisions, audit } = D;
  const yn = (b) => (b ? 'Yes' : 'No');
  const expSheet = {
    name: 'Expense Register',
    columns: [
      { header: 'ID', key: 'id', width: 7 }, { header: 'Date', key: 'date', width: 12 }, { header: 'Activity', key: 'activity', width: 24 },
      { header: 'Title', key: 'title', width: 30 }, { header: 'Category', key: 'category', width: 18 }, { header: 'Vendor/Payee', key: 'vendor', width: 22 },
      { header: 'Bill No', key: 'bill', width: 14 }, { header: 'Amount', key: 'amount', width: 14, type: 'money' }, { header: 'Tax', key: 'tax', width: 12, type: 'money' },
      { header: 'Discount', key: 'discount', width: 12, type: 'money' }, { header: 'Total', key: 'total', width: 14, type: 'money' },
      { header: 'Paid', key: 'paid', width: 14, type: 'money' }, { header: 'Pending', key: 'pending', width: 14, type: 'money' },
      { header: 'Payment Status', key: 'status', width: 16 }, { header: 'Approval', key: 'approval', width: 12 }, { header: 'Due Date', key: 'due', width: 12 },
      { header: 'Counted', key: 'counted', width: 10 }, { header: 'Added By', key: 'by', width: 18 }, { header: 'Bill Attached', key: 'bill_attached', width: 12 },
    ],
    rows: exps.map((e) => ({ id: e.id, date: e.expense_date, activity: e.activity_name, title: e.title, category: e.category, vendor: e.vendor_name || e.payee, bill: e.bill_number,
      amount: M(e.amount), tax: M(e.tax), discount: M(e.discount), total: M(e.total), paid: M(e.paid), pending: M(e.pending), status: e.payment_status, approval: e.approval_status,
      due: e.due_date, counted: yn(e.counts), by: e.added_by_name, bill_attached: yn(e.doc_count > 0) })),
  };
  const alloc = {
    name: 'Budget Allocation',
    columns: [
      { header: 'Activity', key: 'name', width: 28 }, { header: 'Category', key: 'category', width: 20 }, { header: 'Expected', key: 'expected', width: 14, type: 'money' },
      { header: 'Allocated', key: 'allocated', width: 14, type: 'money' }, { header: 'Actual Expense', key: 'actual', width: 16, type: 'money' },
      { header: 'Paid', key: 'paid', width: 14, type: 'money' }, { header: 'Outstanding', key: 'outstanding', width: 14, type: 'money' },
      { header: 'Remaining', key: 'remaining', width: 14, type: 'money' }, { header: 'Utilization %', key: 'util', width: 14, type: 'pct' },
    ],
    rows: acts.map((a) => { const s = sums.get(a.id); return { name: a.name, category: a.category, expected: M(a.expected_budget), allocated: M(a.allocated_budget), actual: M(s.actual_expense), paid: M(s.amount_paid), outstanding: M(s.outstanding), remaining: M(s.remaining_budget), util: s.utilization / 100 }; }),
    formulas: { // live formulas that reference the Expense Register
      actual: (r) => `SUMIFS('Expense Register'!$K:$K,'Expense Register'!$C:$C,$A${r},'Expense Register'!$Q:$Q,"Yes")`,
      paid: (r) => `SUMIFS('Expense Register'!$L:$L,'Expense Register'!$C:$C,$A${r},'Expense Register'!$Q:$Q,"Yes")`,
      outstanding: (r) => `SUMIFS('Expense Register'!$M:$M,'Expense Register'!$C:$C,$A${r},'Expense Register'!$Q:$Q,"Yes")`,
      remaining: (r) => `D${r}-E${r}`,
      util: (r) => `IFERROR(E${r}/D${r},0)`,
    },
    totals: ['expected', 'allocated', 'actual', 'paid', 'outstanding', 'remaining'],
  };
  const payments = {
    name: 'Payment Register',
    columns: [
      { header: 'ID', key: 'id', width: 7 }, { header: 'Date', key: 'date', width: 12 }, { header: 'Type', key: 'kind', width: 10 }, { header: 'Expense', key: 'expense', width: 30 },
      { header: 'Activity', key: 'activity', width: 24 }, { header: 'Vendor', key: 'vendor', width: 22 }, { header: 'Amount', key: 'amount', width: 14, type: 'money' },
      { header: 'Mode', key: 'mode', width: 14 }, { header: 'Reference', key: 'ref', width: 20 }, { header: 'Notes', key: 'notes', width: 30 }, { header: 'Recorded By', key: 'by', width: 18 },
    ],
    rows: pays.map((p) => ({ id: p.id, date: p.paid_on, kind: p.kind, expense: p.expense_title, activity: p.activity_name, vendor: p.vendor, amount: M(p.kind === 'refund' ? -p.amount : p.amount), mode: p.mode, ref: p.reference, notes: p.notes, by: p.by_name })),
    totals: ['amount'],
  };
  const outstanding = {
    name: 'Outstanding Payments',
    columns: [
      { header: 'Expense', key: 'title', width: 30 }, { header: 'Activity', key: 'activity', width: 24 }, { header: 'Vendor', key: 'vendor', width: 22 },
      { header: 'Total', key: 'total', width: 14, type: 'money' }, { header: 'Paid', key: 'paid', width: 14, type: 'money' }, { header: 'Pending', key: 'pending', width: 14, type: 'money' },
      { header: 'Due Date', key: 'due', width: 12 }, { header: 'Status', key: 'status', width: 16 },
    ],
    rows: exps.filter((e) => e.counts && e.pending > 0).map((e) => ({ title: e.title, activity: e.activity_name, vendor: e.vendor_name || e.payee, total: M(e.total), paid: M(e.paid), pending: M(e.pending), due: e.due_date, status: e.payment_status })),
    totals: ['total', 'paid', 'pending'],
  };
  const summary = {
    name: 'Event Summary', kv: true,
    rows: [
      ['Event', ev.name], ['Type', ev.type], ['Status', ev.status], ['Start', ev.start_date], ['End', ev.end_date], ['Location', ev.location], ['Currency', ev.currency],
      ['Guests', ev.guests], [],
      ['Total Budget', M(sm.total_budget), 'money'], ['Total Allocated', "SUBTOTAL(109,'Budget Allocation'!D:D)", 'money-f', M(sm.total_allocated)],
      ['Unallocated', 'B10-B11', 'money-f', M(sm.unallocated_budget)],
      ['Actual Expenses', "SUBTOTAL(109,'Budget Allocation'!E:E)", 'money-f', M(sm.total_expenses)],
      ['Total Paid', "SUBTOTAL(109,'Budget Allocation'!F:F)", 'money-f', M(sm.total_paid)],
      ['Outstanding', "SUBTOTAL(109,'Budget Allocation'!G:G)", 'money-f', M(sm.outstanding)],
      ['Remaining Budget', 'B10-B13', 'money-f', M(sm.remaining_budget)],
      ['Budget Utilization', 'IFERROR(B13/B10,0)', 'pct-f', sm.utilization / 100],
      ['Allocation %', 'IFERROR(B11/B10,0)', 'pct-f', sm.allocation_pct / 100],
      ['Payment %', 'IFERROR(B14/B13,0)', 'pct-f', sm.payment_pct / 100],
      ['Activities', sm.activities_total], ['Completed Activities', sm.activities_completed], ['Over-budget Activities', sm.activities_over_budget],
      ['Task Completion', sm.task_completion / 100, 'pct'],
      ['Generated', new Date().toISOString()],
    ],
  };
  const activities = {
    name: 'Activity Details',
    columns: [
      { header: 'Activity', key: 'name', width: 28 }, { header: 'Category', key: 'category', width: 18 }, { header: 'Status', key: 'status', width: 14 }, { header: 'Priority', key: 'priority', width: 10 },
      { header: 'Responsible', key: 'resp', width: 20 }, { header: 'Start', key: 'start', width: 12 }, { header: 'End', key: 'end', width: 12 }, { header: 'Vendor', key: 'vendor', width: 20 },
      { header: 'Location', key: 'location', width: 20 }, { header: 'Task Completion %', key: 'tp', width: 16, type: 'pct' }, { header: 'Tasks Done', key: 'td', width: 11 }, { header: 'Tasks Total', key: 'tt', width: 11 },
    ],
    rows: acts.map((a) => { const s = sums.get(a.id); return { name: a.name, category: a.category, status: a.status, priority: a.priority, resp: a.responsible_name, start: a.start_date, end: a.end_date, vendor: a.vendor_name, location: a.location, tp: s.task_completion / 100, td: s.tasks_completed, tt: s.tasks_total }; }),
  };
  const vendorSheet = {
    name: 'Vendor Details',
    columns: [
      { header: 'Vendor', key: 'name', width: 24 }, { header: 'Category', key: 'category', width: 16 }, { header: 'Contact', key: 'contact', width: 18 }, { header: 'Phone', key: 'phone', width: 16 }, { header: 'Email', key: 'email', width: 24 },
      { header: 'Status', key: 'status', width: 12 }, { header: 'Agreed Amount', key: 'agreed', width: 15, type: 'money' }, { header: 'Billed', key: 'billed', width: 14, type: 'money' },
      { header: 'Paid', key: 'paid', width: 14, type: 'money' }, { header: 'Outstanding', key: 'out', width: 14, type: 'money' }, { header: 'Rating', key: 'rating', width: 8 },
    ],
    rows: vendors.map((v) => {
      const ve = exps.filter((e) => e.vendor_id === v.id && e.counts);
      return { name: v.name, category: v.category, contact: v.contact_person, phone: v.phone, email: v.email, status: v.status, agreed: M(v.agreed_amount),
        billed: M(ve.reduce((s, e) => s + e.total, 0)), paid: M(ve.reduce((s, e) => s + e.paid, 0)), out: M(ve.reduce((s, e) => s + e.pending, 0)), rating: v.rating };
    }),
  };
  const taskSheet = {
    name: 'Task Tracker',
    columns: [
      { header: 'Task', key: 'name', width: 32 }, { header: 'Activity', key: 'activity', width: 24 }, { header: 'Assignee', key: 'assignee', width: 20 }, { header: 'Status', key: 'status', width: 14 },
      { header: 'Priority', key: 'priority', width: 10 }, { header: 'Start', key: 'start', width: 12 }, { header: 'Due', key: 'due', width: 12 }, { header: 'Completed At', key: 'done', width: 20 },
    ],
    rows: tasks.map((t) => ({ name: t.name, activity: t.activity_name, assignee: t.assignee_name, status: t.status, priority: t.priority, start: t.start_date, due: t.due_date, done: t.completed_at })),
  };
  const team = {
    name: 'Team Members',
    columns: [{ header: 'Name', key: 'name', width: 24 }, { header: 'Email', key: 'email', width: 30 }, { header: 'Role', key: 'role', width: 10 }, { header: 'Status', key: 'status', width: 10 }, { header: 'Active', key: 'active', width: 8 }],
    rows: members.map((m) => ({ name: m.name, email: m.email, role: m.role, status: m.status, active: yn(m.active) })),
  };
  const itemSheet = {
    name: 'Required Items',
    columns: [
      { header: 'Item', key: 'name', width: 26 }, { header: 'Activity', key: 'activity', width: 24 }, { header: 'Required', key: 'req', width: 10 }, { header: 'Available', key: 'avail', width: 10 },
      { header: 'Status', key: 'status', width: 12 }, { header: 'Responsible', key: 'resp', width: 20 }, { header: 'Expected Cost', key: 'ec', width: 14, type: 'money' }, { header: 'Actual Cost', key: 'ac', width: 14, type: 'money' }, { header: 'Notes', key: 'notes', width: 30 },
    ],
    rows: items.map((i) => ({ name: i.name, activity: i.activity_name, req: i.qty_required, avail: i.qty_available, status: i.purchase_status, resp: i.responsible_name, ec: M(i.expected_cost), ac: M(i.actual_cost), notes: i.notes })),
  };
  const revSheet = {
    name: 'Budget Modification History',
    columns: [
      { header: 'Date', key: 'date', width: 22 }, { header: 'Activity', key: 'activity', width: 26 }, { header: 'Type', key: 'kind', width: 14 }, { header: 'Previous', key: 'prev', width: 14, type: 'money' },
      { header: 'New', key: 'new', width: 14, type: 'money' }, { header: 'Change', key: 'delta', width: 14, type: 'money' }, { header: 'Reason', key: 'reason', width: 30 }, { header: 'By', key: 'by', width: 18 },
    ],
    rows: revisions.map((r) => ({ date: r.created_at, activity: r.activity_name || '(Event total)', kind: r.kind, prev: M(r.previous), new: M(r.new_value), delta: M(r.delta), reason: r.reason, by: r.user_name })),
  };
  const auditSheet = {
    name: 'Audit Log',
    columns: [{ header: 'When', key: 'when', width: 24 }, { header: 'User', key: 'user', width: 20 }, { header: 'Entity', key: 'entity', width: 16 }, { header: 'ID', key: 'id', width: 8 }, { header: 'Action', key: 'action', width: 14 }, { header: 'Before', key: 'before', width: 40 }, { header: 'After', key: 'after', width: 40 }],
    rows: audit.map((a) => ({ when: a.created_at, user: a.user_name, entity: a.entity, id: a.entity_id, action: a.action, before: a.before, after: a.after })),
  };
  return [summary, alloc, activities, expSheet, payments, outstanding, vendorSheet, taskSheet, team, itemSheet, revSheet, auditSheet];
}

const MONEY_FMT = '#,##0.00;[Red]-#,##0.00';
export async function buildWorkbook(D) {
  const ExcelJS = (await import('exceljs')).default; // loaded lazily to keep startup fast
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Event Tracker'; wb.created = new Date();
  for (const sh of buildSheets(D)) {
    const ws = wb.addWorksheet(sh.name.slice(0, 31));
    if (sh.kv) {
      ws.columns = [{ width: 26 }, { width: 24 }];
      sh.rows.forEach((row, i) => {
        const [k, v, type, result] = row;
        const r = ws.getRow(i + 1);
        r.getCell(1).value = k; r.getCell(1).font = { bold: true };
        if (type && type.endsWith('-f')) r.getCell(2).value = { formula: v, result };
        else r.getCell(2).value = typeof v === 'string' ? spreadsheetSafe(v) : v;
        if (type?.startsWith('money')) r.getCell(2).numFmt = MONEY_FMT;
        if (type?.startsWith('pct')) r.getCell(2).numFmt = '0.00%';
      });
      ws.getCell('A1').font = { bold: true, size: 14 };
      continue;
    }
    ws.columns = sh.columns.map((c) => ({ header: c.header, key: c.key, width: c.width }));
    const head = ws.getRow(1);
    head.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    head.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F4E79' } };
    ws.views = [{ state: 'frozen', ySplit: 1 }];
    sh.rows.forEach((row, i) => {
      const clean = Object.fromEntries(Object.entries(row).map(([k, v]) => [k, spreadsheetSafe(v)]));
      const r = ws.addRow(clean);
      if (sh.formulas) sh.columns.forEach((c, ci) => { if (sh.formulas[c.key]) r.getCell(ci + 1).value = { formula: sh.formulas[c.key](i + 2), result: row[c.key] }; });
    });
    sh.columns.forEach((c, ci) => {
      const col = ws.getColumn(ci + 1);
      if (c.type === 'money') col.numFmt = MONEY_FMT;
      if (c.type === 'pct') col.numFmt = '0.00%';
    });
    ws.getRow(1).numFmt = '@';
    if (sh.rows.length) {
      ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: sh.rows.length + 1, column: sh.columns.length } };
      if (sh.totals) {
        const tr = ws.addRow({});
        tr.getCell(1).value = 'TOTAL'; tr.font = { bold: true };
        sh.totals.forEach((k) => {
          const ci = sh.columns.findIndex((c) => c.key === k) + 1;
          const letter = ws.getColumn(ci).letter;
          tr.getCell(ci).value = { formula: `SUBTOTAL(109,${letter}2:${letter}${sh.rows.length + 1})`, result: sh.rows.reduce((s, r) => s + (Number(r[k]) || 0), 0) };
          tr.getCell(ci).numFmt = MONEY_FMT;
        });
      }
    }
  }
  return wb;
}

const csvCell = (v) => {
  v = spreadsheetSafe(v);
  if (v === null || v === undefined) return '';
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export function buildCsv(D, sheetName = 'Expense Register') {
  const sh = buildSheets(D).find((s) => s.name.toLowerCase() === String(sheetName).toLowerCase()) || buildSheets(D)[3];
  if (sh.kv) return sh.rows.filter((r) => r.length).map((r) => [r[0], r[3] ?? r[1]].map(csvCell).join(',')).join('\r\n');
  const lines = [sh.columns.map((c) => csvCell(c.header)).join(',')];
  sh.rows.forEach((r) => lines.push(sh.columns.map((c) => csvCell(r[c.key])).join(',')));
  return '﻿' + lines.join('\r\n');
}

// ---------- PDF ----------
export async function buildPdf(D, stream) {
  const PDFDocument = (await import('pdfkit')).default;
  const { ev, sm, acts, sums, exps, pays, tasks, settings } = D;
  const cur = ev.currency;
  const fmt = (m) => `${cur} ${M(m).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const doc = new PDFDocument({ size: 'A4', margin: 40, bufferPages: true, info: { Title: `${ev.name} - Financial Report` } });
  doc.pipe(stream);
  const W = doc.page.width - 80;
  const ensure = (h2) => { if (doc.y + h2 > doc.page.height - 60) doc.addPage(); };
  const H = (t) => { ensure(60); doc.moveDown(0.8).fontSize(13).fillColor('#1f4e79').font('Helvetica-Bold').text(t).moveDown(0.3); doc.fillColor('#222').font('Helvetica').fontSize(9.5); };
  const kv = (k, v) => { ensure(14); const y = doc.y; doc.font('Helvetica-Bold').text(k, 40, y, { width: 160 }); doc.font('Helvetica').text(String(v ?? '—'), 200, y, { width: W - 160 }); };
  const table = (cols, rows) => {
    const total = cols.reduce((s, c) => s + c.w, 0);
    const widths = cols.map((c) => (c.w / total) * W);
    const draw = (cells, bold, fill) => {
      const heights = cells.map((c, i) => doc.heightOfString(String(c ?? ''), { width: widths[i] - 6 }));
      const rh = Math.max(...heights) + 6;
      ensure(rh);
      const y = doc.y;
      if (fill) doc.rect(40, y, W, rh).fill(fill).fillColor(bold ? '#fff' : '#222');
      let x = 40;
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5).fillColor(bold ? '#fff' : '#222');
      cells.forEach((c, i) => { doc.text(String(c ?? ''), x + 3, y + 3, { width: widths[i] - 6, align: cols[i].right ? 'right' : 'left' }); x += widths[i]; });
      doc.y = y + rh;
      doc.fillColor('#222').font('Helvetica').fontSize(9.5);
    };
    draw(cols.map((c) => c.h), true, '#1f4e79');
    if (!rows.length) { doc.text('No records.', 43); return; }
    rows.forEach((r, i) => draw(r, false, i % 2 ? '#f3f6fa' : null));
  };

  doc.fontSize(20).fillColor('#1f4e79').font('Helvetica-Bold').text(ev.name);
  doc.fontSize(10).fillColor('#555').font('Helvetica').text(`Event Financial Report  •  Generated ${new Date().toLocaleString()}${D.from || D.to ? `  •  Range: ${D.from || '…'} to ${D.to || '…'}` : ''}`);
  doc.fillColor('#222').fontSize(9.5);

  H('Event details');
  kv('Type', ev.type); kv('Status', ev.status); kv('Dates', `${ev.start_date || '—'} to ${ev.end_date || '—'}`); kv('Location', ev.location); kv('Guests', ev.guests); kv('Currency', cur);

  H('Overall budget');
  kv('Total budget', fmt(sm.total_budget)); kv('Allocated', `${fmt(sm.total_allocated)} (${sm.allocation_pct}%)`); kv('Unallocated', fmt(sm.unallocated_budget));
  kv('Actual expenses', fmt(sm.total_expenses)); kv('Paid', `${fmt(sm.total_paid)} (${sm.payment_pct}% of expenses)`); kv('Outstanding', fmt(sm.outstanding)); kv('Remaining budget', `${fmt(sm.remaining_budget)} (${sm.remaining_pct}%)`);
  ensure(30);
  const by = doc.y + 6;
  doc.rect(40, by, W, 14).fill('#e6eaf0');
  const color = settings.colors[sm.band];
  doc.rect(40, by, Math.min(W, (W * Math.min(sm.utilization, 100)) / 100), 14).fill(color);
  doc.fillColor('#222').text(`Budget utilization: ${sm.utilization}%`, 40, by + 20);
  doc.y = by + 38;

  H('Activity-wise allocation and expenses');
  table([{ h: 'Activity', w: 26 }, { h: 'Allocated', w: 16, right: true }, { h: 'Actual', w: 16, right: true }, { h: 'Remaining', w: 16, right: true }, { h: 'Util %', w: 8, right: true }, { h: 'Tasks', w: 8, right: true }],
    acts.map((a) => { const s = sums.get(a.id); return [a.name, fmt(a.allocated_budget), fmt(s.actual_expense), fmt(s.remaining_budget), `${s.utilization}%`, `${s.task_completion}%`]; }));

  H('Expense summary');
  const counted = exps.filter((e) => e.counts);
  table([{ h: 'Date', w: 11 }, { h: 'Expense', w: 28 }, { h: 'Activity', w: 20 }, { h: 'Total', w: 15, right: true }, { h: 'Paid', w: 14, right: true }, { h: 'Status', w: 12 }],
    counted.map((e) => [e.expense_date, e.title, e.activity_name, fmt(e.total), fmt(e.paid), e.payment_status]));
  doc.moveDown(0.3).font('Helvetica-Bold').text(`Total: ${fmt(counted.reduce((s, e) => s + e.total, 0))}`).font('Helvetica');

  H('Payment summary');
  table([{ h: 'Date', w: 12 }, { h: 'Type', w: 10 }, { h: 'Expense', w: 30 }, { h: 'Mode', w: 12 }, { h: 'Reference', w: 18 }, { h: 'Amount', w: 16, right: true }],
    pays.map((p) => [p.paid_on, p.kind, p.expense_title, p.mode, p.reference, fmt(p.kind === 'refund' ? -p.amount : p.amount)]));

  H('Outstanding amounts');
  table([{ h: 'Expense', w: 34 }, { h: 'Vendor', w: 22 }, { h: 'Due', w: 14 }, { h: 'Pending', w: 18, right: true }],
    counted.filter((e) => e.pending > 0).map((e) => [e.title, e.vendor_name || e.payee, e.due_date, fmt(e.pending)]));

  H('Activity progress and pending tasks');
  table([{ h: 'Task', w: 36 }, { h: 'Activity', w: 24 }, { h: 'Assignee', w: 18 }, { h: 'Due', w: 12 }, { h: 'Status', w: 12 }],
    tasks.filter((t) => !['completed', 'cancelled'].includes(t.status)).map((t) => [t.name, t.activity_name, t.assignee_name, t.due_date, t.status]));

  H('Important alerts');
  const alerts = computeAlerts(ev, sm, settings);
  if (!alerts.length) doc.text('No active alerts.');
  alerts.forEach((a) => { ensure(14); doc.text(`• [${a.severity.toUpperCase()}] ${a.message}`); });

  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(i);
    doc.fontSize(8).fillColor('#888').text(`Page ${i + 1} of ${range.count}`, 40, doc.page.height - 30, { align: 'center', width: W, lineBreak: false });
  }
  doc.end();
}

export { readiness, pct, today, get };
