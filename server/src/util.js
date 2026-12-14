// Money is stored as integer minor units (paise/cents) to avoid floating-point drift.
export const toMinor = (v) => {
  if (v === null || v === undefined || v === '') return 0;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new HttpError(400, 'Invalid amount');
  return Math.round((n + Number.EPSILON * Math.sign(n)) * 100);
};
export const fromMinor = (m) => (m === null || m === undefined ? m : m / 100);
export const pct = (num, den) => (den > 0 ? Math.round((num / den) * 10000) / 100 : 0);

export class HttpError extends Error {
  constructor(status, message, code, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}
export const bad = (m, code, d) => new HttpError(400, m, code, d);
export const forbidden = (m = 'You do not have permission to do this') => new HttpError(403, m, 'FORBIDDEN');
export const notFound = (m = 'Not found') => new HttpError(404, m, 'NOT_FOUND');
export const conflict = (m, code = 'CONFLICT', d) => new HttpError(409, m, code, d);

export const today = () => new Date().toISOString().slice(0, 10);
export const nowIso = () => new Date().toISOString();
export const addDays = (d, n) => {
  const x = new Date(d + 'T00:00:00Z');
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
};
export const daysBetween = (a, b) => Math.round((new Date(b + 'T00:00:00Z') - new Date(a + 'T00:00:00Z')) / 86400000);

export const parseJson = (s, dflt) => {
  if (s === null || s === undefined || s === '') return dflt;
  if (typeof s === 'object') return s;
  try { return JSON.parse(s); } catch { return dflt; }
};

export const h = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// Convert "" to null recursively so forms can post empty fields.
export function blankToNull(v) {
  if (v === '') return null;
  if (Array.isArray(v)) return v.map(blankToNull);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, blankToNull(x)]));
  return v;
}

export function paginate(req, dflt = 50) {
  const page = Math.max(1, parseInt(req.query.page || '1', 10) || 1);
  const limit = Math.min(500, Math.max(1, parseInt(req.query.limit || String(dflt), 10) || dflt));
  return { page, limit, offset: (page - 1) * limit };
}

export const spreadsheetSafe = (v) =>
  typeof v === 'string' && /^[=+\-@\t\r]/.test(v) ? "'" + v : v;
