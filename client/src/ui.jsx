import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api, onMutation, ApiError } from './api.js';
import { draftGet, draftPut, draftDel } from './offline.js';

// ---------- formatting ----------
export function money(v, cur = 'INR', opts = {}) {
  if (v === null || v === undefined || v === '') return '—';
  try {
    return new Intl.NumberFormat('en-IN', { style: 'currency', currency: cur, maximumFractionDigits: 2, minimumFractionDigits: opts.compact ? 0 : 2 }).format(v);
  } catch { return `${cur} ${Number(v).toFixed(2)}`; }
}
export const pctFmt = (v) => `${Number(v ?? 0).toFixed(v % 1 ? 1 : 0)}%`;
export const today = () => new Date().toISOString().slice(0, 10);
export const fmtDate = (d) => (d ? new Date(d.length === 10 ? d + 'T00:00:00' : d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
export const fmtDateTime = (d) => (d ? new Date(d).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—');
export const label = (s) => (s ? String(s).replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase()) : '—');
export const PALETTE = ['#2f6fb3', '#2e9e5b', '#e0a100', '#c9533d', '#7b5ea7', '#1c9a9a', '#d4709b', '#6b7b8c', '#8a6d3b', '#4c9be8', '#9bbb59', '#e07b39'];

// ---------- toast ----------
const ToastCtx = createContext(() => {});
export const useToast = () => useContext(ToastCtx);
export function ToastProvider({ children }) {
  const [items, setItems] = useState([]);
  const push = useCallback((msg, kind = 'info') => {
    const id = Math.random();
    setItems((x) => [...x, { id, msg, kind }]);
    setTimeout(() => setItems((x) => x.filter((i) => i.id !== id)), 4500);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" role="status" aria-live="polite">{items.map((t) => <div key={t.id} className={`toast ${t.kind}`}>{t.msg}</div>)}</div>
    </ToastCtx.Provider>
  );
}

// ---------- data fetching with auto-refresh after any mutation ----------
export function useFetch(url, deps = []) {
  const [state, setState] = useState({ data: null, loading: true, error: null, stale: false });
  const seq = useRef(0);
  const load = useCallback(async (silent = false) => {
    if (!url) { setState({ data: null, loading: false, error: null }); return; }
    const my = ++seq.current;
    if (!silent) setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const data = await api.get(url);
      if (my === seq.current) setState({ data, loading: false, error: null, stale: !!data?.__stale });
    } catch (e) {
      if (my === seq.current) setState((s) => ({ data: silent ? s.data : null, loading: false, error: e, stale: false }));
    }
  }, [url]); // eslint-disable-line
  useEffect(() => { load(); }, [load, ...deps]); // eslint-disable-line
  useEffect(() => {
    let t;
    const off = onMutation(() => { clearTimeout(t); t = setTimeout(() => load(true), 150); });
    return () => { off(); clearTimeout(t); };
  }, [load]);
  return { ...state, reload: () => load(true), setData: (d) => setState((s) => ({ ...s, data: typeof d === 'function' ? d(s.data) : d })) };
}

export function Async({ res, children, empty }) {
  if (res.loading && !res.data) return <Spinner />;
  if (res.error && !res.data) return <ErrorBox error={res.error} onRetry={res.reload} />;
  if (!res.data) return empty || null;
  return <>{res.stale && <div className="banner warn">Showing saved offline data — reconnect to refresh.</div>}{children(res.data)}</>;
}
export const Spinner = () => <div className="spinner" role="progressbar" aria-label="Loading"><div /></div>;
export function ErrorBox({ error, onRetry }) {
  return (
    <div className="empty error">
      <h3>{error?.status === 404 ? 'Not found' : error?.status === 403 ? 'Access denied' : 'Something went wrong'}</h3>
      <p>{error?.message || 'Unknown error'}</p>
      {onRetry && <button className="btn" onClick={onRetry}>Try again</button>}
    </div>
  );
}
export const Empty = ({ title, children, action }) => <div className="empty"><h3>{title}</h3><p>{children}</p>{action}</div>;

// ---------- basic components ----------
export const Badge = ({ children, tone = 'gray' }) => <span className={`badge ${tone}`}>{children}</span>;
const STATUS_TONE = {
  fully_paid: 'green', completed: 'green', approved: 'green', active: 'green', confirmed: 'green', purchased: 'green', received: 'green', applied: 'green',
  partially_paid: 'blue', in_progress: 'blue', planning: 'blue', ordered: 'blue', quoted: 'blue',
  not_paid: 'gray', not_started: 'gray', draft: 'gray', pending: 'gray', prospect: 'gray', contacted: 'gray', once: 'gray',
  overdue: 'red', blocked: 'red', rejected: 'red', cancelled: 'red', refunded: 'orange', on_hold: 'orange', critical: 'red', high: 'orange', medium: 'blue', low: 'gray', archived: 'gray',
};
export const StatusBadge = ({ s }) => <Badge tone={STATUS_TONE[s] || 'gray'}>{label(s)}</Badge>;

export function Progress({ value, band, colors, height = 10, showLabel = true, over }) {
  const v = Math.max(0, Math.min(100, value || 0));
  const col = colors?.[band] || (value > 100 ? '#d64545' : '#2f6fb3');
  return (
    <div className="progress-wrap" title={`${value ?? 0}%`}>
      <div className="progress" style={{ height }} role="progressbar" aria-valuenow={Math.round(value || 0)} aria-valuemin={0} aria-valuemax={100}>
        <div style={{ width: `${v}%`, background: col }} />
      </div>
      {showLabel && <span className={`progress-label ${over ? 'neg' : ''}`}>{pctFmt(value)}</span>}
    </div>
  );
}

export const Stat = ({ title, value, sub, tone, onClick }) => (
  <div className={`stat ${tone || ''} ${onClick ? 'clickable' : ''}`} onClick={onClick}>
    <div className="stat-title">{title}</div>
    <div className="stat-value">{value}</div>
    {sub && <div className="stat-sub">{sub}</div>}
  </div>
);

export function Modal({ title, children, onClose, wide, footer }) {
  useEffect(() => {
    const k = (e) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head"><h3>{title}</h3><button className="icon-btn" onClick={onClose} aria-label="Close">✕</button></div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

const ConfirmCtx = createContext(() => Promise.resolve(false));
export const useConfirm = () => useContext(ConfirmCtx);
export function ConfirmProvider({ children }) {
  const [st, setSt] = useState(null);
  const ask = useCallback((message, { title = 'Please confirm', confirmText = 'Confirm', danger = false } = {}) => new Promise((resolve) => setSt({ message, title, confirmText, danger, resolve })), []);
  const done = (v) => { st.resolve(v); setSt(null); };
  return (
    <ConfirmCtx.Provider value={ask}>
      {children}
      {st && (
        <Modal title={st.title} onClose={() => done(false)} footer={<><button className="btn" onClick={() => done(false)}>Cancel</button><button className={`btn ${st.danger ? 'danger' : 'primary'}`} onClick={() => done(true)}>{st.confirmText}</button></>}>
          <p style={{ whiteSpace: 'pre-line' }}>{st.message}</p>
        </Modal>
      )}
    </ConfirmCtx.Provider>
  );
}

export function Tabs({ tabs, value, onChange }) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map((t) => <button key={t.id} role="tab" aria-selected={value === t.id} className={value === t.id ? 'active' : ''} onClick={() => onChange(t.id)}>{t.label}{t.count !== undefined ? <span className="tab-count">{t.count}</span> : null}</button>)}
    </div>
  );
}

export function Pager({ page, limit, total, onPage }) {
  const pages = Math.max(1, Math.ceil(total / limit));
  if (pages <= 1) return null;
  return <div className="pager"><button className="btn sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>Prev</button><span>Page {page} of {pages}</span><button className="btn sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>Next</button></div>;
}

export function Table({ columns, rows, onRowClick, empty = 'No records', foot }) {
  if (!rows?.length) return <div className="empty small">{empty}</div>;
  return (
    <div className="table-wrap">
      <table className="table">
        <thead><tr>{columns.map((c) => <th key={c.key || c.title} className={c.right ? 'r' : ''}>{c.title}</th>)}</tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.id ?? i} onClick={onRowClick ? () => onRowClick(r) : undefined} className={onRowClick ? 'clickable' : ''}>
              {columns.map((c) => <td key={c.key || c.title} className={c.right ? 'r' : ''} data-label={c.title}>{c.render ? c.render(r) : r[c.key] ?? '—'}</td>)}
            </tr>
          ))}
        </tbody>
        {foot && <tfoot>{foot}</tfoot>}
      </table>
    </div>
  );
}

// ---------- generic form ----------
const CONFIRM_FLAGS = {
  DUPLICATE_WARNING: { flag: 'confirm_duplicate', btn: 'Save anyway' },
  NEEDS_CONFIRM: { flag: 'force', btn: 'Proceed anyway' },
  BUDGET_EXCEEDED: { flag: 'raise_event_budget', btn: 'Raise event budget and continue' },
};

export function Form({ fields, initial = {}, onSubmit, submitText = 'Save', onCancel, draftKey, extraKeys = [], children }) {
  const [vals, setVals] = useState(() => ({ ...Object.fromEntries(fields.filter((f) => f.default !== undefined).map((f) => [f.name, typeof f.default === 'function' ? f.default() : f.default])), ...initial }));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const [fieldErr, setFieldErr] = useState({});
  const restored = useRef(false);
  useEffect(() => {
    if (!draftKey) return;
    draftGet(draftKey).then((d) => { if (d && !restored.current) { restored.current = true; setVals((v) => ({ ...v, ...d })); } });
  }, [draftKey]);
  useEffect(() => {
    if (!draftKey) return;
    const t = setTimeout(() => draftPut(draftKey, vals), 400);
    return () => clearTimeout(t);
  }, [vals, draftKey]);

  const set = (n, v) => setVals((x) => ({ ...x, [n]: v }));
  const submit = async (extra = {}) => {
    setBusy(true); setErr(null); setFieldErr({});
    try {
      const out = {};
      for (const f of fields) {
        if (f.show && !f.show(vals)) continue;
        let v = vals[f.name];
        if (f.type === 'number') v = v === '' || v === undefined || v === null ? (f.required ? v : null) : Number(v);
        if (v === '') v = null;
        out[f.name] = v;
      }
      for (const k of extraKeys) if (vals[k] !== undefined) out[k] = vals[k];
      await onSubmit({ ...out, ...extra });
      if (draftKey) draftDel(draftKey);
    } catch (e) {
      if (e instanceof ApiError && e.details && Array.isArray(e.details) && e.code === 'VALIDATION') {
        setFieldErr(Object.fromEntries(e.details.map((d) => [d.path, d.message])));
        setErr({ message: 'Please fix the highlighted fields.' });
      } else setErr(e);
    } finally { setBusy(false); }
  };
  const conf = err && CONFIRM_FLAGS[err.code];
  return (
    <form onSubmit={(e) => { e.preventDefault(); submit(); }} className="form">
      <div className="form-grid">
        {fields.filter((f) => !f.show || f.show(vals)).map((f) => (
          <label key={f.name} className={`field ${f.wide || f.type === 'textarea' ? 'wide' : ''}`}>
            <span>{f.label}{f.required ? ' *' : ''}</span>
            {f.type === 'textarea' ? <textarea rows={3} value={vals[f.name] ?? ''} onChange={(e) => set(f.name, e.target.value)} required={f.required} maxLength={f.max} />
              : f.type === 'select' ? (
                <select value={vals[f.name] ?? ''} onChange={(e) => set(f.name, e.target.value)} required={f.required}>
                  {!f.required || f.blank ? <option value="">{f.placeholder || '—'}</option> : null}
                  {(f.options || []).map((o) => (typeof o === 'object' ? <option key={o.value} value={o.value}>{o.label}</option> : <option key={o} value={o}>{label(o)}</option>))}
                </select>
              ) : f.type === 'checkbox' ? <input type="checkbox" checked={!!vals[f.name]} onChange={(e) => set(f.name, e.target.checked)} />
              : f.type === 'datalist' ? (<><input list={`dl-${f.name}`} value={vals[f.name] ?? ''} onChange={(e) => set(f.name, e.target.value)} required={f.required} /><datalist id={`dl-${f.name}`}>{(f.options || []).map((o) => <option key={o} value={o} />)}</datalist></>)
              : <input type={f.type || 'text'} step={f.type === 'number' ? (f.step || '0.01') : undefined} min={f.min} value={vals[f.name] ?? ''} onChange={(e) => set(f.name, e.target.value)} required={f.required} maxLength={f.max} placeholder={f.placeholder} />}
            {f.hint && <small>{f.hint}</small>}
            {fieldErr[f.name] && <small className="neg">{fieldErr[f.name]}</small>}
          </label>
        ))}
      </div>
      {children?.(vals, set)}
      {err && (
        <div className="banner err" role="alert">
          <div>{err.message}</div>
          {err.code === 'DUPLICATE_WARNING' && err.details?.duplicates?.map((d) => <div key={d.id}>• #{d.id} {d.title} ({d.expense_date}) {d.total}</div>)}
          {err.code === 'BUDGET_EXCEEDED' && <div>Shortfall: {err.details?.shortfall}</div>}
          {conf && <button type="button" className="btn warn" disabled={busy} onClick={() => submit({ [conf.flag]: true })}>{conf.btn}</button>}
        </div>
      )}
      <div className="form-actions">
        {onCancel && <button type="button" className="btn" onClick={onCancel}>Cancel</button>}
        <button className="btn primary" disabled={busy}>{busy ? 'Saving…' : submitText}</button>
      </div>
    </form>
  );
}

export function FormModal({ title, onClose, wide, ...rest }) {
  return <Modal title={title} onClose={onClose} wide={wide}><Form {...rest} onCancel={onClose} /></Modal>;
}

export const useDebounced = (v, ms = 300) => {
  const [x, setX] = useState(v);
  useEffect(() => { const t = setTimeout(() => setX(v), ms); return () => clearTimeout(t); }, [v, ms]);
  return x;
};

export const qs = (o) => {
  const p = new URLSearchParams();
  Object.entries(o).forEach(([k, v]) => { if (v !== '' && v !== null && v !== undefined && v !== false) p.set(k, v); });
  const s = p.toString();
  return s ? `?${s}` : '';
};

export const useMemoList = (arr, fn, deps) => useMemo(() => fn(arr), deps); // eslint-disable-line
