'use strict';

// Executive Fleet MIS – current vs previous, favourable / unfavourable, contribution %, leakage priority.
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildExecutive, compare } = require('../src/modules/reports/mis.executive');

test('compare: variance, %, N/A for a zero previous value, and the right colour by KPI', () => {
  assert.deepEqual(compare(4423560, 3868461, 'lower'), { cur: 4423560, prev: 3868461, diff: 555099, pct: 14.35, dir: 'up', tone: 'bad' });
  assert.equal(compare(5.2, 5, 'higher').tone, 'good'); // KMPL up = favourable
  assert.equal(compare(30, 32, 'lower').tone, 'good'); // cost per KM down = favourable
  assert.equal(compare(1200, 1000, 'neutral').tone, 'neutral'); // KM is a volume
  const z = compare(100, 0, 'lower');
  assert.deepEqual([z.diff, z.pct, z.tone], [null, null, 'neutral']);
});

test('executive view: expense groups, contribution and leakage from records', () => {
  const cat = (fuel, maint, tolls, food) => ({ Fuel: fuel, AdBlue: 0, Maintenance: maint, Tyres: 0, Tolls: tolls, 'Food allowance': food, Overtime: 0, Accidents: 0, 'Other variable': 0 });
  const kp = (op, km, l) => ({ operatingCost: op, overallCost: op, totalKm: km, fuelLitres: l, kmpl: Math.round((km / l) * 100) / 100, dayUtilization: 80, availability: null, excessFuelCost: null, deadKmPct: null, passengers: 100 });
  const cur = { kpis: kp(12000, 1000, 200), cat: cat(9000, 2000, 500, 500), vehicles: [{ Vehicle_ID: 'V1', Vehicle_No: 'TEST 1', operating: 12000, fuel: 9000, maintenance: 2000, tyres: 0, tolls: 500, food: 500, overtime: 0, accidents: 0, otherVariable: 0 }] };
  const prev = { kpis: kp(10000, 1000, 220), cat: cat(8000, 1500, 500, 0), vehicles: [{ Vehicle_ID: 'V1', Vehicle_No: 'TEST 1', operating: 10000, fuel: 8000, maintenance: 1500, tyres: 0, tolls: 500, food: 0, overtime: 0, accidents: 0, otherVariable: 0 }] };
  const records = { M: [], T: [{ v: 'V1', d: '2026-11-02' }], G: [{ v: 'V1', d: '2026-11-03', amount: 500, status: 'Toll' }], Fo: [], Ty: [], vehicles: [] };
  const e = buildExecutive({ cur, prev, curRange: { from: '2026-11-01', to: '2026-11-30' }, prevRange: { from: '2026-10-01', to: '2026-10-31' }, partial: 0, records });
  const fuel = e.expenses.find((x) => x.name === 'Fuel');
  assert.deepEqual([fuel.diff, fuel.pct, fuel.share, fuel.tone], [1000, 12.5, 75, 'bad']);
  assert.equal(e.kpis.find((x) => x.key === 'kmpl').tone, 'good'); // 5 vs 4.55
  assert.equal(e.kpis.find((x) => x.key === 'costPerEmployee').cur, 120);
  assert.equal(e.kpis.find((x) => x.key === 'availability').na, 'Workshop in / out dates not entered');
  const toll = e.leaks.find((l) => l.area === 'FASTag');
  assert.deepEqual([toll.impact, toll.priority], [500, 'High']); // toll on a day with no trip; ≥ 1% of operating cost
  assert.equal(e.drivers.up[0].name, 'Fuel');
  assert.equal(e.drivers.vehicles[0].mainPart, 'Fuel');
});

test('executive view: a month not entered yet shows "not entered", not ₹0 favourable', () => {
  const cat = (fuel, maint) => ({ Fuel: fuel, AdBlue: 0, Maintenance: maint, Tyres: 0, Tolls: 0, 'Food allowance': 0, Overtime: 0, Accidents: 0, 'Other variable': 0 });
  const kp = (op) => ({ operatingCost: op, overallCost: op, totalKm: 1000, fuelLitres: 200, kmpl: 5, dayUtilization: 80, availability: null, excessFuelCost: null, deadKmPct: null, passengers: 100 });
  const cur = { kpis: kp(9000), cat: cat(9000, 0), vehicles: [] };
  const prev = { kpis: kp(12000), cat: cat(9000, 3000), vehicles: [] };
  const records = { M: [{ v: 'V1', d: '2026-11-30', amount: 3000 }], T: [], G: [], Fo: [], Fu: [{ d: '2026-12-02' }, { d: '2026-12-28' }], Ty: [], vehicles: [] };
  const e = buildExecutive({ cur, prev, curRange: { from: '2026-12-01', to: '2026-12-29' }, prevRange: { from: '2026-11-01', to: '2026-11-29' }, partial: 29, records });
  const m = e.expenses.find((x) => x.name === 'Maintenance');
  assert.deepEqual([m.gap, m.tone, m.diff], ['missing', 'neutral', null]);
  assert.match(m.gapNote, /last entry 30 Nov 2026/);
  assert.equal(e.expenseTotal.tone, 'neutral');
  assert.equal(e.kpis.find((x) => x.key === 'operatingCost').tone, 'neutral');
  assert.match(e.summary, /not comparable yet/);
});
