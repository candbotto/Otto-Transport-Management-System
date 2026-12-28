'use strict';

const { JWT } = require('../platform/google-lite');
const { AppError } = require('../utils/errors');

/**
 * Sends mail through Gmail as the OTMS sender (27 Dec 2026) – App_Settings "mailFrom" (or MAIL_FROM).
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
const bytesB64 = (bytes) => { let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(bin); };
const b64 = (text) => bytesB64(new TextEncoder().encode(text)); // standard base64 with padding (for MIME)
const header = (v) => (/^[\x20-\x7e]*$/.test(v) ? v : `=?UTF-8?B?${b64(v)}?=`);

/** from: the sender address, or an async function that returns it (read from App_Settings). */
function createMailer({ clientEmail, privateKey, from, fetchImpl = (...a) => fetch(...a) }) {
  const getFrom = typeof from === 'function' ? from : async () => from;
  const enabled = Boolean(clientEmail && privateKey);
  const auths = new Map();
  const authFor = (subject) => {
    if (!auths.has(subject)) auths.set(subject, new JWT({ email: clientEmail, key: privateKey, scopes: ['https://www.googleapis.com/auth/gmail.send'], subject }));
    return auths.get(subject);
  };
  return {
    enabled,
    /** { to: 'a@b.com' | [..], subject, html, text, attachments: [{ name, mimeType, bytes (Uint8Array) }] } */
    async send({ to, subject, html, text = '', attachments = [] }) {
      const sender = await getFrom();
      if (!enabled || !sender) throw new AppError('Mail is not set up – add the sender address as "mailFrom" in App_Settings', { status: 424, code: 'NOT_SET_UP' });
      const auth = authFor(sender);
      const list = (Array.isArray(to) ? to : [to]).filter(Boolean);
      if (!list.length) throw new Error('No recipient');
      const boundary = `otms-${Date.now().toString(36)}`;
      const mixed = `${boundary}-mix`;
      const wrap = (str) => str.replace(/.{1,76}/g, '$&\r\n').trimEnd();
      const alt = [
        `Content-Type: multipart/alternative; boundary="${boundary}"`, '',
        `--${boundary}`, 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', wrap(b64(text || subject)),
        `--${boundary}`, 'Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', wrap(b64(html || text)),
        `--${boundary}--`,
      ];
      const files = attachments.filter((a) => a && a.bytes && a.bytes.length);
      const raw = [
        `From: ${header('OTMS – Otto Transport')} <${sender}>`,
        `To: ${list.join(', ')}`,
        `Subject: ${header(subject)}`,
        'MIME-Version: 1.0',
        ...(files.length ? [
          `Content-Type: multipart/mixed; boundary="${mixed}"`, '', `--${mixed}`, ...alt,
          ...files.flatMap((a) => [`--${mixed}`, `Content-Type: ${a.mimeType || 'application/octet-stream'}; name="${header(a.name)}"`,
            'Content-Transfer-Encoding: base64', `Content-Disposition: attachment; filename="${header(a.name)}"`, '', wrap(bytesB64(a.bytes))]),
          `--${mixed}--`, '',
        ] : alt.concat([''])),
      ].join('\r\n');
      let token;
      try { token = await auth.accessToken(); } catch (err) {
        throw new AppError(/unauthorized_client|access_denied/i.test(err.message)
          ? 'Gmail sending is not allowed yet – the Workspace admin must add the service account in Domain-wide delegation with the gmail.send scope'
          : err.message, { status: 424, code: 'NOT_SET_UP' });
      }
      const res = await fetchImpl(SEND_URL, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ raw: b64url(raw) }) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new AppError(`Gmail refused the mail (${res.status}${body.error && body.error.message ? `: ${body.error.message}` : ''})`, { status: 424, code: 'MAIL_ERROR' });
      }
      return { id: body.id, to: list };
    },
  };
}

module.exports = { createMailer };
