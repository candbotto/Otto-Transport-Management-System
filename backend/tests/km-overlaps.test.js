'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { kmOverlapPairs } = require('../src/modules/trips/trips.rules');

// Fake trips only (TEST data), worked out by hand.
const t = (id, date, start, close, extra = {}) => ({ Trip_ID: id, Trip_Date: date, Vehicle_No: 'TN 00 TE 0001', Start_KM: start, Closing_KM: close, Driver_Name: 'TEST A', Route_Name: 'R1', Shift: 'Morning', ...extra });

test('KM overlaps: touching trips are fine, overlaps are listed once per trip with their kind', () => {
  const rows = [
    t('TRP-1', '2026-12-01', 1000, 1050),
    t('TRP-2', '2026-12-01', 1050, 1100), // touches TRP-1 end-to-start – fine
    t('TRP-3', '2026-12-01', 1050, 1100), // same as TRP-2: entered twice
    t('TRP-4', '2026-12-02', 1200, 1250),
    t('TRP-5', '2026-12-05', 1200, 1250, { Shift: 'Evening' }), // same KM, another day: copied KM
    t('TRP-6', '2026-12-06', 1300, 2100), // very long (800 km) – swallows the next two
    t('TRP-7', '2026-12-07', 1400, 1450),
    t('TRP-8', '2026-12-08', 1500, 1540),
    t('TRP-9', '2026-12-09', 2100, 2150, { Vehicle_No: 'TN00TE0002' }), // another vehicle
    t('TRP-10', '2026-12-09', 1460, 1470, { Is_Deleted: 'FALSE' }),
  ];
  const out = kmOverlapPairs(rows);
  const key = (p) => `${p.a.id}/${p.b.id}:${p.kind}:${p.overlapKm}`;
  assert.deepEqual(out.map(key).sort(), [
    'TRP-10/TRP-6:partly:10', 'TRP-2/TRP-3:repeat:50', 'TRP-4/TRP-5:same-km:50', 'TRP-6/TRP-7:partly:50', 'TRP-6/TRP-8:partly:40',
  ].sort());
  assert.equal(out.find((p) => p.a.id === 'TRP-6' || p.b.id === 'TRP-6').a.km + 0 > 0, true);
  assert.equal(out.filter((p) => p.a.km > 500 || p.b.km > 500).length, 3);
});

test('KM overlaps: rows without KM, or closing below start, are left out', () => {
  assert.deepEqual(kmOverlapPairs([t('TRP-1', '2026-12-01', '', 10), t('TRP-2', '2026-12-01', 50, 20), t('TRP-3', '2026-12-01', 0, 30)]), []);
});
