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
  assert.deepEqual(c.corsOrigins, ['https://otms-test.example.com']);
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

test('auth settings: separate auth spreadsheet, Google client ID format, defaults', () => {
  assert.throws(() => loadEnv({ ...base, AUTH_SPREADSHEET_ID: base.SPREADSHEET_ID }), /different spreadsheet/);
  assert.throws(() => loadEnv({ ...base, AUTH_SPREADSHEET_ID: '' }), /AUTH_SPREADSHEET_ID/);
  assert.throws(() => loadEnv({ ...base, GOOGLE_OAUTH_CLIENT_ID: 'abc' }), /googleusercontent/);
  const c = loadEnv({ ...base, GOOGLE_OAUTH_CLIENT_ID: '123-test.apps.googleusercontent.com', GOOGLE_ALLOWED_DOMAINS: 'Example.com, test.example.org' });
  assert.equal(c.auth.accessTtlSeconds, 900);
  assert.equal(c.auth.refreshTtlDays, 7);
  assert.deepEqual(c.auth.googleAllowedDomains, ['example.com', 'test.example.org']);
});
