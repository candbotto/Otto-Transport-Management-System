import { API_BASE } from '../config.js';

/**
 * The ONLY place that talks to the backend.
 *
 * - The access token is kept in memory only (never localStorage), so a
 *   malicious script cannot read a stored token. It is lost on reload and
 *   restored from the HttpOnly refresh cookie.
 * - On 401 it refreshes once and retries. Refreshes are serialised across
 *   browser tabs (Web Locks) so two tabs never use the same refresh token.
 * - The token is refreshed shortly before it expires.
 */
export class ApiError extends Error {
  constructor(status, body = {}) {
    super(body.message || 'Request failed');
    this.status = status;
    this.code = body.code || 'ERROR';
    this.details = body.details;
    this.requestId = body.requestId;
  }
}

let accessToken = null;
let refreshTimer = null;
let refreshing = null;
const listeners = { session: () => {}, expired: () => {} };

export function on(event, fn) { listeners[event] = fn; }

export function setSession(data) {
  clearTimeout(refreshTimer);
  accessToken = data ? data.accessToken : null;
  if (data && data.expiresIn) {
    const ms = Math.max(30, data.expiresIn - 60) * 1000;
    refreshTimer = setTimeout(() => { refreshSession(); }, ms);
  }
  if (data && data.user) listeners.session(data.user);
}

async function rawFetch(path, { method = 'GET', body, token } = {}) {
  const headers = { Accept: 'application/json', 'X-Requested-With': 'OTMS' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  try {
    return await fetch(`${API_BASE}${path}`, {
      method, headers, credentials: 'include', cache: 'no-store',
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, { code: 'NETWORK', message: 'Cannot reach the server. Check your connection and try again.' });
  }
}

async function readJson(res) {
  if (res.status === 204) return null;
  try { return await res.json(); } catch { return {}; }
}

const withLock = (fn) => (navigator.locks && navigator.locks.request
  ? navigator.locks.request('otms-refresh', fn)
  : fn());

/** Gets a new access token using the refresh cookie. Returns session data or null. */
export function refreshSession() {
  if (refreshing) return refreshing;
  refreshing = withLock(async () => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      let res;
      try { res = await rawFetch('/api/v1/auth/refresh', { method: 'POST' }); } catch { return null; }
      if (res.ok) {
        const json = await readJson(res);
        setSession(json.data);
        return json.data;
      }
      if (res.status !== 409) break; // 409 = another tab just refreshed; wait and retry
      await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
    }
    setSession(null);
    return null;
  }).finally(() => { refreshing = null; });
  return refreshing;
}

export async function request(path, { method = 'GET', body, auth = true, retry = true } = {}) {
  const res = await rawFetch(path, { method, body, token: auth ? accessToken : null });
  if (res.status === 401 && auth && retry) {
    const renewed = await refreshSession();
    if (renewed) return request(path, { method, body, auth, retry: false });
    listeners.expired();
  }
  const json = await readJson(res);
  if (!res.ok) throw new ApiError(res.status, (json && json.error) || {});
  return json ? json.data : null;
}

export const api = {
  get: (p, o) => request(p, { ...o, method: 'GET' }),
  post: (p, body, o) => request(p, { ...o, method: 'POST', body }),
  patch: (p, body, o) => request(p, { ...o, method: 'PATCH', body }),
};
