import { useState } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { PieChart, Pie, Cell, Tooltip, ResponsiveContainer, BarChart, Bar, XAxis, YAxis, CartesianGrid, Legend, LineChart, Line } from 'recharts';
import { api } from '../api.js';
import { useEvent } from '../store.jsx';
import { useFetch, Async, Stat, Progress, StatusBadge, Badge, money, pctFmt, fmtDate, label, PALETTE, useToast, Empty } from '../ui.jsx';
import { AddExpenseModal, ActivityModal, TaskModal } from '../components.jsx';

export const PieBox = ({ data, cur, height = 260 }) => (
  <div className="chart-box" style={{ height }}>
    {data?.length ? (
      <ResponsiveContainer>
        <PieChart>
          <Pie data={data} dataKey="value" nameKey="name" innerRadius="45%" outerRadius="75%" paddingAngle={1}>{data.map((d, i) => <Cell key={i} fill={PALETTE[i % PALETTE.length]} />)}</Pie>
          <Tooltip formatter={(v) => (cur ? money(v, cur) : v)} />
          <Legend wrapperStyle={{ fontSize: 11 }} />
        </PieChart>
      </ResponsiveContainer>
    ) : <div className="empty small">No data yet</div>}
  </div>
);
export const BarsBox = ({ data, keys, cur, height = 260, layout }) => (
  <div className="chart-box" style={{ height }}>
    {data?.length ? (
      <ResponsiveContainer>
        <BarChart data={data} layout={layout} margin={{ left: layout ? 40 : 0 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="#8884" />
          {layout ? <><XAxis type="number" tick={{ fontSize: 11 }} /><YAxis type="category" dataKey="name" width={110} tick={{ fontSize: 11 }} /></> : <><XAxis dataKey="name" tick={{ fontSize: 10 }} interval={0} angle={-25} textAnchor="end" height={60} /><YAxis tick={{ fontSize: 11 }} /></>}
          <Tooltip formatter={(v) => (cur ? money(v, cur) : v)} /><Legend wrapperStyle={{ fontSize: 11 }} />
          {keys.map(([k, name, color], i) => <Bar key={k} dataKey={k} name={name} fill={color || PALETTE[i]} radius={[3, 3, 0, 0]} />)}
        </BarChart>
      </ResponsiveContainer>
    ) : <div className="empty small">No data yet</div>}
  </div>
);
export const LineBox = ({ data, cur, height = 260 }) => (
  <div className="chart-box" style={{ height }}>
    {data?.length ? (
      <ResponsiveContainer><LineChart data={data}><CartesianGrid strokeDasharray="3 3" stroke="#8884" /><XAxis dataKey="period" tick={{ fontSize: 11 }} /><YAxis tick={{ fontSize: 11 }} /><Tooltip formatter={(v) => money(v, cur)} /><Line type="monotone" dataKey="amount" stroke="#2f6fb3" strokeWidth={2} dot /></LineChart></ResponsiveContainer>
    ) : <div className="empty small">No expenses recorded yet</div>}
  </div>
);

export function BudgetBar({ s, colors, bands, cur }) {
  const util = s.utilization;
  const band = s.band;
  return (
    <div className="card">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h2 style={{ margin: 0 }}>Overall budget utilization</h2>
        <Badge tone={{ green: 'green', yellow: 'orange', orange: 'orange', red: 'red' }[band]}>{pctFmt(util)} utilized</Badge>
      </div>
      <div className="hero-bar">
        <div className="progress" style={{ height: 28 }} role="progressbar" aria-valuenow={Math.round(util)} aria-valuemin={0} aria-valuemax={100} aria-label="Budget utilization">
          <div style={{ width: `${Math.min(100, util)}%`, background: colors[band], display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff', fontWeight: 700, fontSize: 13, minWidth: util > 6 ? 0 : 'auto' }}>{util >= 8 ? pctFmt(util) : ''}</div>
        </div>
      </div>
      <div className="hero-legend">
        <span>Total budget: <b>{money(s.total_budget, cur)}</b></span>
        <span>Actual expenses: <b>{money(s.total_expenses, cur)}</b></span>
        <span className={s.remaining_budget < 0 ? 'neg' : ''}>Remaining: <b>{money(s.remaining_budget, cur)}</b> ({pctFmt(s.remaining_pct)})</span>
      </div>
      <div className="legend-row" style={{ marginTop: 8 }}>
        {[['green', `< ${bands.green}%`], ['yellow', `${bands.green}–${bands.yellow}%`], ['orange', `${bands.yellow}–${bands.orange}%`], ['red', `> ${bands.orange}%`]].map(([k, t]) => <span key={k}><i style={{ background: colors[k] }} />{t}</span>)}
      </div>
    </div>
  );
}

export function ActivityCard({ a, cur, colors, onClick }) {
  if (a.restricted) {
    return (<div className="act-card" onClick={onClick}><h3><span>{a.name}</span><StatusBadge s={a.status} /></h3><div className="muted">{a.responsible_name || 'Unassigned'} · {fmtDate(a.end_date)}</div><small>Financial details are restricted for this activity.</small></div>);
  }
  return (
    <div className="act-card" onClick={onClick} tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && onClick()}>
      <h3><span>{a.name}</span><StatusBadge s={a.status} /></h3>
      <div className="kv">
        <span>Allocated</span><b>{money(a.allocated_budget, cur, { compact: true })}</b>
        <span>Actual expenses</span><b>{money(a.actual_expense, cur, { compact: true })}</b>
        <span>Remaining</span><b className={a.remaining_budget < 0 ? 'neg' : ''}>{money(a.remaining_budget, cur, { compact: true })}</b>
        <span>Outstanding</span><b>{money(a.outstanding, cur, { compact: true })}</b>
      </div>
      <div><small>Budget used</small><Progress value={a.utilization} band={a.band} colors={colors} over={a.over_budget} /></div>
      <div><small>Task completion</small><Progress value={a.task_completion} colors={{}} /></div>
      <div className="row" style={{ justifyContent: 'space-between' }}><small>{a.responsible_name || 'No owner'}</small><small>Due {fmtDate(a.end_date)}</small></div>
      {a.over_budget && <Badge tone="red">Over budget</Badge>}
    </div>
  );
}

function MemberHome() {
  const { eid, cur } = useEvent();
  const nav = useNavigate();
  const res = useFetch(`/api/events/${eid}/my`, [eid]);
  return (
    <Async res={res}>{(d) => (
      <div className="grid g2">
        <div className="card"><h2>My assigned activities</h2>{d.activities.length ? d.activities.map((a) => <div key={a.id} className="side-list"><div className="row" style={{ justifyContent: 'space-between' }}><Link to={`/events/${eid}/activities/${a.id}`}>{a.name}</Link><StatusBadge s={a.status} /></div></div>) : <p className="muted">Nothing assigned yet.</p>}</div>
        <div className="card"><h2>My pending tasks ({d.pending_tasks.length})</h2>{d.pending_tasks.map((t) => <div key={t.id} className="side-list"><div><b>{t.name}</b> <small>· {t.activity_name} · due {fmtDate(t.due_date)}</small> <StatusBadge s={t.status} /></div></div>)}{!d.pending_tasks.length && <p className="muted">All caught up.</p>}</div>
        <div className="card"><h2>Upcoming deadlines</h2>{d.upcoming_deadlines.map((t) => <div key={t.id} className="side-list"><div>{fmtDate(t.due_date)} — {t.name}</div></div>)}{!d.upcoming_deadlines.length && <p className="muted">No deadlines in the next 14 days.</p>}</div>
        <div className="card"><h2>Pending updates</h2>{d.pending_updates.slice(0, 8).map((x, i) => <div key={i} className="side-list"><div>{x}</div></div>)}{!d.pending_updates.length && <p className="muted">Nothing pending.</p>}</div>
        <div className="card"><h2>Expenses I recorded</h2><p>Total: <b>{money(d.my_expense_total, cur)}</b></p>{d.my_expenses.slice(0, 6).map((e) => <div key={e.id} className="side-list"><div>{e.title} — {money(e.total, cur)} <StatusBadge s={e.approval_status === 'approved' ? e.payment_status : e.approval_status} /></div></div>)}<button className="btn sm" style={{ marginTop: 8 }} onClick={() => nav(`/events/${eid}/expenses`)}>Open expenses</button></div>
        <div className="card"><h2>Completed tasks ({d.completed_tasks.length})</h2>{d.completed_tasks.slice(0, 6).map((t) => <div key={t.id} className="side-list"><div>✔ {t.name}</div></div>)}</div>
      </div>
    )}</Async>
  );
}

export default function Dashboard() {
  const { eid, ev, cur, fin, isAdmin, colors, settings, daysRemaining, suggestedStatus, perms, reload: reloadEvent } = useEvent();
  const nav = useNavigate();
  const toast = useToast();
  const res = useFetch(`/api/events/${eid}/dashboard`, [eid]);
  const [modal, setModal] = useState(null);
  const base = `/events/${eid}`;
  const applyStatus = async () => { await api.put(`/api/events/${eid}/status`, { status: suggestedStatus }); toast('Status updated', 'success'); reloadEvent(); };
  return (
    <>
      <div className="page-head">
        <div>
          <h1>{ev.name}</h1>
          <div className="row muted"><StatusBadge s={ev.status} /><span>{label(ev.type)}</span><span>· {fmtDate(ev.start_date)}{ev.end_date && ev.end_date !== ev.start_date ? ` – ${fmtDate(ev.end_date)}` : ''}</span>{ev.location && <span>· {ev.location}</span>}
            {daysRemaining !== null && <Badge tone={daysRemaining < 0 ? 'gray' : daysRemaining <= 7 ? 'orange' : 'blue'}>{daysRemaining < 0 ? `${-daysRemaining} days ago` : daysRemaining === 0 ? 'Today' : `${daysRemaining} days remaining`}</Badge>}</div>
        </div>
        <div className="actions">
          <button className="btn primary" onClick={() => setModal('expense')}>+ Expense</button>
          {(isAdmin || perms.createActivity) && <button className="btn" onClick={() => setModal('activity')}>+ Activity</button>}
          <button className="btn" onClick={() => setModal('task')}>+ Task</button>
          {isAdmin && <button className="btn" onClick={() => nav(`${base}/analytics`)}>Reports</button>}
        </div>
      </div>
      {isAdmin && suggestedStatus && <div className="banner warn row" style={{ justifyContent: 'space-between' }}><span>Based on the dates and progress, this event looks <b>{label(suggestedStatus)}</b>.</span><button className="btn sm" onClick={applyStatus}>Change status</button></div>}
      <Async res={res}>{(d) => {
        const s = d.summary;
        const activities = d.activities;
        return (<>
          {fin ? (<>
            <div className="stats">
              <Stat title="Total event budget" value={money(s.total_budget, cur)} />
              <Stat title="Total allocated" value={money(s.total_allocated, cur)} sub={`${pctFmt(s.allocation_pct)} of budget`} />
              <Stat title="Actual expenses" value={money(s.total_expenses, cur)} sub={`${pctFmt(s.utilization)} utilization`} tone="orange" />
              <Stat title="Total paid" value={money(s.total_paid, cur)} sub={`${pctFmt(s.payment_pct)} of expenses`} tone="green" />
              <Stat title="Outstanding payments" value={money(s.outstanding, cur)} sub="Committed but unpaid" tone={s.outstanding > 0 ? 'red' : 'green'} onClick={() => nav(`${base}/payments`)} />
              <Stat title="Remaining budget" value={money(s.remaining_budget, cur)} sub={`${pctFmt(s.remaining_pct)} left`} tone={s.remaining_budget < 0 ? 'red' : 'green'} />
              <Stat title="Unallocated budget" value={money(s.unallocated_budget, cur)} tone={s.unallocated_budget < 0 ? 'red' : undefined} onClick={() => nav(`${base}/budget`)} />
              <Stat title="Activities" value={s.activities_total} sub={`${s.activities_completed} completed · ${s.activities_pending} pending`} onClick={() => nav(`${base}/activities`)} />
              <Stat title="Over-budget activities" value={s.activities_over_budget} tone={s.activities_over_budget ? 'red' : 'green'} />
              {s.pending_approval > 0 && <Stat title="Awaiting approval" value={money(s.pending_approval, cur)} tone="orange" onClick={() => nav(`${base}/expenses`)} />}
              <Stat title="Task completion" value={pctFmt(s.task_completion)} sub={`${s.tasks_completed}/${s.tasks_total} done · ${s.tasks_overdue} overdue`} onClick={() => nav(`${base}/tasks`)} />
            </div>
            <BudgetBar s={s} colors={colors} bands={settings.colorBands} cur={cur} />
          </>) : (
            <div className="stats">
              <Stat title="Activities" value={s.activities_total} sub={`${s.activities_completed} completed`} />
              <Stat title="Task completion" value={pctFmt(s.task_completion)} sub={`${s.tasks_completed}/${s.tasks_total}`} />
              <Stat title="Overdue tasks" value={s.tasks_overdue} tone={s.tasks_overdue ? 'red' : 'green'} />
            </div>
          )}
          <div className="cols" style={{ marginTop: 16 }}>
            <div>
              {fin && d.charts && (
                <div className="grid g2" style={{ marginBottom: 16 }}>
                  <div className="card"><h3>Budget allocation</h3><PieBox data={d.charts.allocation} cur={cur} /></div>
                  <div className="card"><h3>Expense distribution by activity</h3><PieBox data={d.charts.expense_by_activity} cur={cur} /></div>
                  <div className="card"><h3>Total budget vs actual expenditure</h3><BarsBox data={d.charts.overall} keys={[['value', 'Amount', '#2f6fb3']]} cur={cur} /></div>
                  <div className="card"><h3>Paid vs pending payments</h3><PieBox data={d.charts.paid_vs_pending} cur={cur} /></div>
                  <div className="card"><h3>Completed vs pending activities</h3><PieBox data={d.charts.activity_status} /></div>
                  <div className="card"><h3>Expenditure trend (weekly)</h3><LineBox data={d.charts.trend} cur={cur} /></div>
                  <div className="card"><h3>Top 5 highest-expense activities</h3><BarsBox data={d.charts.top5} keys={[['value', 'Expense', '#c9533d']]} cur={cur} layout="vertical" /></div>
                  <div className="card"><h3>Activities exceeding budget</h3>{d.over_budget?.length ? d.over_budget.map((o) => <div key={o.id} className="side-list"><div className="row" style={{ justifyContent: 'space-between' }}><Link to={`${base}/activities/${o.id}`}>{o.name}</Link><b className="neg">+{money(o.over_by, cur)}</b></div></div>) : <p className="muted">All activities are within their allocation.</p>}</div>
                </div>
              )}
              {!fin && <MemberHome />}
              <h2>Activities</h2>
              {activities.length ? <div className="activity-cards">{activities.map((a) => <ActivityCard key={a.id} a={a} cur={cur} colors={colors} onClick={() => nav(`${base}/activities/${a.id}`)} />)}</div>
                : <Empty title="No activities">Add activities to start planning.</Empty>}
            </div>
            <aside>
              <div className="card" style={{ display: 'flex', gap: 14, alignItems: 'center' }}>
                <div className="score" style={{ '--v': d.readiness.score, '--c': d.readiness.score >= 70 ? '#2e9e5b' : d.readiness.score >= 40 ? '#e0a100' : '#d64545' }}><span>{d.readiness.score}</span></div>
                <div><h3 style={{ margin: 0 }}>Event readiness</h3><small>Operational readiness (not financial health)</small>
                  <div style={{ fontSize: 12, marginTop: 4 }}>Tasks {d.readiness.components.tasks}% · Activities {d.readiness.components.activities}% · Payments {d.readiness.components.payments}% · Items {d.readiness.components.items}% · Vendors {d.readiness.components.vendors}%</div></div>
              </div>
              <div className="card"><h3>Budget warnings & alerts</h3>
                {d.alerts.length ? d.alerts.slice(0, 10).map((a) => <div key={a.key} className={`alert-item ${a.severity}`} onClick={() => nav(a.activity_id ? `${base}/activities/${a.activity_id}` : `${base}/budget`)}>{a.message}</div>) : <p className="muted">No alerts. 🎉</p>}
              </div>
              <div className="card"><h3>Payment reminders</h3><div className="side-list">{d.payment_reminders.map((p) => <div key={p.id}><b>{p.title}</b><br /><small>{p.activity_name} · {p.overdue ? <span className="neg">Overdue since {fmtDate(p.due_date)}</span> : `due ${fmtDate(p.due_date)}`} · {money(p.pending, cur)}</small></div>)}{!d.payment_reminders.length && <p className="muted">No payments due soon.</p>}</div></div>
              <div className="card"><h3>Upcoming deadlines</h3><div className="side-list">{d.upcoming_tasks.map((t) => <div key={t.id}><b>{t.name}</b><br /><small>{t.activity_name} · {fmtDate(t.due_date)}{t.assignee_name ? ` · ${t.assignee_name}` : ''}</small></div>)}{!d.upcoming_tasks.length && <p className="muted">Nothing due in 14 days.</p>}</div></div>
              {d.insights && <div className="card"><h3>Smart insights</h3><div className="side-list">{d.insights.map((x, i) => <div key={i}>{x}</div>)}</div></div>}
              <div className="card"><h3>Recent updates</h3><div className="side-list">{d.recent.map((r) => <div key={r.id}><small>{r.user_name ? `${r.user_name} · ` : ''}{label(r.entity)} {r.action}</small></div>)}{!d.recent.length && <p className="muted">No activity yet.</p>}</div></div>
            </aside>
          </div>
        </>);
      }}</Async>
      {modal === 'expense' && <AddExpenseModal activities={res.data?.activities.filter((a) => a.assigned_to_me || isAdmin) || []} onClose={() => setModal(null)} />}
      {modal === 'activity' && <ActivityModal onClose={() => setModal(null)} />}
      {modal === 'task' && <TaskModal activities={res.data?.activities.filter((a) => a.assigned_to_me || isAdmin) || []} onClose={() => setModal(null)} />}
    </>
  );
}
