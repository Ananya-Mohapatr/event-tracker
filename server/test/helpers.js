import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'evt-'));
process.env.DATA_DIR = dir;
process.env.DB_FILE = path.join(dir, 'test.db');
process.env.UPLOAD_DIR = path.join(dir, 'uploads');
process.env.DISABLE_SCHEDULER = 'true';
process.env.RATE_LIMIT_MAX = '1000000';
process.env.AUTH_RATE_LIMIT_MAX = '1000000';

const { createApp } = await import('../src/app.js');
export const { runScheduler } = await import('../src/scheduler.js');
export const dbmod = await import('../src/db.js');

export function start() {
  return new Promise((resolve) => {
    const server = createApp().listen(0, () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` }));
  });
}

let n = 0;
export function client(base, token = null) {
  const call = async (method, url, body, opts = {}) => {
    const headers = { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(opts.headers || {}) };
    let payload;
    if (body instanceof FormData) payload = body;
    else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
    const res = await fetch(base + url, { method, headers, body: payload });
    const ct = res.headers.get('content-type') || '';
    const data = ct.includes('json') ? await res.json() : opts.raw ? Buffer.from(await res.arrayBuffer()) : await res.text();
    return { status: res.status, data, headers: res.headers };
  };
  return {
    token,
    get: (u, o) => call('GET', u, undefined, o), post: (u, b, o) => call('POST', u, b ?? {}, o),
    put: (u, b) => call('PUT', u, b ?? {}), del: (u, b) => call('DELETE', u, b),
  };
}

export async function newUser(base, name = 'User') {
  n += 1;
  const email = `${name.toLowerCase().replace(/\s/g, '')}${n}_${Date.now()}@example.com`;
  const res = await client(base).post('/api/auth/register', { name, email, password: 'Passw0rd!x' });
  if (res.status !== 201) throw new Error('register failed ' + JSON.stringify(res.data));
  return { ...client(base, res.data.access_token), user: res.data.user, email };
}

export const near = (a, b, eps = 0.005) => Math.abs(a - b) < eps;

export const stop = (server) => { server.closeAllConnections?.(); server.close(); };
