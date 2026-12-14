import { useRef, useState } from 'react';
import { api, queueOp, isNetworkError, openBlob } from './api.js';
import { uuid } from './offline.js';
import { useFetch, FormModal, useToast, money, today } from './ui.jsx';
import { useEvent } from './store.jsx';

export const PAY_MODES = ['cash', 'upi', 'card', 'bank_transfer', 'cheque', 'online', 'other'];
export const PRIORITIES = ['low', 'medium', 'high', 'critical'];
export const ACT_STATUS = ['not_started', 'in_progress', 'on_hold', 'completed', 'cancelled'];
export const TASK_STATUS = ['not_started', 'in_progress', 'blocked', 'completed', 'cancelled'];

export function useCategories() {
  const t = useFetch('/api/events/templates');
  return t.data?.categories || [];
}
export function useMembers(eid) {
  const r = useFetch(`/api/events/${eid}/members`, [eid]);
  const items = (r.data?.items || []).filter((m) => m.user_id && m.active);
  return { ...r, users: items, options: items.map((m) => ({ value: m.user_id, label: m.name || m.email })) };
}

export async function uploadDoc(eid, file, links = {}) {
  const fd = new FormData();
  fd.append('file', file);
  Object.entries(links).forEach(([k, v]) => v && fd.append(k, v));
  return api.upload(`/api/events/${eid}/documents`, fd);
}
export const viewDoc = (id) => openBlob(`/api/documents/${id}/download`);

export function FilePick({ file, setFile, label = 'Attach bill / receipt (PDF, JPG or PNG, max 10 MB)' }) {
  const toast = useToast();
  return (
    <label className="field wide" style={{ marginTop: 10 }}>
      <span>{label}</span>
      <input type="file" accept="application/pdf,image/jpeg,image/png" capture="environment"
        onChange={(e) => { const f = e.target.files[0]; if (f && f.size > 10 * 1024 * 1024) { toast('File is larger than 10 MB', 'error'); e.target.value = ''; return; } setFile(f || null); }} />
      {file && <small>{file.name}</small>}
    </label>
  );
}

export function AddExpenseModal({ activities, activityId, onClose, onSaved, vendorId }) {
  const { eid, cur } = useEvent();
  const toast = useToast();
  const cats = useCategories();
  const vendors = useFetch(`/api/events/${eid}/vendors`, [eid]);
  const [file, setFile] = useState(null);
  const key = useRef(uuid());
  const fields = [
    ...(activityId ? [] : [{ name: 'activity_id', label: 'Activity', type: 'select', required: true, options: activities.map((a) => ({ value: a.id, label: a.name })) }]),
    { name: 'title', label: 'Expense title', required: true, wide: true },
    { name: 'category', label: 'Category', type: 'datalist', options: cats },
    { name: 'vendor_id', label: 'Vendor', type: 'select', options: (vendors.data?.items || []).map((v) => ({ value: v.id, label: v.name })), default: vendorId || '' },
    { name: 'payee', label: 'Payee (if no vendor)' }, { name: 'bill_number', label: 'Bill / invoice number' },
    { name: 'expense_date', label: 'Expense date', type: 'date', required: true, default: today },
    { name: 'amount', label: 'Amount', type: 'number', required: true, min: 0 },
    { name: 'tax', label: 'Tax amount', type: 'number', min: 0, default: 0 }, { name: 'discount', label: 'Discount', type: 'number', min: 0, default: 0 },
    { name: 'currency', label: `Currency (event: ${cur})`, default: cur, max: 3 },
    { name: 'exchange_rate', label: `Exchange rate to ${cur}`, type: 'number', step: '0.0001', show: (v) => v.currency && v.currency.toUpperCase() !== cur, required: true },
    { name: 'payment_mode', label: 'Payment mode', type: 'select', options: PAY_MODES },
    { name: 'due_date', label: 'Payment due date', type: 'date' },
    { name: 'advance_amount', label: 'Advance paid now', type: 'number', min: 0, default: 0, hint: 'Recorded as a payment against this bill, not a separate expense.' },
    { name: 'advance_reference', label: 'Advance reference' },
    { name: 'notes', label: 'Notes', type: 'textarea' },
  ];
  return (
    <FormModal title="Add expense" wide onClose={onClose} fields={fields} initial={activityId ? { activity_id: activityId } : {}} draftKey={`draft:expense:${eid}`}
      onSubmit={async (v) => {
        const aid = activityId || Number(v.activity_id);
        const { activity_id, ...payload } = v;
        if (payload.currency) payload.currency = payload.currency.toUpperCase();
        if (payload.vendor_id) payload.vendor_id = Number(payload.vendor_id);
        try {
          const e = await api.post(`/api/activities/${aid}/expenses`, { ...payload, idempotency_key: key.current });
          if (file) { try { await uploadDoc(eid, file, { expense_id: e.id }); } catch (x) { toast(`Expense saved, but bill upload failed: ${x.message}`, 'error'); } }
          toast('Expense recorded', 'success');
          onSaved?.(e); onClose();
        } catch (e) {
          if (!isNetworkError(e)) throw e;
          await queueOp({ type: 'expense.create', activity_id: aid, payload: { ...payload, expense_date: payload.expense_date || today() }, label: `Expense: ${payload.title}` });
          toast('You are offline — expense saved on this device and will sync automatically' + (file ? ' (attach the bill after it syncs)' : ''), 'info');
          onClose();
        }
      }}>
      {(v) => {
        const total = (Number(v.amount) || 0) + (Number(v.tax) || 0) - (Number(v.discount) || 0);
        const adv = Number(v.advance_amount) || 0;
        return (<>
          <div className="hint-box">Total bill: <b>{money(total, v.currency?.toUpperCase() || cur)}</b>{adv > 0 && <> · Advance {money(adv, cur)} · Pending after advance <b>{money(Math.max(0, total - adv), cur)}</b></>}</div>
          <FilePick file={file} setFile={setFile} />
        </>);
      }}
    </FormModal>
  );
}

export function PaymentModal({ expense, onClose, onSaved }) {
  const { cur } = useEvent();
  const toast = useToast();
  const key = useRef(uuid());
  return (
    <FormModal title={`Record payment — ${expense.title}`} onClose={onClose}
      initial={{ amount: expense.pending > 0 ? expense.pending : '' }}
      fields={[
        { name: 'kind', label: 'Type', type: 'select', required: true, default: 'payment', options: [{ value: 'payment', label: 'Payment' }, { value: 'advance', label: 'Advance' }, { value: 'refund', label: 'Refund' }] },
        { name: 'amount', label: 'Amount', type: 'number', required: true, min: 0.01 },
        { name: 'paid_on', label: 'Date', type: 'date', required: true, default: today },
        { name: 'mode', label: 'Payment method', type: 'select', options: PAY_MODES },
        { name: 'reference', label: 'Reference / transaction ID' }, { name: 'notes', label: 'Notes', type: 'textarea' },
      ]}
      onSubmit={async (v) => {
        try { const r = await api.post(`/api/expenses/${expense.id}/payments`, { ...v, idempotency_key: key.current }); toast('Payment recorded', 'success'); onSaved?.(r); onClose(); }
        catch (e) {
          if (!isNetworkError(e)) throw e;
          await queueOp({ type: 'payment.create', expense_id: expense.id, activity_id: expense.activity_id, payload: v, label: `Payment ${v.amount} for ${expense.title}` });
          toast('Offline — payment saved on this device and will sync', 'info'); onClose();
        }
      }}>
      {() => <div className="hint-box">Bill total {money(expense.total, cur)} · paid so far {money(expense.paid, cur)} · outstanding <b>{money(expense.pending, cur)}</b></div>}
    </FormModal>
  );
}

export function ActivityModal({ activity, onClose, onSaved }) {
  const { eid, isAdmin } = useEvent();
  const toast = useToast();
  const cats = useCategories();
  const { options } = useMembers(eid);
  const edit = !!activity;
  const fields = [
    { name: 'name', label: 'Activity name', required: true, max: 200 }, { name: 'category', label: 'Category', type: 'datalist', options: cats },
    { name: 'description', label: 'Description', type: 'textarea' },
    { name: 'start_date', label: 'Start date', type: 'date' }, { name: 'end_date', label: 'End date', type: 'date' },
    ...(isAdmin ? [{ name: 'expected_budget', label: 'Expected budget', type: 'number', min: 0, default: 0 }] : []),
    ...(isAdmin && !edit ? [{ name: 'allocated_budget', label: 'Allocated budget', type: 'number', min: 0, default: 0, hint: 'Must fit within the unallocated event budget.' }] : []),
    { name: 'priority', label: 'Priority', type: 'select', options: PRIORITIES, required: true, default: 'medium' },
    ...(isAdmin ? [{ name: 'responsible_id', label: 'Responsible person', type: 'select', options }] : []),
    { name: 'vendor_name', label: 'Vendor name' }, { name: 'location', label: 'Location' },
    { name: 'status', label: 'Status', type: 'select', options: ACT_STATUS, required: true, default: 'not_started' },
    { name: 'required_items_note', label: 'Required items (summary)', type: 'textarea' }, { name: 'notes', label: 'Notes and instructions', type: 'textarea' },
  ];
  return (
    <FormModal title={edit ? 'Edit activity' : 'New activity'} wide onClose={onClose} fields={fields} initial={edit ? activity : {}}
      onSubmit={async (v) => {
        if (v.responsible_id) v.responsible_id = Number(v.responsible_id);
        const r = edit ? await api.put(`/api/activities/${activity.id}`, { ...v, version: activity.version }) : await api.post(`/api/events/${eid}/activities`, v);
        toast(edit ? 'Activity updated' : 'Activity created', 'success'); onSaved?.(r); onClose();
      }} />
  );
}

export function TaskModal({ task, activities, activityId, onClose }) {
  const { eid, isAdmin } = useEvent();
  const toast = useToast();
  const { options } = useMembers(eid);
  const edit = !!task;
  const fields = [
    ...(activityId || edit ? [] : [{ name: 'activity_id', label: 'Activity', type: 'select', required: true, options: activities.map((a) => ({ value: a.id, label: a.name })) }]),
    { name: 'name', label: 'Task name', required: true, wide: true }, { name: 'description', label: 'Description', type: 'textarea' },
    { name: 'assignee_id', label: 'Assigned to', type: 'select', options }, { name: 'priority', label: 'Priority', type: 'select', options: PRIORITIES, required: true, default: 'medium' },
    { name: 'start_date', label: 'Start date', type: 'date' }, { name: 'due_date', label: 'Due date', type: 'date' },
    { name: 'status', label: 'Status', type: 'select', options: TASK_STATUS, required: true, default: 'not_started' },
    { name: 'checklist', label: 'Checklist (one item per line)', type: 'textarea', hint: edit ? 'Saving replaces the checklist.' : undefined, default: task?.checklist?.map((c) => c.text).join('\n') || '' },
  ];
  return (
    <FormModal title={edit ? 'Edit task' : 'New task'} wide onClose={onClose} fields={fields} initial={edit ? { ...task, checklist: task.checklist?.map((c) => c.text).join('\n') || '' } : {}}
      onSubmit={async (v) => {
        const { activity_id, checklist, ...rest } = v;
        if (rest.assignee_id) rest.assignee_id = Number(rest.assignee_id);
        const list = (checklist || '').split('\n').map((s) => s.trim()).filter(Boolean);
        if (edit) await api.put(`/api/tasks/${task.id}`, { ...rest, checklist: isAdmin ? list : undefined, version: task.version });
        else await api.post(`/api/activities/${activityId || activity_id}/tasks`, { ...rest, checklist: list });
        toast(edit ? 'Task updated' : 'Task created', 'success'); onClose();
      }} />
  );
}
