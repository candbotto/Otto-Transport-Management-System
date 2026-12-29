'use strict';

// C&B view (Objective · Gap · Leakage · Recommendation) on the report screens – the figures behind it.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '../../frontend/js/core/report.insights.js')).href);

test('Fleet MIS: idle fixed cost and excess fuel are the leakage, with actions', async () => {
  const CB = await load();
  const k = (value) => ({ value });
  const v = CB.mis({
    kpis: { dayUtilization: k(60), kmpl: k(4), benchmarkKmpl: k(5), fixedCost: k(100000), overallCost: k(300000), excessFuelCost: k(20000), overallCostPerKm: k(30), deadKmPct: k(25) },
    targets: {},
    vehicles: [
      { Vehicle_No: 'A', km: 1000, overall: 20000, costPerKm: 20, excessCost: 15000 },
      { Vehicle_No: 'B', km: 1000, overall: 50000, costPerKm: 50, excessCost: 5000 },
      { Vehicle_No: 'C', km: 1000, overall: 20000, costPerKm: 20, excessCost: 0 },
      { Vehicle_No: 'D', km: 1000, overall: 20000, costPerKm: 20, excessCost: 0 },
    ],
    budget: [], inputs: [],
  });
  const idle = v.leaks.find((l) => l.label === 'Fixed cost on idle days');
  assert.equal(idle.amount, 25000); // 1,00,000 × (85 − 60)%
  assert.equal(v.leakTotal, 45000); // + excess fuel 20,000
  assert.match(v.actions.join(' '), /Fuel audit on A, B/);
  assert.match(v.actions.join(' '), /1 of 4 vehicles are spare/);
  assert.ok(v.gaps.some((g) => g.label === 'Dead KM' && g.tone === 'bad'));
});

test('Fuel: paying above the cheapest bunk and fills with no bunk name', async () => {
  const CB = await load();
  const v = CB.fuel({
    byBunk: [{ bunk: 'Cheap', litres: 100, amount: 9000 }, { bunk: 'Dear', litres: 100, amount: 9500 }, { bunk: '(No bunk name)', litres: 10, amount: 950 }],
    fuelByVehicle: [],
  });
  assert.equal(v.leaks.find((l) => l.label === 'Paid above the cheapest bunk').amount, 500);
  assert.equal(v.leaks.find((l) => l.label === 'Spend with no bunk').amount, 950);
  assert.equal(v.leakTotal, 500); // "no bunk" is shown but not counted as loss
  assert.match(v.actions[0], /Move fills to Cheap/);
});

test('Maintenance: labour above 30% and a vehicle above twice the average', async () => {
  const CB = await load();
  const v = CB.maintenance({
    summary: { total: 100000, labour: 40000, spares: 60000, entries: 5, vehicles: 4 },
    byVehicle: [{ Vehicle_No: 'X', total: 70000 }, { Vehicle_No: 'Y', total: 10000 }, { Vehicle_No: 'Z', total: 10000 }, { Vehicle_No: 'W', total: 10000 }],
    byVendor: [], outside: null,
  });
  assert.equal(v.leaks.find((l) => l.label === 'Labour above norm').amount, 10000);
  assert.equal(v.leaks.find((l) => l.label === 'Above 2× vehicle average').amount, 45000);
});

test('Overtime: three drivers holding most of the OT; empty period says nothing to judge', async () => {
  const CB = await load();
  const v = CB.overtime({
    totals: { payable: 10000, capCut: 500, pendingCount: 0, pendingAmount: 0 },
    drivers: [{ Driver_Name: 'P', payable: 4000 }, { Driver_Name: 'Q', payable: 3000 }, { Driver_Name: 'R', payable: 2000 }, { Driver_Name: 'S', payable: 1000 }],
    days: [],
  });
  assert.equal(v.leaks.find((l) => l.label === 'OT held by 3 drivers').amount, 5000); // 9,000 − 40% of 10,000
  assert.match(v.actions[0], /Rotate duties/);
  const empty = CB.overtime({ totals: { payable: 0, capCut: 0, pendingCount: 0, pendingAmount: 0 }, drivers: [], days: [] });
  assert.ok(empty.empty);
  assert.match(empty.actions[0], /nothing to judge/);
});

test('Budget: no budget suggests one from the last months; overruns are leakage', async () => {
  const CB = await load();
  const none = CB.budget({ budget: [], trend: [{ overall: 100000 }, { overall: 200000 }] }, {});
  assert.match(none.actions[0], /₹1\.43 L/); // 1.5 L average − 5%
  const v = CB.budget({ budget: [{ category: 'Fuel', budget: 1000, actual: 1500 }, { category: 'Tyres', budget: 1000, actual: 500 }] }, { budgetTotal: 2000, actualTotal: 2000 });
  assert.equal(v.leakTotal, 500);
  assert.match(v.actions.join(' '), /Re-set budgets/);
});
