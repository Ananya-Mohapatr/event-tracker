import { cachePut, cacheGet, outboxPut, outboxAll, outboxDel, emitSync, uuid } from './offline.js';

export class ApiError extends Error {
  constructor(status, body) {
    super(body?.error || 'Request failed');
    this.status = status; this.code = body?.code; this.details = body?.details;
  }
}

let token = null;
let refreshing = null;
let onAuthLost = () => {};
export const setAuthLostHandler = (f) => { onAuthLost = f; };
export const setToken = (t) => { token = t; };
const mutationListeners = new Set();
export const onMutation = (f) => { mutationListeners.add(f); return () => mutationListeners.delete(f); };
const emitMutation = () => mutationListeners.forEach((f) => f());

export async function refresh() {
  if (!refreshing) {
    refreshing = fetch('/api/auth/refresh', { method: 'POST', credentials: 'same-origin' })
      .then(async (r) => { if (!r.ok) throw new Error('no session'); const j = await r.json(); token = j.access_token; return j; })
      .finally(() => { refreshing = null; });
  }
  return refreshing;
}

async function raw(method, url, body, opts = {}, retry = true) {
  const headers = { ...(token ? { Authorization: `Bearer ${token}` } : {}) };
  let payload;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(url, { method, headers, body: payload, credentials: 'same-origin' });
  if (res.status === 401 && retry && !url.startsWith('/api/auth/')) {
    try { await refresh(); return raw(method, url, body, opts, false); } catch { onAuthLost(); throw new ApiError(401, { error: 'Session expired' }); }
  }
  return res;
}

async function json(method, url, body) {
  const res = await raw(method, url, body);
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}

export const isNetworkError = (e) => !(e instanceof ApiError);

export const api = {
  // Reads fall back to the IndexedDB cache when the network is unavailable.
  async get(url) {
    try {
      const d = await json('GET', url);
      cachePut(url, d);
      return d;
    } catch (e) {
      if (isNetworkError(e)) {
        const c = await cacheGet(url);
        if (c) { const r = c.data; if (r && typeof r === 'object') Object.defineProperty(r, '__stale', { value: c.ts, enumerable: false }); return r; }
      }
      throw e;
    }
  },
  async post(url, body) { const d = await json('POST', url, body ?? {}); emitMutation(); return d; },
  async put(url, body) { const d = await json('PUT', url, body ?? {}); emitMutation(); return d; },
  async del(url, body) { const d = await json('DELETE', url, body); emitMutation(); return d; },
  async upload(url, form) { const d = await json('POST', url, form); emitMutation(); return d; },
  async blob(url, body, method = body ? 'POST' : 'GET') {
    const res = await raw(method, url, body);
    if (!res.ok) { let b = null; try { b = await res.json(); } catch { /* ignore */ } throw new ApiError(res.status, b); }
    const cd = res.headers.get('content-disposition') || '';
    const m = /filename="?([^";]+)"?/.exec(cd);
    return { blob: await res.blob(), filename: m ? decodeURIComponent(m[1]) : 'download' };
  },
};

export async function saveBlob(url, body, fallbackName) {
  const { blob, filename } = await api.blob(url, body);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename || fallbackName;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
export async function openBlob(url) {
  const { blob } = await api.blob(url);
  const u = URL.createObjectURL(blob);
  window.open(u, '_blank', 'noopener');
  setTimeout(() => URL.revokeObjectURL(u), 60000);
}

// ---------- offline queue ----------
export async function queueOp(op) {
  const full = { op_id: uuid(), queued_at: new Date().toISOString(), state: 'pending', ...op };
  await outboxPut(full);
  emitSync({ type: 'queued' });
  return full;
}
let flushing = false;
export async function flushQueue() {
  if (flushing || !token || !navigator.onLine) return { applied: 0 };
  const ops = (await outboxAll()).filter((o) => o.state === 'pending');
  if (!ops.length) return { applied: 0 };
  flushing = true;
  emitSync({ type: 'syncing' });
  try {
    const res = await json('POST', '/api/sync', { ops: ops.map(({ op_id, type, activity_id, expense_id, task_id, payload, base_version, queued_at }) => ({ op_id, type, activity_id, expense_id, task_id, payload, base_version, client_time: queued_at })) });
    let applied = 0;
    for (const r of res.results) {
      const op = ops.find((o) => o.op_id === r.op_id);
      if (r.status === 'applied') { applied += 1; await outboxDel(r.op_id); }
      else if (op) await outboxPut({ ...op, state: r.status, message: r.error || r.message || r.status, details: r.details });
    }
    if (applied) emitMutation();
    emitSync({ type: 'done', applied });
    return { applied };
  } catch (e) {
    emitSync({ type: 'error', message: e.message });
    return { applied: 0, error: e };
  } finally { flushing = false; }
}
export const pendingOps = () => outboxAll();
export const discardOp = (id) => outboxDel(id).then(() => emitSync({ type: 'changed' }));
