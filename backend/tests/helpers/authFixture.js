'use strict';

const { createFakeSheets } = require('./fakeSheets');
const { createDb } = require('../../src/db');
const { getTab, SYSTEM_COLUMNS } = require('../../src/config/sheets.map');
const { hashPassword } = require('../../src/auth/password');

// Fast scrypt settings for tests only. Production uses DEFAULT_PARAMS.
const FAST = Object.freeze({ N: 1024, r: 8, p: 1, keyLen: 64 });

const TEST_CONFIG = Object.freeze({
  isProd: false,
  corsOrigins: ['https://otms-test.example.com'],
  jwt: { accessSecret: 'test-access-secret-0123456789abcdefghij', refreshSecret: 'test-refresh-secret-0123456789abcdefghij' },
  auth: { accessTtlSeconds: 900, refreshTtlDays: 7, cookieSameSite: null, googleClientId: null, googleAllowedDomains: [] },
});

/** Builds fake main + auth spreadsheets with EMPTY tabs (headers only) and a controllable clock. */
function createAuthFixture({ fastWrites = false } = {}) {
  const header = (entity) => [...getTab(entity).columns, ...SYSTEM_COLUMNS];
  const main = createFakeSheets({
    User_Master: [header('users')],
    Vehicle_Master: [header('vehicles')],
    Driver_Master: [header('drivers')],
    Route_Master: [header('routes')],
    Vendor_Master: [header('vendors')],
    Fuel_Card_Master: [header('fuelCards')],
    Trip_Transactions: [header('trips')],
    Cleaning_Transactions: [header('cleaning')],
    Cleaning_Working_Days: [header('cleaningMonths')],
    OT_Slab_Master: [header('otSlabs'), header('otSlabs').map((h) => ({
      Slab_ID: 'OT-001', OT_Category: 'Test OT - Up to 50 KM', Rate_Type: 'Per Trip', OT_Rate: '75', Currency: 'INR',
      Effective_From: '2023-06-01', Status: 'Active', Remarks: 'Max OT cap (test)', Is_Deleted: 'FALSE', Version: 1,
    })[h] ?? '')],
    OT_Transactions: [header('overtime')],
    Approvals: [header('approvals')],
    Counters: [getTab('counters').columns],
    Audit_Log: [getTab('auditLog').columns],
  });
  const auth = createFakeSheets({
    Credentials: [header('credentials')],
    Sessions: [header('sessions')],
  });
  const time = { now: new Date('2026-03-01T04:30:00Z') };
  const clock = () => new Date(time.now.getTime());
  const db = createDb({ client: main, authClient: auth, clock, cacheTtlMs: 30000, fastWrites });

  /** Adds a clearly fake user (and optionally a password) directly through the repositories. */
  async function addUser({ username = 'test.user', role = 'OPERATOR', status = 'Active', email = '', password, mustChange = false } = {}) {
    const user = await db.repo('users').insert({ Username: username, Display_Name: `Test ${username}`, Role: role, Status: status, Email: email }, { userId: 'TEST' });
    if (password) {
      await db.repo('credentials').insert({
        User_ID: user.User_ID, Password_Hash: await hashPassword(password, FAST), Password_Updated_At: '',
        Must_Change_Password: mustChange, Failed_Attempts: 0, Locked_Until: '', Last_Login_At: '',
      }, { userId: 'TEST' });
    }
    return user;
  }

  const advance = (ms) => { time.now = new Date(time.now.getTime() + ms); };
  const auditActions = () => main.tabs.get('Audit_Log').slice(1).map((r) => r[3]);

  return { main, auth, db, clock, advance, addUser, auditActions, config: TEST_CONFIG, passwordParams: FAST };
}

module.exports = { createAuthFixture, FAST, TEST_CONFIG };
