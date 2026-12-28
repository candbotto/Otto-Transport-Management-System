'use strict';

/**
 * OpenSMS Android SMS gateway client (29 Dec 2026). Only the documented endpoints are used
 * (https://opensms.dev/docs/api-reference, /docs/send-sms):
 *
 *   POST   https://opensms.dev/api/v1/messages        { to: "+91…" (E.164), message } → 202 { id, status }
 *          header Authorization: Bearer <OPENSMS_API_KEY>; optional Idempotency-Key (a retry returns the same job)
 *   GET    https://opensms.dev/api/v1/messages/:id    → the job: status (scheduled | pending | sent | failed | unconfirmed),
 *          parts, attempts, errorCode / failureCode, errorLabel, retryable, deliveryStatus …
 *   DELETE https://opensms.dev/api/v1/messages/:id    → cancels a job the phone has not claimed yet
 *
 * Errors come as { error: { message, code } } – e.g. 401 invalid_api_key, 409 no_active_gateway / gateway_paused,
 * 422 invalid_phone_number / validation_error / idempotency_conflict, 429 rate_limited / queue_full (+ retry-after).
 *
 * The key lives only on the server (Cloudflare secret OPENSMS_API_KEY) and is never logged or returned.
 */
const BASE = 'https://opensms.dev';

class OpenSmsError extends Error {
  constructor(message, { status = 0, code = 'network_error', retryAfter = null } = {}) {
    super(message);
    this.name = 'OpenSmsError';
    this.status = status; this.code = code; this.retryAfter = retryAfter;
  }
}

function createOpenSmsClient({ apiKey, fetchImpl = (...a) => fetch(...a), timeoutMs = 15000 } = {}) {
  const configured = Boolean(apiKey);

  async function call(method, path, { body, idempotencyKey } = {}) {
    if (!configured) throw new OpenSmsError('OPENSMS_API_KEY is not set on the server', { code: 'not_configured' });
    const headers = { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    let res;
    try {
      res = await fetchImpl(`${BASE}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: ctrl ? ctrl.signal : undefined });
    } catch (err) {
      throw new OpenSmsError(`OpenSMS could not be reached (${err && err.name === 'AbortError' ? 'timed out' : 'network'})`, { code: 'network_error' });
    } finally { if (timer) clearTimeout(timer); }
    let data = null;
    const text = await res.text().catch(() => '');
    if (text) { try { data = JSON.parse(text); } catch { data = null; } }
    if (!res.ok) {
      const e = (data && data.error) || {};
      const ra = Number(res.headers && typeof res.headers.get === 'function' ? res.headers.get('retry-after') : NaN);
      throw new OpenSmsError(e.message || `OpenSMS answered ${res.status}`, { status: res.status, code: e.code || `http_${res.status}`, retryAfter: Number.isFinite(ra) ? ra : null });
    }
    return data || {};
  }

  return {
    configured,
    provider: 'OpenSMS',
    statusTracking: true,
    /** Queues one SMS on the phone. → { id, status } */
    send: ({ to, message, idempotencyKey, priority }) => call('POST', '/api/v1/messages', {
      body: { to, message, ...(priority ? { priority } : {}) }, idempotencyKey,
    }),
    /** The job as the phone last reported it. */
    get: (id) => call('GET', `/api/v1/messages/${encodeURIComponent(id)}`),
    /** Cancels a job the phone has not claimed yet. */
    cancel: (id) => call('DELETE', `/api/v1/messages/${encodeURIComponent(id)}`),
  };
}

module.exports = { createOpenSmsClient, OpenSmsError, OPENSMS_BASE: BASE };
