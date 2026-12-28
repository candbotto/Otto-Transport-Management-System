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

const slowListeners = new Set();
/** fn(true) when a request has taken more than 4 s, fn(false) when it ends. */
export function onSlowRequest(fn) { slowListeners.add(fn); return () => slowListeners.delete(fn); }

// A sleeping free-tier server can take about a minute to wake up; give up after 90 s.
const TIMEOUT_MS = 90 * 1000;

async function rawFetch(path, { method = 'GET', body, token } = {}) {
  const headers = { Accept: 'application/json', 'X-Requested-With': 'OTMS' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  // A request still running after 4 s usually means the server is waking up: say so instead of a silent wait.
  let wasSlow = false;
  const slow = setTimeout(() => { wasSlow = true; slowListeners.forEach((fn) => fn(true)); }, 4000);
  try {
    const res = await fetch(`${API_BASE}${path}`, {
      method, headers, credentials: 'include', cache: 'no-store', signal: controller.signal,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (res.status === 502 || res.status === 503 || res.status === 504) {
      throw new ApiError(res.status, { code: 'SERVER_DOWN', message: 'The OTMS server is not available right now. Please try again in a minute.' });
    }
    return res;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    const timedOut = err && err.name === 'AbortError';
    throw new ApiError(0, {
      code: timedOut ? 'TIMEOUT' : 'NETWORK',
      message: timedOut
        ? 'The OTMS server did not respond. It may be starting up or unavailable. Please try again.'
        : 'Cannot reach the OTMS server. Check your connection and try again.',
    });
  } finally {
    clearTimeout(slow);
    if (wasSlow) slowListeners.forEach((fn) => fn(false));
    clearTimeout(timer);
  }
}

/** Last connection problem seen while restoring a session (shown on the sign-in screen). */
export let lastConnectionError = null;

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
    lastConnectionError = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      let res;
      try {
        res = await rawFetch('/api/v1/auth/refresh', { method: 'POST' });
      } catch (err) {
        lastConnectionError = err;
        return null;
      }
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

/** JSON request. Returns `data` from the reply, or the whole reply with { full: true }. */
export async function request(path, { method = 'GET', body, auth = true, retry = true, full = false } = {}) {
  const res = await rawFetch(path, { method, body, token: auth ? accessToken : null });
  if (res.status === 401 && auth && retry) {
    const renewed = await refreshSession();
    if (renewed) return request(path, { method, body, auth, retry: false, full });
    listeners.expired();
  }
  const json = await readJson(res);
  if (!res.ok) throw new ApiError(res.status, (json && json.error) || {});
  if (full) return json;
  return json ? json.data : null;
}

/** A file (e.g. an attached bill copy) as a Blob, with the same sign-in handling as request(). */
export async function requestBlob(path, retry = true) {
  const res = await rawFetch(path, { token: accessToken });
  if (res.status === 401 && retry) {
    if (await refreshSession()) return requestBlob(path, false);
    listeners.expired();
  }
  if (!res.ok) { const json = await readJson(res); throw new ApiError(res.status, (json && json.error) || {}); }
  return res.blob();
}

export const api = {
  get: (p, o) => request(p, { ...o, method: 'GET' }),
  post: (p, body, o) => request(p, { ...o, method: 'POST', body }),
  put: (p, body, o) => request(p, { ...o, method: 'PUT', body }),
  patch: (p, body, o) => request(p, { ...o, method: 'PATCH', body }),
  del: (p, o) => request(p, { ...o, method: 'DELETE' }),
  blob: (p) => requestBlob(p),
};
