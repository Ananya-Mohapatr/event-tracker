import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, saveBlob } from '../api.js';
import { useEvent, useAuth, useTheme } from '../store.jsx';
import { useFetch, Async, Table, FormModal, Form, Modal, Badge, useToast, useConfirm, money, fmtDateTime, label, Spinner } from '../ui.jsx';
import { eventFields } from './Events.jsx';

function Settlement({ onClose }) {
  const { eid, cur } = useEvent();
  const res = useFetch(`/api/events/${eid}/settlement`, [eid]);
  return (
    <Modal title="Final settlement report" wide onClose={onClose}>
      <Async res={res}>{(s) => (<>
        <div className="kv" style={{ maxWidth: 420 }}><span>Original budget</span><b>{money(s.original_budget, cur)}</b><span>Final revised budget</span><b>{money(s.final_budget, cur)}</b><span>Total expenditure</span><b>{money(s.total_expenditure, cur)}</b><span>Total payments (net)</span><b>{money(s.total_payments, cur)}</b><span>Outstanding payments</span><b className={s.outstanding_payments > 0 ? 'neg' : ''}>{money(s.outstanding_payments, cur)}</b><span>Refunds received</span><b>{money(s.refunds, cur)}</b><span>Final remaining balance</span><b>{money(s.final_remaining_balance, cur)}</b></div>
        <h3 style={{ marginTop: 14 }}>Activity-wise summary</h3>
        <Table rows={s.activities} columns={[{ title: 'Activity', key: 'name' }, { title: 'Allocated', right: true, render: (r) => money(r.allocated_budget, cur) }, { title: 'Actual', right: true, render: (r) => money(r.actual_expense, cur) }, { title: 'Paid', right: true, render: (r) => money(r.amount_paid, cur) }, { title: 'Outstanding', right: true, render: (r) => money(r.outstanding, cur) }, { title: 'Remaining', right: true, render: (r) => money(r.remaining_budget, cur) }]} />
        {s.unpaid_bills.length > 0 && <><h3 style={{ marginTop: 14 }}>Unpaid bills</h3><Table rows={s.unpaid_bills} columns={[{ title: 'Bill', key: 'title' }, { title: 'Vendor', key: 'vendor' }, { title: 'Pending', right: true, render: (r) => money(r.pending, cur) }]} /></>}
        <div className="row" style={{ marginTop: 12 }}><button className="btn" onClick={() => saveBlob(`/api/events/${eid}/reports/export`, { format: 'pdf' })}>Download PDF</button><button className="btn" onClick={() => saveBlob(`/api/events/${eid}/reports/export`, { format: 'xlsx' })}>Download Excel</button></div>
      </>)}</Async>
    </Modal>
  );
}

function AuditLog() {
  const { eid } = useEvent();
  const res = useFetch(`/api/events/${eid}/audit?limit=100`, [eid]);
  return <Async res={res}>{(d) => <Table rows={d.items} columns={[{ title: 'When', render: (r) => fmtDateTime(r.created_at) }, { title: 'User', key: 'user_name' }, { title: 'Entity', render: (r) => `${label(r.entity)} #${r.entity_id ?? ''}` }, { title: 'Action', render: (r) => <Badge>{label(r.action)}</Badge> }, { title: 'Change', render: (r) => <small>{r.after ? JSON.stringify(r.after).slice(0, 140) : ''}</small> }]} />}</Async>;
}

export default function Settings() {
  const { eid, ev, settings, isAdmin, cur, reload } = useEvent();
  const { user, logout } = useAuth();
  const { theme, toggle } = useTheme();
  const nav = useNavigate();
  const toast = useToast();
  const confirm = useConfirm();
  const drive = useFetch('/api/drive/status');
  const [modal, setModal] = useState(null);
  const s = settings;
  const save = async (patch) => { await api.put(`/api/events/${eid}/settings`, patch); toast('Settings saved', 'success'); reload(); };
  const closeEvent = async (archive) => { if (await confirm(archive ? 'Archive this event? It becomes read-only.' : 'Mark this event as completed?', { confirmText: archive ? 'Archive' : 'Complete' })) { await api.post(`/api/events/${eid}/close`, { archive }); toast(archive ? 'Event archived' : 'Event completed', 'success'); setModal('settlement'); } };
  const connectDrive = async () => { try { const j = await api.get('/api/drive/auth-url'); window.location.href = j.url; } catch (e) { toast(e.message, 'error'); } };
  return (<>
    <div className="page-head"><div><h1>Settings</h1><p className="muted">{ev.name}</p></div></div>
    <div className="grid g2">
      {isAdmin && <div className="card"><h2>Event details</h2><p className="muted">Name, dates, location, status and more.</p><button className="btn" onClick={() => setModal('details')}>Edit event details</button>
        <div className="row" style={{ marginTop: 12 }}><button className="btn" onClick={() => setModal('clone')}>Clone as template</button></div></div>}
      {isAdmin && <div className="card"><h2>Budget colours & alert thresholds</h2>
        <Form submitText="Save thresholds" initial={{ green: s.colorBands.green, yellow: s.colorBands.yellow, orange: s.colorBands.orange, cg: s.colors.green, cy: s.colors.yellow, co: s.colors.orange, cr: s.colors.red, w1: s.activityAlerts.warn1, w2: s.activityAlerts.warn2, eventAlert: s.eventAlert, unallocatedMin: s.unallocatedMin, outstandingMax: s.outstandingMax }}
          fields={[{ name: 'green', label: 'Green below (%)', type: 'number' }, { name: 'yellow', label: 'Yellow up to (%)', type: 'number' }, { name: 'orange', label: 'Orange up to (%) — red above', type: 'number' },
            { name: 'cg', label: 'Green colour', type: 'color' }, { name: 'cy', label: 'Yellow colour', type: 'color' }, { name: 'co', label: 'Orange colour', type: 'color' }, { name: 'cr', label: 'Red colour', type: 'color' },
            { name: 'w1', label: 'Activity warning 1 (%)', type: 'number' }, { name: 'w2', label: 'Activity warning 2 (%)', type: 'number' }, { name: 'eventAlert', label: 'Event alert at (%)', type: 'number' },
            { name: 'unallocatedMin', label: 'Alert if unallocated below', type: 'number' }, { name: 'outstandingMax', label: 'Alert if outstanding above', type: 'number', hint: '0 disables' }]}
          onSubmit={(v) => save({ colorBands: { green: v.green, yellow: v.yellow, orange: v.orange }, colors: { green: v.cg, yellow: v.cy, orange: v.co, red: v.cr }, activityAlerts: { warn1: v.w1, warn2: v.w2 }, eventAlert: v.eventAlert, unallocatedMin: v.unallocatedMin, outstandingMax: v.outstandingMax })} /></div>}
      {isAdmin && <div className="card"><h2>Expense approvals</h2>
        <Form submitText="Save" initial={{ requireApproval: s.requireApproval, approvalLimit: s.approvalLimit }} fields={[{ name: 'requireApproval', label: 'Team-member expenses need admin approval', type: 'checkbox' }, { name: 'approvalLimit', label: 'Only above this amount (0 = all)', type: 'number' }]} onSubmit={(v) => save(v)} /></div>}
      {isAdmin && <div className="card"><h2>Readiness score & reminders</h2>
        <Form submitText="Save" initial={{ ...s.readinessWeights, days: s.reminderDays.join(',') }} fields={[{ name: 'tasks', label: 'Task completion weight', type: 'number' }, { name: 'activities', label: 'Activity readiness weight', type: 'number' }, { name: 'payments', label: 'Payment readiness weight', type: 'number' }, { name: 'items', label: 'Required items weight', type: 'number' }, { name: 'vendors', label: 'Vendor confirmation weight', type: 'number' }, { name: 'days', label: 'Event countdown reminders (days before, comma separated)', wide: true }]}
          onSubmit={(v) => save({ readinessWeights: { tasks: v.tasks, activities: v.activities, payments: v.payments, items: v.items, vendors: v.vendors }, reminderDays: String(v.days).split(',').map((x) => parseInt(x, 10)).filter((x) => !isNaN(x)) })} /></div>}
      <div className="card"><h2>Storage, backup & sync</h2>
        <p className="muted">Offline data lives in your browser's IndexedDB (cached reads, queued changes, form drafts). Financial records are always authoritative on the server.</p>
        {isAdmin && <div className="row"><button className="btn" onClick={() => saveBlob(`/api/events/${eid}/backup`).catch((e) => toast(e.message, 'error'))}>Download full backup (JSON)</button></div>}
        <h3 style={{ marginTop: 14 }}>Google Drive</h3>
        <Async res={drive}>{(d) => !d.configured ? <p className="muted">Not configured on this server. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to enable the optional Drive backup (minimum scope: drive.file).</p> : d.connected ? (
          <div className="row"><Badge tone="green">Connected</Badge>{isAdmin && <button className="btn" onClick={() => api.post(`/api/events/${eid}/drive/backup`).then(() => toast('Backup uploaded to Google Drive', 'success')).catch((e) => toast(e.message, 'error'))}>Back up now</button>}<button className="btn" onClick={() => api.del('/api/drive').then(() => drive.reload())}>Disconnect</button></div>
        ) : <button className="btn" onClick={connectDrive}>Connect Google Drive</button>}</Async></div>
      {isAdmin && <div className="card"><h2>Closure & settlement</h2><p className="muted">Review the final settlement, then complete or archive the event.</p>
        <div className="row"><button className="btn" onClick={() => setModal('settlement')}>View settlement report</button><button className="btn" onClick={() => closeEvent(false)}>Mark completed</button><button className="btn" onClick={() => closeEvent(true)}>Archive</button></div>
        <h3 style={{ marginTop: 16 }}>Danger zone</h3><button className="btn danger" onClick={async () => { if (await confirm(`Permanently delete "${ev.name}" with all activities, expenses, payments and documents? This cannot be undone.`, { danger: true, confirmText: 'Delete event' })) { await api.del(`/api/events/${eid}`); toast('Event deleted', 'success'); nav('/events'); } }}>Delete event</button></div>}
      <div className="card"><h2>My account</h2><p>{user.name} · {user.email}</p>
        <div className="row"><button className="btn" onClick={toggle}>Switch to {theme === 'dark' ? 'light' : 'dark'} theme</button><button className="btn" onClick={() => saveBlob('/api/me/export').catch((e) => toast(e.message, 'error'))}>Export my data</button><button className="btn danger" onClick={() => setModal('delete')}>Delete my account</button></div></div>
    </div>
    {isAdmin && <div className="card" style={{ marginTop: 16 }}><h2>Audit history</h2><AuditLog /></div>}
    {modal === 'settlement' && <Settlement onClose={() => setModal(null)} />}
    {modal === 'details' && <FormModal title="Edit event" wide onClose={() => setModal(null)} fields={eventFields(false)} initial={ev} extraKeys={[]}
      onSubmit={async (v) => { const { budget, ...rest } = v; await api.put(`/api/events/${eid}`, { ...rest, version: ev.version }); toast('Event updated', 'success'); setModal(null); }}>{() => <p className="muted">Change the total budget from the Budget page so the reason is recorded.</p>}</FormModal>}
    {modal === 'clone' && <FormModal title="Clone event" onClose={() => setModal(null)} submitText="Clone" fields={[{ name: 'name', label: 'New event name', required: true, default: `${ev.name} (copy)` }, { name: 'start_date', label: 'Start date', type: 'date' }, { name: 'end_date', label: 'End date', type: 'date' }]}
      onSubmit={async (v) => { const c = await api.post(`/api/events/${eid}/clone`, v); toast('Event cloned — activities, budget template, tasks and items copied (no expenses or payments)', 'success'); nav(`/events/${c.id}`); }} />}
    {modal === 'delete' && <FormModal title="Delete my account" onClose={() => setModal(null)} submitText="Delete permanently" fields={[{ name: 'password', label: 'Confirm your password', type: 'password', required: true }]}
      onSubmit={async (v) => { await api.del('/api/me', v); toast('Account deleted', 'success'); await logout(); nav('/login'); }}><div className="banner err">This permanently deletes your account and every event you own.</div></FormModal>}
  </>);
}
