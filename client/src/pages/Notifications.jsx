import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api.js';
import { useFetch, Async, Table, FormModal, Badge, useToast, fmtDateTime, label, Empty } from '../ui.jsx';

export default function Notifications() {
  const nav = useNavigate();
  const toast = useToast();
  const [unread, setUnread] = useState(false), [adding, setAdding] = useState(false);
  const res = useFetch(`/api/notifications?limit=100${unread ? '&unread=true' : ''}`, [unread]);
  const rem = useFetch('/api/reminders');
  const events = useFetch('/api/events?limit=100');
  const open = async (n) => { if (!n.is_read) await api.put(`/api/notifications/${n.id}/read`).catch(() => {}); if (n.link) nav(n.link.replace('/#', '')); };
  return (<>
    <div className="page-head"><div><h1>Notifications</h1><p className="muted">In-app alerts for assignments, deadlines, payments, approvals and budget thresholds. Email copies are sent when SMTP is configured.</p></div>
      <div className="actions"><label className="row"><input type="checkbox" checked={unread} onChange={(e) => setUnread(e.target.checked)} /> Unread only</label><button className="btn" onClick={() => api.put('/api/notifications/read-all')}>Mark all read</button><button className="btn primary" onClick={() => setAdding(true)}>+ Reminder</button></div></div>
    <div className="grid g2" style={{ gridTemplateColumns: 'minmax(0,2fr) minmax(0,1fr)' }}>
      <Async res={res}>{(d) => <div className="card">{d.items.length === 0 ? <Empty title="You're all caught up">No notifications.</Empty> : d.items.map((n) => (
        <div key={n.id} className="side-list" style={{ cursor: 'pointer', opacity: n.is_read ? 0.65 : 1 }} onClick={() => open(n)}><div><div className="row" style={{ justifyContent: 'space-between' }}><b>{!n.is_read && '● '}{n.title}</b><small>{fmtDateTime(n.created_at)}</small></div>{n.body && <div className="muted">{n.body}</div>}<small>{n.event_name} · {label(n.type)}</small></div></div>))}</div>}</Async>
      <div className="card"><h2>My reminders</h2><Async res={rem}>{(d) => d.items.length ? d.items.map((r) => <div key={r.id} className="side-list"><div className="row" style={{ justifyContent: 'space-between' }}><span><b>{r.description}</b><br /><small>{r.event_name} · {fmtDateTime(r.remind_at)} · {label(r.frequency)}</small></span><button className="btn sm" onClick={() => api.del(`/api/reminders/${r.id}`)}>✕</button></div></div>) : <p className="muted">No reminders set.</p>}</Async></div>
    </div>
    {adding && <FormModal title="Set a reminder" onClose={() => setAdding(false)} submitText="Create reminder"
      fields={[{ name: 'event_id', label: 'Event', type: 'select', required: true, options: (events.data?.items || []).map((e) => ({ value: e.id, label: e.name })) }, { name: 'description', label: 'Reminder', required: true, wide: true },
        { name: 'remind_at', label: 'Date and time', type: 'datetime-local', required: true }, { name: 'frequency', label: 'Frequency', type: 'select', required: true, default: 'once', options: ['once', 'daily', 'weekly', 'monthly'] }]}
      onSubmit={async (v) => { await api.post('/api/reminders', { ...v, event_id: Number(v.event_id), remind_at: new Date(v.remind_at).toISOString(), offsets_days: v.also ? [7, 3, 1] : undefined }); toast('Reminder set', 'success'); setAdding(false); }}>
      {(vals, set) => <label className="row" style={{ marginTop: 10 }}><input type="checkbox" checked={!!vals.also} onChange={(e) => set('also', e.target.checked)} /> Also remind me 7, 3 and 1 days before</label>}
    </FormModal>}
  </>);
}
