import { useRef, useState } from 'react';
import { api } from '../api.js';
import { useEvent } from '../store.jsx';
import { useFetch, Async, Table, useToast, useConfirm, fmtDate, label, qs, useDebounced, Empty } from '../ui.jsx';
import { uploadDoc, viewDoc } from '../components.jsx';

export default function Documents() {
  const { eid, isAdmin } = useEvent();
  const toast = useToast();
  const confirm = useConfirm();
  const [q, setQ] = useState(''), [kind, setKind] = useState('');
  const dq = useDebounced(q);
  const res = useFetch(`/api/events/${eid}/documents${qs({ q: dq, kind })}`, [eid]);
  const f = useRef();
  return (<>
    <div className="page-head"><div><h1>Documents</h1><p className="muted">Bills, receipts, contracts and event files — PDF, JPG or PNG up to 10 MB. Attach bills from an expense, contracts from a vendor.</p></div>
      {isAdmin && <div className="actions"><input ref={f} type="file" hidden accept="application/pdf,image/jpeg,image/png" onChange={async (e) => { const file = e.target.files[0]; e.target.value = ''; if (file) try { await uploadDoc(eid, file); toast('Uploaded', 'success'); } catch (x) { toast(x.message, 'error'); } }} /><button className="btn primary" onClick={() => f.current.click()}>Upload document</button></div>}</div>
    <div className="filters"><input placeholder="Search by file name…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search documents" /><select value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Type"><option value="">All types</option><option value="bill">Bills & receipts</option><option value="contract">Contracts</option><option value="document">Other documents</option></select></div>
    <Async res={res}>{(d) => <div className="card">{d.items.length === 0 ? <Empty title="No documents">Uploaded bills and contracts will appear here.</Empty> : <Table rows={d.items} columns={[
      { title: 'File', render: (r) => <a href="#" onClick={(e) => { e.preventDefault(); viewDoc(r.id).catch((x) => toast(x.message, 'error')); }}>📎 {r.name}</a> }, { title: 'Type', render: (r) => label(r.kind) }, { title: 'Activity', key: 'activity_name' },
      { title: 'Size', render: (r) => `${Math.max(1, Math.round(r.size / 1024))} KB` }, { title: 'Uploaded by', key: 'uploaded_by_name' }, { title: 'Date', render: (r) => fmtDate(r.created_at) },
      { title: '', render: (r) => <button className="btn sm" onClick={async () => { if (await confirm(`Delete "${r.name}"?`, { danger: true })) api.del(`/api/documents/${r.id}`).catch((x) => toast(x.message, 'error')); }}>✕</button> }]} />}</div>}</Async>
  </>);
}
