'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeSheets } = require('./helpers/fakeSheets');
const { createDb } = require('../src/db');
const { getTab, SYSTEM_COLUMNS } = require('../src/config/sheets.map');
const { createEntryDocsService } = require('../src/modules/entrydocs/entrydocs.service');
const { createBillsService } = require('../src/modules/bills/bills.service');
const { createDocStore } = require('../src/services/docstore.service');
const { memoryStore } = require('../src/modules/storage/backup.service');

// Clearly fake entries. "Now" is after the documents rule started (28 Dec 2026).
const W = (e) => [...getTab(e).columns, ...SYSTEM_COLUMNS];
const NOW = new Date('2026-12-29T05:00:00Z');
const op = { userId: 'USR-OP', role: 'OPERATOR' };
const admin = { userId: 'USR-AD', role: 'ADMIN' };
const PDF = (type) => ({ module: 'food', type, mimeType: 'application/pdf', fileName: `${type}.pdf`, data: Buffer.from('%PDF-1.4 fake test copy').toString('base64') });

function setup() {
  const tabs = { Counters: [getTab('counters').columns], Audit_Log: [getTab('auditLog').columns], Month_Locks: [W('monthLocks')], Monthly_Bills: [W('bills')], Entry_Documents: [W('entryDocs')], App_Settings: [W('settings')], User_Master: [W('users')], Food_Allowance: [W('food')] };
  const db = createDb({ client: createFakeSheets(tabs), clock: () => NOW });
  const files = createDocStore({ store: memoryStore(), clock: () => NOW });
  const docs = createEntryDocsService({ db, files, clock: () => NOW });
  return { db, docs, bills: createBillsService({ db, clock: () => NOW, entryDocs: docs }) };
}

test('entry documents: required types per module, photo or PDF only, linked to the saved entry, admins remove', async () => {
  const { docs } = setup();
  assert.deepEqual(docs.types('overtime').map((t) => [t.label, t.required]), [['Vehicle entry pass', true], ['Gate entry register', true], ['GPS data', false]]);
  assert.deepEqual(docs.types('cleaning').map((t) => t.label), ['Gate entry register', 'Alcohol check report']);
  assert.deepEqual(docs.types('maintenance').map((t) => t.label), ['Maintenance bill copy']);
  assert.throws(() => docs.types('fuel'), /not used for fuel/);
  await assert.rejects(() => docs.upload({ ...PDF('gate-register'), mimeType: 'application/zip' }, op), /photo or PDF/);
  await assert.rejects(() => docs.upload(PDF('alcohol-report'), op), /takes: Gate entry register/);
  await assert.rejects(() => docs.upload(PDF('gate-register'), { userId: 'V', role: 'VIEWER' }), /cannot attach/);
  assert.throws(() => docs.check('food', []), /Attach first: Gate entry register/);
  const token = await docs.upload(PDF('gate-register'), op);
  assert.equal(docs.check('food', [token]).length, 1, 'GPS is optional');
  assert.equal(await docs.link('food', [{ id: 'FD-1', date: '2026-12-29' }, { id: 'FD-2', date: '2026-12-29' }], [token], op), 2, 'one file can serve a daily sheet of entries');
  const mine = await docs.ofEntry('food', 'FD-1');
  assert.equal(mine.length, 1);
  const f = await docs.file(mine[0].id);
  assert.equal(Buffer.from(f.bytes).toString(), '%PDF-1.4 fake test copy');
  await assert.rejects(() => docs.remove(mine[0].id, op), /Only an Admin/);
  await docs.remove(mine[0].id, admin);
  assert.equal((await docs.ofEntry('food', 'FD-1')).length, 0);
});

test('entry documents on the bill: new entries without documents block sending; the bill lists the files', async () => {
  const { db, docs, bills } = setup();
  const a = await db.repo('food').insert({ Allowance_Date: '2026-12-29', Driver_Name: 'TESTDRIVER ONE', Purpose_Of_Work: 'Night duty', Allowance_Amount: 150 }, op);
  const b = await db.repo('food').insert({ Allowance_Date: '2026-12-29', Driver_Name: 'TESTDRIVER TWO', Purpose_Of_Work: 'Night duty', Allowance_Amount: 150 }, op);
  const token = await docs.upload(PDF('gate-register'), op);
  await docs.link('food', [{ id: a.Food_ID, date: a.Allowance_Date }], [token], op);
  const bill = await bills.get('food', '2026-12', op);
  assert.deepEqual(bill.docs.missing.map((e) => e.id), [b.Food_ID]);
  assert.equal(bill.docs.types.find((t) => t.type === 'gate-register').files[0].entries, 1);
  await assert.rejects(() => bills.send({ module: 'food', month: '2026-12' }, op), new RegExp(`1 entry has no documents yet \\(${b.Food_ID}\\)`));
  await docs.link('food', [{ id: b.Food_ID, date: b.Allowance_Date }], [token], op);
  const sent = await bills.send({ module: 'food', month: '2026-12' }, op);
  assert.equal(sent.stage, 'L1');
});

// 30 Dec 2026 (audit priority 2): the content must match the declared type.
test('entry documents: a renamed file is refused', () => {
  const { contentMatches } = require('../src/modules/entrydocs/entrydocs.service');
  const b = (s) => Uint8Array.from(Buffer.from(s, 'binary'));
  assert.equal(contentMatches('application/pdf', b('%PDF-1.7 test')), true);
  assert.equal(contentMatches('application/pdf', b('<html><script>x</script>')), false);
  assert.equal(contentMatches('image/jpeg', Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2])), true);
  assert.equal(contentMatches('image/jpeg', b('<html>')), false);
  assert.equal(contentMatches('image/png', Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])), true);
  assert.equal(contentMatches('image/webp', b('RIFF\x00\x00\x00\x00WEBPVP8 ')), true);
  assert.equal(contentMatches('image/heic', b('\x00\x00\x00\x18ftypheic')), true);
  assert.equal(contentMatches('text/csv', b('date,km\n01-12-2026,100\n')), true);
  assert.equal(contentMatches('text/csv', b('<html><body>')), false);
  assert.equal(contentMatches('text/csv', Uint8Array.from([0x50, 0x4b, 0, 0])), false);
});
