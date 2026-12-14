import { useRef, useState } from 'react';
import { api } from '../api.js';
import { useEvent } from '../store.jsx';
import { useFetch, Async, Table, Modal, FormModal, StatusBadge, Stat, Pager, useToast, useConfirm, money, fmtDate, label, qs, useDebounced, Empty, today } from '../ui.jsx';
import { AddExpenseModal, PaymentModal, FilePick, uploadDoc, viewDoc, PAY_MODES, useCategories } from '../components.jsx';

export function ExpenseDetail({ id, onClose }) {
  const { eid, cur, isAdmin } = useEvent();
  const toast = useToast();
  const confirm = useConfirm();
  const res = useFetch(`/api/expenses/${id}`, [id]);
  const [pay, setPay] = useState(false), [edit, setEdit] = useState(false), [reject, setReject] = useState(false);
  const file = useRef();
  const cats = useCategories();
  const run = async (fn, ok) => { try { await fn(); if (ok) toast(ok, 'success'); res.reload(); } catch (e) { toast(e.message, 'error'); } };
  return (
    <Modal title="Expense details" wide onClose={onClose}>
      <Async res={res}>{(e) => (<>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <div><h2 style={{ margin: 0 }}>{e.title}</h2><div className="muted">{e.activity_name || ''} · {fmtDate(e.expense_date)} · added by {e.added_by_name || '—'}</div></div>
          <div className="row"><StatusBadge s={e.payment_status} />{e.approval_status !== 'approved' && <StatusBadge s={e.approval_status} />}</div>
        </div>
        <div className="grid g2" style={{ margin: '14px 0' }}>
          <div className="kv"><span>Vendor / payee</span><b>{e.vendor_name || e.payee || '—'}</b><span>Bill number</span><b>{e.bill_number || '—'}</b><span>Category</span><b>{e.category || '—'}</b><span>Payment mode</span><b>{label(e.payment_mode)}</b><span>Due date</span><b>{fmtDate(e.due_date)}</b>
            {e.orig_currency && <><span>Original amount</span><b>{money(e.orig_total, e.orig_currency)} @ {e.exchange_rate}</b></>}</div>
          <div className="kv"><span>Amount</span><b>{money(e.amount, cur)}</b><span>Tax</span><b>{money(e.tax, cur)}</b><span>Discount</span><b>−{money(e.discount, cur)}</b><span>Total bill</span><b>{money(e.total, cur)}</b><span>Total paid</span><b className="pos">{money(e.paid, cur)}</b><span>Outstanding</span><b className={e.pending > 0 ? 'neg' : ''}>{money(e.pending, cur)}</b></div>
        </div>
        {e.notes && <p className="hint-box">{e.notes}</p>}
        {e.approval_note && <p className="hint-box">Approval note: {e.approval_note}</p>}
        <div className="row" style={{ marginBottom: 12 }}>
          {!e.cancelled && e.approval_status === 'approved' && <button className="btn primary" onClick={() => setPay(true)}>Record payment / refund</button>}
          {isAdmin && e.approval_status === 'pending' && <><button className="btn primary" onClick={() => run(() => api.post(`/api/expenses/${e.id}/approve`, { approve: true }), 'Expense approved')}>Approve</button><button className="btn danger" onClick={() => setReject(true)}>Reject</button></>}
          {e.can_edit && !e.cancelled && <button className="btn" onClick={() => setEdit(true)}>Edit</button>}
          {e.can_edit && !e.cancelled && <button className="btn" onClick={async () => { if (await confirm('Cancel this expense? It will no longer count toward the budget. Any money already paid should be recorded as a refund.', { title: 'Cancel expense', danger: true, confirmText: 'Cancel expense' })) run(() => api.post(`/api/expenses/${e.id}/cancel`, {}), 'Expense cancelled'); }}>Cancel expense</button>}
          {isAdmin && <button className="btn danger" onClick={async () => { if (await confirm('Permanently delete this expense and its payments? This cannot be undone.', { danger: true, confirmText: 'Delete' })) { await api.del(`/api/expenses/${e.id}`); toast('Expense deleted', 'success'); onClose(); } }}>Delete</button>}
        </div>
        <h3>Payment history</h3>
        <Table rows={e.payments} empty="No payments recorded yet" columns={[
          { title: 'Date', render: (p) => fmtDate(p.paid_on) }, { title: 'Type', render: (p) => <StatusBadge s={p.kind === 'refund' ? 'refunded' : p.kind === 'advance' ? 'partially_paid' : 'fully_paid'} /> },
          { title: 'Amount', right: true, render: (p) => <span className={p.kind === 'refund' ? 'neg' : ''}>{p.kind === 'refund' ? '−' : ''}{money(p.amount, cur)}</span> },
          { title: 'Method', render: (p) => label(p.mode) }, { title: 'Reference', key: 'reference' }, { title: 'Notes', key: 'notes' }, { title: 'By', key: 'added_by_name' },
          ...(isAdmin ? [{ title: '', render: (p) => <button className="btn sm" onClick={async () => { if (await confirm('Delete this payment record?', { danger: true })) run(() => api.del(`/api/payments/${p.id}`), 'Payment deleted'); }}>✕</button> }] : []),
        ]} />
        <h3 style={{ marginTop: 16 }}>Bills & receipts</h3>
        {e.documents.length ? e.documents.map((d) => <div key={d.id} className="side-list"><div className="row" style={{ justifyContent: 'space-between' }}><span>📎 {d.name} <small>({Math.round(d.size / 1024)} KB)</small></span><button className="btn sm" onClick={() => viewDoc(d.id).catch((x) => toast(x.message, 'error'))}>View</button></div></div>) : <p className="muted">No bill attached.</p>}
        <input ref={file} type="file" accept="application/pdf,image/jpeg,image/png" hidden onChange={(ev) => { const f = ev.target.files[0]; ev.target.value = ''; if (f) run(() => uploadDoc(eid, f, { expense_id: e.id }), 'Bill uploaded'); }} />
        <button className="btn sm" style={{ marginTop: 8 }} onClick={() => file.current.click()}>Upload bill / receipt</button>
        {pay && <PaymentModal expense={e} onClose={() => setPay(false)} onSaved={() => res.reload()} />}
        {reject && <FormModal title="Reject expense" onClose={() => setReject(false)} fields={[{ name: 'note', label: 'Reason', type: 'textarea', required: true }]} submitText="Reject" onSubmit={async (v) => { await api.post(`/api/expenses/${e.id}/approve`, { approve: false, note: v.note }); toast('Expense rejected', 'success'); setReject(false); res.reload(); }} />}
        {edit && <FormModal title="Edit expense" wide onClose={() => setEdit(false)} initial={e} submitText="Save changes"
          fields={[{ name: 'title', label: 'Title', required: true, wide: true }, { name: 'category', label: 'Category', type: 'datalist', options: cats }, { name: 'payee', label: 'Payee' }, { name: 'bill_number', label: 'Bill number' }, { name: 'expense_date', label: 'Date', type: 'date', required: true },
            { name: 'amount', label: 'Amount', type: 'number', required: true }, { name: 'tax', label: 'Tax', type: 'number' }, { name: 'discount', label: 'Discount', type: 'number' }, { name: 'due_date', label: 'Due date', type: 'date' }, { name: 'payment_mode', label: 'Payment mode', type: 'select', options: PAY_MODES }, { name: 'notes', label: 'Notes', type: 'textarea' }]}
          onSubmit={async (v) => { await api.put(`/api/expenses/${e.id}`, { ...v, version: e.version }); toast('Expense updated', 'success'); setEdit(false); res.reload(); }} />}
      </>)}</Async>
    </Modal>
  );
}

export default function Expenses() {
  const { eid, cur, isAdmin, fin } = useEvent();
  const [f, setF] = useState({ q: '', payment_status: '', approval_status: '', activity_id: '', category: '', from: '', to: '' });
  const [page, setPage] = useState(1);
  const dq = useDebounced(f.q);
  const res = useFetch(`/api/events/${eid}/expenses${qs({ ...f, q: dq, page, limit: 25 })}`, [eid]);
  const acts = useFetch(`/api/events/${eid}/activities`, [eid]);
  const cats = useCategories();
  const [adding, setAdding] = useState(false), [open, setOpen] = useState(null);
  const set = (k, v) => { setF({ ...f, [k]: v }); setPage(1); };
  const mine = (acts.data?.items || []).filter((a) => isAdmin || a.assigned_to_me);
  return (<>
    <div className="page-head"><div><h1>Budget & Expenses</h1><p className="muted">Every bill, with its payments, approvals and attachments.</p></div>
      <div className="actions"><button className="btn primary" onClick={() => setAdding(true)} disabled={!mine.length}>+ Add expense</button></div></div>
    <div className="filters">
      <input placeholder="Search title, vendor, bill no…" value={f.q} onChange={(e) => set('q', e.target.value)} aria-label="Search expenses" />
      <select value={f.activity_id} onChange={(e) => set('activity_id', e.target.value)} aria-label="Activity"><option value="">All activities</option>{(acts.data?.items || []).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>
      <select value={f.payment_status} onChange={(e) => set('payment_status', e.target.value)} aria-label="Payment status"><option value="">Any payment status</option>{['not_paid', 'partially_paid', 'fully_paid', 'overdue', 'refunded', 'cancelled'].map((s) => <option key={s} value={s}>{label(s)}</option>)}</select>
      <select value={f.approval_status} onChange={(e) => set('approval_status', e.target.value)} aria-label="Approval"><option value="">Any approval</option>{['pending', 'approved', 'rejected'].map((s) => <option key={s} value={s}>{label(s)}</option>)}</select>
      <select value={f.category} onChange={(e) => set('category', e.target.value)} aria-label="Category"><option value="">All categories</option>{cats.map((c) => <option key={c}>{c}</option>)}</select>
      <input type="date" value={f.from} onChange={(e) => set('from', e.target.value)} aria-label="From date" /><input type="date" value={f.to} onChange={(e) => set('to', e.target.value)} aria-label="To date" />
    </div>
    <Async res={res}>{(d) => (<>
      <div className="stats"><Stat title="Total billed" value={money(d.totals.total, cur)} /><Stat title="Paid" value={money(d.totals.paid, cur)} tone="green" /><Stat title="Outstanding" value={money(d.totals.pending, cur)} tone={d.totals.pending > 0 ? 'red' : 'green'} /></div>
      <div className="card">{d.items.length === 0 ? <Empty title="No expenses found">Adjust the filters or record the first expense.</Empty> : (
        <Table rows={d.items} onRowClick={(r) => setOpen(r.id)} columns={[
          { title: 'Date', render: (r) => fmtDate(r.expense_date) }, { title: 'Expense', render: (r) => <><b>{r.title}</b><br /><small>{r.bill_number ? `#${r.bill_number} · ` : ''}{r.vendor_name || r.payee || ''}</small></> },
          { title: 'Activity', key: 'activity_name' }, { title: 'Total', right: true, render: (r) => money(r.total, cur) }, { title: 'Paid', right: true, render: (r) => money(r.paid, cur) },
          { title: 'Pending', right: true, render: (r) => <span className={r.pending > 0 ? 'neg' : ''}>{money(r.pending, cur)}</span> },
          { title: 'Status', render: (r) => <span className="row"><StatusBadge s={r.payment_status} />{r.approval_status !== 'approved' && <StatusBadge s={r.approval_status} />}{!r.doc_count && !r.cancelled && <span title="No bill attached">⚠</span>}</span> },
        ]} />)}
        <Pager page={d.page} limit={d.limit} total={d.total} onPage={setPage} /></div>
    </>)}</Async>
    {adding && <AddExpenseModal activities={mine} onClose={() => setAdding(false)} />}
    {open && <ExpenseDetail id={open} onClose={() => setOpen(null)} />}
  </>);
}
