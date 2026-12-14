import { useEffect, useState } from 'react';
import { NavLink, Outlet, useNavigate, useParams, Link } from 'react-router-dom';
import { useAuth, useTheme } from './store.jsx';
import { api, onMutation, flushQueue, pendingOps, discardOp } from './api.js';
import { onSync } from './offline.js';
import { useFetch, Modal, label, fmtDateTime } from './ui.jsx';

const NAV = [
  ['', 'Dashboard', '▦'], ['activities', 'Activities', '☰'], ['budget', 'Budget', '◔'], ['expenses', 'Expenses', '₹'], ['payments', 'Payments', '⇄'],
  ['vendors', 'Vendors', '⚑'], ['tasks', 'Tasks', '✔'], ['team', 'Team', '☺'], ['calendar', 'Calendar', '▤'], ['analytics', 'Analytics & Reports', '◕'],
  ['documents', 'Documents', '▭'], ['settings', 'Settings', '⚙'],
];

function SyncStatus() {
  const [ops, setOps] = useState([]);
  const [online, setOnline] = useState(navigator.onLine);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const refreshOps = () => pendingOps().then(setOps);
  useEffect(() => {
    refreshOps();
    const off = onSync((s) => { setBusy(s.type === 'syncing'); refreshOps(); });
    const a = () => setOnline(true), b = () => setOnline(false);
    window.addEventListener('online', a); window.addEventListener('offline', b);
    return () => { off(); window.removeEventListener('online', a); window.removeEventListener('offline', b); };
  }, []);
  const pending = ops.filter((o) => o.state === 'pending').length;
  const failed = ops.length - pending;
  const text = !online ? 'Offline' : busy ? 'Syncing…' : failed ? `${failed} need attention` : pending ? `${pending} pending` : 'Synced';
  const tone = !online ? 'orange' : failed ? 'red' : pending || busy ? 'blue' : 'green';
  return (
    <>
      <button className={`sync ${tone}`} onClick={() => setOpen(true)} title="Synchronisation status"><i />{text}</button>
      {open && (
        <Modal title="Offline changes & sync" onClose={() => setOpen(false)} footer={<button className="btn primary" disabled={!online || busy} onClick={() => flushQueue()}>Sync now</button>}>
          <p className="muted">{online ? 'You are online.' : 'You are offline: new expenses, payments and task updates are saved on this device and sent when you reconnect.'}</p>
          {!ops.length && <p>Nothing waiting to sync.</p>}
          {ops.map((o) => (
            <div key={o.op_id} className="queue-item">
              <div><b>{o.label || o.type}</b><div className="muted">{fmtDateTime(o.queued_at)} · {label(o.state)}{o.message ? ` — ${o.message}` : ''}</div></div>
              {o.state !== 'pending' && <button className="btn sm" onClick={() => discardOp(o.op_id)}>Discard</button>}
            </div>
          ))}
        </Modal>
      )}
    </>
  );
}

function Bell() {
  const res = useFetch('/api/notifications?limit=1');
  useEffect(() => { const t = setInterval(res.reload, 60000); return () => clearInterval(t); }, []); // eslint-disable-line
  const n = res.data?.unread || 0;
  return <Link to="/notifications" className="icon-btn bell" aria-label={`Notifications (${n} unread)`}>🔔{n > 0 && <span className="dot">{n > 99 ? '99+' : n}</span>}</Link>;
}

export default function Layout() {
  const { user, logout } = useAuth();
  const { theme, toggle } = useTheme();
  const { eid } = useParams();
  const nav = useNavigate();
  const [open, setOpen] = useState(false);
  const events = useFetch('/api/events?limit=100');
  const base = eid ? `/events/${eid}` : null;
  useEffect(() => setOpen(false), [eid]);
  return (
    <div className="shell">
      <aside className={`sidebar ${open ? 'open' : ''}`}>
        <div className="brand"><img src="/icon.svg" alt="" width="28" height="28" /> Event Tracker</div>
        <nav aria-label="Main">
          <NavLink to="/events" end onClick={() => setOpen(false)}><span>★</span>My Events</NavLink>
          {base && NAV.map(([p, t, ic]) => <NavLink key={p} to={p ? `${base}/${p}` : base} end={p === ''} onClick={() => setOpen(false)}><span>{ic}</span>{t}</NavLink>)}
          <NavLink to="/notifications" onClick={() => setOpen(false)}><span>🔔</span>Notifications</NavLink>
        </nav>
        <div className="sidebar-foot muted">{user.name}<br /><small>{user.email}</small></div>
      </aside>
      {open && <div className="scrim" onClick={() => setOpen(false)} />}
      <div className="main">
        <header className="topbar">
          <button className="icon-btn menu" onClick={() => setOpen(true)} aria-label="Open menu">☰</button>
          <select aria-label="Switch event" value={eid || ''} onChange={(e) => nav(e.target.value ? `/events/${e.target.value}` : '/events')}>
            <option value="">All events…</option>
            {events.data?.items.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
          </select>
          <div className="spacer" />
          <SyncStatus />
          <button className="icon-btn" onClick={toggle} aria-label="Toggle theme">{theme === 'dark' ? '☀' : '☾'}</button>
          <Bell />
          <button className="btn sm" onClick={() => logout().then(() => nav('/login'))}>Sign out</button>
        </header>
        <main className="content"><Outlet /></main>
      </div>
    </div>
  );
}
