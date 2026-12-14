import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useEvent } from '../store.jsx';
import { useFetch, Async, Tabs, label, fmtDate } from '../ui.jsx';

const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const go = (nav, link) => link && nav(link.replace('/#', ''));

export default function CalendarPage() {
  const { eid } = useEvent();
  const nav = useNavigate();
  const res = useFetch(`/api/events/${eid}/calendar`, [eid]);
  const [view, setView] = useState('month');
  const [cursor, setCursor] = useState(() => new Date());
  const todayIso = iso(new Date());
  const shift = (n) => { const d = new Date(cursor); view === 'month' ? d.setMonth(d.getMonth() + n) : d.setDate(d.getDate() + 7 * n); setCursor(d); };
  return (<>
    <div className="page-head"><div><h1>Calendar</h1><p className="muted">Event dates, activity starts, task deadlines, payment due dates, vendor follow-ups and reminders.</p></div>
      <div className="actions"><button className="btn" onClick={() => shift(-1)} aria-label="Previous">‹</button><button className="btn" onClick={() => setCursor(new Date())}>Today</button><button className="btn" onClick={() => shift(1)} aria-label="Next">›</button></div></div>
    <Tabs tabs={[{ id: 'month', label: 'Month' }, { id: 'week', label: 'Week' }, { id: 'agenda', label: 'Agenda' }]} value={view} onChange={setView} />
    <Async res={res}>{(d) => {
      const by = {};
      d.items.forEach((i) => { (by[i.date] ||= []).push(i); });
      const chip = (i, k) => <span key={k} className={`chip ${i.type}`} title={i.title} onClick={() => go(nav, i.link)}>{i.title}</span>;
      if (view === 'agenda') {
        const upcoming = d.items.filter((i) => i.date >= todayIso);
        const dates = [...new Set(upcoming.map((i) => i.date))];
        return <div className="card">{dates.length ? dates.map((dt) => <div key={dt} className="side-list"><div><b>{fmtDate(dt)}</b>{by[dt].map((i, k) => <div key={k} className={`chip ${i.type}`} style={{ whiteSpace: 'normal' }} onClick={() => go(nav, i.link)}>{label(i.type)}: {i.title}</div>)}</div></div>) : <p className="muted">Nothing upcoming.</p>}</div>;
      }
      let days;
      if (view === 'month') {
        const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
        const start = new Date(first); start.setDate(1 - ((first.getDay() + 6) % 7));
        days = Array.from({ length: 42 }, (_, i) => { const x = new Date(start); x.setDate(start.getDate() + i); return x; });
      } else {
        const start = new Date(cursor); start.setDate(cursor.getDate() - ((cursor.getDay() + 6) % 7));
        days = Array.from({ length: 7 }, (_, i) => { const x = new Date(start); x.setDate(start.getDate() + i); return x; });
      }
      return (<div className="card"><h2>{view === 'month' ? cursor.toLocaleString(undefined, { month: 'long', year: 'numeric' }) : `Week of ${fmtDate(iso(days[0]))}`}</h2>
        <div className="cal">{['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((x) => <div key={x} className="dow">{x}</div>)}
          {days.map((x) => { const k = iso(x); return <div key={k} className={`day ${view === 'month' && x.getMonth() !== cursor.getMonth() ? 'dim' : ''} ${k === todayIso ? 'today' : ''}`} style={view === 'week' ? { minHeight: 220 } : undefined}><b>{x.getDate()}</b>{(by[k] || []).map((i, n) => chip(i, n))}</div>; })}</div>
        <div className="legend-row" style={{ marginTop: 10 }}>{['event', 'activity', 'task', 'payment', 'vendor', 'reminder'].map((t) => <span key={t}><span className={`chip ${t}`} style={{ display: 'inline-block' }}>{label(t)}</span></span>)}</div></div>);
    }}</Async>
  </>);
}
