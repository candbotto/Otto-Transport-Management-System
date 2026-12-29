'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeSheets } = require('./helpers/fakeSheets');
const { createDb } = require('../src/db');
const { getTab, SYSTEM_COLUMNS } = require('../src/config/sheets.map');
const { createTripsService } = require('../src/modules/trips/trips.service');
const { createFuelService } = require('../src/modules/fuel/fuel.service');
const { createMaintenanceService } = require('../src/modules/maintenance/maintenance.service');
const { createFastagService } = require('../src/modules/fastag/fastag.service');
const { createFoodService } = require('../src/modules/food/food.service');
const { createReportsService } = require('../src/modules/reports/reports.service');
const { createDashboardService } = require('../src/modules/reports/dashboard.service');
const { createAssistantService } = require('../src/modules/assistant/assistant.service');

// Clearly fake test data only.
const NOW = new Date('2026-12-22T05:00:00Z');
const W = (e) => [...getTab(e).columns, ...SYSTEM_COLUMNS];
const row = (entity, vals) => { const h = W(entity); const o = Array(h.length).fill(''); Object.entries(vals).forEach(([k, v]) => { o[h.indexOf(k)] = v; }); o[h.indexOf('Is_Deleted')] = 'FALSE'; o[h.indexOf('Version')] = 1; return o; };

function setup() {
  const v = (id, no, type, extra = {}) => row('vehicles', { Vehicle_ID: id, Vehicle_No: no, Vehicle_Type: type, Status: 'Active', ...extra });
  const sheets = createFakeSheets({
    Counters: [getTab('counters').columns], Audit_Log: [getTab('auditLog').columns],
    Vehicle_Master: [W('vehicles'), v('VEH-9001', 'TEST 0001', 'Bus', { Tank_Capacity: 100, FC_Expiry: '2026-12-30' }), v('VEH-9002', 'TEST 0002', 'Bus', { Insurance_Expiry: '2026-12-01' })],
    Driver_Master: [W('drivers'), row('drivers', { Driver_ID: 'DRV-9001', Driver_Name: 'TESTDRIVER ONE', License_Expiry: '2027-06-01', Status: 'Active' })],
    Route_Master: [W('routes')],
    Trip_Transactions: [W('trips'),
      row('trips', { Trip_ID: 'TRP-1', Trip_Date: '2026-12-10', Vehicle_ID: 'VEH-9001', Vehicle_No: 'TEST 0001', Start_KM: 1000, Closing_KM: 1500, Total_KM: 500, Employees_Travelled: 40, Shift: 'Morning', Factory_Reach_Time: '09:00' }),
      row('trips', { Trip_ID: 'TRP-2', Trip_Date: '2026-12-10', Vehicle_ID: 'VEH-9002', Vehicle_No: 'TEST 0002', Start_KM: 1000, Closing_KM: 1500, Total_KM: 500, Employees_Travelled: 10, Shift: 'Evening', Factory_Reach_Time: '18:00' }),
      row('trips', { Trip_ID: 'TRP-3', Trip_Date: '2026-12-22', Vehicle_ID: 'VEH-9001', Vehicle_No: 'TEST 0001', Start_KM: 1500, Closing_KM: 1550, Total_KM: 50, Shift: 'Morning' })],
    Fuel_Transactions: [W('fuel'),
      row('fuel', { Fuel_ID: 'FUL-1', Transaction_Date: '2026-12-11', Vehicle_ID: 'VEH-9001', Product_Type: 'DIESEL', Quantity: 110, Total_Amount: 10000 }),
      row('fuel', { Fuel_ID: 'FUL-2', Transaction_Date: '2026-12-11', Vehicle_ID: 'VEH-9002', Product_Type: 'DIESEL', Quantity: 250, Total_Amount: 22000 })],
    Maintenance_Transactions: [W('maintenance'), row('maintenance', { Maintenance_ID: 'MNT-1', Maintenance_Date: '2026-12-12', Vehicle_ID: 'VEH-9001', Total_Amount: 2000 })],
    FASTag_Transactions: [W('fastag'),
      row('fastag', { FASTag_Transaction_ID: 'FTG-1', Transaction_Date: '2026-12-10T08:00:00', Vehicle_ID: 'VEH-9001', Toll_Amount: 100, Transaction_Status: 'Toll' }),
      row('fastag', { FASTag_Transaction_ID: 'FTG-2', Transaction_Date: '2026-12-15T08:00:00', Vehicle_ID: 'VEH-9001', Toll_Amount: 100, Transaction_Status: 'Toll' }),
      row('fastag', { FASTag_Transaction_ID: 'FTG-3', Transaction_Date: '2026-12-15T09:00:00', Vehicle_ID: 'VEH-9001', Toll_Amount: -500, Transaction_Status: 'Recharge' })],
    Food_Allowance: [W('food'), row('food', { Food_ID: 'FOD-1', Allowance_Date: '2026-12-10', Vehicle_ID: 'VEH-9001', Allowance_Amount: 300 })],
    Cleaning_Transactions: [W('cleaning'), row('cleaning', { Cleaning_ID: 'CLN-1', Cleaning_Date: '2026-12-21', Driver_ID: 'DRV-9001', Driver_Name: 'TESTDRIVER ONE', Vehicle_No: 'TEST 0001', Cleaning_Status: 'OK', Alcohol_Check: 'Not OK', Uniform_Check: 'OK' })],
  });
  const db = createDb({ client: sheets, clock: () => NOW });
  const clock = () => NOW;
  const services = { trips: createTripsService({ db, clock }), fuel: createFuelService({ db, clock }), maintenance: createMaintenanceService({ db, clock }), fastag: createFastagService({ db, clock }), food: createFoodService({ db, clock }) };
  const rep = createReportsService({ db, services, clock });
  const dash = createDashboardService({ db, services, clock });
  return (ai) => createAssistantService({ db, services, reports: rep, dashboard: dash, clock, ai });
}


const ADMIN = { id: 'USR-T1', role: 'ADMIN' };
const ENTRY = { id: 'USR-T2', role: 'DATA_ENTRY' };
const fakeAi = (json) => ({ calls: 0, async run() { this.calls += 1; return { response: typeof json === 'string' ? json : JSON.stringify(json) }; } });

test('assistant: without AI the word match answers trips for one vehicle from the trips service', async () => {
  const bot = setup()(null);
  const a = await bot.ask({ question: 'How many trips did TEST 0001 run this month?', user: ENTRY });
  assert.equal(a.topic, 'trips'); assert.equal(a.via, 'words');
  assert.match(a.lines[0], /TEST 0001 .*2 trips, 550 KM, 40 passengers/);
  assert.equal(a.links[0].route, '#/daily/trips?vehicle=VEH-9001&from=2026-12-01&to=2026-12-22'); // opens the same vehicle and dates
});

test('assistant: AI only sorts the question – figures still come from OTMS; last 4 digits find the vehicle', async () => {
  const ai = fakeAi({ topic: 'fuel', vehicle: '0002', period: 'this month' });
  const a = await setup()(ai).ask({ question: 'mileage of 0002?', user: ADMIN });
  assert.equal(ai.calls, 1); assert.equal(a.via, 'ai'); assert.equal(a.topic, 'fuel');
  assert.match(a.lines[0], /TEST 0002 .*250 litres diesel, 500 KM, KM per litre 2/);
  assert.ok(a.lines.some((l) => /Fuel cost: ₹22,000/.test(l))); // admin sees the cost
});

test('assistant: costs only for Super Admin and Admin – others see no cost figure, link, example or mention', async () => {
  const bot = setup()(null);
  for (const role of ['DATA_ENTRY', 'CB_ADMIN', 'MANAGER', 'APPROVER', 'VIEWER']) {
    const who = { id: `USR-${role}`, role };
    const no = await bot.ask({ question: 'total cost this month', user: who });
    assert.match(no.lines[0], /only answer questions about OTMS data/, role);
    assert.equal(/₹|cost|Admin/i.test(JSON.stringify(no.lines)), false, role);
    const fuelOnly = await bot.ask({ question: 'diesel of TEST 0002 this month', user: who });
    assert.equal(JSON.stringify(fuelOnly).includes('₹'), false, role);
    assert.equal(fuelOnly.links.some((l) => l.route.startsWith('#/reports')), false, role);
    assert.equal(bot.samples(who).some((x) => /cost/i.test(x)), false, role);
    const help = await bot.ask({ question: 'how do I export a report?', user: who });
    assert.equal(help.links.some((l) => l.route.startsWith('#/reports')), false, role);
  }
  assert.ok(setup()(null).samples(ADMIN).some((x) => /Costliest/.test(x)));
  assert.ok(setup()(null).samples({ id: 'S', role: 'SUPER_ADMIN' }).some((x) => /Costliest/.test(x)));
  const no = await bot.ask({ question: 'total cost this month', user: ENTRY });
  assert.equal(JSON.stringify(no).includes('₹'), false);
  const fuel = await bot.ask({ question: 'diesel litres of TEST 0002 this month', user: ENTRY });
  assert.equal(JSON.stringify(fuel).includes('₹'), false); // no fuel cost for data entry
  const yes = await bot.ask({ question: 'total cost this month', user: ADMIN });
  assert.match(yes.lines[0], /total ₹34,500/);
  assert.doesNotMatch(yes.lines[0], /object Object/);
  assert.equal(yes.links[0].route, '#/reports/mis?from=2026-12-01&to=2026-12-22');
  const one = await bot.ask({ question: 'cost of TEST 0001 last month', user: ADMIN });
  assert.equal(one.links[0].route, '#/reports/mis?vehicle=VEH-9001&from=2026-11-01&to=2026-11-30');
});

test('assistant: off-topic and broken AI replies stay inside OTMS', async () => {
  const off = await setup()(fakeAi({ topic: 'none' })).ask({ question: 'Who won the cricket match?', user: ENTRY });
  assert.match(off.lines[0], /only answer questions about OTMS data/);
  const broken = await setup()(fakeAi('not json at all')).ask({ question: 'documents expiring', user: ENTRY });
  assert.equal(broken.topic, 'documents'); // falls back to the word match
  assert.match(broken.lines[0], /1 due in the next 30 days, 1 expired/);
});

test('assistant: periods, missing trips, help and the hourly limit', async () => {
  const bot = setup()(null);
  const last = await bot.ask({ question: 'trips last month', user: ENTRY });
  assert.deepEqual(last.period, { from: '2026-11-01', to: '2026-11-30' });
  const miss = await bot.ask({ question: 'vehicles with no trip today', user: ENTRY });
  assert.match(miss.lines[0], /22 Dec 2026: 1 of 2 vehicles/);
  assert.deepEqual(miss.links.map((l) => l.route), ['#/dashboard?day=2026-12-22', '#/daily/trips?from=2026-12-22&to=2026-12-22']);
  const help = await bot.ask({ question: 'How do I send a monthly bill?', user: ENTRY });
  assert.match(help.lines[0], /Monthly Bills › Bills › Open & send/);
  let a;
  for (let i = 0; i < 40; i += 1) a = await bot.ask({ question: 'trips today', user: { id: 'USR-T9', role: 'DATA_ENTRY' } });
  assert.doesNotMatch(a.lines[0], /wait a little/);
  a = await bot.ask({ question: 'trips today', user: { id: 'USR-T9', role: 'DATA_ENTRY' } });
  assert.match(a.lines[0], /wait a little/);
});
