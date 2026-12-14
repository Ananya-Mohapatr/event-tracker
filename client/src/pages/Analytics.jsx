import { useState } from 'react';
import { PieChart, Pie, Cell, Tooltip, ResponsiveContainer, BarChart, Bar, XAxis, YAxis, CartesianGrid, Legend } from 'recharts';
import { saveBlob } from '../api.js';
import { useEvent } from '../store.jsx';
import { useFetch, Async, Stat, useToast, money, qs, label, PALETTE, today, Empty } from '../ui.jsx';
import { PieBox, BarsBox, LineBox } from './Dashboard.jsx';
import { useCategories, useMembers } from '../components.jsx';

export default function Analytics() {
  const { eid, cur, canReports, isAdmin, perms } = useEvent();
  const toast = useToast();
  const [f, setF] = useState({ activity_id: '', from: '', to: '', category: '', vendor_id: '', member_id: '', payment_status: '', group: 'week' });
  const res = useFetch(canReports ? `/api/events/${eid}/analytics${qs(f)}` : null, [eid, JSON.stringify(f)]);
  const acts = useFetch(`/api/events/${eid}/activities`, [eid]);
  const vendors = useFetch(`/api/events/${eid}/vendors`, [eid]);
  const cats = useCategories();
  const { options } = useMembers(eid);
  const [rep, setRep] = useState({ from: '', to: '' });
  const canExport = isAdmin || perms.export;
  if (!canReports) return <Empty title="Restricted">You do not have permission to view analytics and reports for this event.</Empty>;
  const set = (k, v) => setF({ ...f, [k]: v });
  const exp = (format, sheet) => saveBlob(`/api/events/${eid}/reports/export`, { format, sheet, from: rep.from || undefined, to: rep.to || undefined }).catch((e) => toast(e.message, 'error'));
  return (<>
    <div className="page-head"><div><h1>Analytics & Reports</h1><p className="muted">Charts update live as filters or underlying records change.</p></div></div>
    <div className="filters">
      <select value={f.activity_id} onChange={(e) => set('activity_id', e.target.value)} aria-label="Activity"><option value="">All activities</option>{(acts.data?.items || []).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>
      <select value={f.category} onChange={(e) => set('category', e.target.value)} aria-label="Category"><option value="">All categories</option>{cats.map((c) => <option key={c}>{c}</option>)}</select>
      <select value={f.vendor_id} onChange={(e) => set('vendor_id', e.target.value)} aria-label="Vendor"><option value="">All vendors</option>{(vendors.data?.items || []).map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select>
      <select value={f.member_id} onChange={(e) => set('member_id', e.target.value)} aria-label="Team member"><option value="">All members</option>{options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
      <select value={f.payment_status} onChange={(e) => set('payment_status', e.target.value)} aria-label="Payment status"><option value="">Any payment status</option>{['not_paid', 'partially_paid', 'fully_paid', 'overdue', 'refunded'].map((s) => <option key={s} value={s}>{label(s)}</option>)}</select>
      <input type="date" value={f.from} onChange={(e) => set('from', e.target.value)} aria-label="From" /><input type="date" value={f.to} onChange={(e) => set('to', e.target.value)} aria-label="To" />
      <select value={f.group} onChange={(e) => set('group', e.target.value)} aria-label="Trend grouping"><option value="week">Weekly trend</option><option value="month">Monthly trend</option></select>
      <button className="btn" onClick={() => setF({ activity_id: '', from: '', to: '', category: '', vendor_id: '', member_id: '', payment_status: '', group: 'week' })}>Reset</button>
    </div>
    <Async res={res}>{(d) => (<>
      <div className="stats"><Stat title="Expenses in view" value={money(d.totals.expenses, cur)} sub={`${d.totals.count} bills`} /><Stat title="Paid" value={money(d.totals.paid, cur)} tone="green" /><Stat title="Outstanding" value={money(d.totals.outstanding, cur)} tone={d.totals.outstanding > 0 ? 'red' : 'green'} /></div>
      <div className="grid g2">
        <div className="card"><h3>Budget allocation</h3><PieBox data={d.allocation} cur={cur} /></div>
        <div className="card"><h3>Activity-wise expenses</h3><PieBox data={d.expense_by_activity} cur={cur} /></div>
        <div className="card"><h3>Budget vs actual</h3><BarsBox data={d.budget_vs_actual} keys={[['allocated', 'Allocated', '#2f6fb3'], ['actual', 'Actual', '#c9533d']]} cur={cur} /></div>
        <div className="card"><h3>Paid vs outstanding</h3><BarsBox data={d.paid_vs_outstanding} keys={[['paid', 'Paid', '#2e9e5b'], ['outstanding', 'Outstanding', '#e0a100']]} cur={cur} /></div>
        <div className="card"><h3>Activity completion (task %)</h3><BarsBox data={d.activity_completion} keys={[['completion', 'Completion %', '#7b5ea7']]} /></div>
        <div className="card"><h3>Budget utilization comparison (%)</h3><BarsBox data={d.utilization} keys={[['utilization', 'Utilization %', '#1c9a9a']]} /></div>
        <div className="card"><h3>{f.group === 'month' ? 'Monthly' : 'Weekly'} expense trend</h3><LineBox data={d.trend} cur={cur} /></div>
        <div className="card"><h3>Task status</h3><PieBox data={d.task_status.map((x) => ({ ...x, name: label(x.name) }))} /></div>
        <div className="card"><h3>Vendor-wise expenses</h3><BarsBox data={d.by_vendor.slice(0, 10)} keys={[['value', 'Expense', '#d4709b']]} cur={cur} layout="vertical" /></div>
        <div className="card"><h3>Category-wise expenses</h3><BarsBox data={d.by_category} keys={[['value', 'Expense', '#8a6d3b']]} cur={cur} layout="vertical" /></div>
      </div></>)}</Async>
    {canExport && <div className="card" style={{ marginTop: 16 }}>
      <h2>Export reports</h2>
      <p className="muted">Excel workbook (12 sheets with live formulas, filters and totals), CSV of any sheet, or a formatted PDF financial report. Optionally limit expenses and payments to a date range.</p>
      <div className="filters"><label className="row">From <input type="date" value={rep.from} onChange={(e) => setRep({ ...rep, from: e.target.value })} /></label><label className="row">To <input type="date" value={rep.to} onChange={(e) => setRep({ ...rep, to: e.target.value })} /></label></div>
      <div className="row"><button className="btn primary" onClick={() => exp('xlsx')}>Download Excel (.xlsx)</button><button className="btn primary" onClick={() => exp('pdf')}>Download PDF report</button>
        <select aria-label="CSV sheet" value="" onChange={(e) => e.target.value && exp('csv', e.target.value)} style={{ width: 'auto' }}><option value="">Download CSV…</option>{['Expense Register', 'Payment Register', 'Budget Allocation', 'Outstanding Payments', 'Activity Details', 'Vendor Details', 'Task Tracker', 'Team Members', 'Required Items', 'Budget Modification History', 'Audit Log'].map((s) => <option key={s}>{s}</option>)}</select></div>
    </div>}
  </>);
}
