import { useState, useRef } from 'react';
import { api } from '../api.js';
import { useEvent } from '../store.jsx';
import { useFetch, Async, Table, Modal, FormModal, StatusBadge, Badge, Stat, useToast, useConfirm, money, fmtDate, label, useDebounced, Empty } from '../ui.jsx';
import { uploadDoc, viewDoc, useCategories } from '../components.jsx';

const V_STATUS = ['prospect', 'contacted', 'quoted', 'confirmed', 'active', 'completed', 'rejected'];
const Stars = ({ n }) => <span aria-label={`${n || 0} of 5`}>{'★'.repeat(n || 0)}{'☆'.repeat(5 - (n || 0))}</span>;

function VendorModal({ vendor, activities, onClose }) {
  const { eid, isAdmin } = useEvent();
  const toast = useToast();
  const cats = useCategories();
  const edit = !!vendor?.id;
  return (
    <FormModal title={edit ? 'Edit vendor' : 'Add vendor'} wide extraKeys={['activity_ids']} onClose={onClose} submitText="Save vendor" initial={edit ? { ...vendor, activity_ids: undefined } : {}}
      fields={[{ name: 'name', label: 'Vendor name', required: true }, { name: 'category', label: 'Category', type: 'datalist', options: cats }, { name: 'contact_person', label: 'Contact person' }, { name: 'phone', label: 'Phone' }, { name: 'email', label: 'Email', type: 'email' }, { name: 'address', label: 'Address' },
        { name: 'services', label: 'Services provided', type: 'textarea' },
        ...(isAdmin ? [{ name: 'agreed_amount', label: 'Agreed amount', type: 'number', default: 0 }] : []),
        { name: 'status', label: 'Status', type: 'select', required: true, options: V_STATUS, default: 'prospect' }, { name: 'payment_schedule', label: 'Payment schedule', type: 'textarea' },
        { name: 'next_contact_date', label: 'Next contact reminder', type: 'date' }, { name: 'contract_end_date', label: 'Contract renewal / end date', type: 'date' }, { name: 'payment_due_date', label: 'Next payment due', type: 'date' },
        { name: 'rating', label: 'Rating (1–5)', type: 'number', step: '1', min: 1 }, { name: 'feedback', label: 'Feedback', type: 'textarea' }]}
      onSubmit={async (v) => {
        const ids = v.activity_ids;
        const body = { ...v, activity_ids: ids };
        edit ? await api.put(`/api/vendors/${vendor.id}`, body) : await api.post(`/api/events/${eid}/vendors`, body);
        toast('Vendor saved', 'success'); onClose();
      }}>
      {(vals, set) => (
        <div className="field wide" style={{ marginTop: 10 }}><span style={{ fontWeight: 600, fontSize: 12.5 }}>Associated activities</span>
          <div className="row">{activities.map((a) => { const cur = vals.activity_ids ?? vendor?.activities?.map((x) => x.id) ?? []; return <label key={a.id} className="row" style={{ gap: 4 }}><input type="checkbox" checked={cur.includes(a.id)} onChange={(e) => set('activity_ids', e.target.checked ? [...cur, a.id] : cur.filter((x) => x !== a.id))} />{a.name}</label>; })}</div></div>
      )}
    </FormModal>
  );
}

function VendorDetail({ id, onClose, onEdit }) {
  const { eid, cur, isAdmin, fin } = useEvent();
  const toast = useToast();
  const res = useFetch(`/api/vendors/${id}`, [id]);
  const f = useRef();
  return (
    <Modal title="Vendor" wide onClose={onClose}>
      <Async res={res}>{(v) => (<>
        <div className="row" style={{ justifyContent: 'space-between' }}><div><h2 style={{ margin: 0 }}>{v.name}</h2><div className="muted">{v.category} · {v.services}</div></div><div className="row"><StatusBadge s={v.status} /><Stars n={v.rating} /><button className="btn sm" onClick={() => onEdit(v)}>Edit</button></div></div>
        <div className="grid g2" style={{ margin: '12px 0' }}>
          <div className="kv"><span>Contact</span><b>{v.contact_person || '—'}</b><span>Phone</span><b>{v.phone || '—'}</b><span>Email</span><b>{v.email || '—'}</b><span>Next contact</span><b>{fmtDate(v.next_contact_date)}</b><span>Contract ends</span><b>{fmtDate(v.contract_end_date)}</b><span>Payment due</span><b>{fmtDate(v.payment_due_date)}</b></div>
          {fin && <div className="kv"><span>Agreed amount</span><b>{money(v.agreed_amount, cur)}</b><span>Billed</span><b>{money(v.billed, cur)}</b><span>Advance paid</span><b>{money(v.advance_paid, cur)}</b><span>Total paid</span><b>{money(v.paid, cur)}</b><span>Outstanding</span><b className={v.outstanding > 0 ? 'neg' : ''}>{money(v.outstanding, cur)}</b></div>}
        </div>
        {v.payment_schedule && <p className="hint-box"><b>Payment schedule:</b> {v.payment_schedule}</p>}
        {v.feedback && <p className="hint-box"><b>Feedback:</b> {v.feedback}</p>}
        <p><b>Activities:</b> {v.activities.map((a) => a.name).join(', ') || '—'}</p>
        {fin && <><h3>Payment history</h3><Table rows={v.payments} empty="No payments to this vendor yet" columns={[{ title: 'Date', render: (r) => fmtDate(r.paid_on) }, { title: 'Expense', key: 'expense_title' }, { title: 'Type', render: (r) => label(r.kind) }, { title: 'Amount', right: true, render: (r) => money(r.amount, cur) }, { title: 'Reference', key: 'reference' }]} />
          <h3 style={{ marginTop: 14 }}>Bills</h3><Table rows={v.expenses} empty="No bills" columns={[{ title: 'Date', render: (r) => fmtDate(r.expense_date) }, { title: 'Title', key: 'title' }, { title: 'Total', right: true, render: (r) => money(r.total, cur) }, { title: 'Pending', right: true, render: (r) => money(r.pending, cur) }, { title: 'Status', render: (r) => <StatusBadge s={r.payment_status} /> }]} /></>}
        <h3 style={{ marginTop: 14 }}>Contracts & documents</h3>
        {v.documents.map((d) => <div key={d.id} className="side-list"><div className="row" style={{ justifyContent: 'space-between' }}><span>📎 {d.name}</span><button className="btn sm" onClick={() => viewDoc(d.id).catch((x) => toast(x.message, 'error'))}>View</button></div></div>)}
        {!v.documents.length && <p className="muted">No contract attached.</p>}
        <input ref={f} type="file" hidden accept="application/pdf,image/jpeg,image/png" onChange={async (e) => { const file = e.target.files[0]; e.target.value = ''; if (file) try { await uploadDoc(eid, file, { vendor_id: v.id }); toast('Contract uploaded', 'success'); res.reload(); } catch (x) { toast(x.message, 'error'); } }} />
        <button className="btn sm" style={{ marginTop: 8 }} onClick={() => f.current.click()}>Attach contract / agreement</button>
      </>)}</Async>
    </Modal>
  );
}

export default function Vendors() {
  const { eid, cur, isAdmin, fin } = useEvent();
  const toast = useToast();
  const confirm = useConfirm();
  const [q, setQ] = useState('');
  const dq = useDebounced(q);
  const res = useFetch(`/api/events/${eid}/vendors?q=${encodeURIComponent(dq)}`, [eid]);
  const acts = useFetch(`/api/events/${eid}/activities`, [eid]);
  const [edit, setEdit] = useState(null), [open, setOpen] = useState(null), [sel, setSel] = useState([]), [cmp, setCmp] = useState(false);
  const items = res.data?.items || [];
  const chosen = items.filter((v) => sel.includes(v.id));
  return (<>
    <div className="page-head"><div><h1>Vendors</h1><p className="muted">Contacts, contracts and what you owe each vendor.</p></div><div className="actions">{sel.length > 1 && <button className="btn" onClick={() => setCmp(true)}>Compare ({sel.length})</button>}<button className="btn primary" onClick={() => setEdit({})}>+ Add vendor</button></div></div>
    <div className="filters"><input placeholder="Search vendors…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search vendors" /></div>
    <Async res={res}>{(d) => <div className="card">{d.items.length === 0 ? <Empty title="No vendors yet">Add caterers, photographers, venues and anyone you pay.</Empty> : <Table rows={d.items} onRowClick={(r) => setOpen(r.id)} columns={[
      { title: '', render: (r) => <input type="checkbox" checked={sel.includes(r.id)} onClick={(e) => e.stopPropagation()} onChange={(e) => setSel(e.target.checked ? [...sel, r.id] : sel.filter((x) => x !== r.id))} aria-label={`Select ${r.name}`} /> },
      { title: 'Vendor', render: (r) => <><b>{r.name}</b><br /><small>{r.category}</small></> }, { title: 'Contact', render: (r) => <>{r.contact_person}<br /><small>{r.phone}</small></> },
      { title: 'Activities', render: (r) => r.activities.map((a) => a.name).join(', ') || '—' }, { title: 'Status', render: (r) => <StatusBadge s={r.status} /> }, { title: 'Rating', render: (r) => <Stars n={r.rating} /> },
      ...(fin ? [{ title: 'Agreed', right: true, render: (r) => money(r.agreed_amount, cur, { compact: true }) }, { title: 'Paid', right: true, render: (r) => money(r.paid, cur, { compact: true }) }, { title: 'Outstanding', right: true, render: (r) => <span className={r.outstanding > 0 ? 'neg' : ''}>{money(r.outstanding, cur, { compact: true })}</span> }] : []),
      ...(isAdmin ? [{ title: '', render: (r) => <button className="btn sm" onClick={async (e) => { e.stopPropagation(); if (await confirm(`Delete vendor "${r.name}"? Linked expenses stay but lose the vendor link.`, { danger: true })) api.del(`/api/vendors/${r.id}`).catch((x) => toast(x.message, 'error')); }}>✕</button> }] : [])]} />}</div>}</Async>
    {open && <VendorDetail id={open} onClose={() => setOpen(null)} onEdit={(v) => { setOpen(null); setEdit(v); }} />}
    {edit && <VendorModal vendor={edit} activities={acts.data?.items || []} onClose={() => setEdit(null)} />}
    {cmp && <Modal title="Vendor comparison" wide onClose={() => setCmp(false)}>
      <Table rows={[['Category', (v) => v.category], ['Status', (v) => label(v.status)], ['Rating', (v) => <Stars n={v.rating} />], ['Services', (v) => v.services], ...(fin ? [['Agreed amount', (v) => money(v.agreed_amount, cur)], ['Billed', (v) => money(v.billed, cur)], ['Advance paid', (v) => money(v.advance_paid, cur)], ['Paid', (v) => money(v.paid, cur)], ['Outstanding', (v) => money(v.outstanding, cur)]] : [])].map(([t, fn]) => ({ id: t, t, fn }))}
        columns={[{ title: '', render: (r) => <b>{r.t}</b> }, ...chosen.map((v) => ({ title: v.name, render: (r) => r.fn(v) }))]} />
    </Modal>}
  </>);
}
