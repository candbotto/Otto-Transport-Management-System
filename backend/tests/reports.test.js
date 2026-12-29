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
const { hasPermission } = require('../src/config/roles');
const { entriesOnly } = require('../src/modules/expenses/expense.access');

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
  return { rep: createReportsService({ db, services, clock }), dash: createDashboardService({ db, services, clock }) };
}

test('reports: cost per vehicle, per KM, per employee, KM per litre and control flags', async () => {
  const { rep } = setup();
  const r = await rep.vehicleCosts({ from: '2026-12-01', to: '2026-12-31' });
  const a = r.rows.find((x) => x.Vehicle_ID === 'VEH-9001');
  // 10000 fuel + 2000 maintenance + 200 tolls (recharge not a cost) + 300 food = 12500; 550 KM; 40 passengers
  assert.deepEqual([a.total, a.km, a.costPerKm, a.costPerEmployee, a.kmPerLitre], [12500, 550, 22.73, 312.5, 5]);
  assert.equal(a.tollNoTrip, 1); // toll on 15 Dec, no trip that day
  assert.equal(a.overFill, 1); // 110 L in a 100 L tank
  const b = r.rows.find((x) => x.Vehicle_ID === 'VEH-9002');
  assert.equal(b.kmPerLitre, 2); // 500 KM / 250 L; bus average 1050/360 = 2.92 → below 70%
  assert.equal(b.lowMileage, true);
  assert.equal(a.lowMileage, false);
  assert.equal(r.totals.total, 34500);
  assert.equal(r.totals.kmPerLitre, 2.92); // (550 + 500) KM ÷ (110 + 250) L
  assert.equal(r.latestDate, '2026-12-22');
});

test('dashboard: no costs; today, month, alcohol failures and expiry alerts', async () => {
  const { dash } = setup();
  const d = await dash.summary();
  assert.equal(JSON.stringify(d).includes('Amount'), false);
  assert.deepEqual([d.todayStats.trips, d.todayStats.morning, d.todayStats.activeVehicles], [1, 1, 2]);
  assert.deepEqual([d.month.trips, d.month.onTime, d.month.late, d.month.alcoholFails], [3, 1, 1, 1]);
  assert.equal(d.alcohol[0].Driver_Name, 'TESTDRIVER ONE');
  assert.deepEqual(d.alerts.map((x) => `${x.what}:${x.days}`), ['FC:8', 'Insurance:-21']); // due soon first, then expired
});

test('dashboard: Day and Period filters; expiry alerts stay against the real today', async () => {
  const { dash } = setup();
  const d = await dash.summary({ day: '2026-12-10', from: '2026-12-01', to: '2026-12-15' });
  assert.deepEqual([d.today, d.now, d.period.from, d.period.to], ['2026-12-10', '2026-12-22', '2026-12-01', '2026-12-15']);
  assert.deepEqual([d.todayStats.trips, d.todayStats.morning, d.todayStats.evening, d.todayStats.vehiclesWithTrip], [2, 1, 1, 2]);
  assert.deepEqual([d.month.trips, d.month.cleaningChecks, d.month.alcoholFails], [2, 0, 0]); // 22 Dec trip and 21 Dec check fall outside
  assert.deepEqual(d.alerts.map((x) => `${x.what}:${x.days}`), ['FC:8', 'Insurance:-21']);
  const bad = await dash.summary({ day: '2027-05-01', from: 'x', to: '2030-01-01' }); // future / bad dates fall back
  assert.deepEqual([bad.today, bad.period.from, bad.period.to], ['2026-12-22', '2026-12-01', '2026-12-22']);
});

test('reports: only Super Admin and Admin get cost totals', () => {
  const out = { data: [1], page: 1, pageSize: 15, pages: 1, total: 1, latestDate: '2026-12-01', summary: { amount: 99, products: ['DIESEL'] }, byVehicle: [{ amount: 99 }] };
  assert.deepEqual(entriesOnly({ user: { role: 'OPERATOR' } }, out), { data: [1], page: 1, pageSize: 15, pages: 1, total: 1, latestDate: '2026-12-01', summary: { products: ['DIESEL'] } });
  assert.equal(entriesOnly({ user: { role: 'ADMIN' } }, out).byVehicle.length, 1);
  for (const role of ['CB_ADMIN', 'MANAGER', 'SUPERVISOR', 'OPERATOR', 'APPROVER', 'VIEWER']) {
    for (const p of ['reports:read', 'reports:export', 'budgets:read', 'savings:read']) assert.equal(hasPermission(role, p), false, `${role} ${p}`);
  }
  assert.deepEqual(entriesOnly({ user: { role: 'CB_ADMIN' } }, out).byVehicle, undefined); // C&B Admin: no cost totals in entry lists either
  for (const role of ['SUPER_ADMIN', 'ADMIN']) assert.equal(hasPermission(role, 'reports:read'), true, role);
});
