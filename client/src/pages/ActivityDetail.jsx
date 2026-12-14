import { useState, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { api, saveBlob, queueOp, isNetworkError } from '../api.js';
import { useEvent } from '../store.jsx';
import { useFetch, Async, Table, Tabs, Stat, Progress, StatusBadge, Badge, FormModal, Form, Modal, useToast, useConfirm, money, pctFmt, fmtDate, fmtDateTime, label, Empty } from '../ui.jsx';
import { ActivityModal, AddExpenseModal, TaskModal, PaymentModal, FilePick, uploadDoc, viewDoc, TASK_STATUS, useMembers } from '../components.jsx';
import { ExpenseDetail } from './Expenses.jsx';
import { AllocationModal } from './Budget.jsx';

function ExpensesTab({ a, cur, canAdd, onAdd }) {
  const { eid } = useEvent();
  const res = useFetch(`/api/activities/${a.id}/expenses`, [a.id]);
  const [open, setOpen] = useState(null);
  return (<>
    {canAdd && <div className="row" style={{ marginBottom: 10 }}><button className="btn primary" onClick={onAdd}>+ Add expense</button></div>}
    <Async res={res}>{(d) => <Table rows={d.items} onRowClick={(r) => setOpen(r.id)} empty="No expenses recorded for this activity" columns={[
      { title: 'Date', render: (r) => fmtDate(r.expense_date) }, { title: 'Expense', render: (r) => <><b>{r.title}</b><br /><small>{r.vendor_name || r.payee || ''}</small></> },
      { title: 'Total', right: true, render: (r) => money(r.total, cur) }, { title: 'Paid', right: true, render: (r) => money(r.paid, cur) }, { title: 'Pending', right: true, render: (r) => money(r.pending, cur) },
      { title: 'Status', render: (r) => <span className="row"><StatusBadge s={r.payment_status} />{r.approval_status !== 'approved' && <StatusBadge s={r.approval_status} />}</span> }]} />}</Async>
    {open && <ExpenseDetail id={open} onClose={() => setOpen(null)} />}
  </>);
}

function PaymentsTab({ a, cur }) {
  const { eid } = useEvent();
  const res = useFetch(`/api/events/${eid}/payments?activity_id=${a.id}&limit=200`, [a.id]);
  return <Async res={res}>{(d) => <Table rows={d.items} empty="No payments recorded" columns={[{ title: 'Date', render: (r) => fmtDate(r.paid_on) }, { title: 'Type', render: (r) => <Badge>{label(r.kind)}</Badge> }, { title: 'Expense', key: 'expense_title' }, { title: 'Vendor', key: 'vendor' }, { title: 'Amount', right: true, render: (r) => <span className={r.kind === 'refund' ? 'neg' : ''}>{r.kind === 'refund' ? '−' : ''}{money(r.amount, cur)}</span> }, { title: 'Method', render: (r) => label(r.mode) }, { title: 'Reference', key: 'reference' }]} />}</Async>;
}

function TasksTab({ a, canAdd }) {
  const { eid, isAdmin } = useEvent();
  const toast = useToast();
  const res = useFetch(`/api/activities/${a.id}/tasks`, [a.id]);
  const [edit, setEdit] = useState(null);
  const setStatus = async (t, status) => {
    try { await api.put(`/api/tasks/${t.id}`, { status }); }
    catch (e) { if (isNetworkError(e)) { await queueOp({ type: 'task.status', task_id: t.id, activity_id: a.id, base_version: t.version, payload: { status }, label: `Task "${t.name}" → ${label(status)}` }); toast('Offline — status change saved and will sync', 'info'); } else toast(e.message, 'error'); }
  };
  const tick = async (c, done) => { try { await api.put(`/api/checklist/${c.id}`, { done }); } catch (e) { toast(e.message, 'error'); } };
  return (<>
    {canAdd && <div className="row" style={{ marginBottom: 10 }}><button className="btn primary" onClick={() => setEdit({})}>+ Add task</button></div>}
    <Async res={res}>{(d) => d.items.length === 0 ? <Empty title="No tasks">Break the work into tasks and assign them.</Empty> : d.items.map((t) => (
      <div key={t.id} className="card" style={{ marginBottom: 10 }}>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <div><b>{t.name}</b> {t.overdue && <Badge tone="red">Overdue</Badge>} <Badge tone={t.priority === 'critical' || t.priority === 'high' ? 'orange' : 'gray'}>{label(t.priority)}</Badge><br /><small>{t.assignee_name || 'Unassigned'} · due {fmtDate(t.due_date)}</small></div>
          <div className="row"><select value={t.status} onChange={(e) => setStatus(t, e.target.value)} aria-label={`Status of ${t.name}`} style={{ width: 'auto' }}>{TASK_STATUS.map((s) => <option key={s} value={s}>{label(s)}</option>)}</select>
            {isAdmin && <button className="btn sm" onClick={() => setEdit(t)}>Edit</button>}</div>
        </div>
        {t.description && <p className="muted" style={{ marginTop: 6 }}>{t.description}</p>}
        {t.checklist.length > 0 && <div style={{ marginTop: 6 }}>{t.checklist.map((c) => <label key={c.id} className="row" style={{ gap: 6 }}><input type="checkbox" defaultChecked={c.done} onChange={(e) => tick(c, e.target.checked)} />{c.text}</label>)}</div>}
        <TaskComments t={t} />
      </div>))}</Async>
    {edit && <TaskModal task={edit.id ? edit : null} activityId={a.id} onClose={() => setEdit(null)} />}
  </>);
}
function TaskComments({ t }) {
  const [open, setOpen] = useState(false);
  const res = useFetch(open ? `/api/tasks/${t.id}/comments` : null, [open]);
  const toast = useToast();
  const [txt, setTxt] = useState('');
  return (<div style={{ marginTop: 6 }}>
    <button className="btn sm" onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Comments'}{t.comment_count ? ` (${t.comment_count})` : ''}</button>
    {open && <div style={{ marginTop: 6 }}>{res.data?.items.map((c) => <div className="comment" key={c.id}><b>{c.user_name}</b> <small>{fmtDateTime(c.created_at)}</small><div>{c.body}</div></div>)}
      <form className="row" onSubmit={async (e) => { e.preventDefault(); if (!txt.trim()) return; try { await api.post(`/api/tasks/${t.id}/comments`, { body: txt }); setTxt(''); } catch (x) { toast(x.message, 'error'); } }}><input value={txt} onChange={(e) => setTxt(e.target.value)} placeholder="Add a comment" style={{ flex: 1 }} aria-label="Comment" /><button className="btn sm primary">Post</button></form></div>}
  </div>);
}

function ItemsTab({ a, cur, canEdit }) {
  const toast = useToast();
  const confirm = useConfirm();
  const { options } = useMembers(useEvent().eid);
  const res = useFetch(`/api/activities/${a.id}/items`, [a.id]);
  const [edit, setEdit] = useState(null);
  const fields = [{ name: 'name', label: 'Item name', required: true }, { name: 'qty_required', label: 'Required quantity', type: 'number', step: '1', required: true, default: 1 }, { name: 'qty_available', label: 'Available quantity', type: 'number', step: '1', default: 0 },
    { name: 'purchase_status', label: 'Purchase status', type: 'select', required: true, default: 'pending', options: ['pending', 'ordered', 'purchased', 'received'] }, { name: 'responsible_id', label: 'Responsible', type: 'select', options },
    { name: 'expected_cost', label: 'Expected cost', type: 'number', default: 0 }, { name: 'actual_cost', label: 'Actual cost', type: 'number', default: 0 }, { name: 'notes', label: 'Notes', type: 'textarea' }];
  return (<>
    {canEdit && <div className="row" style={{ marginBottom: 10 }}><button className="btn primary" onClick={() => setEdit({})}>+ Add item</button></div>}
    <Async res={res}>{(d) => <Table rows={d.items} empty="No required items" columns={[
      { title: 'Item', key: 'name' }, { title: 'Required', right: true, key: 'qty_required' }, { title: 'Available', right: true, render: (r) => <span className={r.qty_available < r.qty_required ? 'neg' : 'pos'}>{r.qty_available}</span> },
      { title: 'Status', render: (r) => <StatusBadge s={r.purchase_status} /> }, { title: 'Responsible', key: 'responsible_name' }, { title: 'Expected', right: true, render: (r) => money(r.expected_cost, cur) }, { title: 'Actual', right: true, render: (r) => money(r.actual_cost, cur) }, { title: 'Notes', key: 'notes' },
      ...(canEdit ? [{ title: '', render: (r) => <span className="row"><button className="btn sm" onClick={() => setEdit(r)}>Edit</button><button className="btn sm" onClick={async () => { if (await confirm(`Remove "${r.name}"?`, { danger: true })) api.del(`/api/items/${r.id}`).catch((e) => toast(e.message, 'error')); }}>✕</button></span> }] : [])]} />}</Async>
    {edit && <FormModal title={edit.id ? 'Edit item' : 'Add required item'} onClose={() => setEdit(null)} fields={fields} initial={edit}
      onSubmit={async (v) => { if (v.responsible_id) v.responsible_id = Number(v.responsible_id); edit.id ? await api.put(`/api/items/${edit.id}`, v) : await api.post(`/api/activities/${a.id}/items`, v); setEdit(null); }} />}
  </>);
}

function DocsTab({ a, canUpload }) {
  const { eid } = useEvent();
  const toast = useToast();
  const confirm = useConfirm();
  const res = useFetch(`/api/events/${eid}/documents?activity_id=${a.id}`, [a.id]);
  const f = useRef();
  return (<>
    {canUpload && <><input ref={f} type="file" hidden accept="application/pdf,image/jpeg,image/png" onChange={async (e) => { const file = e.target.files[0]; e.target.value = ''; if (file) try { await uploadDoc(eid, file, { activity_id: a.id }); toast('Uploaded', 'success'); } catch (x) { toast(x.message, 'error'); } }} /><div className="row" style={{ marginBottom: 10 }}><button className="btn primary" onClick={() => f.current.click()}>Upload document</button></div></>}
    <Async res={res}>{(d) => <Table rows={d.items} empty="No documents" columns={[{ title: 'Name', render: (r) => <a href="#" onClick={(e) => { e.preventDefault(); viewDoc(r.id).catch((x) => toast(x.message, 'error')); }}>📎 {r.name}</a> }, { title: 'Type', key: 'kind' }, { title: 'Size', render: (r) => `${Math.round(r.size / 1024)} KB` }, { title: 'Uploaded by', key: 'uploaded_by_name' }, { title: 'Date', render: (r) => fmtDate(r.created_at) },
      { title: '', render: (r) => <button className="btn sm" onClick={async () => { if (await confirm('Delete this document?', { danger: true })) api.del(`/api/documents/${r.id}`).catch((x) => toast(x.message, 'error')); }}>✕</button> }]} />}</Async>
  </>);
}

function VendorsTab({ a, cur }) {
  const { eid } = useEvent();
  const res = useFetch(`/api/events/${eid}/vendors`, [eid]);
  const nav = useNavigate();
  const mine = (res.data?.items || []).filter((v) => v.activities.some((x) => x.id === a.id));
  return <Async res={res}>{() => <Table rows={mine} empty="No vendors linked to this activity. Link vendors from the Vendors page." onRowClick={() => nav(`/events/${eid}/vendors`)} columns={[{ title: 'Vendor', key: 'name' }, { title: 'Category', key: 'category' }, { title: 'Contact', render: (r) => `${r.contact_person || ''} ${r.phone || ''}` }, { title: 'Status', render: (r) => <StatusBadge s={r.status} /> }, ...(mine[0]?.billed !== undefined ? [{ title: 'Billed', right: true, render: (r) => money(r.billed, cur) }, { title: 'Paid', right: true, render: (r) => money(r.paid, cur) }, { title: 'Outstanding', right: true, render: (r) => money(r.outstanding, cur) }] : [])]} />}</Async>;
}

function TeamTab({ a, isAdmin, reload }) {
  const { eid } = useEvent();
  const toast = useToast();
  const { users } = useMembers(eid);
  const [sel, setSel] = useState(null);
  const cur = sel || Object.fromEntries(a.members.map((m) => [m.user_id, m.can_edit ? 2 : 1]));
  const save = async () => { try { await api.put(`/api/activities/${a.id}/members`, { members: Object.entries(cur).filter(([, v]) => v).map(([uid, v]) => ({ user_id: Number(uid), can_edit: v === 2 })) }); toast('Team updated', 'success'); setSel(null); reload(); } catch (e) { toast(e.message, 'error'); } };
  if (!isAdmin) return <Table rows={a.members.map((m) => ({ ...m, id: m.user_id }))} empty="No supporting members" columns={[{ title: 'Name', key: 'name' }, { title: 'Can edit', render: (r) => (r.can_edit ? 'Yes' : 'No') }]} />;
  return (<>
    <p className="muted">Responsible person: <b>{a.responsible?.name || 'none'}</b>. Supporting members can add expenses, payments and tasks to this activity.</p>
    {users.map((u) => (<div key={u.user_id} className="side-list"><div className="row" style={{ justifyContent: 'space-between' }}><span>{u.name || u.email} <small>{u.email}</small></span>
      <select value={cur[u.user_id] || 0} onChange={(e) => setSel({ ...cur, [u.user_id]: Number(e.target.value) })} aria-label={`Access for ${u.name}`} style={{ width: 'auto' }}><option value={0}>Not assigned</option><option value={1}>Can contribute</option><option value={2}>Can edit activity</option></select></div></div>))}
    <button className="btn primary" style={{ marginTop: 10 }} onClick={save} disabled={!sel}>Save team</button>
  </>);
}

function CommentsTab({ a }) {
  const res = useFetch(`/api/activities/${a.id}/comments`, [a.id]);
  const [txt, setTxt] = useState('');
  const toast = useToast();
  return (<>
    <form className="row" style={{ marginBottom: 10 }} onSubmit={async (e) => { e.preventDefault(); if (!txt.trim()) return; try { await api.post(`/api/activities/${a.id}/comments`, { body: txt }); setTxt(''); } catch (x) { toast(x.message, 'error'); } }}>
      <input value={txt} onChange={(e) => setTxt(e.target.value)} placeholder="Add a comment or update…" style={{ flex: 1 }} aria-label="Comment" /><button className="btn primary">Post</button></form>
    <Async res={res}>{(d) => d.items.length ? d.items.map((c) => <div className="comment" key={c.id}><b>{c.user_name}</b> <small>{fmtDateTime(c.created_at)}</small><div>{c.body}</div></div>) : <p className="muted">No comments yet.</p>}</Async>
  </>);
}
function HistoryTab({ a }) {
  const res = useFetch(`/api/activities/${a.id}/history`, [a.id]);
  return <Async res={res}>{(d) => <Table rows={d.items} empty="No history" columns={[{ title: 'When', render: (r) => fmtDateTime(r.created_at) }, { title: 'By', key: 'user_name' }, { title: 'What', render: (r) => `${label(r.entity)} · ${label(r.action)}` }, { title: 'Details', render: (r) => <small>{r.after ? JSON.stringify(r.after).slice(0, 120) : ''}</small> }]} />}</Async>;
}

export default function ActivityDetail() {
  const { aid } = useParams();
  const { eid, cur, colors, isAdmin, fin, ev } = useEvent();
  const nav = useNavigate();
  const toast = useToast();
  const confirm = useConfirm();
  const res = useFetch(`/api/activities/${aid}`, [aid]);
  const allActs = useFetch(isAdmin ? `/api/events/${eid}/activities` : null, [eid]);
  const [tab, setTab] = useState('overview'), [modal, setModal] = useState(null);
  const exportAs = (format) => saveBlob(`/api/activities/${aid}/export`, { format }).catch((e) => toast(e.message, 'error'));
  return (
    <Async res={res}>{(a) => {
      const showFin = !a.restricted;
      const canAdd = a.assigned_to_me || isAdmin;
      const tabs = [{ id: 'overview', label: 'Overview' }, ...(showFin ? [{ id: 'budget', label: 'Budget' }, { id: 'expenses', label: 'Expenses' }, { id: 'payments', label: 'Payments' }] : []), { id: 'vendors', label: 'Vendors' }, { id: 'tasks', label: 'Tasks', count: a.tasks_total }, { id: 'items', label: 'Required items' }, { id: 'docs', label: 'Documents' }, { id: 'team', label: 'Team' }, { id: 'comments', label: 'Comments' }, { id: 'history', label: 'History' }];
      return (<>
        <div className="page-head">
          <div><a href="#" onClick={(e) => { e.preventDefault(); nav(`/events/${eid}/activities`); }}>← Activities</a><h1>{a.name}</h1>
            <div className="row muted"><StatusBadge s={a.status} /><Badge tone="blue">{a.category || 'Uncategorised'}</Badge><span>Priority: {label(a.priority)}</span><span>· Owner: {a.responsible?.name || 'Unassigned'}</span><span>· {fmtDate(a.start_date)} – {fmtDate(a.end_date)}</span></div></div>
          <div className="actions">
            {canAdd && showFin && <button className="btn primary" onClick={() => setModal('expense')}>+ Expense</button>}
            {a.can_edit && <button className="btn" onClick={() => setModal('edit')}>Edit</button>}
            <select aria-label="Export" value="" onChange={(e) => e.target.value && exportAs(e.target.value)} style={{ width: 'auto' }}><option value="">Export…</option><option value="xlsx">Excel</option><option value="csv">CSV</option><option value="pdf">PDF</option></select>
            {isAdmin && <button className="btn danger" onClick={async () => { let force = false; try { if (!(await confirm(`Delete "${a.name}" and all its tasks and expenses?`, { danger: true, confirmText: 'Delete' }))) return; await api.del(`/api/activities/${a.id}`); } catch (e) { if (e.code === 'NEEDS_CONFIRM' && await confirm(`${e.message}\nThis cannot be undone.`, { danger: true, confirmText: 'Delete everything' })) { await api.del(`/api/activities/${a.id}?force=true`); force = true; } else { toast(e.message, 'error'); return; } } toast('Activity deleted', 'success'); nav(`/events/${eid}/activities`); void force; }}>Delete</button>}
          </div>
        </div>
        {showFin && (<>
          <div className="stats">
            <Stat title="Expected budget" value={money(a.expected_budget, cur)} /><Stat title="Allocated budget" value={money(a.allocated_budget, cur)} /><Stat title="Actual expense" value={money(a.actual_expense, cur)} tone="orange" />
            <Stat title="Amount paid" value={money(a.amount_paid, cur)} tone="green" sub={`${pctFmt(a.payment_completion)} payment completion`} /><Stat title="Outstanding" value={money(a.outstanding, cur)} tone={a.outstanding > 0 ? 'red' : 'green'} /><Stat title="Remaining budget" value={money(a.remaining_budget, cur)} tone={a.remaining_budget < 0 ? 'red' : 'green'} />
            <Stat title="Tasks" value={`${a.tasks_completed}/${a.tasks_total}`} sub={`${a.tasks_pending} pending · ${pctFmt(a.task_completion)} done`} />
          </div>
          <div className="card" style={{ marginBottom: 14 }}><div className="row" style={{ justifyContent: 'space-between' }}><b>Budget utilization</b>{a.over_budget && <Badge tone="red">Over budget by {money(-a.remaining_budget, cur)}</Badge>}</div><Progress value={a.utilization} band={a.band} colors={colors} height={16} over={a.over_budget} /></div>
        </>)}
        <Tabs tabs={tabs} value={tab} onChange={setTab} />
        {tab === 'overview' && <div className="card"><div className="grid g2"><div className="kv"><span>Vendor</span><b>{a.vendor_name || '—'}</b><span>Location</span><b>{a.location || '—'}</b><span>Start</span><b>{fmtDate(a.start_date)}</b><span>End</span><b>{fmtDate(a.end_date)}</b><span>Task completion</span><b>{pctFmt(a.task_completion)}</b></div><div><h3>Description</h3><p>{a.description || '—'}</p><h3>Required items</h3><p>{a.required_items_note || '—'}</p><h3>Notes and instructions</h3><p>{a.notes || '—'}</p></div></div></div>}
        {tab === 'budget' && showFin && <div className="card"><div className="row" style={{ justifyContent: 'space-between' }}><h2>Budget</h2>{isAdmin && <button className="btn primary" onClick={() => setModal('alloc')}>Adjust allocation</button>}</div><div className="kv"><span>Allocated</span><b>{money(a.allocated_budget, cur)}</b><span>Actual expense</span><b>{money(a.actual_expense, cur)}</b><span>Remaining</span><b>{money(a.remaining_budget, cur)}</b><span>Pending approval</span><b>{money(a.pending_approval, cur)}</b></div><p className="muted" style={{ marginTop: 10 }}>See the History tab for every allocation change.</p></div>}
        {tab === 'expenses' && showFin && <div className="card"><ExpensesTab a={a} cur={cur} canAdd={canAdd} onAdd={() => setModal('expense')} /></div>}
        {tab === 'payments' && showFin && <div className="card"><PaymentsTab a={a} cur={cur} /></div>}
        {tab === 'vendors' && <div className="card"><VendorsTab a={a} cur={cur} /></div>}
        {tab === 'tasks' && <TasksTab a={a} canAdd={canAdd} />}
        {tab === 'items' && <div className="card"><ItemsTab a={a} cur={cur} canEdit={a.can_edit || isAdmin} /></div>}
        {tab === 'docs' && <div className="card"><DocsTab a={a} canUpload={canAdd} /></div>}
        {tab === 'team' && <div className="card"><TeamTab a={a} isAdmin={isAdmin} reload={res.reload} /></div>}
        {tab === 'comments' && <div className="card"><CommentsTab a={a} /></div>}
        {tab === 'history' && <div className="card"><HistoryTab a={a} /></div>}
        {modal === 'expense' && <AddExpenseModal activities={[a]} activityId={a.id} onClose={() => setModal(null)} />}
        {modal === 'edit' && <ActivityModal activity={a} onClose={() => setModal(null)} />}
        {modal === 'alloc' && <AllocationModal activity={a} activities={allActs.data?.items || []} onClose={() => setModal(null)} />}
      </>);
    }}</Async>
  );
}
