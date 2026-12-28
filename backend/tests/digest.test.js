'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeSheets } = require('./helpers/fakeSheets');
const { createDb } = require('../src/db');
const { getTab, SYSTEM_COLUMNS } = require('../src/config/sheets.map');
const { createBillsService } = require('../src/modules/bills/bills.service');
const { createDigestService } = require('../src/modules/digest/digest.service');

// Clearly fake people and vehicles. "Today" is Wed 16 Dec 2026, 10:05 IST.
const W = (e) => [...getTab(e).columns, ...SYSTEM_COLUMNS];
const row = (entity, vals) => { const h = W(entity); const o = Array(h.length).fill(''); Object.entries(vals).forEach(([k, v]) => { o[h.indexOf(k)] = v; }); o[h.indexOf('Is_Deleted')] = 'FALSE'; o[h.indexOf('Version')] = 1; return o; };

function setup({ trips = [], users = [] } = {}) {
  const sheets = createFakeSheets({
    Counters: [getTab('counters').columns], Audit_Log: [getTab('auditLog').columns], Month_Locks: [W('monthLocks')], Monthly_Bills: [W('bills')],
    App_Settings: [W('settings'), row('settings', { Setting_ID: 'SET-1', Setting_Key: 'approvalLevel1User', Setting_Value: 'USR-L1' }), row('settings', { Setting_ID: 'SET-2', Setting_Key: 'approvalLevel2User', Setting_Value: 'USR-L2' }), row('settings', { Setting_ID: 'SET-3', Setting_Key: 'approvalLevel3User', Setting_Value: 'USR-L3' })],
    User_Master: [W('users'), ...users.map((u) => row('users', u))],
    Trip_Transactions: [W('trips'), ...trips.map((t, i) => row('trips', { Trip_ID: `TRP-${i}`, Total_KM: 10, ...t }))],
    Fuel_Transactions: [W('fuel')], FASTag_Transactions: [W('fastag')], Maintenance_Transactions: [W('maintenance')], Food_Allowance: [W('food')], Cleaning_Transactions: [W('cleaning')], OT_Transactions: [W('overtime')], Duty_Allocations: [W('duties')],
  });
  const clock = () => new Date('2026-12-16T04:35:00Z');
  const db = createDb({ client: sheets, clock });
  const bills = createBillsService({ db, clock });
  const sent = [];
  const mailer = { send: async (m) => { sent.push(m); return { id: 'x' }; } };
  return { db, bills, sent, digest: createDigestService({ db, bills, mailer, clock, testTo: 'test@example.com' }) };
}
const USERS = [
  { User_ID: 'USR-OP1', Username: 'op1', Display_Name: 'TEST ENTRY ONE', Role: 'OPERATOR', Status: 'Active', Email: 'entry@example.com' },
  { User_ID: 'USR-OP2', Username: 'op2', Display_Name: 'TEST ENTRY TWO', Role: 'OPERATOR', Status: 'Active', Email: 'Entry@example.com' },
  { User_ID: 'USR-L1', Username: 'l1', Display_Name: 'TEST MANAGER', Role: 'MANAGER', Status: 'Active', Email: 'l1@example.com' },
  { User_ID: 'USR-L2', Username: 'l2', Display_Name: 'TEST SR MANAGER', Role: 'MANAGER', Status: 'Active', Email: 'l2@example.com' },
  { User_ID: 'USR-L3', Username: 'l3', Display_Name: 'TEST HEAD', Role: 'APPROVER', Status: 'Active', Email: 'l3@example.com' },
];

test('pending mail: one mail per address, only for people with pending work, all to the test address in test mode', async () => {
  const { digest, bills, sent } = setup({ users: USERS, trips: [
    { Trip_Date: '2026-12-12', Vehicle_No: 'TN 99 Z 0001' }, { Trip_Date: '2026-12-13', Vehicle_No: 'TN 99 Z 0002' },
    { Trip_Date: '2026-12-15', Vehicle_No: 'TN 99 Z 0002' }, // 0002 entered yesterday, 0001 missing
    { Trip_Date: '2026-11-10', Vehicle_No: 'TN 99 Z 0001' }, // November has trips but no bill sent
  ] });
  await bills.send({ module: 'fuel', month: '2026-12' }, { userId: 'USR-OP1', role: 'OPERATOR' }).catch(() => null);
  const p = await digest.preview();
  assert.equal(p.mode, 'test');
  const entry = p.mails.filter((m) => m.role === 'Data entry');
  assert.equal(entry.length, 1, 'two users with the same address get one mail');
  const groups = entry[0].items.map((i) => i.group);
  assert.ok(groups.includes('Trips not entered for 15 Dec 2026'));
  assert.deepEqual(entry[0].items.find((i) => i.group.startsWith('Trips')).lines, ['TN 99 Z 0001 – ran in the last 7 days, no trip entered']);
  assert.ok(groups.includes('Nov 2026 bills not sent for approval'));
  assert.ok(groups.includes('Duty plan'));
  assert.deepEqual(p.mails.filter((m) => m.role === 'Approver').map((m) => m.to), [], 'nothing waits for approvers yet');

  await bills.send({ module: 'trips', month: '2026-11' }, { userId: 'USR-OP1', role: 'OPERATOR' });
  const p2 = await digest.preview();
  assert.deepEqual(p2.mails.filter((m) => m.role === 'Approver').map((m) => m.to), ['l1@example.com'], 'only level 1 has work');

  const r = await digest.run();
  assert.ok(r.sent.every((s) => s.ok && s.to === 'test@example.com'));
  assert.equal(sent.length, 2);
  assert.match(sent[0].subject, /\[test: for /);
  assert.match(sent[0].html, /Test mail/);
});

test('pending mail: nobody is mailed when nothing is pending', async () => {
  const { digest } = setup({ users: USERS.filter((u) => u.Role !== 'OPERATOR') });
  assert.deepEqual((await digest.preview()).mails, []);
});

test('mailer: signs as the sender (domain-wide delegation) and sends one Gmail message', async () => {
  const { createMailer } = require('../src/services/mail.service');
  const { generateKeyPairSync } = require('crypto');
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
  const calls = [];
  const realFetch = global.fetch;
  global.fetch = async (url, opt) => { calls.push([url, opt]); return new Response(JSON.stringify({ access_token: 'fake-token', expires_in: 3600 }), { status: 200 }); };
  try {
    const mailer = createMailer({ clientEmail: 'otms@test-project.iam.gserviceaccount.com', privateKey, from: 'sender@example.com',
      fetchImpl: async (url, opt) => { calls.push([url, opt]); return new Response(JSON.stringify({ id: 'MSG1' }), { status: 200 }); } });
    const r = await mailer.send({ to: 'someone@example.com', subject: 'OTMS – 2 pending item(s)', html: '<b>Hi</b>', text: 'Hi' });
    assert.equal(r.id, 'MSG1');
    const assertion = new URLSearchParams(calls[0][1].body).get('assertion');
    const claims = JSON.parse(Buffer.from(assertion.split('.')[1], 'base64url').toString());
    assert.equal(claims.sub, 'sender@example.com');
    assert.equal(claims.scope, 'https://www.googleapis.com/auth/gmail.send');
    const raw = Buffer.from(JSON.parse(calls[1][1].body).raw, 'base64url').toString();
    assert.match(raw, /To: someone@example.com/);
    assert.match(raw, /From: =\?UTF-8\?B\?.*\?= <sender@example.com>/);
  } finally { global.fetch = realFetch; }
});
