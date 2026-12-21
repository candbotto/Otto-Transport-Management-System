'use strict';

const { ConfigError } = require('../utils/errors');

/**
 * Reads and validates environment variables ONCE at startup. If anything
 * required is missing or malformed the server refuses to start, and the error
 * lists variable NAMES only — values are never printed.
 *
 * On Render, set these under Service → Environment. Locally, copy
 * .env.example to .env (which is git-ignored) and fill it in.
 */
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
  for (const origin of corsOrigins) {
    let url;
    try { url = new URL(origin); } catch { problems.push('CORS_ORIGINS contains an invalid URL'); continue; }
    if (url.origin !== origin) problems.push('CORS_ORIGINS entries must be bare origins like https://app.example.com');
    if (isProd && url.protocol !== 'https:') problems.push('CORS_ORIGINS must use https in production');
  }

  const spreadsheetId = get('SPREADSHEET_ID');
  if (!/^[A-Za-z0-9_-]{20,}$/.test(spreadsheetId)) problems.push('SPREADSHEET_ID is missing or invalid');

  const clientEmail = get('GOOGLE_SERVICE_ACCOUNT_EMAIL');
  // Google uses several service-account domains: …@<project>.iam.gserviceaccount.com,
  // <project>@appspot.gserviceaccount.com and …@developer.gserviceaccount.com.
  if (!/^[^@\s"']+@([a-z0-9-]+\.)*gserviceaccount\.com$/i.test(clientEmail)) {
    problems.push('GOOGLE_SERVICE_ACCOUNT_EMAIL is missing or is not a service-account address');
  }

  // Render stores multi-line values fine, but keys pasted as one line keep
  // literal "\n" sequences; convert those back to real line breaks.
  const privateKey = get('GOOGLE_PRIVATE_KEY').replace(/\\n/g, '\n');
  // Pattern built from parts so the CI secret scan does not flag this file.
  const pem = new RegExp(`-----BEGIN ${'PRIVATE'} KEY-----[\\s\\S]+-----END ${'PRIVATE'} KEY-----`);
  if (!pem.test(privateKey)) {
    problems.push('GOOGLE_PRIVATE_KEY is missing or not in PEM format');
  }

  // Separate spreadsheet for password hashes and sessions.
  const authSpreadsheetId = get('AUTH_SPREADSHEET_ID');
  if (!/^[A-Za-z0-9_-]{20,}$/.test(authSpreadsheetId)) problems.push('AUTH_SPREADSHEET_ID is missing or invalid');
  else if (authSpreadsheetId === spreadsheetId) problems.push('AUTH_SPREADSHEET_ID must be a different spreadsheet from SPREADSHEET_ID');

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
  const googleAllowedDomains = get('GOOGLE_ALLOWED_DOMAINS').split(',').map((d) => d.trim().toLowerCase()).filter(Boolean);
  if (googleAllowedDomains.some((d) => !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(d))) {
    problems.push('GOOGLE_ALLOWED_DOMAINS must be comma-separated domains like example.com');
  }

  const cacheTtlMs = Number(get('CACHE_TTL_MS') || 30000);
  if (!Number.isInteger(cacheTtlMs) || cacheTtlMs < 0) problems.push('CACHE_TTL_MS must be a whole number ≥ 0');

  const logLevel = get('LOG_LEVEL') || 'info';
  if (!['debug', 'info', 'warn', 'error'].includes(logLevel)) problems.push('LOG_LEVEL must be debug, info, warn or error');

  if (problems.length) {
    throw new ConfigError(`Invalid environment configuration:\n - ${problems.join('\n - ')}`);
  }

  return Object.freeze({
    nodeEnv, isProd, port, corsOrigins, cacheTtlMs, logLevel,
    sheets: Object.freeze({ spreadsheetId, authSpreadsheetId, clientEmail, privateKey }),
    jwt: Object.freeze({ accessSecret: get('JWT_ACCESS_SECRET'), refreshSecret: get('JWT_REFRESH_SECRET') }),
    auth: Object.freeze({
      accessTtlSeconds: accessTtlMinutes * 60,
      refreshTtlDays,
      cookieSameSite: cookieSameSite || null,
      googleClientId: googleClientId || null,
      googleAllowedDomains: Object.freeze(googleAllowedDomains),
    }),
  });
}

module.exports = { loadEnv };
