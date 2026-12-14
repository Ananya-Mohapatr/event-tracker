import { useState, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api.js';
import { useFetch, Async, FormModal, Progress, StatusBadge, Empty, useToast, label, fmtDate, money, useDebounced, qs, Pager, Badge } from '../ui.jsx';

const TYPES = ['wedding', 'engagement', 'birthday', 'anniversary', 'corporate', 'conference', 'seminar', 'festival', 'family', 'religious', 'travel', 'custom'];
const STATUSES = ['draft', 'planning', 'in_progress', 'on_hold', 'completed', 'archived', 'cancelled'];

export const eventFields = (isCreate) => [
  { name: 'name', label: 'Event name', required: true, max: 200 },
  { name: 'type', label: 'Event type', type: 'select', options: TYPES, required: true, default: 'wedding' },
  { name: 'description', label: 'Description', type: 'textarea' },
  { name: 'start_date', label: 'Start date', type: 'date' }, { name: 'end_date', label: 'End date', type: 'date' },
  { name: 'location', label: 'Location' },
  { name: 'budget', label: 'Total available budget', type: 'number', required: true, min: 0, default: 0 },
  { name: 'currency', label: 'Currency (ISO code)', required: true, default: 'INR', max: 3 },
  { name: 'status', label: 'Status', type: 'select', options: STATUSES, required: true, default: 'planning' },
  { name: 'guests', label: 'Expected guests', type: 'number', step: '1', min: 0 }, { name: 'event_days', label: 'Number of event days', type: 'number', step: '1', min: 1 },
  { name: 'theme', label: 'Theme' }, { name: 'contact', label: 'Event contact details' },
  { name: 'venue_details', label: 'Venue details', type: 'textarea' }, { name: 'notes', label: 'Important notes', type: 'textarea' },
  { name: 'cover_image', label: 'Cover image URL (optional)', wide: true },
  ...(isCreate ? [] : []),
];

function TemplatePreview({ vals, templates }) {
  const list = templates?.[vals.type] || [];
  const b = Number(vals.budget) || 0;
  if (!vals.apply_template) return null;
  return (
    <div className="hint-box">
      <b>Suggested activities and budget split</b> (editable later)
      <div className="table-wrap" style={{ maxHeight: 180, overflow: 'auto', marginTop: 6 }}>
        <table className="table"><tbody>{list.map((a) => <tr key={a.name}><td>{a.name}</td><td className="r">{a.pct}%</td><td className="r">{vals.apply_budget_suggestion ? money(Math.floor((b * a.pct) / 100), vals.currency || 'INR', { compact: true }) : '—'}</td></tr>)}</tbody></table>
      </div>
    </div>
  );
}

export default function Events() {
  const nav = useNavigate();
  const toast = useToast();
  const [q, setQ] = useState(''), [status, setStatus] = useState(''), [page, setPage] = useState(1);
  const dq = useDebounced(q);
  const res = useFetch(`/api/events${qs({ q: dq, status, page })}`);
  const tpl = useFetch('/api/events/templates');
  const invites = useFetch('/api/me/events/pending-invites');
  const [creating, setCreating] = useState(false);
  const file = useRef();
  const restore = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try { const j = await api.post('/api/events/restore', JSON.parse(await f.text())); toast('Backup restored as a new event', 'success'); nav(`/events/${j.event_id}`); }
    catch (x) { toast(x.message, 'error'); } finally { e.target.value = ''; }
  };
  return (
    <>
      <div className="page-head">
        <div><h1>My Events</h1><p className="muted">Every event is its own workspace with a separate budget, team, activities and records.</p></div>
        <div className="actions">
          <button className="btn" onClick={() => file.current.click()}>Restore backup</button>
          <input ref={file} type="file" accept="application/json,.json" hidden onChange={restore} />
          <button className="btn primary" onClick={() => setCreating(true)}>+ Create event</button>
        </div>
      </div>
      {invites.data?.items?.length > 0 && <div className="banner warn">You have {invites.data.items.length} pending invitation(s) — check the invitation link you were sent to join.</div>}
      <div className="filters">
        <input placeholder="Search events…" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} aria-label="Search events" />
        <select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} aria-label="Filter by status"><option value="">All statuses</option>{STATUSES.map((s) => <option key={s} value={s}>{label(s)}</option>)}</select>
      </div>
      <Async res={res}>{(d) => d.items.length === 0 ? (
        <Empty title="No events yet" action={<button className="btn primary" onClick={() => setCreating(true)}>Create your first event</button>}>Pick an event type and we'll suggest activities and a budget split.</Empty>
      ) : (
        <>
          <div className="activity-cards">
            {d.items.map((e) => (
              <div key={e.id} className="act-card" onClick={() => nav(`/events/${e.id}`)} tabIndex={0} onKeyDown={(k) => k.key === 'Enter' && nav(`/events/${e.id}`)}>
                {e.cover_image && <img src={e.cover_image} alt="" style={{ width: '100%', height: 100, objectFit: 'cover', borderRadius: 8 }} />}
                <h3><span>{e.name}</span><StatusBadge s={e.status} /></h3>
                <div className="muted">{label(e.type)} · {fmtDate(e.start_date)}{e.end_date && e.end_date !== e.start_date ? ` – ${fmtDate(e.end_date)}` : ''}</div>
                <div className="row"><Badge tone={e.my_role === 'admin' ? 'blue' : 'gray'}>{e.my_role === 'admin' ? 'Admin' : 'Team member'}</Badge>{e.days_remaining !== null && e.days_remaining >= 0 && <Badge tone="gray">{e.days_remaining} days to go</Badge>}</div>
                {e.budget !== undefined && <div className="kv"><span>Budget</span><b>{money(e.budget, e.currency, { compact: true })}</b><span>Spent</span><b>{money(e.summary.total_expenses, e.currency, { compact: true })}</b></div>}
                {e.summary.utilization !== undefined && <Progress value={e.summary.utilization} band={e.summary.band} colors={{ green: '#2e9e5b', yellow: '#e0b400', orange: '#f08a24', red: '#d64545' }} />}
                <small>{e.summary.activities_total} activities · {e.summary.task_completion}% tasks done</small>
              </div>
            ))}
          </div>
          <Pager page={d.page} limit={d.limit} total={d.total} onPage={setPage} />
        </>
      )}</Async>
      {creating && (
        <FormModal title="Create event" wide onClose={() => setCreating(false)} submitText="Create event"
          fields={[...eventFields(true), { name: 'apply_template', label: 'Add template activities, tasks and items', type: 'checkbox', default: true }, { name: 'apply_budget_suggestion', label: 'Allocate budget using suggested split', type: 'checkbox', default: true }]}
          onSubmit={async (v) => { const e = await api.post('/api/events', v); toast('Event created', 'success'); nav(`/events/${e.id}`); }}>
          {(vals) => <TemplatePreview vals={vals} templates={tpl.data?.templates} />}
        </FormModal>
      )}
    </>
  );
}
