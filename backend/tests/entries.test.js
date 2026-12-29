'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeSheets } = require('./helpers/fakeSheets');
const { createDb } = require('../src/db');
const { getTab, SYSTEM_COLUMNS } = require('../src/config/sheets.map');
const { createFuelService } = require('../src/modules/fuel/fuel.service');
const { createMaintenanceService } = require('../src/modules/maintenance/maintenance.service');
const { createFastagService } = require('../src/modules/fastag/fastag.service');

// Clearly fake test data only.
const NOW = new Date('2026-12-22T05:00:00Z');
const ctx = { userId: 'USR-TEST' };
const W = (e) => [...getTab(e).columns, ...SYSTEM_COLUMNS];
const row = (entity, vals) => { const h = W(entity); const o = Array(h.length).fill(''); Object.entries(vals).forEach(([k, v]) => { o[h.indexOf(k)] = v; }); o[h.indexOf('Is_Deleted')] = 'FALSE'; o[h.indexOf('Version')] = 1; return o; };
const fields = (e) => (e.details && e.details.fields) || {};

function setup() {
  const sheets = createFakeSheets({
    Counters: [getTab('counters').columns], Audit_Log: [getTab('auditLog').columns],
    Vehicle_Master: [W('vehicles'), row('vehicles', { Vehicle_ID: 'VEH-9001', Vehicle_No: 'TEST 09 AB 0001', Vehicle_Type: 'Bus' }),
      row('vehicles', { Vehicle_ID: 'VEH-9002', Vehicle_No: 'TEST 09 AB 0002', Vehicle_Type: 'Gv' }), row('vehicles', { Vehicle_ID: 'VEH-9003', Vehicle_No: 'TEST 09 AB 0003', Vehicle_Type: 'Car' })],
    Driver_Master: [W('drivers'), row('drivers', { Driver_ID: 'DRV-9001', Driver_Name: 'TESTDRIVER ONE' })],
    Vendor_Master: [W('vendors'), row('vendors', { Vendor_ID: 'VEN-9001', Vendor_Name: 'TEST BUNK', Vendor_Category: 'Fuel' }), row('vendors', { Vendor_ID: 'VEN-9002', Vendor_Name: 'TEST GARAGE', Vendor_Category: 'Maintenance' })],
    Fuel_Card_Master: [W('fuelCards'), row('fuelCards', { Card_ID: 'FCD-9001', Card_Reference: 'TESTCARD01', Vehicle_ID: 'VEH-9001', Vehicle_No: 'TEST 09 AB 0001', Status: 'Active' }),
      row('fuelCards', { Card_ID: 'FCD-9002', Card_Reference: 'TESTCARD02', Status: 'Inactive' })],
    Fuel_Transactions: [W('fuel')], Maintenance_Transactions: [W('maintenance')], FASTag_Transactions: [W('fastag')],
    Trip_Transactions: [W('trips'), row('trips', { Trip_ID: 'TRP-9001', Trip_Date: '2026-12-19', Vehicle_ID: 'VEH-9001', Start_KM: 12400, Closing_KM: 12480 })],
  });
  const db = createDb({ client: sheets, clock: () => NOW });
  return {
    fuel: createFuelService({ db, clock: () => NOW }),
    mnt: createMaintenanceService({ db, clock: () => NOW }),
    tag: createFastagService({ db, clock: () => NOW }),
  };
}

test('fuel add entry: amount worked out, snapshots, duplicates refused, edit keeps amount right', async () => {
  const { fuel } = setup();
  const base = { Transaction_Date: '2026-12-20', Vehicle_ID: 'VEH-9001', Vendor_ID: 'VEN-9001', Driver_ID: 'DRV-9001', Product_Type: 'Diesel', Quantity: 50, Rate_Per_Unit: 92.5, Invoice_Receipt_No: 'b1', Odometer_KM: 12000 };
  const f = await fuel.create(base, ctx);
  assert.deepEqual([f.Total_Amount, f.Vehicle_No, f.Vehicle_Type, f.Bunk_Vendor_Name, f.Driver_Name, f.Product_Type, f.Invoice_Receipt_No], [4625, 'TEST 09 AB 0001', 'Bus', 'TEST BUNK', 'TESTDRIVER ONE', 'DIESEL', 'b1']);
  await assert.rejects(fuel.create(base, ctx), { code: 'DUPLICATE_ENTRY' });
  await assert.rejects(fuel.create({ ...base, Invoice_Receipt_No: 'b2', Total_Amount: 5000 }, ctx), (e) => Boolean(fields(e).Total_Amount));
  await assert.rejects(fuel.create({ ...base, Quantity: 600 }, ctx), (e) => Boolean(fields(e).Quantity));
  await assert.rejects(fuel.create({ ...base, Product_Type: 'Water' }, ctx), (e) => Boolean(fields(e).Product_Type));
  await assert.rejects(fuel.create({ ...base, Invoice_Receipt_No: 'b9', Vendor_ID: 'VEN-9002' }, ctx), (e) => /Fuel/.test(fields(e).Vendor_ID || '')); // not a fuel vendor
  await assert.rejects(fuel.create({ Transaction_Date: '2026-12-30' }, ctx), (e) => Boolean(fields(e).Transaction_Date && fields(e).Vehicle_ID && fields(e).Quantity && fields(e).Odometer_KM));
  const typed = await fuel.create({ ...base, Vendor_ID: undefined, Bunk_Vendor_Name: 'other bunk', Invoice_Receipt_No: 'b3' }, ctx);
  assert.equal(typed.Bunk_Vendor_Name, 'OTHER BUNK');
  const e = await fuel.update(f.Fuel_ID, { Quantity: 40, expectedVersion: 1 }, ctx);
  assert.equal(e.Total_Amount, 3700);
});

test('maintenance add entry: entry and bill dates, total = spares + labour + other', async () => {
  const { mnt } = setup();
  const base = { Maintenance_Date: '2026-12-21', Bill_Date: '2026-12-20', Bill_No: 'tb-1', Vendor_ID: 'VEN-9001', Vehicle_ID: 'VEH-9001', Work_Description: 'Test brake work', Spare_Amount: 1200, Labour_Amount: 300 };
  const m = await mnt.create(base, ctx);
  assert.deepEqual([m.Total_Amount, m.Vendor_Name, m.Bill_No, m.Bill_Date, m.Maintenance_Date], [1500, 'TEST BUNK', 'TB-1', '2026-12-20', '2026-12-21']);
  await assert.rejects(mnt.create(base, ctx), { code: 'DUPLICATE_ENTRY' });
  await assert.rejects(mnt.create({ ...base, Bill_No: 'tb-2', Bill_Date: '2026-12-22' }, ctx), (e) => Boolean(fields(e).Bill_Date));
  await assert.rejects(mnt.create({ ...base, Bill_No: 'tb-3', Spare_Amount: 0, Labour_Amount: 0 }, ctx), (e) => Boolean(fields(e).Spare_Amount));
  const e = await mnt.update(m.Maintenance_ID, { Other_Amount: 100, expectedVersion: 1 }, ctx);
  assert.equal(e.Total_Amount, 1600);
});

test('fastag add entry: positive amount typed, refunds stored negative, repeats refused', async () => {
  const { tag } = setup();
  const base = { Transaction_Date: '2026-12-21', Transaction_Time: '09:15', Vehicle_ID: 'VEH-9001', Transaction_Status: 'Toll', Plaza_Name: 'Test plaza', Amount: 85 };
  const t = await tag.create(base, ctx);
  assert.deepEqual([t.Transaction_Date, t.Toll_Amount, t.Vehicle_No, t.Plaza_Name], ['2026-12-21T09:15:00', 85, 'TEST 09 AB 0001', 'TEST PLAZA']);
  assert.match(t.Transaction_Reference, /^MANUAL-/);
  await assert.rejects(tag.create(base, ctx), { code: 'DUPLICATE_ENTRY' });
  await assert.rejects(tag.create({ ...base, Plaza_Name: '' }, ctx), (e) => Boolean(fields(e).Plaza_Name));
  await assert.rejects(tag.create({ ...base, Transaction_Time: '25:00' }, ctx), (e) => Boolean(fields(e).Transaction_Time));
  const r = await tag.create({ ...base, Transaction_Status: 'Toll correction', Amount: 85 }, ctx);
  assert.equal(r.Toll_Amount, -85);
  const e = await tag.update(t.FASTag_Transaction_ID, { Amount: 90, expectedVersion: 1 }, ctx);
  assert.deepEqual([e.Toll_Amount, e.Transaction_Date, e.Transaction_Reference], [90, '2026-12-21T09:15:00', t.Transaction_Reference]);
});

test('lists: sort=entered puts the latest entered first, whatever the date', async () => {
  const { fuel } = setup();
  const base = { Vehicle_ID: 'VEH-9001', Product_Type: 'DIESEL', Quantity: 10, Rate_Per_Unit: 90, Odometer_KM: 5000 };
  await fuel.create({ ...base, Transaction_Date: '2026-12-20', Invoice_Receipt_No: 'A' }, ctx);
  await fuel.create({ ...base, Transaction_Date: '2026-11-01', Invoice_Receipt_No: 'B' }, ctx); // older date, entered later
  assert.deepEqual((await fuel.list({ scope: 'all', sort: 'entered' })).data.map((r) => r.Invoice_Receipt_No), ['B', 'A']);
  assert.deepEqual((await fuel.list({ scope: 'all' })).data.map((r) => r.Invoice_Receipt_No), ['A', 'B']);
});

test('hints: fuel rate from the bunk, usual bunk and last KM; maintenance last vendor', async () => {
  const { fuel, mnt } = setup();
  await fuel.create({ Transaction_Date: '2026-12-10', Vehicle_ID: 'VEH-9001', Vendor_ID: 'VEN-9001', Driver_ID: 'DRV-9001', Product_Type: 'DIESEL', Quantity: 20, Rate_Per_Unit: 91.25, Odometer_KM: 15000 }, ctx);
  const h = await fuel.hints({ vehicle: 'VEH-9001' });
  assert.deepEqual([h.Vendor_ID, h.Driver_ID, h.lastKm, h.rate, h.rateFrom], ['VEN-9001', 'DRV-9001', 15000, 91.25, 'bunk']);
  assert.equal((await fuel.hints({ vendor: 'VEN-9001', product: 'PETROL' })).rate, undefined);
  await mnt.create({ Maintenance_Date: '2026-12-11', Vehicle_ID: 'VEH-9001', Vendor_ID: 'VEN-9001', Work_Description: 'Test', Labour_Amount: 100, Odometer_KM: 15100 }, ctx);
  assert.deepEqual(await mnt.hints({ vehicle: 'VEH-9001' }), { Vendor_ID: 'VEN-9001', Vendor_Name: 'TEST BUNK', lastKm: 15100, lastDate: '2026-12-11', maxKm: { km: 15000, date: '2026-12-10', source: 'fuel fill' } });
});

test('fuel cards: pool cards for GVs only, active cards only, totals per card', async () => {
  const { fuel } = setup();
  const base = { Transaction_Date: '2026-12-20', Vendor_ID: 'VEN-9001', Product_Type: 'Diesel', Quantity: 40, Rate_Per_Unit: 90, Odometer_KM: 5000 };
  // the card is printed with a bus number, but any GV may use it (pool card)
  const f = await fuel.create({ ...base, Vehicle_ID: 'VEH-9002', Fuel_Card_ID: 'FCD-9001', Invoice_Receipt_No: 'c1' }, ctx);
  assert.equal(f.Fuel_Card_ID, 'FCD-9001');
  await assert.rejects(fuel.create({ ...base, Vehicle_ID: 'VEH-9001', Fuel_Card_ID: 'FCD-9001', Invoice_Receipt_No: 'c2' }, ctx), (e) => /only for GVs.*Bus/.test(fields(e).Fuel_Card_ID || ''));
  await assert.rejects(fuel.create({ ...base, Vehicle_ID: 'VEH-9003', Fuel_Card_ID: 'FCD-9001', Invoice_Receipt_No: 'c3' }, ctx), (e) => /only for GVs.*Car/.test(fields(e).Fuel_Card_ID || ''));
  await assert.rejects(fuel.create({ ...base, Vehicle_ID: 'VEH-9002', Fuel_Card_ID: 'FCD-9002', Invoice_Receipt_No: 'c4' }, ctx), (e) => /active/.test(fields(e).Fuel_Card_ID || ''));
  // moving a card fill to a bus is refused too
  await assert.rejects(fuel.update(f.Fuel_ID, { Vehicle_ID: 'VEH-9001', expectedVersion: 1 }, ctx), (e) => Boolean(fields(e).Fuel_Card_ID));
  // buses still fill without a card
  await fuel.create({ ...base, Vehicle_ID: 'VEH-9001', Invoice_Receipt_No: 'c5' }, ctx);
  const res = await fuel.list({ from: '2026-12-01', to: '2026-12-31' });
  assert.deepEqual(res.byCard.map((c) => [c.card, c.fills, c.litres, c.amount, c.vehicles.join()]), [['TESTCARD01', 1, 40, 3600, 'TEST 09 AB 0002']]);
});

test('maintenance: highest KM from trips or fuel; a typed vendor is added to the vendor master once', async () => {
  const { fuel, mnt } = setup();
  await fuel.create({ Transaction_Date: '2026-12-20', Vehicle_ID: 'VEH-9001', Vendor_ID: 'VEN-9001', Product_Type: 'Diesel', Quantity: 10, Rate_Per_Unit: 90, Odometer_KM: 12300, Invoice_Receipt_No: 'k1' }, ctx);
  let h = await mnt.hints({ vehicle: 'VEH-9001' });
  assert.deepEqual(h.maxKm, { km: 12480, date: '2026-12-19', source: 'trip' });
  await fuel.create({ Transaction_Date: '2026-12-21', Vehicle_ID: 'VEH-9001', Vendor_ID: 'VEN-9001', Product_Type: 'Diesel', Quantity: 10, Rate_Per_Unit: 90, Odometer_KM: 12600, Invoice_Receipt_No: 'k2' }, ctx);
  h = await mnt.hints({ vehicle: 'VEH-9001' });
  assert.deepEqual(h.maxKm, { km: 12600, date: '2026-12-21', source: 'fuel fill' });
  const v = await mnt.addVendor('  test new  garage ', ctx);
  assert.equal(v.Vendor_Name, 'TEST NEW GARAGE'); assert.equal(v.Vendor_Category, 'Maintenance'); assert.equal(v.existed, false);
  assert.match(v.Vendor_ID, /^VEN-/);
  const again = await mnt.addVendor('Test New Garage', ctx);
  assert.equal(again.Vendor_ID, v.Vendor_ID); assert.equal(again.existed, true);
  assert.equal((await mnt.addVendor('test garage', ctx)).Vendor_ID, 'VEN-9002');
  await assert.rejects(mnt.addVendor('x', ctx), (e) => Boolean(fields(e).Vendor_Name));
});


test('fuel: a typed bunk is added to the vendor master as a Fuel vendor; a non-fuel vendor of that name is refused', async () => {
  const { fuel } = setup();
  const v = await fuel.addVendor(' test new bunk ', ctx);
  assert.equal(v.Vendor_Name, 'TEST NEW BUNK'); assert.equal(v.Vendor_Category, 'Fuel'); assert.equal(v.existed, false);
  assert.equal((await fuel.addVendor('Test New Bunk', ctx)).Vendor_ID, v.Vendor_ID);
  assert.equal((await fuel.addVendor('test bunk', ctx)).Vendor_ID, 'VEN-9001');
  await assert.rejects(fuel.addVendor('test garage', ctx), (e) => /category Maintenance.*Fuel/.test(fields(e).Vendor_Name || ''));
  // the new bunk can be used straight away
  const f = await fuel.create({ Transaction_Date: '2026-12-20', Vehicle_ID: 'VEH-9001', Vendor_ID: v.Vendor_ID, Product_Type: 'Diesel', Quantity: 10, Rate_Per_Unit: 90, Odometer_KM: 12000, Invoice_Receipt_No: 'nb1' }, ctx);
  assert.equal(f.Bunk_Vendor_Name, 'TEST NEW BUNK');
});

test('29 Dec 2026: same bill number for the same vehicle is refused on any date; one bill over several vehicles is fine', async () => {
  const { fuel, mnt } = setup();
  const f = { Transaction_Date: '2026-12-01', Vehicle_ID: 'VEH-9001', Vendor_ID: 'VEN-9001', Product_Type: 'Diesel', Quantity: 50, Rate_Per_Unit: 90, Invoice_Receipt_No: 'INV-77', Odometer_KM: 11000 };
  await fuel.create(f, ctx);
  await assert.rejects(fuel.create({ ...f, Transaction_Date: '2026-12-15', Quantity: 40, Odometer_KM: 11500 }, ctx), (e) => e.code === 'DUPLICATE_ENTRY' && /INV-77/.test(e.message));
  await fuel.create({ ...f, Vehicle_ID: 'VEH-9002', Odometer_KM: 5000 }, ctx); // another vehicle
  const m = { Maintenance_Date: '2026-12-05', Bill_Date: '2026-12-05', Bill_No: 'BML-1', Vendor_ID: 'VEN-9002', Vehicle_ID: 'VEH-9001', Work_Description: 'Test tyre', Spare_Amount: 34200 };
  await mnt.create(m, ctx);
  await mnt.create({ ...m, Vehicle_ID: 'VEH-9002' }, ctx); // one bill, several vehicles
  await assert.rejects(mnt.create({ ...m, Maintenance_Date: '2026-12-20', Work_Description: 'Other text', Spare_Amount: 100 }, ctx), (e) => e.code === 'DUPLICATE_ENTRY' && /BML-1/.test(e.message));
});
