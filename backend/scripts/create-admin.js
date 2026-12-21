'use strict';

/**
 * Creates the FIRST Super Admin. Run once, by hand, from a trusted computer:
 *
 *   cd backend && npm run create-admin
 *
 * Asks for username, name, email and password interactively. The password is
 * typed hidden, never passed on the command line or stored anywhere except as
 * a scrypt hash in the auth spreadsheet. Refuses to run if an active Super
 * Admin already exists (add further users from the app's Users screen).
 */
const readline = require('node:readline');
const { loadEnv } = require('../src/config/env');
const { createSheetsClient } = require('../src/db/sheetsClient');
const { createDb } = require('../src/db');
const { hashPassword, checkPasswordPolicy } = require('../src/auth/password');
const { normalizeRole } = require('../src/config/roles');
const { toIstIso } = require('../src/utils/dates');

function ask(question, { hidden = false } = {}) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) {
      rl._writeToOutput = (s) => { if (s.startsWith(question)) rl.output.write(s); }; // eslint-disable-line no-underscore-dangle
    }
    rl.question(question, (answer) => { rl.close(); if (hidden) process.stdout.write('\n'); resolve(answer); });
  });
}

async function main() {
  const config = loadEnv();
  const { spreadsheetId, authSpreadsheetId, clientEmail, privateKey } = config.sheets;
  const db = createDb({
    client: createSheetsClient({ spreadsheetId, clientEmail, privateKey }),
    authClient: createSheetsClient({ spreadsheetId: authSpreadsheetId, clientEmail, privateKey }),
    cacheTtlMs: 0,
  });
  const users = db.repo('users');
  const credentials = db.repo('credentials');

  const existing = (await users.findAll()).filter((u) => String(u.Status).toLowerCase() === 'active' && normalizeRole(u.Role) === 'SUPER_ADMIN');
  if (existing.length) {
    process.stdout.write('An active Super Admin already exists. Add more users from the OTMS Users screen.\n');
    return;
  }

  const username = (await ask('Username: ')).trim();
  if (!/^[A-Za-z0-9._-]{3,50}$/.test(username)) throw new Error('Username: 3–50 letters, numbers, dot, dash or underscore');
  const displayName = (await ask('Full name: ')).trim();
  if (!displayName) throw new Error('Full name is required');
  const email = (await ask('Email (for Google sign-in, optional): ')).trim();
  const lower = (v) => String(v || '').toLowerCase();
  if ((await users.findAll({ includeDeleted: true })).some((u) => lower(u.Username) === lower(username) || (email && lower(u.Email) === lower(email)))) {
    throw new Error('That username or email already exists in User_Master');
  }

  const password = await ask('Password: ', { hidden: true });
  const problems = checkPasswordPolicy(password, { username });
  if (problems.length) throw new Error(`Password needs: ${problems.join('; ')}`);
  if ((await ask('Repeat password: ', { hidden: true })) !== password) throw new Error('Passwords do not match');

  const ctx = { userId: 'SETUP', requestId: 'create-admin' };
  const user = await users.insert({ Username: username, Display_Name: displayName, Role: 'SUPER_ADMIN', Status: 'Active', Email: email }, ctx);
  await credentials.insert({
    User_ID: user.User_ID, Password_Hash: await hashPassword(password), Password_Updated_At: toIstIso(),
    Must_Change_Password: false, Failed_Attempts: 0, Locked_Until: '', Last_Login_At: '',
  }, ctx);
  process.stdout.write(`Created Super Admin ${user.User_ID} (${username}).\n`);
}

main().catch((err) => {
  process.stderr.write(`create-admin failed: ${err.message}\n`);
  process.exitCode = 1;
});
