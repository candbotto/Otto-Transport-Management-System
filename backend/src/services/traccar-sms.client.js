'use strict';

/**
 * Traccar SMS Gateway (Android app, free) – cloud mode (29 Dec 2026). Documented on traccar.org (HTTP SMS API page and
 * the developer's forum answers):
 *
 *   POST https://www.traccar.org/sms/
 *   Authorization: <cloud token from the app>        (the token itself – no "Bearer")
 *   Content-Type: application/json
 *   { "to": "+91…", "message": "…" }                 → 2xx when handed to the phone by push notification
 *
 * Cloud mode goes through Traccar's push service, so the phone does not need to be reachable from the internet.
 * There is no job id and no status endpoint: OTMS records the message as handed to the phone ("sent").
 * The token lives only on the server (Cloudflare secret TRACCAR_SMS_TOKEN) and is never logged or returned.
 */
const { OpenSmsError } = require('./opensms.client');

const URL = 'https://www.traccar.org/sms/';

function createTraccarSmsClient({ token, fetchImpl = (...a) => fetch(...a), timeoutMs = 15000 } = {}) {
  const configured = Boolean(token);
  async function send({ to, message }) {
    if (!configured) throw new OpenSmsError('TRACCAR_SMS_TOKEN is not set on the server', { code: 'not_configured' });
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    let res;
    try {
      res = await fetchImpl(URL, { method: 'POST', headers: { Authorization: token, 'Content-Type': 'application/json' }, body: JSON.stringify({ to, message }), signal: ctrl ? ctrl.signal : undefined });
    } catch (err) {
      throw new OpenSmsError(`Traccar could not be reached (${err && err.name === 'AbortError' ? 'timed out' : 'network'})`, { code: 'network_error' });
    } finally { if (timer) clearTimeout(timer); }
    if (res.ok) return { id: '', status: 'sent', handedOver: true };
    const text = (await res.text().catch(() => '')).slice(0, 200);
    const code = res.status === 401 || res.status === 403 ? 'invalid_api_key' : res.status === 429 ? 'rate_limited' : res.status >= 500 ? 'gateway_error' : 'validation_error';
    const why = res.status === 401 || res.status === 403 ? 'Traccar refused the token – copy the Cloud token from the app again'
      : res.status >= 500 ? 'Traccar could not reach the phone (is the gateway switched on in the app and the phone online?)' : `Traccar answered ${res.status}`;
    throw new OpenSmsError(`${why}${text ? `: ${text}` : ''}`, { status: res.status, code });
  }
  return {
    configured,
    provider: 'Traccar SMS Gateway',
    statusTracking: false,
    send,
    get: async () => { throw new OpenSmsError('Traccar has no status lookup', { code: 'not_supported', status: 501 }); },
    cancel: async () => { throw new OpenSmsError('Traccar cannot cancel a message once handed to the phone', { code: 'not_supported', status: 501 }); },
  };
}

module.exports = { createTraccarSmsClient, TRACCAR_SMS_URL: URL };
