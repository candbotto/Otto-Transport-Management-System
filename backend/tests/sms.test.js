'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createDb } = require('../src/db');
const { createFakeSheets } = require('./helpers/fakeSheets');
const { TABS, SYSTEM_COLUMNS } = require('../src/config/sheets.map');
const { createOpenSmsClient, OpenSmsError } = require('../src/services/opensms.client');
const { createSmsService } = require('../src/modules/sms/sms.service');
const { normalizePhone, smsParts, renderTemplate, BUILT_IN } = require('../src/modules/sms/sms.text');

let NOW = new Date('2026-12-29T03:00:00Z'); // 08:30 IST
const clock = () => NOW;

function sheets({ settings = {} } = {}) {
  const tabs = {};
  for (const def of Object.values(TABS)) {
    if (!def.tab || tabs[def.tab]) continue;
    tabs[def.tab] = [[...def.columns, ...((def.kind === 'master' || def.kind === 'transaction') ? SYSTEM_COLUMNS.filter((c) => !def.columns.includes(c)) : [])]];
  }
  const add = (entity, rec) => { const head = tabs[TABS[entity].tab][0]; tabs[TABS[entity].tab].push(head.map((c) => (c === 'Is_Deleted' ? 'FALSE' : c === 'Version' ? 1 : rec[c] ?? ''))); };
  add('vehicles', { Vehicle_ID: 'VEH-0001', Vehicle_No: 'TN 21 BZ 7081', Vehicle_Type: 'Bus', Status: 'Active' });
  add('vehicles', { Vehicle_ID: 'VEH-0002', Vehicle_No: 'TN 87 H 6154', Vehicle_Type: 'Bus', Status: 'Active' });
  add('routes', { Route_ID: 'RTE-0001', Route_Name: 'ANAGAPUTHUR TO OTTO FACTORY', From_Location: 'Anagaputhur', To_Location: 'OTTO FACTORY', Status: 'Active' });
  add('routes', { Route_ID: 'RTE-0002', Route_Name: 'OTTO PARKING TO ANAKAPUTHUR TO OTTO', From_Location: 'ANAGAPUTHUR', To_Location: 'OTTO', Status: 'Active' });
  add('routes', { Route_ID: 'RTE-0003', Route_Name: 'AVADI TO OTTO FACTORY', From_Location: 'AVADI', To_Location: 'OTTO FACTORY', Status: 'Active' });
  add('trips', { Trip_ID: 'TRP-000001', Trip_Date: '2026-12-29', Vehicle_ID: 'VEH-0001', Route_Name: 'OTTO PARKING TO ANAKAPUTHUR TO OTTO', Start_KM: 1, Closing_KM: 20 }); // spelt with K
  let n = 0;
  for (const [k, v] of Object.entries(settings)) { n += 1; add('settings', { Setting_ID: `SET-${900 + n}`, Setting_Key: k, Setting_Value: v }); }
  return { tabs, add };
}

/** Fake OpenSMS over fetch: records every call and answers like the documentation. */
function fakeOpenSms() {
  const calls = []; let next = 0; const jobs = new Map();
  const behaviour = { send: null, get: null };
  const fetchImpl = async (url, opts) => {
    calls.push({ url, method: opts.method, headers: opts.headers, body: opts.body ? JSON.parse(opts.body) : null });
    const reply = (status, data, headers = {}) => ({ ok: status < 300, status, headers: { get: (k) => headers[k.toLowerCase()] ?? null }, text: async () => JSON.stringify(data) });
    if (opts.method === 'POST' && url === 'https://opensms.dev/api/v1/messages') {
      if (behaviour.send) { const r = behaviour.send(calls[calls.length - 1]); if (r) return reply(r.status, r.data, r.headers); }
      next += 1; const id = `job-${next}`; jobs.set(id, { status: 'pending' });
      return reply(202, { id, status: 'pending' });
    }
    const m = /^https:\/\/opensms\.dev\/api\/v1\/messages\/(.+)$/.exec(url);
    if (m && opts.method === 'GET') {
      if (behaviour.get) { const r = behaviour.get(m[1]); if (r) return reply(r.status, r.data); }
      return reply(200, { id: m[1], ...(jobs.get(m[1]) || { status: 'pending' }) });
    }
    if (m && opts.method === 'DELETE') return reply(200, { id: m[1], status: 'cancelled' });
    return reply(404, { error: { code: 'not_found', message: 'no' } });
  };
  return { calls, jobs, behaviour, fetchImpl };
}

function setup(opts = {}) {
  const { tabs, add } = sheets(opts);
  const db = createDb({ client: createFakeSheets(tabs), clock });
  const fake = fakeOpenSms();
  const client = createOpenSmsClient({ apiKey: opts.noKey ? null : 'opensms_test_key_123', fetchImpl: fake.fetchImpl });
  const service = createSmsService({ db, client, clock, sleepFn: async () => {} });
  return { db, fake, service, add };
}
const log = async (db) => (await db.repo('smsLog').findAll()).sort((a, b) => a.SMS_ID.localeCompare(b.SMS_ID));

test('sms text: Indian numbers, Tamil parts, templates', () => {
  assert.equal(normalizePhone('98765 43210'), '+919876543210');
  assert.equal(normalizePhone('09876543210'), '+919876543210');
  assert.equal(normalizePhone('919876543210'), '+919876543210');
  assert.equal(normalizePhone('+91 98765-43210'), '+919876543210');
  assert.equal(normalizePhone('12345'), null);
  assert.equal(normalizePhone('5876543210'), null); // Indian mobiles start 6–9
  assert.deepEqual(smsParts('Hello'), { chars: 5, unicode: false, parts: 1, perPart: 160 });
  const ta = 'பேருந்து'.repeat(8); // 64 units
  assert.equal(smsParts(ta).unicode, true);
  assert.equal(smsParts(ta).parts, 1);
  assert.equal(smsParts(`${ta}1234567`).parts, 2); // 71 units → 2 parts of 67
  assert.equal(renderTemplate('Bus {bus} at {time} {x}', { bus: 'TN21', time: '7:45' }), 'Bus TN21 at 7:45 {x}');
  for (const t of BUILT_IN.filter((x) => x.Template_ID.endsWith('-TA'))) {
    const filled = renderTemplate(t.Body, { bus: 'TN21BZ7081', altbus: 'TN87H6154', place: 'ANAGAPUTHUR', time: '7:45' });
    assert.equal(smsParts(filled).parts, 1, `${t.Template_ID} must fit one SMS: ${filled.length}`);
  }
});

test('opensms client: documented request and error shapes; the key stays in the header', async () => {
  const fake = fakeOpenSms();
  const c = createOpenSmsClient({ apiKey: 'opensms_abc', fetchImpl: fake.fetchImpl });
  const r = await c.send({ to: '+919876543210', message: 'வணக்கம்', idempotencyKey: 'SMS-000001' });
  assert.deepEqual(r, { id: 'job-1', status: 'pending' });
  const call = fake.calls[0];
  assert.equal(call.url, 'https://opensms.dev/api/v1/messages');
  assert.equal(call.method, 'POST');
  assert.equal(call.headers.Authorization, 'Bearer opensms_abc');
  assert.equal(call.headers['Idempotency-Key'], 'SMS-000001');
  assert.deepEqual(call.body, { to: '+919876543210', message: 'வணக்கம்' });
  await c.get('job-1');
  assert.equal(fake.calls[1].url, 'https://opensms.dev/api/v1/messages/job-1');
  fake.behaviour.send = () => ({ status: 429, data: { error: { code: 'rate_limited', message: 'Slow down' } }, headers: { 'retry-after': '7' } });
  await assert.rejects(() => c.send({ to: '+919876543210', message: 'x' }), (e) => e instanceof OpenSmsError && e.code === 'rate_limited' && e.retryAfter === 7);
  await assert.rejects(() => createOpenSmsClient({ apiKey: null }).send({ to: '+91', message: 'x' }), /OPENSMS_API_KEY is not set/);
});

test('sms: test mode sends only 3 of a batch to the test number; duplicates are not sent', async () => {
  const { db, fake, service } = setup({ settings: { smsTestTo: '9000000001' } });
  const items = ['9876500001', '9876500002', '9876500003', '9876500004', '9876500005'].map((p, i) => ({ name: `E${i}`, phone: p, message: `Hello ${i}` }));
  const r = await service.enqueue(items, { kind: 'Breakdown' }, { userId: 'USR-1' });
  assert.deepEqual([r.queued, r.testSkipped, r.duplicates], [3, 2, 0]);
  await service.pump();
  const rows = await log(db);
  assert.deepEqual(rows.map((x) => x.Status), ['pending', 'pending', 'pending', 'test-skipped', 'test-skipped']);
  assert.ok(fake.calls.filter((c) => c.method === 'POST').every((c) => c.body.to === '+919000000001'), 'test mode: only the test number');
  assert.equal(rows[0].Recipient_No, '+919876500001'); // the real person is still recorded
  assert.equal(rows[0].Job_ID, 'job-1');
  assert.deepEqual(fake.calls.filter((c) => c.method === 'POST').map((c) => c.headers['Idempotency-Key']), rows.slice(0, 3).map((x) => x.SMS_ID));
  // Same text to the same person within 30 minutes → duplicate, nothing new to the phone.
  const again = await service.enqueue([items[0]], { kind: 'Breakdown' }, { userId: 'USR-1' });
  assert.equal(again.duplicates, 1);
  assert.equal(again.queued, 0);
});

test('sms: status is read back until final; a retryable failure is tried once more; invalid number fails', async () => {
  const { db, fake, service } = setup({ settings: { smsMode: 'live' } });
  await service.enqueue([{ name: 'A', phone: '9876500001', message: 'One' }, { name: 'B', phone: '9876500002', message: 'Two' }], { kind: 'Alternate bus' }, {});
  await service.pump();
  fake.jobs.set('job-1', { status: 'sent', deliveryStatus: 'delivered', parts: 1 });
  fake.jobs.set('job-2', { status: 'failed', failureCode: 'SEND_LIMIT_EXCEEDED', errorLabel: 'Carrier limit', retryable: true });
  NOW = new Date(NOW.getTime() + 61000);
  await service.pump();
  let rows = await log(db);
  assert.equal(rows[0].Status, 'sent');
  assert.equal(rows[0].Delivery_Status, 'delivered');
  assert.equal(rows[1].Status, 'queued'); // retried automatically
  assert.match(rows[1].Error_Label, /Retrying/);
  await service.pump();
  rows = await log(db);
  assert.equal(rows[1].Status, 'pending');
  assert.equal(rows[1].Attempts, 2);
  const keys = fake.calls.filter((c) => c.method === 'POST').map((c) => c.headers['Idempotency-Key']);
  assert.equal(keys[2], `${rows[1].SMS_ID}-a2`); // a new key for the second attempt
  // A number the gateway refuses → failed, not retried.
  fake.behaviour.send = () => ({ status: 422, data: { error: { code: 'invalid_phone_number', message: 'Bad number' } } });
  await service.enqueue([{ name: 'C', phone: '9876500003', message: 'Three' }], { kind: 'Manual' }, {});
  await service.pump();
  rows = await log(db);
  assert.equal(rows[2].Status, 'failed');
  assert.equal(rows[2].Error_Code, 'invalid_phone_number');
  NOW = new Date('2026-12-29T03:00:00Z');
});

test('sms: phone offline keeps messages queued and pauses; old queue expires; daily limit holds', async () => {
  const { db, fake, service } = setup({ settings: { smsMode: 'live', smsDailyLimit: '1' } });
  fake.behaviour.send = () => ({ status: 409, data: { error: { code: 'no_active_gateway', message: 'No phone online' } } });
  await service.enqueue([{ name: 'A', phone: '9876500001', message: 'One' }, { name: 'B', phone: '9876500002', message: 'Two' }], { kind: 'Breakdown' }, {});
  await service.pump();
  let rows = await log(db);
  assert.deepEqual(rows.map((x) => x.Status), ['queued', 'queued']);
  assert.equal(rows[0].Error_Code, 'no_active_gateway');
  const st = await service.status();
  assert.match(st.paused.why, /offline/);
  assert.equal(st.lastError.code, 'no_active_gateway');
  assert.equal(service.busy(), true);
  // Four hours later nothing went out → expired.
  NOW = new Date(NOW.getTime() + 4 * 3600000 + 60000);
  await service.pump();
  rows = await log(db);
  assert.deepEqual(rows.map((x) => x.Status), ['expired', 'expired']);
  NOW = new Date('2026-12-29T03:00:00Z');
});

test('sms: daily SIM limit – the second message waits', async () => {
  const { db, service } = setup({ settings: { smsMode: 'live', smsDailyLimit: '1' } });
  await service.enqueue([{ name: 'A', phone: '9876500001', message: 'One' }, { name: 'B', phone: '9876500002', message: 'Two' }], { kind: 'Breakdown' }, {});
  await service.pump();
  const rows = await log(db);
  assert.deepEqual(rows.map((x) => x.Status), ['pending', 'queued']);
  assert.match((await service.status()).paused.why, /Daily SIM limit of 1/);
});

test('sms: only the Super Admin can go live; test mode needs a test number; retry and cancel', async () => {
  const { db, service } = setup();
  await assert.rejects(() => service.enqueue([{ name: 'A', phone: '9876500001', message: 'x' }], {}, {}), /no test number/);
  await assert.rejects(() => service.saveSettings({ mode: 'live' }, { id: 'USR-2', role: 'ADMIN' }), /Only the Super Admin/);
  const st = await service.saveSettings({ mode: 'live', testTo: '9000000001', dailyLimit: 150, executives: 'Pechimuthu:6385577683' }, { id: 'USR-1', role: 'SUPER_ADMIN' });
  assert.equal(st.mode, 'live');
  assert.equal(st.testTo, '90000 00001');
  assert.deepEqual(st.executives, [{ name: 'Pechimuthu', phone: '63855 77683' }]);
  const q = await service.enqueue([{ name: 'A', phone: '9876500001', message: 'x' }], {}, {});
  assert.equal((await service.cancel(q.ids[0], {})).cancelled, true);
  const r = await service.retry(q.ids[0], {});
  assert.equal(r.queued, 1);
  const rows = await log(db);
  assert.equal(rows[1].Retry_Of, q.ids[0]);
  // Admin test SMS goes to the number typed, whatever the mode.
  const t = await service.test({ to: '9123456780' }, {});
  assert.equal(t.queued, 1);
  assert.equal((await log(db))[2].Sent_To, '+919123456780');
});

test('sms: employees import, breakdown places from the trips, preview and send', async () => {
  const { db, service } = setup({ settings: { smsTestTo: '9000000001', smsExecutives: 'Surya:9597014779' } });
  const file = [
    { 'Employee ID': '501', 'Employee name': 'Anitha', 'Mobile number (10 digits)': '9876511111', Route: 'Anagaputhur', 'Phone call needed': 'No' },
    { 'Employee ID': '502', 'Employee name': 'Babu', 'Mobile number (10 digits)': '9876522222', Route: 'ANAGAPUTHUR', 'Phone call needed': 'Yes' },
    { 'Employee ID': '503', 'Employee name': 'Chitra', 'Mobile number (10 digits)': '12345', Route: 'AVADI' },
    { 'Employee ID': '504', 'Employee name': 'Devi', 'Mobile number (10 digits)': '9876544444', Route: 'AVADI' },
  ];
  const dry = await service.importEmployees({ rows: file, dryRun: true }, {});
  assert.deepEqual([dry.added, dry.problems.length], [3, 1]);
  assert.equal((await db.repo('transportEmployees').findAll()).length, 0);
  const imp = await service.importEmployees({ rows: file }, { userId: 'USR-1' });
  assert.equal(imp.added, 3);
  const again = await service.importEmployees({ rows: [{ ...file[0], 'Mobile number (10 digits)': '9876511112' }] }, {});
  assert.deepEqual([again.added, again.updated], [0, 1]);

  const sug = await service.suggest({ vehicle: 'VEH-0001', date: '2026-12-29' });
  // 30 Dec 2026 (21:20): places = Route Master From_Location; the bus's route that day pre-picks its From_Location;
  // employees are picked by Transport Employees Route_Place (same place name).
  assert.deepEqual(sug.suggested, ['ANAGAPUTHUR']);
  assert.deepEqual(sug.places, [{ place: 'ANAGAPUTHUR', count: 2 }, { place: 'AVADI', count: 1 }]);
  assert.deepEqual(sug.employeePlaces.map((x) => x.place), ['ANAGAPUTHUR', 'AVADI']);
  const byFrom = await service.preview({ vehicleId: 'VEH-0001', places: sug.suggested, templateIds: ['BUILTIN-BRK-TA'] });
  assert.equal(byFrom.totals.people, 2);
  const typed = await service.preview({ vehicleId: 'VEH-0001', places: ['  avadi '], templateIds: ['BUILTIN-BRK-TA'] }); // typed by hand
  assert.deepEqual(typed.people.map((x) => x.name), ['DEVI']);
  const body = { vehicleId: 'VEH-0001', altVehicleId: 'VEH-0002', places: ['ANAGAPUTHUR'], templateIds: ['BUILTIN-BRK-TA', 'BUILTIN-ALT-TA'], expected: '7:45', includeExecutives: true, shift: 'Morning' };
  const pv = await service.preview(body);
  assert.equal(pv.totals.people, 3); // 2 employees + 1 executive
  assert.equal(pv.totals.sms, 6);
  assert.equal(pv.callList.length, 1);
  assert.equal(pv.samples[0].text, 'OTTO: TN21BZ7081 பேருந்து பழுது. மாற்று பேருந்து விரைவில் வரும்.');
  assert.equal(pv.samples[1].parts, 1);
  await assert.rejects(() => service.sendBreakdown({ ...body, expected: '' }), /not filled/);
  const sent = await service.sendBreakdown(body, { userId: 'USR-1' });
  assert.match(sent.event, /^BRK-/);
  assert.equal(sent.queued + sent.testSkipped, 6);
  assert.equal(sent.queued, 3); // test mode: at most 3 for the whole send (breakdown + alternate together)
  assert.deepEqual([...new Set((await db.repo('smsLog').findAll()).map((x) => x.Kind))].sort(), ['Alternate bus', 'Breakdown']);
  const ev = (await db.repo('breakdowns').findAll())[0];
  assert.equal(ev.Vehicle_No, 'TN 21 BZ 7081');
  assert.equal(ev.Alt_Vehicle_No, 'TN 87 H 6154');
  assert.equal(ev.Status, 'Alternate bus sent');
  const hist = await service.history({ event: sent.event });
  assert.equal(hist.total, 6);
});

test('sms key: paste mistakes are cleaned; only the shape is shown', () => {
  const { smsKey } = require('../src/config/env');
  assert.equal(smsKey(' "Bearer opensms_abc 123"\n').apiKey, 'opensms_abc123');
  assert.deepEqual(smsKey('opensms_abc123').keyShape, { startsWithOpensms: true, length: 14, cleaned: false });
  assert.equal(smsKey('xyz').keyShape.startsWithOpensms, false);
  assert.equal(smsKey('').apiKey, null);
});

test('traccar gateway: documented cloud request; handed over = sent, no polling; refused token pauses', async () => {
  const { createTraccarSmsClient } = require('../src/services/traccar-sms.client');
  const { smsConfig } = require('../src/config/env');
  assert.equal(smsConfig({ TRACCAR_SMS_TOKEN: ' tok123 ', OPENSMS_API_KEY: 'opensms_x' }).provider, 'traccar');
  assert.equal(smsConfig({ OPENSMS_API_KEY: 'opensms_x' }).provider, 'opensms');
  const calls = []; let answer = 200;
  const fetchImpl = async (url, opts) => { calls.push({ url, ...opts, body: JSON.parse(opts.body) }); return { ok: answer < 300, status: answer, text: async () => '' }; };
  const client = createTraccarSmsClient({ token: 'tok123', fetchImpl });
  const { tabs } = sheets({ settings: { smsMode: 'live' } });
  const db = createDb({ client: createFakeSheets(tabs), clock });
  const service = createSmsService({ db, client, clock, sleepFn: async () => {} });
  await service.enqueue([{ name: 'A', phone: '9876500001', message: 'பேருந்து பழுது' }], { kind: 'Breakdown' }, {});
  await service.pump();
  assert.equal(calls[0].url, 'https://www.traccar.org/sms/');
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].headers.Authorization, 'tok123'); // the token itself, no "Bearer"
  assert.deepEqual(calls[0].body, { to: '+919876500001', message: 'பேருந்து பழுது' });
  const row = (await db.repo('smsLog').findAll())[0];
  assert.equal(row.Status, 'sent');
  assert.match(row.Error_Label, /Handed to the phone by Traccar/);
  assert.equal(service.busy(), false); // nothing to poll
  const st = await service.status();
  assert.deepEqual([st.provider, st.secretName, st.statusTracking], ['Traccar SMS Gateway', 'TRACCAR_SMS_TOKEN', false]);
  answer = 401;
  await service.enqueue([{ name: 'B', phone: '9876500002', message: 'x' }], { kind: 'Breakdown' }, {});
  await service.pump();
  assert.match((await service.status()).paused.why, /Traccar SMS Gateway key was refused/);
});

test('breakdown split: keypad users get SMS, Android users get the WhatsApp channel post (29 Dec 2026)', async () => {
  const { db, service } = setup({ settings: { smsTestTo: '9000000001', smsChannelLink: 'https://whatsapp.com/channel/0029VaTest' } });
  await service.importEmployees({ rows: [
    { 'Employee ID': '601', 'Employee name': 'Keypad One', 'Mobile number (10 digits)': '9876561111', Route: 'ANAGAPUTHUR', 'User type': 'Keypad' },
    { 'Employee ID': '602', 'Employee name': 'Android One', 'Mobile number (10 digits)': '9876562222', Route: 'ANAGAPUTHUR', 'User type': 'Android' },
    { 'Employee ID': '603', 'Employee name': 'Android Two', 'Mobile number (10 digits)': '9876563333', Route: 'ANAGAPUTHUR', 'User type': 'Android' },
  ] }, {});
  const body = { vehicleId: 'VEH-0001', places: ['ANAGAPUTHUR'], templateIds: ['BUILTIN-BRK-TA'] };
  const pv = await service.preview(body);
  assert.deepEqual([pv.totals.smsPeople, pv.totals.channelPeople, pv.totals.sms], [1, 2, 1]);
  assert.equal(pv.channel.link, 'https://whatsapp.com/channel/0029VaTest');
  assert.equal(pv.channel.text, 'OTTO: TN21BZ7081 பேருந்து பழுது. மாற்று பேருந்து விரைவில் வரும்.');
  const all = await service.preview({ ...body, androidBySms: true });
  assert.equal(all.totals.sms, 3); // ticked: Android users get an SMS too
  const sent = await service.sendBreakdown(body, { userId: 'USR-1' });
  assert.equal(sent.queued, 1);
  assert.equal(sent.channel.people, 2);
  let ev = (await db.repo('breakdowns').findAll())[0];
  assert.match(ev.Notes, /WhatsApp channel: 2 Android user\(s\) – to post/);
  await service.channelPosted(sent.event, { userId: 'USR-1' });
  ev = (await db.repo('breakdowns').findAll())[0];
  assert.match(ev.Notes, /WhatsApp channel: 2 Android user\(s\) – posted \d\d:\d\d/);
  // Only Android users on a place: no SMS at all, still saved for the channel post.
  const onlyAndroid = await service.sendBreakdown({ ...body, templateIds: ['BUILTIN-BRK-EN'] }, {});
  assert.deepEqual([onlyAndroid.queued, onlyAndroid.channel.people], [1, 2]);
  await assert.rejects(() => service.saveSettings({ channelLink: 'https://evil.example.com/x' }, { role: 'ADMIN' }), /WhatsApp channel link/);
});

test('keypad users from my phone: no gateway SMS, Messages link numbers (test mode: only the test number)', async () => {
  const { db, service } = setup({ settings: { smsTestTo: '9000000001' } });
  await service.importEmployees({ rows: [
    { 'Employee ID': '701', 'Employee name': 'K1', 'Mobile number (10 digits)': '9876571111', Route: 'ANAGAPUTHUR', 'User type': 'Keypad' },
    { 'Employee ID': '702', 'Employee name': 'K2', 'Mobile number (10 digits)': '9876572222', Route: 'ANAGAPUTHUR', 'User type': 'Keypad' },
    { 'Employee ID': '703', 'Employee name': 'A1', 'Mobile number (10 digits)': '9876573333', Route: 'ANAGAPUTHUR', 'User type': 'Android' },
  ] }, {});
  const body = { vehicleId: 'VEH-0001', places: ['ANAGAPUTHUR'], templateIds: ['BUILTIN-BRK-TA'], keypadBy: 'phone' };
  const pv = await service.preview(body);
  assert.deepEqual([pv.totals.sms, pv.keypad.people, pv.channel.people], [0, 2, 1]);
  assert.deepEqual(pv.keypad.numbers, ['+919000000001']); // test mode
  const sent = await service.sendBreakdown(body, {});
  assert.equal(sent.queued, 0);
  assert.equal((await db.repo('smsLog').findAll()).length, 0);
  await service.saveSettings({ mode: 'live' }, { role: 'SUPER_ADMIN' });
  const live = await service.preview(body);
  assert.deepEqual(live.keypad.numbers, ['+919876571111', '+919876572222']);
  await service.markDone(sent.event, 'keypad', {});
  const ev = (await db.repo('breakdowns').findAll())[0];
  assert.match(ev.Notes, /Keypad SMS from phone: 2 user\(s\) – sent \d\d:\d\d/);
  assert.match(ev.Notes, /WhatsApp channel: 1 Android user\(s\) – to post/);
});

test('sms: live mode can be switched on without a gateway key (Google Messages from the phone)', async () => {
  const { service } = setup({ noKey: true, settings: { smsTestTo: '9000000001' } });
  const st = await service.saveSettings({ mode: 'live' }, { id: 'USR-1', role: 'SUPER_ADMIN' });
  assert.equal(st.mode, 'live');
  assert.equal(st.configured, false);
});
