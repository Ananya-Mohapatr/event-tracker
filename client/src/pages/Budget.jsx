import { useState } from 'react';
import { api } from '../api.js';
import { useEvent } from '../store.jsx';
import { useFetch, Async, Table, Stat, Progress, FormModal, Form, Modal, Badge, useToast, useConfirm, money, pctFmt, fmtDateTime, label, Empty } from '../ui.jsx';

export function AllocationModal({ activity, activities, onClose }) {
  const { cur } = useEvent();
  const toast = useToast();
  const others = activities.filter((a) => a.id !== activity.id);
  return (
    <FormModal title={`Adjust budget — ${activity.name}`} onClose={onClose} submitText="Apply change"
      fields={[
        { name: 'type', label: 'Action', type: 'select', required: true, default: 'increase', options: [{ value: 'set', label: 'Set allocation to an exact amount' }, { value: 'increase', label: 'Increase allocation' }, { value: 'decrease', label: 'Decrease allocation' }, { value: 'transfer', label: 'Transfer in from another activity' }] },
        { name: 'from_activity_id', label: 'Transfer from', type: 'select', required: true, options: others.map((a) => ({ value: a.id, label: `${a.name} (allocated ${money(a.allocated_budget, cur, { compact: true })})` })), show: (v) => v.type === 'transfer' },
        { name: 'amount', label: 'Amount', type: 'number', required: true, min: 0 },
        { name: 'reason', label: 'Reason for modification', type: 'textarea', required: true },
      ]}
      onSubmit={async (v) => {
        const body = { amount: v.amount, reason: v.reason, force: !!v.force, raise_event_budget: !!v.raise_event_budget };
        if (v.type === 'set') await api.post(`/api/activities/${activity.id}/budget-allocations`, body);
        else await api.post(`/api/activities/${activity.id}/budget-revisions`, { ...body, type: v.type, from_activity_id: v.from_activity_id ? Number(v.from_activity_id) : undefined });
        toast('Budget updated', 'success'); onClose();
      }}>
      {(v) => {
        const prev = activity.allocated_budget; const amt = Number(v.amount) || 0;
        const next = v.type === 'set' ? amt : v.type === 'decrease' ? prev - amt : prev + amt;
        return <div className="hint-box">Previous allocation: <b>{money(prev, cur)}</b> → Revised: <b className={next < activity.actual_expense ? 'neg' : ''}>{money(next, cur)}</b>{next < activity.actual_expense && <><br /><span className="neg">Warning: below expenses already recorded ({money(activity.actual_expense, cur)}).</span></>}</div>;
      }}
    </FormModal>
  );
}

function Simulator({ acts, summary }) {
  const { eid, cur } = useEvent();
  const toast = useToast();
  const confirm = useConfirm();
  const [staged, setStaged] = useState({ changes: [], transfers: [], new_event_budget: undefined });
  const [result, setResult] = useState(null);
  const [mode, setMode] = useState('change');
  const [draft, setDraft] = useState({ activity_id: '', new_allocated: '', from: '', to: '', amount: '', budget: '' });
  const opts = acts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>);
  const name = (id) => acts.find((a) => a.id === Number(id))?.name;
  const add = () => {
    const s = { ...staged };
    if (mode === 'change' && draft.activity_id && draft.new_allocated !== '') s.changes = [...s.changes.filter((c) => c.activity_id !== Number(draft.activity_id)), { activity_id: Number(draft.activity_id), new_allocated: Number(draft.new_allocated) }];
    else if (mode === 'transfer' && draft.from && draft.to && draft.amount) s.transfers = [...s.transfers, { from_activity_id: Number(draft.from), to_activity_id: Number(draft.to), amount: Number(draft.amount) }];
    else if (mode === 'budget' && draft.budget !== '') s.new_event_budget = Number(draft.budget);
    else return;
    setStaged(s); setResult(null);
  };
  const simulate = async () => { try { setResult(await api.post(`/api/events/${eid}/budget-simulate`, staged)); } catch (e) { toast(e.message, 'error'); } };
  const apply = async () => {
    const reason = prompt('Reason for this budget change (recorded in the history):', 'Applied from simulator');
    if (reason === null) return;
    try {
      try { await api.post(`/api/events/${eid}/budget-apply`, { ...staged, reason }); }
      catch (e) { if (e.code === 'NEEDS_CONFIRM' && await confirm(`${e.message}\n\nApply anyway?`, { title: 'Warning', confirmText: 'Apply anyway' })) await api.post(`/api/events/${eid}/budget-apply`, { ...staged, reason, force: true }); else throw e; }
      toast('Changes applied', 'success'); setStaged({ changes: [], transfers: [], new_event_budget: undefined }); setResult(null);
    } catch (e) { toast(e.message, 'error'); }
  };
  const n = staged.changes.length + staged.transfers.length + (staged.new_event_budget !== undefined ? 1 : 0);
  return (
    <div className="card">
      <h2>What-if budget simulator</h2>
      <p className="muted">Try changes first. Nothing is saved until you accept the simulation.</p>
      <div className="row" style={{ marginBottom: 8 }}>
        {[['change', 'Change allocation'], ['transfer', 'Transfer between activities'], ['budget', 'Change event budget']].map(([k, t]) => <button key={k} className={`btn sm ${mode === k ? 'primary' : ''}`} onClick={() => setMode(k)}>{t}</button>)}
      </div>
      <div className="filters">
        {mode === 'change' && <><select value={draft.activity_id} onChange={(e) => setDraft({ ...draft, activity_id: e.target.value })} aria-label="Activity"><option value="">Activity…</option>{opts}</select><input type="number" placeholder="New allocation" value={draft.new_allocated} onChange={(e) => setDraft({ ...draft, new_allocated: e.target.value })} aria-label="New allocation" /></>}
        {mode === 'transfer' && <><select value={draft.from} onChange={(e) => setDraft({ ...draft, from: e.target.value })} aria-label="From"><option value="">From…</option>{opts}</select><select value={draft.to} onChange={(e) => setDraft({ ...draft, to: e.target.value })} aria-label="To"><option value="">To…</option>{opts}</select><input type="number" placeholder="Amount" value={draft.amount} onChange={(e) => setDraft({ ...draft, amount: e.target.value })} aria-label="Amount" /></>}
        {mode === 'budget' && <input type="number" placeholder={`New event budget (now ${summary.total_budget})`} value={draft.budget} onChange={(e) => setDraft({ ...draft, budget: e.target.value })} aria-label="New event budget" />}
        <button className="btn" onClick={add}>Add to simulation</button>
      </div>
      {n > 0 && <div className="hint-box">
        {staged.changes.map((c, i) => <div key={'c' + i}>Set <b>{name(c.activity_id)}</b> → {money(c.new_allocated, cur)}</div>)}
        {staged.transfers.map((t, i) => <div key={'t' + i}>Move {money(t.amount, cur)} from <b>{name(t.from_activity_id)}</b> to <b>{name(t.to_activity_id)}</b></div>)}
        {staged.new_event_budget !== undefined && <div>Event budget → {money(staged.new_event_budget, cur)}</div>}
        <div className="row" style={{ marginTop: 8 }}><button className="btn primary sm" onClick={simulate}>Simulate</button><button className="btn sm" onClick={() => { setStaged({ changes: [], transfers: [], new_event_budget: undefined }); setResult(null); }}>Clear</button></div>
      </div>}
      {result && <>
        <div className="grid g2" style={{ marginBottom: 12 }}>
          {['current', 'proposed'].map((k) => <div key={k} className="hint-box"><b>{label(k)}</b><div className="kv"><span>Event budget</span><b>{money(result.event[k].budget, cur)}</b><span>Allocated</span><b>{money(result.event[k].allocated, cur)}</b><span>Unallocated</span><b className={result.event[k].unallocated < 0 ? 'neg' : ''}>{money(result.event[k].unallocated, cur)}</b><span>Remaining budget</span><b>{money(result.event[k].remaining, cur)}</b><span>Utilization</span><b>{pctFmt(result.event[k].utilization)}</b></div></div>)}
        </div>
        {result.warnings.map((w, i) => <div key={i} className="banner warn">⚠ {w}</div>)}
        {result.event.exceeds_event_budget && <div className="banner err">The proposed allocations exceed the event budget.</div>}
        <Table rows={result.activities.filter((a) => a.affected)} columns={[{ title: 'Activity', key: 'name' }, { title: 'Current', right: true, render: (r) => money(r.current_allocated, cur) }, { title: 'Proposed', right: true, render: (r) => money(r.proposed_allocated, cur) }, { title: 'Change', right: true, render: (r) => <span className={r.change < 0 ? 'neg' : 'pos'}>{r.change > 0 ? '+' : ''}{money(r.change, cur)}</span> }, { title: 'Utilization', right: true, render: (r) => `${pctFmt(r.current_utilization)} → ${pctFmt(r.proposed_utilization)}` }, { title: 'Remaining after', right: true, render: (r) => <span className={r.proposed_remaining < 0 ? 'neg' : ''}>{money(r.proposed_remaining, cur)}</span> }]} />
        <div className="row" style={{ marginTop: 10 }}><button className="btn primary" onClick={apply} disabled={result.event.exceeds_event_budget && staged.new_event_budget === undefined}>Accept & apply</button><button className="btn" onClick={() => setResult(null)}>Reject</button></div>
      </>}
    </div>
  );
}

export default function Budget() {
  const { eid, cur, isAdmin, fin, colors } = useEvent();
  const res = useFetch(fin ? `/api/events/${eid}/budget` : null, [eid]);
  const hist = useFetch(isAdmin ? `/api/events/${eid}/budget-revisions` : null, [eid]);
  const [adj, setAdj] = useState(null), [editBudget, setEditBudget] = useState(false);
  const toast = useToast();
  const { ev } = useEvent();
  if (!fin) return <Empty title="Restricted">You do not have access to budget details for this event.</Empty>;
  return (<>
    <div className="page-head"><div><h1>Budget</h1><p className="muted">Allocation is the plan; expenses are what actually happened. Every change is recorded.</p></div>
      {isAdmin && <div className="actions"><button className="btn primary" onClick={() => setEditBudget(true)}>Change event budget</button></div>}</div>
    <Async res={res}>{(d) => { const s = d.summary; return (<>
      <div className="stats"><Stat title="Event budget" value={money(s.total_budget, cur)} /><Stat title="Allocated" value={money(s.total_allocated, cur)} sub={`${pctFmt(s.allocation_pct)} of budget`} /><Stat title="Unallocated" value={money(s.unallocated_budget, cur)} tone={s.unallocated_budget < 0 ? 'red' : 'green'} /><Stat title="Actual expenses" value={money(s.total_expenses, cur)} sub={`${pctFmt(s.utilization)} utilized`} tone="orange" /><Stat title="Remaining (budget − expenses)" value={money(s.remaining_budget, cur)} tone={s.remaining_budget < 0 ? 'red' : 'green'} /></div>
      <div className="card"><h2>Activity allocations</h2>
        <Table rows={d.allocations} columns={[
          { title: 'Activity', render: (r) => <><b>{r.name}</b><br /><small>{r.category}</small></> }, { title: 'Expected', right: true, render: (r) => money(r.expected_budget, cur, { compact: true }) },
          { title: 'Allocated', right: true, render: (r) => money(r.allocated_budget, cur, { compact: true }) }, { title: 'Actual', right: true, render: (r) => money(r.actual_expense, cur, { compact: true }) },
          { title: 'Outstanding', right: true, render: (r) => money(r.outstanding, cur, { compact: true }) }, { title: 'Remaining', right: true, render: (r) => <span className={r.remaining_budget < 0 ? 'neg' : ''}>{money(r.remaining_budget, cur, { compact: true })}</span> },
          { title: 'Utilization', render: (r) => <div style={{ minWidth: 130 }}><Progress value={r.utilization} band={r.band} colors={colors} over={r.over_budget} /></div> },
          ...(isAdmin ? [{ title: '', render: (r) => <button className="btn sm" onClick={() => setAdj(r)}>Adjust</button> }] : []),
        ]} foot={<tr><td>Total</td><td className="r">{money(d.allocations.reduce((a, b) => a + b.expected_budget, 0), cur, { compact: true })}</td><td className="r">{money(s.total_allocated, cur, { compact: true })}</td><td className="r">{money(s.total_expenses, cur, { compact: true })}</td><td className="r">{money(s.outstanding, cur, { compact: true })}</td><td className="r">{money(s.total_allocated - s.total_expenses, cur, { compact: true })}</td><td colSpan={isAdmin ? 2 : 1} /></tr>} /></div>
      {isAdmin && <div style={{ marginTop: 16 }}><Simulator acts={d.allocations} summary={s} /></div>}
      {adj && <AllocationModal activity={adj} activities={d.allocations} onClose={() => setAdj(null)} />}
    </>); }}</Async>
    {isAdmin && <Async res={hist}>{(h) => (<div className="card" style={{ marginTop: 16 }}>
      <h2>Original vs current allocation</h2>
      <p className="muted">Original event budget {money(h.original_event_budget, cur)} → current {money(h.current_event_budget, cur)}</p>
      <Table rows={h.comparison.map((c) => ({ ...c, id: c.activity_id }))} columns={[{ title: 'Activity', key: 'name' }, { title: 'Original', right: true, render: (r) => money(r.original, cur) }, { title: 'Current', right: true, render: (r) => money(r.current, cur) }, { title: 'Change', right: true, render: (r) => <span className={r.change < 0 ? 'neg' : r.change > 0 ? 'pos' : ''}>{r.change > 0 ? '+' : ''}{money(r.change, cur)}</span> }]} />
      <h2 style={{ marginTop: 20 }}>Budget change history</h2>
      <Table rows={h.items} empty="No changes yet" columns={[{ title: 'When', render: (r) => fmtDateTime(r.created_at) }, { title: 'Activity', render: (r) => r.activity_name || 'Event budget' }, { title: 'Type', render: (r) => <Badge>{label(r.kind)}</Badge> }, { title: 'Previous', right: true, render: (r) => money(r.previous, cur) }, { title: 'New', right: true, render: (r) => money(r.new_value, cur) }, { title: 'Change', right: true, render: (r) => <span className={r.delta < 0 ? 'neg' : 'pos'}>{r.delta > 0 ? '+' : ''}{money(r.delta, cur)}</span> }, { title: 'Reason', key: 'reason' }, { title: 'By', key: 'user_name' }]} />
    </div>)}</Async>}
    {editBudget && <FormModal title="Change total event budget" onClose={() => setEditBudget(false)} initial={{ budget: ev.budget }}
      fields={[{ name: 'budget', label: 'Total event budget', type: 'number', required: true, min: 0 }, { name: 'reason', label: 'Reason', type: 'textarea', required: true }]}
      onSubmit={async (v) => { await api.put(`/api/events/${eid}`, v); toast('Event budget updated', 'success'); setEditBudget(false); }} />}
  </>);
}
