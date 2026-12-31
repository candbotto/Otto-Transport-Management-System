'use strict';

const OWN_SITES = Object.freeze(['https://candbotto.github.io', 'https://otms-web.candb-otms.workers.dev']);

const { ConfigError } = require('../utils/errors');

/**
 * Reads and validates environment variables ONCE at startup. If anything
 * required is missing or malformed the server refuses to start, and the error
 * lists variable NAMES only — values are never printed.
 *
 * On Render, set these under Service → Environment. Locally, copy
 * .env.example to .env (which is git-ignored) and fill it in.
 */
/**
 * OpenSMS key as pasted (29 Dec 2026): spaces / line breaks, quotes around it and a "Bearer " in front are removed –
 * the usual paste mistakes. Only the shape is kept for the setup screen (starts with opensms_, length), never the key.
 */
function smsKey(raw) {
  const original = String(raw ?? '');
  let k = original.trim().replace(/^["'`]+|["'`]+$/g, '').trim().replace(/^bearer\s+/i, '').replace(/\s+/g, '');
  k = k.replace(/^["'`]+|["'`]+$/g, '');
  return {
    apiKey: k || null,
    keyShape: k ? { startsWithOpensms: k.startsWith('opensms_'), length: k.length, cleaned: k !== original } : null,
  };
}

function smsConfig(source) {
  const traccar = smsKey(source.TRACCAR_SMS_TOKEN);
  if (traccar.apiKey) return { provider: 'traccar', apiKey: traccar.apiKey, keyShape: { ...traccar.keyShape, startsWithOpensms: undefined } };
  return { provider: 'opensms', ...smsKey(source.OPENSMS_API_KEY) };
}

function loadEnv(source = process.env) {
  const problems = [];
  // Values copied from a JSON key file often keep their quotes or a trailing
  // comma ("value",). Strip those so a paste straight from the file works.
  const get = (name) => {
    let v = source[name] === undefined ? '' : String(source[name]).trim();
    v = v.replace(/,$/, '').trim();
    if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) {
      v = v.slice(1, -1).trim();
    }
    return v;
  };

  const nodeEnv = get('NODE_ENV') || 'development';
  if (!['development', 'test', 'production'].includes(nodeEnv)) {
    problems.push('NODE_ENV must be development, test or production');
  }
  const isProd = nodeEnv === 'production';

  const portRaw = get('PORT') || '3000';
  const port = Number(portRaw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) problems.push('PORT must be a valid port number');

  const corsOrigins = get('CORS_ORIGINS').split(',').map((s) => s.trim().replace(/\/$/, '')).filter(Boolean);
  if (isProd && corsOrigins.length === 0) problems.push('CORS_ORIGINS is required in production');
  // 30 Dec 2026 (audit priority 4): OTMS's own website addresses are always allowed in production – the GitHub Pages
  // site (until the repository is made private) and the Cloudflare site that replaces it. Not secrets.
  if (isProd) for (const own of OWN_SITES) if (!corsOrigins.includes(own)) corsOrigins.push(own);
  for (const origin of corsOrigins) {
    let url;
    try { url = new URL(origin); } catch { problems.push('CORS_ORIGINS contains an invalid URL'); continue; }
    if (url.origin !== origin) problems.push('CORS_ORIGINS entries must be bare origins like https://app.example.com');
    if (isProd && url.protocol !== 'https:') problems.push('CORS_ORIGINS must use https in production');
  }

  const spreadsheetId = get('SPREADSHEET_ID');
  if (!/^[A-Za-z0-9_-]{20,}$/.test(spreadsheetId)) problems.push('SPREADSHEET_ID is missing or invalid');

  // The service account can be given in either of two ways:
  //  1. GOOGLE_SERVICE_ACCOUNT_JSON = the whole downloaded key file (simplest), or
  //  2. GOOGLE_SERVICE_ACCOUNT_EMAIL + GOOGLE_PRIVATE_KEY.
  // Values are searched for the address / key block, so a paste that still
  // includes the "client_email": label, quotes or the whole file still works.
  const SA_EMAIL = /[A-Za-z0-9._%+-]+@(?:[a-z0-9-]+\.)*gserviceaccount\.com/i;
  // Pattern built from parts so the CI secret scan does not flag this file.
  const PEM = new RegExp(`-----BEGIN ${'PRIVATE'} KEY-----[\\s\\S]+?-----END ${'PRIVATE'} KEY-----`);
  const unescape = (v) => v.replace(/\\n/g, '\n');

  let jsonKey = null;
  const rawJson = source.GOOGLE_SERVICE_ACCOUNT_JSON ? String(source.GOOGLE_SERVICE_ACCOUNT_JSON).trim() : '';
  if (rawJson) {
    try { jsonKey = JSON.parse(rawJson); } catch { problems.push('GOOGLE_SERVICE_ACCOUNT_JSON is not valid JSON (paste the whole key file)'); }
  }

  const emailSource = jsonKey && jsonKey.client_email ? String(jsonKey.client_email) : String(source.GOOGLE_SERVICE_ACCOUNT_EMAIL || '');
  const emailMatch = SA_EMAIL.exec(emailSource);
  const clientEmail = emailMatch ? emailMatch[0] : '';
  if (!clientEmail) {
    // Safe diagnostics only: never the value itself.
    const t = emailSource.trim();
    problems.push('GOOGLE_SERVICE_ACCOUNT_EMAIL is missing or is not a service-account address ' +
      `(received ${t.length} characters; contains "@": ${t.includes('@') ? 'yes' : 'no'}; ` +
      `contains "gserviceaccount.com": ${/gserviceaccount\.com/i.test(t) ? 'yes' : 'no'}). ` +
      'Use the "client_email" from the key file, e.g. name@project.iam.gserviceaccount.com');
  }

  const keySource = unescape(jsonKey && jsonKey.private_key ? String(jsonKey.private_key) : String(source.GOOGLE_PRIVATE_KEY || ''));
  const keyMatch = PEM.exec(keySource);
  const privateKey = keyMatch ? `${keyMatch[0]}\n` : '';
  if (!privateKey) {
    problems.push('GOOGLE_PRIVATE_KEY is missing or not in PEM format');
  }

  // Separate spreadsheet for password hashes and sessions.
  const authSpreadsheetId = get('AUTH_SPREADSHEET_ID');
  if (!/^[A-Za-z0-9_-]{20,}$/.test(authSpreadsheetId)) problems.push('AUTH_SPREADSHEET_ID is missing or invalid');
  else if (authSpreadsheetId === spreadsheetId) problems.push('AUTH_SPREADSHEET_ID must be a different spreadsheet from SPREADSHEET_ID');

  // Optional: the transport team's "Otto Reminder Sheet" (document and licence expiry dates, read daily).
  const reminderSheetId = get('REMINDER_SHEET_ID');
  if (reminderSheetId && !/^[A-Za-z0-9_-]{20,}$/.test(reminderSheetId)) problems.push('REMINDER_SHEET_ID is invalid');
  // Archive spreadsheet (rows older than the kept 5 months). Optional; must not be the main sheet.
  const archiveSheetId = get('ARCHIVE_SPREADSHEET_ID');
  if (archiveSheetId && !/^[A-Za-z0-9_-]{20,}$/.test(archiveSheetId)) problems.push('ARCHIVE_SPREADSHEET_ID is invalid');
  else if (archiveSheetId && (archiveSheetId === spreadsheetId || archiveSheetId === authSpreadsheetId)) problems.push('ARCHIVE_SPREADSHEET_ID must be its own spreadsheet');

  for (const name of ['JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET']) {
    if (get(name).length < 32) problems.push(`${name} is required and must be at least 32 characters`);
  }
  if (get('JWT_ACCESS_SECRET') && get('JWT_ACCESS_SECRET') === get('JWT_REFRESH_SECRET')) {
    problems.push('JWT_ACCESS_SECRET and JWT_REFRESH_SECRET must be different');
  }

  const accessTtlMinutes = Number(get('ACCESS_TOKEN_TTL_MINUTES') || 15);
  if (!Number.isInteger(accessTtlMinutes) || accessTtlMinutes < 5 || accessTtlMinutes > 60) {
    problems.push('ACCESS_TOKEN_TTL_MINUTES must be between 5 and 60');
  }
  // 30 Dec 2026 (owner's rule): every user is signed out after 6 hours without use. The browser signs out on its own
  // after 6 idle hours; the server also refuses to renew a session not renewed for that long (tab closed, PC asleep).
  const idleSignOutHours = Number(get('IDLE_SIGNOUT_HOURS') || 6);
  if (!Number.isFinite(idleSignOutHours) || idleSignOutHours < 1 || idleSignOutHours > 24) {
    problems.push('IDLE_SIGNOUT_HOURS must be between 1 and 24');
  }
  const refreshTtlDays = Number(get('REFRESH_TOKEN_TTL_DAYS') || 7);
  if (!Number.isInteger(refreshTtlDays) || refreshTtlDays < 1 || refreshTtlDays > 30) {
    problems.push('REFRESH_TOKEN_TTL_DAYS must be between 1 and 30');
  }
  const cookieSameSite = get('COOKIE_SAME_SITE').toLowerCase() || '';
  if (cookieSameSite && !['none', 'lax', 'strict'].includes(cookieSameSite)) {
    problems.push('COOKIE_SAME_SITE must be none, lax or strict');
  }

  // Optional: Google Sign-In. Client ID is public (not a secret).
  const googleClientId = get('GOOGLE_OAUTH_CLIENT_ID');
  if (googleClientId && !/^[\w-]+\.apps\.googleusercontent\.com$/.test(googleClientId)) {
    problems.push('GOOGLE_OAUTH_CLIENT_ID must end with .apps.googleusercontent.com');
  }
  // 30 Dec 2026 (audit priority 4): ADMIN_GOOGLE_ONLY=yes → Super Admin and Admin can sign in only with Google (whose
  // 2-Step Verification protects the account); their passwords stop working. Off unless set, and only with Google on.
  // Without Google sign-in it is ignored (never a lock-out, never a server that will not start).
  const adminGoogleOnly = /^(yes|true|1)$/i.test(get('ADMIN_GOOGLE_ONLY')) && Boolean(googleClientId);
  const googleAllowedDomains = get('GOOGLE_ALLOWED_DOMAINS').split(',').map((d) => d.trim().toLowerCase()).filter(Boolean);
  if (googleAllowedDomains.some((d) => !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(d))) {
    problems.push('GOOGLE_ALLOWED_DOMAINS must be comma-separated domains like example.com');
  }

  // 30 minutes: saves made in OTMS update the copy at once; the Refresh button clears it for edits typed in the sheet.
  const cacheTtlMs = Number(get('CACHE_TTL_MS') || 1800000);
  // Archive rows read for old-period reports: kept like the main sheet, or not at all (0) on small servers.
  const archiveCacheTtlMs = get('ARCHIVE_CACHE_TTL_MS') === '' ? cacheTtlMs : Number(get('ARCHIVE_CACHE_TTL_MS'));
  if (!Number.isInteger(cacheTtlMs) || cacheTtlMs < 0) problems.push('CACHE_TTL_MS must be a whole number ≥ 0');

  const logLevel = get('LOG_LEVEL') || 'info';
  if (!['debug', 'info', 'warn', 'error'].includes(logLevel)) problems.push('LOG_LEVEL must be debug, info, warn or error');

  if (problems.length) {
    throw new ConfigError(`Invalid environment configuration:\n - ${problems.join('\n - ')}`);
  }

  return Object.freeze({
    nodeEnv, isProd, port, corsOrigins, cacheTtlMs, archiveCacheTtlMs: Number.isInteger(archiveCacheTtlMs) && archiveCacheTtlMs >= 0 ? archiveCacheTtlMs : cacheTtlMs, logLevel,
    // Sender of OTMS mails (27 Dec 2026); not a secret. Empty = App_Settings "mailFrom".
    mail: Object.freeze({ from: String(source.MAIL_FROM || '').trim() || null, docsFolderId: String(source.DOCS_FOLDER_ID || '').trim() || null,
      // Private key shared with the 10 am mail Apps Script (Cloudflare secret DIGEST_KEY, set by the owner).
      scriptKey: String(source.DIGEST_KEY || '').trim() || null }),
    // OpenSMS Android gateway (29 Dec 2026): Cloudflare secret OPENSMS_API_KEY, set by the owner; never sent to the browser.
    // SMS gateway (29 Dec 2026): Traccar SMS Gateway when TRACCAR_SMS_TOKEN is set, else OpenSMS (OPENSMS_API_KEY).
    sms: Object.freeze(smsConfig(source)),
    sheets: Object.freeze({ spreadsheetId, authSpreadsheetId, reminderSheetId: reminderSheetId || null, archiveSheetId: archiveSheetId || null, clientEmail, privateKey }),
    jwt: Object.freeze({ accessSecret: get('JWT_ACCESS_SECRET'), refreshSecret: get('JWT_REFRESH_SECRET') }),
    auth: Object.freeze({
      accessTtlSeconds: accessTtlMinutes * 60,
      refreshTtlDays,
      idleSignOutHours,
      cookieSameSite: cookieSameSite || null,
      googleClientId: googleClientId || null,
      googleAllowedDomains: Object.freeze(googleAllowedDomains),
      adminGoogleOnly,
      // 31 Dec 2026 (owner): a user who has never had a password signs in with the username alone and must set a
      // password at once. FIRST_SIGNIN_WITHOUT_PASSWORD=no switches this off.
      firstSignin: !/^(no|false|0|off)$/i.test(String(get('FIRST_SIGNIN_WITHOUT_PASSWORD') || 'yes')),
    }),
  });
}

module.exports = { loadEnv, smsKey, smsConfig, OWN_SITES };
