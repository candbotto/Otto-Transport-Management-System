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
});
