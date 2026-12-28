'use strict';

const { JWT } = require('../platform/google-lite');
const { AppError } = require('../utils/errors');

/** Not set up / not allowed yet: 424 with a plain message (502–504 would read as "server down" on screen). */
const setupError = (message) => new AppError(message, { status: 424, code: 'NOT_SET_UP' });

/**
 * Bill documents in Google Drive (28 Dec 2026): files are saved as the OTMS Workspace user (App_Settings
 * "mailFrom", through domain-wide delegation with the Drive scope) under the folder
 * "OTMS Bill Documents", in sub-folders <month or week> / <module>. No password is stored anywhere.
 */
const API = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,name,mimeType,size,webViewLink';
const FOLDER = 'application/vnd.google-apps.folder';

/** subject: the Workspace user to save as, or an async function that returns it (read from App_Settings). */
function createDrive({ clientEmail, privateKey, subject, rootFolderId, fetchImpl = (...a) => fetch(...a) }) {
  const getSubject = typeof subject === 'function' ? subject : async () => subject;
  const enabled = Boolean(clientEmail && privateKey && rootFolderId);
  const auths = new Map();
  const folders = new Map(); // "parent/name" → id

  async function token() {
    const user = await getSubject();
    if (!user) throw setupError('Google Drive for documents is not set up – add the OTMS user address as "mailFrom" in App_Settings');
    if (!auths.has(user)) auths.set(user, new JWT({ email: clientEmail, key: privateKey, scopes: ['https://www.googleapis.com/auth/drive'], subject: user }));
    try { return await auths.get(user).accessToken(); } catch (err) {
      throw setupError(/unauthorized_client|access_denied/i.test(err.message)
        ? 'Saving documents to Google Drive is not allowed yet – the Workspace admin must add the Drive scope for the OTMS service account (Domain-wide delegation)'
        : err.message);
    }
  }
  async function call(url, opt = {}) {
    const res = await fetchImpl(url, { ...opt, headers: { Authorization: `Bearer ${await token()}`, ...(opt.headers || {}) } });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new AppError(`Google Drive refused (${res.status}${body.error && body.error.message ? `: ${body.error.message}` : ''})`, { status: res.status === 404 ? 404 : 424, code: 'DRIVE_ERROR' });
    }
    return res;
  }
  async function folder(parent, name) {
    const key = `${parent}/${name}`;
    if (folders.has(key)) return folders.get(key);
    const q = `name = '${name.replace(/'/g, "\\'")}' and '${parent}' in parents and mimeType = '${FOLDER}' and trashed = false`;
    const found = await (await call(`${API}?q=${encodeURIComponent(q)}&fields=files(id)&supportsAllDrives=true&includeItemsFromAllDrives=true`)).json();
    let id = found.files && found.files[0] && found.files[0].id;
    if (!id) {
      id = (await (await call(`${API}?supportsAllDrives=true&fields=id`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, mimeType: FOLDER, parents: [parent] }) })).json()).id;
    }
    folders.set(key, id);
    return id;
  }

  return {
    enabled,
    /** path: ['2026-11', 'Overtime']; bytes: Uint8Array → { id, name, mimeType, size, webViewLink } */
    async upload({ path = [], name, mimeType, bytes }) {
      if (!enabled) throw setupError('Google Drive for documents is not set up');
      let parent = rootFolderId;
      for (const p of path) parent = await folder(parent, p);
      const boundary = `otms${Date.now().toString(36)}`;
      const meta = JSON.stringify({ name, parents: [parent] });
      const head = new TextEncoder().encode(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`);
      const tail = new TextEncoder().encode(`\r\n--${boundary}--`);
      const body = new Uint8Array(head.length + bytes.length + tail.length);
      body.set(head, 0); body.set(bytes, head.length); body.set(tail, head.length + bytes.length);
      return (await call(UPLOAD, { method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body })).json();
    },
    /** → { bytes: Uint8Array, mimeType } */
    async download(fileId) {
      if (!enabled) throw setupError('Google Drive for documents is not set up');
      const res = await call(`${API}/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`);
      return { bytes: new Uint8Array(await res.arrayBuffer()), mimeType: res.headers.get('content-type') || 'application/octet-stream' };
    },
  };
}

module.exports = { createDrive };
