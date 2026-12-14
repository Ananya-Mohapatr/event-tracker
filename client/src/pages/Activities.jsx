import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useEvent } from '../store.jsx';
import { useFetch, Async, Empty, useDebounced, qs, label } from '../ui.jsx';
import { ActivityModal, ACT_STATUS, useCategories } from '../components.jsx';
import { ActivityCard } from './Dashboard.jsx';

export default function Activities() {
  const { eid, cur, colors, isAdmin, perms } = useEvent();
  const nav = useNavigate();
  const [f, setF] = useState({ q: '', status: '', category: '', mine: false });
  const dq = useDebounced(f.q);
  const res = useFetch(`/api/events/${eid}/activities${qs({ ...f, q: dq })}`, [eid]);
  const cats = useCategories();
  const [adding, setAdding] = useState(false);
  return (<>
    <div className="page-head"><div><h1>Activities</h1><p className="muted">Each activity is its own mini-dashboard with budget, expenses, tasks and documents.</p></div>
      {(isAdmin || perms.createActivity) && <div className="actions"><button className="btn primary" onClick={() => setAdding(true)}>+ New activity</button></div>}</div>
    <div className="filters">
      <input placeholder="Search activities…" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} aria-label="Search" />
      <select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })} aria-label="Status"><option value="">All statuses</option>{ACT_STATUS.map((s) => <option key={s} value={s}>{label(s)}</option>)}</select>
      <select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} aria-label="Category"><option value="">All categories</option>{cats.map((c) => <option key={c}>{c}</option>)}</select>
      <label className="row"><input type="checkbox" checked={f.mine} onChange={(e) => setF({ ...f, mine: e.target.checked })} /> Assigned to me</label>
    </div>
    <Async res={res}>{(d) => d.items.length ? <div className="activity-cards">{d.items.map((a) => <ActivityCard key={a.id} a={a} cur={cur} colors={colors} onClick={() => nav(`/events/${eid}/activities/${a.id}`)} />)}</div>
      : <Empty title="No activities match">Try different filters or create an activity.</Empty>}</Async>
    {adding && <ActivityModal onClose={() => setAdding(false)} />}
  </>);
}
