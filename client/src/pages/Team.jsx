import { useState } from 'react';
import { api } from '../api.js';
import { useEvent } from '../store.jsx';
import { useFetch, Async, Table, Modal, FormModal, Badge, useToast, useConfirm, label } from '../ui.jsx';

export default function Team() {
  const { eid, isAdmin } = useEvent();
  const toast = useToast();
  const confirm = useConfirm();
  const res = useFetch(`/api/events/${eid}/members`, [eid]);
  const acts = useFetch(isAdmin ? `/api/events/${eid}/activities` : null, [eid]);
  const [invite, setInvite] = useState(false), [edit, setEdit] = useState(null), [link, setLink] = useState(null);
  const permFields = [
    { name: 'createActivity', label: 'Can create activities', type: 'checkbox' }, { name: 'viewFinancials', label: 'Can see event-wide financial information', type: 'checkbox' },
    { name: 'viewReports', label: 'Can view analytics & reports', type: 'checkbox' }, { name: 'export', label: 'Can export data', type: 'checkbox' }];
  return (<>
    <div className="page-head"><div><h1>Team</h1><p className="muted">Invite people, set what they can see and do, and track their contributions.</p></div>{isAdmin && <div className="actions"><button className="btn primary" onClick={() => setInvite(true)}>+ Invite member</button></div>}</div>
    <Async res={res}>{(d) => <div className="card"><Table rows={d.items} columns={[
      { title: 'Member', render: (m) => <><b>{m.name || m.email}</b>{m.is_owner && <> <Badge tone="blue">Owner</Badge></>}<br /><small>{m.email}</small></> },
      { title: 'Role', render: (m) => <Badge tone={m.role === 'admin' ? 'blue' : 'gray'}>{m.role === 'admin' ? 'Admin' : 'Team member'}</Badge> },
      { title: 'Status', render: (m) => (!m.active ? <Badge tone="red">Deactivated</Badge> : m.status === 'invited' ? <Badge tone="orange">Invited</Badge> : <Badge tone="green">Active</Badge>) },
      { title: 'Activities', right: true, key: 'activity_count' }, { title: 'Pending tasks', right: true, key: 'pending_tasks' }, { title: 'Tasks done', right: true, key: 'completed_tasks' }, { title: 'Expenses recorded', right: true, key: 'expenses_recorded' },
      ...(isAdmin ? [{ title: '', render: (m) => <span className="row"><button className="btn sm" onClick={() => setEdit(m)}>Manage</button>
</span> }] : [])]} /></div>}</Async>
    {invite && <FormModal title="Invite team member" wide onClose={() => setInvite(false)} submitText="Send invitation" extraKeys={['activity_ids']}
      fields={[{ name: 'email', label: 'Email', type: 'email', required: true }, { name: 'name', label: 'Name' }, { name: 'role', label: 'Role', type: 'select', required: true, default: 'member', options: [{ value: 'member', label: 'Team member' }, { value: 'admin', label: 'Administrator' }] }, ...permFields.map((f) => ({ ...f, show: (v) => v.role !== 'admin' }))]}
      onSubmit={async (v) => { const { email, name, role, activity_ids, ...p } = v; const r = await api.post(`/api/events/${eid}/members`, { email, name, role, permissions: p, activity_ids }); setInvite(false); if (r.invite_link) setLink(r.invite_link); else toast('Member added', 'success'); }}>
      {(vals, set) => vals.role !== 'admin' && <div className="field wide" style={{ marginTop: 10 }}><span style={{ fontWeight: 600, fontSize: 12.5 }}>Assign to activities (existing users)</span><div className="row">{(acts.data?.items || []).map((a) => <label key={a.id} className="row" style={{ gap: 4 }}><input type="checkbox" checked={(vals.activity_ids || []).includes(a.id)} onChange={(e) => set('activity_ids', e.target.checked ? [...(vals.activity_ids || []), a.id] : (vals.activity_ids || []).filter((x) => x !== a.id))} />{a.name}</label>)}</div></div>}
    </FormModal>}
    {link && <Modal title="Invitation created" onClose={() => setLink(null)}><p>This person doesn't have an account yet. They were emailed this link (or share it directly):</p><input readOnly value={link} onFocus={(e) => e.target.select()} /><p className="muted" style={{ marginTop: 8 }}>They must register or sign in with the invited email address. The link also works as a fallback if the email does not arrive.</p></Modal>}
    {edit && <FormModal title={`Manage ${edit.name || edit.email}`} onClose={() => setEdit(null)} initial={{ ...edit, ...edit.permissions }} extraKeys={['activity_ids']}
      fields={[{ name: 'name', label: 'Name' }, { name: 'role', label: 'Role', type: 'select', required: true, options: [{ value: 'member', label: 'Team member' }, { value: 'admin', label: 'Administrator' }] }, ...permFields.map((f) => ({ ...f, show: (v) => v.role !== 'admin' })), { name: 'active', label: 'Active (untick to deactivate)', type: 'checkbox' }]}
      onSubmit={async (v) => { const { name, role, active, activity_ids, ...p } = v; await api.put(`/api/events/${eid}/members/${edit.id}`, { name, role, active, permissions: p, activity_ids }); toast('Member updated', 'success'); setEdit(null); }}>
      {(vals, set) => <>
        {edit.user_id && vals.role !== 'admin' && <div className="field wide" style={{ marginTop: 10 }}><span style={{ fontWeight: 600, fontSize: 12.5 }}>Activity assignments (replaces current)</span><div className="row">{(acts.data?.items || []).map((a) => { const cur = vals.activity_ids; return <label key={a.id} className="row" style={{ gap: 4 }}><input type="checkbox" checked={!!cur?.includes(a.id)} onChange={(e) => set('activity_ids', e.target.checked ? [...(cur || []), a.id] : (cur || []).filter((x) => x !== a.id))} />{a.name}</label>; })}</div><small>Leave all untouched to keep current assignments.</small></div>}
        {!edit.is_owner && <button type="button" className="btn danger sm" style={{ marginTop: 12 }} onClick={async () => { if (await confirm('Remove this member from the event? Their tasks and activity responsibilities become unassigned.', { danger: true, confirmText: 'Remove' })) { await api.del(`/api/events/${eid}/members/${edit.id}`); toast('Member removed', 'success'); setEdit(null); } }}>Remove from event</button>}
      </>}
    </FormModal>}
  </>);
}
