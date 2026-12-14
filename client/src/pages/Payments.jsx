import { useState } from 'react';
import { useEvent } from '../store.jsx';
import { useFetch, Async, Table, Stat, StatusBadge, Pager, Progress, money, fmtDate, label, qs, useDebounced } from '../ui.jsx';
import { ExpenseDetail } from './Expenses.jsx';

export default function Payments() {
  const { eid, cur } = useEvent();
  const [page, setPage] = useState(1), [kind, setKind] = useState(''), [vendor, setVendor] = useState('');
  const dv = useDebounced(vendor);
  const sum = useFetch(`/api/events/${eid}/payment-summary`, [eid]);
  const led = useFetch(`/api/events/${eid}/payments${qs({ kind, vendor: dv, page, limit: 25 })}`, [eid]);
  const [open, setOpen] = useState(null);
  return (<>
    <div className="page-head"><div><h1>Payments</h1><p className="muted">Cash actually paid — separate from expenses incurred. Advances are payments against a bill, never extra expenses.</p></div></div>
    <Async res={sum}>{(s) => (<>
      <div className="stats"><Stat title="Total bills (liability)" value={money(s.total_liability, cur)} /><Stat title="Paid" value={money(s.total_paid, cur)} tone="green" sub={`${s.payment_pct}% of liability`} /><Stat title="Outstanding" value={money(s.outstanding, cur)} tone={s.outstanding > 0 ? 'red' : 'green'} /><Stat title="Overdue bills" value={s.overdue.length} tone={s.overdue.length ? 'red' : 'green'} /></div>
      <div className="card"><Progress value={s.payment_pct} colors={{}} height={14} /></div>
      <div className="grid g2" style={{ marginTop: 16 }}>
        <div className="card"><h3>Overdue</h3>{s.overdue.length ? s.overdue.map((o) => <div key={o.id} className="side-list"><div className="row" style={{ justifyContent: 'space-between' }}><a href="#" onClick={(e) => { e.preventDefault(); setOpen(o.id); }}>{o.title}</a><b className="neg">{money(o.pending, cur)}</b></div><small>{o.vendor || ''} · due {fmtDate(o.due_date)}</small></div>) : <p className="muted">Nothing overdue.</p>}</div>
        <div className="card"><h3>Upcoming due</h3>{s.upcoming.length ? s.upcoming.map((o) => <div key={o.id} className="side-list"><div className="row" style={{ justifyContent: 'space-between' }}><a href="#" onClick={(e) => { e.preventDefault(); setOpen(o.id); }}>{o.title}</a><b>{money(o.pending, cur)}</b></div><small>{o.vendor || ''} · due {fmtDate(o.due_date)}</small></div>) : <p className="muted">No upcoming due dates.</p>}</div>
      </div>
    </>)}</Async>
    <div className="card" style={{ marginTop: 16 }}>
      <div className="row" style={{ justifyContent: 'space-between' }}><h2>Transaction history</h2>
        <div className="filters" style={{ margin: 0 }}><input placeholder="Vendor / payee" value={vendor} onChange={(e) => { setVendor(e.target.value); setPage(1); }} aria-label="Vendor filter" /><select value={kind} onChange={(e) => { setKind(e.target.value); setPage(1); }} aria-label="Type"><option value="">All types</option><option value="payment">Payments</option><option value="advance">Advances</option><option value="refund">Refunds</option></select></div></div>
      <Async res={led}>{(d) => (<>
        <Table rows={d.items} onRowClick={(r) => setOpen(r.expense_id)} empty="No transactions" columns={[
          { title: 'Date', render: (r) => fmtDate(r.paid_on) }, { title: 'Type', render: (r) => <StatusBadge s={r.kind === 'refund' ? 'refunded' : r.kind === 'advance' ? 'partially_paid' : 'fully_paid'} /> },
          { title: 'Expense', key: 'expense_title' }, { title: 'Activity', key: 'activity_name' }, { title: 'Vendor', key: 'vendor' },
          { title: 'Amount', right: true, render: (r) => <span className={r.kind === 'refund' ? 'neg' : ''}>{r.kind === 'refund' ? '−' : ''}{money(r.amount, cur)}</span> },
          { title: 'Method', render: (r) => label(r.mode) }, { title: 'Reference', key: 'reference' }]} />
        <Pager page={d.page} limit={d.limit} total={d.total} onPage={setPage} /></>)}</Async>
    </div>
    {open && <ExpenseDetail id={open} onClose={() => setOpen(null)} />}
  </>);
}
