'use strict';

const { JWT } = require('../platform/google-lite');

/**
 * Sends mail through Gmail as the OTMS sender (27 Dec 2026) – default candbotto@propotentia.com.
 * Uses the same Google service account as the sheet, with Workspace domain-wide delegation for the scope
 * https://www.googleapis.com/auth/gmail.send (set once by the Workspace admin). No password is stored anywhere.
 */
const SEND_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';

const b64url = (text) => {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const b64 = (text) => b64url(text).replace(/-/g, '+').replace(/_/g, '/');
const header = (v) => (/^[\x20-\x7e]*$/.test(v) ? v : `=?UTF-8?B?${b64(v)}?=`);

function createMailer({ clientEmail, privateKey, from, fetchImpl = (...a) => fetch(...a) }) {
  const enabled = Boolean(clientEmail && privateKey && from);
  const auth = enabled ? new JWT({ email: clientEmail, key: privateKey, scopes: ['https://www.googleapis.com/auth/gmail.send'], subject: from }) : null;
  return {
    enabled,
    from,
    /** { to: 'a@b.com' | [..], subject, html, text } */
    async send({ to, subject, html, text = '' }) {
      if (!enabled) throw new Error('Mail is not set up (no sender or service account)');
      const list = (Array.isArray(to) ? to : [to]).filter(Boolean);
      if (!list.length) throw new Error('No recipient');
      const boundary = `otms-${Date.now().toString(36)}`;
      const raw = [
        `From: ${header('OTMS – Otto Transport')} <${from}>`,
        `To: ${list.join(', ')}`,
        `Subject: ${header(subject)}`,
        'MIME-Version: 1.0',
        `Content-Type: multipart/alternative; boundary="${boundary}"`,
        '',
        `--${boundary}`, 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', b64(text || subject),
        `--${boundary}`, 'Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', b64(html || text),
        `--${boundary}--`, '',
      ].join('\r\n');
      let token;
      try { token = await auth.accessToken(); } catch (err) {
        const e = new Error(/unauthorized_client|access_denied/i.test(err.message)
          ? 'Gmail sending is not allowed yet – the Workspace admin must add the service account in Domain-wide delegation with the gmail.send scope'
          : err.message);
        e.status = 503; throw e;
      }
      const res = await fetchImpl(SEND_URL, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ raw: b64url(raw) }) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        const e = new Error(`Gmail refused the mail (${res.status}${body.error && body.error.message ? `: ${body.error.message}` : ''})`);
        e.status = 502; throw e;
      }
      return { id: body.id, to: list };
    },
  };
}

module.exports = { createMailer };
