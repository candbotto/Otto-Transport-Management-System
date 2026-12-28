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

function setup({ trips = [], users = [], food = [], now = '2026-12-16T04:35:00Z' } = {}) {
  const sheets = createFakeSheets({
    Counters: [getTab('counters').columns], Audit_Log: [getTab('auditLog').columns], Month_Locks: [W('monthLocks')], Monthly_Bills: [W('bills')],
    App_Settings: [W('settings'), row('settings', { Setting_ID: 'SET-1', Setting_Key: 'approvalLevel1User', Setting_Value: 'USR-L1' }), row('settings', { Setting_ID: 'SET-2', Setting_Key: 'approvalLevel2User', Setting_Value: 'USR-L2' }), row('settings', { Setting_ID: 'SET-3', Setting_Key: 'approvalLevel3User', Setting_Value: 'USR-L3' })],
    User_Master: [W('users'), ...users.map((u) => row('users', u))],
    Trip_Transactions: [W('trips'), ...trips.map((t, i) => row('trips', { Trip_ID: `TRP-${i}`, Total_KM: 10, ...t }))],
    Fuel_Transactions: [W('fuel')], FASTag_Transactions: [W('fastag')], Maintenance_Transactions: [W('maintenance')], Food_Allowance: [W('food'), ...food.map((f, i) => row('food', { Food_ID: `FD-${i}`, Allowance_Amount: 100, ...f }))], Bill_Documents: [W('billDocs')], Cleaning_Transactions: [W('cleaning')], OT_Transactions: [W('overtime')], Duty_Allocations: [W('duties')],
  });
  const clock = () => new Date(now);
  const db = createDb({ client: sheets, clock });
  const drive = { enabled: true, upload: async () => ({ id: 'FILE-1' }), download: async () => ({}) };
  const bills = createBillsService({ db, clock, drive });
  const { memoryStore } = require('../src/modules/storage/backup.service');
  return { db, bills, digest: createDigestService({ db, bills, store: memoryStore(), clock, testTo: 'test@example.com' }) };
}
const USERS = [
  { User_ID: 'USR-OP1', Username: 'op1', Display_Name: 'TEST ENTRY ONE', Role: 'OPERATOR', Status: 'Active', Email: 'entry@example.com' },
  { User_ID: 'USR-OP2', Username: 'op2', Display_Name: 'TEST ENTRY TWO', Role: 'OPERATOR', Status: 'Active', Email: 'Entry@example.com' },
  { User_ID: 'USR-L1', Username: 'l1', Display_Name: 'TEST MANAGER', Role: 'MANAGER', Status: 'Active', Email: 'l1@example.com' },
  { User_ID: 'USR-L2', Username: 'l2', Display_Name: 'TEST SR MANAGER', Role: 'MANAGER', Status: 'Active', Email: 'l2@example.com' },
  { User_ID: 'USR-L3', Username: 'l3', Display_Name: 'TEST HEAD', Role: 'APPROVER', Status: 'Active', Email: 'l3@example.com' },
];

test('pending mail: one mail per address, only for people with pending work, all to the test address in test mode', async () => {
  const { digest, bills } = setup({ users: USERS, trips: [
    { Trip_Date: '2026-12-12', Vehicle_No: 'TN 99 Z 0001' }, { Trip_Date: '2026-12-13', Vehicle_No: 'TN 99 Z 0002' },
    { Trip_Date: '2026-12-15', Vehicle_No: 'TN 99 Z 0002' }, // 0002 entered yesterday, 0001 missing
  ], food: [{ Allowance_Date: '2026-11-10', Driver_Name: 'TESTDRIVER ONE' }] }); // November food has entries but no bill sent
  const p = await digest.preview();
  assert.equal(p.mode, 'test');
  const entry = p.mails.filter((m) => m.role === 'Data entry');
  assert.equal(entry.length, 1, 'two users with the same address get one mail');
  const groups = entry[0].items.map((i) => i.group);
  assert.ok(groups.includes('Trips not entered for 15 Dec 2026'));
  assert.deepEqual(entry[0].items.find((i) => i.group.startsWith('Trips')).lines, [{ item: 'TN 99 Z 0001', detail: 'Ran in the last 7 days – no trip entered' }]);
  assert.deepEqual(entry[0].items.find((i) => i.group.startsWith('Nov')).lines.map((l) => l.item), ['Food allowance – Nov 2026'], 'trips, fuel and FASTag are not bills');
  assert.ok(groups.includes('Nov 2026 bills not sent for approval'));
  assert.ok(groups.includes('Duty plan'));
  assert.deepEqual(p.mails.filter((m) => m.role === 'Approver').map((m) => m.to), [], 'nothing waits for approvers yet');

  const opCtx = { userId: 'USR-OP1', role: 'OPERATOR' };
  await bills.attach('food', '2026-11', { type: 'gate-register', mimeType: 'application/pdf', fileName: 'g.pdf', data: Buffer.from('%PDF fake').toString('base64') }, opCtx);
  await bills.send({ module: 'food', month: '2026-11' }, opCtx);
  const p2 = await digest.preview();
  assert.deepEqual(p2.mails.filter((m) => m.role === 'Approver').map((m) => m.to), ['l1@example.com'], 'only level 1 has work');

  // The Apps Script reads the outbox: in test mode every mail is addressed to the test address.
  const box = await digest.outbox();
  assert.equal(box.mails.length, 2);
  assert.ok(box.mails.every((m) => m.to === 'test@example.com'));
  assert.deepEqual(box.mails.map((m) => m.for).sort(), ['entry@example.com', 'l1@example.com']);
  const sent = box.mails;
  assert.match(sent[0].subject, /\[test: for /);
  assert.match(sent[0].html, /Test mail/);
  assert.match(sent[0].html, /font-family:Cambria/);
  assert.match(sent[0].html, /<th[^>]*>S\.No<\/th>/);
  assert.equal(sent[0].attachment.name, 'OTMS pending work 2026-12-16.xlsx');
  assert.equal(Buffer.from(sent[0].attachment.base64, 'base64').subarray(0, 2).toString(), 'PK', 'a real xlsx (zip) file');
  // The script reports back; a second run the same day sees alreadySent. A test send does not count.
  assert.equal(box.alreadySent, false);
  await digest.reportSent({ test: true, sent: [{ to: 'test@example.com', ok: true }] });
  assert.equal((await digest.outbox()).alreadySent, false);
  await digest.reportSent({ sent: [{ to: 'test@example.com', ok: true }] });
  assert.equal((await digest.outbox()).alreadySent, true);
});

test('pending mail: on Monday, Sunday trips are not asked for', async () => {
  const { digest } = setup({ users: USERS, now: '2026-12-28T04:35:00Z', trips: [{ Trip_Date: '2026-12-26', Vehicle_No: 'TN 99 Z 0001' }] });
  const entry = (await digest.preview()).mails.find((m) => m.role === 'Data entry');
  assert.ok(!entry.items.some((i) => i.group.startsWith('Trips')), 'no missing-trip line for Sunday 27 Dec');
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
