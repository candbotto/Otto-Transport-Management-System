'use strict';

/**
 * A small stand-in for the parts of the `googleapis` package that OTMS uses, built on fetch() and Web Crypto,
 * so the backend runs on Cloudflare (no npm packages there). The same idea as the C&B guide: sign a JWT with the
 * service account key (RS256), swap it for an access token (kept until a minute before it expires), then call
 * the Sheets REST API. Passed to createSheetsClient({ google }) – db/sheetsClient.js and everything above it
 * are unchanged. Errors carry the HTTP status like googleapis errors (err.status, err.code, err.response.status),
 * so the existing retry and error handling apply as they are.
 */

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets';

const b64url = (bytes) => {
  let s = '';
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < arr.length; i += 1) s += String.fromCharCode(arr[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const b64urlText = (text) => b64url(new TextEncoder().encode(text));

function pemToDer(pem) {
  const body = String(pem).replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const bin = atob(body);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

function httpError(status, message, body) {
  const err = new Error(message || `Google API error ${status}`);
  err.status = status;
  err.code = status;
  err.response = { status, data: body };
  return err;
}

class JWT {
  constructor({ email, key, scopes = [], subject = null }) {
    this.subject = subject; // send as this Workspace user (domain-wide delegation), e.g. for Gmail
    this.email = email;
    this.key = key;
    this.scopes = scopes;
    this.token = null;
    this.expires = 0;
    this.cryptoKey = null;
  }

  async accessToken() {
    if (this.token && Date.now() < this.expires - 60000) return this.token;
    if (!this.cryptoKey) {
      this.cryptoKey = await crypto.subtle.importKey('pkcs8', pemToDer(this.key), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
    }
    const now = Math.floor(Date.now() / 1000);
    const head = b64urlText(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claims = b64urlText(JSON.stringify({ iss: this.email, ...(this.subject ? { sub: this.subject } : {}), scope: this.scopes.join(' '), aud: TOKEN_URL, iat: now, exp: now + 3600 }));
    const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', this.cryptoKey, new TextEncoder().encode(`${head}.${claims}`));
    const res = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `grant_type=${encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer')}&assertion=${head}.${claims}.${b64url(sig)}`,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.access_token) throw httpError(res.status === 200 ? 401 : res.status, `Google sign-in for the service account failed (${[data.error, data.error_description].filter(Boolean).join(': ') || 'no reason given'})`, { error: data.error });
    this.token = data.access_token;
    this.expires = Date.now() + (Number(data.expires_in) || 3600) * 1000;
    return this.token;
  }
}

function query(params) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    if (Array.isArray(v)) v.forEach((x) => q.append(k, x)); else q.append(k, String(v));
  }
  const s = q.toString();
  return s ? `?${s}` : '';
}

function sheets({ auth }) {
  const call = async (method, url, body) => {
    const token = await auth.accessToken();
    let res;
    try {
      res = await fetch(url, {
        method,
        headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (e) {
      const err = new Error(e.message || 'network error'); err.code = 'ECONNRESET'; throw err;
    }
    const text = await res.text();
    let data = {};
    if (text) { try { data = JSON.parse(text); } catch { data = { raw: text }; } }
    if (!res.ok) throw httpError(res.status, (data.error && data.error.message) || `Google API error ${res.status}`, data);
    return { data };
  };
  const enc = encodeURIComponent;
  return {
    spreadsheets: {
      get: ({ spreadsheetId, fields, ranges, includeGridData }) => call('GET', `${SHEETS}/${enc(spreadsheetId)}${query({ fields, ranges, includeGridData })}`),
      batchUpdate: ({ spreadsheetId, requestBody }) => call('POST', `${SHEETS}/${enc(spreadsheetId)}:batchUpdate`, requestBody),
      values: {
        get: ({ spreadsheetId, range, valueRenderOption, dateTimeRenderOption }) => call('GET', `${SHEETS}/${enc(spreadsheetId)}/values/${enc(range)}${query({ valueRenderOption, dateTimeRenderOption })}`),
        batchGet: ({ spreadsheetId, ranges, valueRenderOption, dateTimeRenderOption }) => call('GET', `${SHEETS}/${enc(spreadsheetId)}/values:batchGet${query({ ranges, valueRenderOption, dateTimeRenderOption })}`),
        append: ({ spreadsheetId, range, valueInputOption, insertDataOption, requestBody }) => call('POST', `${SHEETS}/${enc(spreadsheetId)}/values/${enc(range)}:append${query({ valueInputOption, insertDataOption })}`, requestBody),
        update: ({ spreadsheetId, range, valueInputOption, requestBody }) => call('PUT', `${SHEETS}/${enc(spreadsheetId)}/values/${enc(range)}${query({ valueInputOption })}`, requestBody),
        clear: ({ spreadsheetId, range, requestBody }) => call('POST', `${SHEETS}/${enc(spreadsheetId)}/values/${enc(range)}:clear`, requestBody || {}),
      },
    },
  };
}

module.exports = { google: { auth: { JWT }, sheets }, JWT, pemToDer };
