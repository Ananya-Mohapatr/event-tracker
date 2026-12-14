import { useState } from 'react';
import { api, queueOp, isNetworkError } from '../api.js';
import { useEvent } from '../store.jsx';
import { useFetch, Async, Table, Stat, StatusBadge, Badge, Progress, useToast, fmtDate, label, qs, Empty } from '../ui.jsx';
import { TaskModal, TASK_STATUS, useMembers } from '../components.jsx';

export default function Tasks() {
  const { eid, isAdmin } = useEvent();
  const toast = useToast();
  const [f, setF] = useState({ mine: false, status: '', assignee_id: '', activity_id: '', q: '' });
  const res = useFetch(`/api/events/${eid}/tasks${qs(f)}`, [eid]);
  const acts = useFetch(`/api/events/${eid}/activities`, [eid]);
  const { options } = useMembers(eid);
  const [modal, setModal] = useState(null);
  const setStatus = async (t, status) => {
    try { await api.put(`/api/tasks/${t.id}`, { status }); }
    catch (e) { if (isNetworkError(e)) { await queueOp({ type: 'task.status', task_id: t.id, activity_id: t.activity_id, base_version: t.version, payload: { status }, label: `Task "${t.name}" → ${label(status)}` }); toast('Offline — saved and will sync', 'info'); } else toast(e.message, 'error'); }
  };
  const mineActs = (acts.data?.items || []).filter((a) => isAdmin || a.assigned_to_me);
  return (<>
    <div className="page-head"><div><h1>Tasks</h1><p className="muted">Task progress flows up into activity progress and the event readiness score.</p></div><div className="actions"><button className="btn primary" disabled={!mineActs.length} onClick={() => setModal({})}>+ New task</button></div></div>
    <Async res={res}>{(d) => (<>
      <div className="stats"><Stat title="Total" value={d.stats.total} /><Stat title="Completed" value={d.stats.completed} tone="green" /><Stat title="Pending" value={d.stats.pending} /><Stat title="Overdue" value={d.stats.overdue} tone={d.stats.overdue ? 'red' : 'green'} /><Stat title="Blocked" value={d.stats.blocked} tone={d.stats.blocked ? 'orange' : 'green'} /><Stat title="Completion" value={`${d.stats.completion}%`} /></div>
      <div className="filters">
        <input placeholder="Search tasks…" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} aria-label="Search tasks" />
        <select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })} aria-label="Status"><option value="">All statuses</option>{TASK_STATUS.map((s) => <option key={s} value={s}>{label(s)}</option>)}</select>
        <select value={f.activity_id} onChange={(e) => setF({ ...f, activity_id: e.target.value })} aria-label="Activity"><option value="">All activities</option>{(acts.data?.items || []).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>
        <select value={f.assignee_id} onChange={(e) => setF({ ...f, assignee_id: e.target.value })} aria-label="Assignee"><option value="">Anyone</option>{options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
        <label className="row"><input type="checkbox" checked={f.mine} onChange={(e) => setF({ ...f, mine: e.target.checked })} /> My tasks</label>
      </div>
      <div className="card">{d.items.length === 0 ? <Empty title="No tasks">Nothing matches — add a task to get started.</Empty> : <Table rows={d.items} columns={[
        { title: 'Task', render: (t) => <><b>{t.name}</b> {t.overdue && <Badge tone="red">Overdue</Badge>}<br /><small>{t.checklist.filter((c) => c.done).length}/{t.checklist.length} checklist · {t.comment_count} comments</small></> },
        { title: 'Activity', key: 'activity_name' }, { title: 'Assignee', key: 'assignee_name' }, { title: 'Due', render: (t) => fmtDate(t.due_date) }, { title: 'Priority', render: (t) => <StatusBadge s={t.priority} /> },
        { title: 'Status', render: (t) => <select value={t.status} onChange={(e) => setStatus(t, e.target.value)} aria-label={`Status of ${t.name}`} style={{ width: 'auto' }}>{TASK_STATUS.map((s) => <option key={s} value={s}>{label(s)}</option>)}</select> },
        ...(isAdmin ? [{ title: '', render: (t) => <button className="btn sm" onClick={() => setModal(t)}>Edit</button> }] : [])]} />}</div>
    </>)}</Async>
    {modal && <TaskModal task={modal.id ? modal : null} activities={mineActs} onClose={() => setModal(null)} />}
  </>);
}
