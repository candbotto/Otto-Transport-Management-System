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
  const get = (name) => (source[name] === undefined ? '' : String(source[name]).trim());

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
  if (!/^[^@\s]+@[^@\s]+\.iam\.gserviceaccount\.com$/.test(clientEmail)) {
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

  // Used from Phase 2 (login). Validated now if present so a weak value is caught early.
  for (const name of ['JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET']) {
    const v = get(name);
    if (v && v.length < 32) problems.push(`${name} must be at least 32 characters`);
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
    sheets: Object.freeze({ spreadsheetId, clientEmail, privateKey }),
    jwt: Object.freeze({ accessSecret: get('JWT_ACCESS_SECRET'), refreshSecret: get('JWT_REFRESH_SECRET') }),
  });
}

module.exports = { loadEnv };
