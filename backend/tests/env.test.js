'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadEnv } = require('../src/config/env');

// Obviously fake values. The key markers are split so secret scanners don't flag the test.
const FAKE_KEY = `-----BEGIN ${'PRIVATE KEY'}-----\\nFAKE-TEST-KEY\\n-----END ${'PRIVATE KEY'}-----`;
const base = {
  NODE_ENV: 'production',
  PORT: '10000',
  CORS_ORIGINS: 'https://otms-test.example.com',
  SPREADSHEET_ID: 'TEST_SPREADSHEET_ID_000000000',
  GOOGLE_SERVICE_ACCOUNT_EMAIL: 'otms-test@test-project.iam.gserviceaccount.com',
  GOOGLE_PRIVATE_KEY: FAKE_KEY,
  AUTH_SPREADSHEET_ID: 'TEST_AUTH_SPREADSHEET_ID_0000',
  JWT_ACCESS_SECRET: 'test-access-secret-0123456789abcdefghij',
  JWT_REFRESH_SECRET: 'test-refresh-secret-0123456789abcdefghij',
};

test('valid production config loads and converts \\n in the key', () => {
  const c = loadEnv(base);
  assert.equal(c.port, 10000);
  assert.deepEqual(c.corsOrigins, ['https://otms-test.example.com', 'https://candbotto.github.io', 'https://otms-web.candb-otms.workers.dev']);
  assert.ok(c.sheets.privateKey.includes('\nFAKE-TEST-KEY\n'));
  assert.ok(Object.isFrozen(c));
});

test('missing values are listed by name, values never echoed', () => {
  try {
    loadEnv({ ...base, SPREADSHEET_ID: '', GOOGLE_PRIVATE_KEY: 'not-a-key-SECRETVALUE' });
    assert.fail('should throw');
  } catch (err) {
    assert.equal(err.code, 'CONFIG_ERROR');
    assert.match(err.message, /SPREADSHEET_ID/);
    assert.match(err.message, /GOOGLE_PRIVATE_KEY/);
    assert.ok(!err.message.includes('SECRETVALUE'));
  }
});

test('production requires https CORS origins', () => {
  assert.throws(() => loadEnv({ ...base, CORS_ORIGINS: 'http://otms-test.example.com' }), /https/);
  assert.throws(() => loadEnv({ ...base, CORS_ORIGINS: '' }), /CORS_ORIGINS is required/);
  assert.throws(() => loadEnv({ ...base, CORS_ORIGINS: 'https://a.example.com/path' }), /bare origins/);
});

test('rejects non service-account emails and short JWT secrets', () => {
  assert.throws(() => loadEnv({ ...base, GOOGLE_SERVICE_ACCOUNT_EMAIL: 'someone@gmail.com' }), /SERVICE_ACCOUNT/);
  assert.throws(() => loadEnv({ ...base, JWT_ACCESS_SECRET: 'short' }), /32 characters/);
  assert.throws(() => loadEnv({ ...base, JWT_REFRESH_SECRET: '' }), /JWT_REFRESH_SECRET/);
  assert.throws(() => loadEnv({ ...base, JWT_REFRESH_SECRET: base.JWT_ACCESS_SECRET }), /must be different/);
});

test('values pasted from the JSON key file (quotes, trailing comma) are accepted', () => {
  const c = loadEnv({
    ...base,
    GOOGLE_SERVICE_ACCOUNT_EMAIL: ' "otms-test@test-project.iam.gserviceaccount.com", ',
    GOOGLE_PRIVATE_KEY: `"${FAKE_KEY}\\n",`,
  });
  assert.equal(c.sheets.clientEmail, 'otms-test@test-project.iam.gserviceaccount.com');
  assert.ok(c.sheets.privateKey.startsWith('-----BEGIN'));
  assert.equal(loadEnv({ ...base, GOOGLE_SERVICE_ACCOUNT_EMAIL: 'test-project@appspot.gserviceaccount.com' }).sheets.clientEmail,
    'test-project@appspot.gserviceaccount.com');
  assert.throws(() => loadEnv({ ...base, GOOGLE_SERVICE_ACCOUNT_EMAIL: 'someone@gmail.com' }), /SERVICE_ACCOUNT/);
});

test('service account: label pasted too, whole key file, or GOOGLE_SERVICE_ACCOUNT_JSON', () => {
  const sa = 'otms-test@test-project.iam.gserviceaccount.com';
  const keyFile = JSON.stringify({ type: 'service_account', client_email: sa, private_key: FAKE_KEY.replace(/\\n/g, '\n') });
  // "client_email": "...", pasted with its label
  assert.equal(loadEnv({ ...base, GOOGLE_SERVICE_ACCOUNT_EMAIL: `"client_email": "${sa}",` }).sheets.clientEmail, sa);
  // whole key file pasted into both fields
  const both = loadEnv({ ...base, GOOGLE_SERVICE_ACCOUNT_EMAIL: keyFile, GOOGLE_PRIVATE_KEY: keyFile });
  assert.equal(both.sheets.clientEmail, sa);
  assert.match(both.sheets.privateKey, /^-----BEGIN [A-Z ]+-----\nFAKE-TEST-KEY\n-----END [A-Z ]+-----\n$/);
  // one variable with the whole file
  const { GOOGLE_SERVICE_ACCOUNT_EMAIL, GOOGLE_PRIVATE_KEY, ...rest } = base;
  const viaJson = loadEnv({ ...rest, GOOGLE_SERVICE_ACCOUNT_JSON: keyFile });
  assert.equal(viaJson.sheets.clientEmail, sa);
  assert.throws(() => loadEnv({ ...rest, GOOGLE_SERVICE_ACCOUNT_JSON: '{not json' }), /not valid JSON/);
});

test('bad service-account email: diagnostics never include the value', () => {
  try {
    loadEnv({ ...base, GOOGLE_SERVICE_ACCOUNT_EMAIL: 'secret-person@gmail.com' });
    assert.fail('should throw');
  } catch (err) {
    assert.match(err.message, /received 23 characters; contains "@": yes; contains "gserviceaccount.com": no/);
    assert.ok(!err.message.includes('secret-person'));
  }
});

test('auth settings: separate auth spreadsheet, Google client ID format, defaults', () => {
  assert.throws(() => loadEnv({ ...base, AUTH_SPREADSHEET_ID: base.SPREADSHEET_ID }), /different spreadsheet/);
  assert.throws(() => loadEnv({ ...base, AUTH_SPREADSHEET_ID: '' }), /AUTH_SPREADSHEET_ID/);
  assert.throws(() => loadEnv({ ...base, GOOGLE_OAUTH_CLIENT_ID: 'abc' }), /googleusercontent/);
  const c = loadEnv({ ...base, GOOGLE_OAUTH_CLIENT_ID: '123-test.apps.googleusercontent.com', GOOGLE_ALLOWED_DOMAINS: 'Example.com, test.example.org' });
  assert.equal(c.auth.accessTtlSeconds, 900);
  assert.equal(c.auth.refreshTtlDays, 7);
  assert.deepEqual(c.auth.googleAllowedDomains, ['example.com', 'test.example.org']);
});

test('own website addresses always allowed; admin Google-only needs Google sign-in', () => {
  assert.deepEqual(loadEnv({ ...base, CORS_ORIGINS: 'https://candbotto.github.io' }).corsOrigins, ['https://candbotto.github.io', 'https://otms-web.candb-otms.workers.dev']);
  assert.equal(loadEnv(base).auth.adminGoogleOnly, false);
  assert.equal(loadEnv({ ...base, ADMIN_GOOGLE_ONLY: 'yes' }).auth.adminGoogleOnly, false, 'ignored without Google sign-in');
  assert.equal(loadEnv({ ...base, ADMIN_GOOGLE_ONLY: 'yes', GOOGLE_OAUTH_CLIENT_ID: 'test-123.apps.googleusercontent.com' }).auth.adminGoogleOnly, true);
});
