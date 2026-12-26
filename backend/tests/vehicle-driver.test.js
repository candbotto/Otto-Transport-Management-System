'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { vehicleDriverHandler } = require('../src/modules/trips/vehicle-driver');

const tabs = {
  vehicles: [{ Vehicle_ID: 'VEH-9001', Vehicle_No: 'TEST 01 A 0001' }],
  drivers: [
    { Driver_ID: 'DRV-9001', Driver_Name: 'TESTDRIVER ONE', Employee_ID: '9001', Status: 'Active' },
    { Driver_ID: 'DRV-9002', Driver_Name: 'TESTDRIVER TWO', Employee_ID: '9002', Status: 'Active' },
    { Driver_ID: 'DRV-9003', Driver_Name: 'TESTDRIVER OLD', Employee_ID: '9003', Status: 'Inactive' },
  ],
  trips: [
    ...[10, 11, 12, 13].map((d) => ({ Trip_Date: `2026-12-${d}`, Vehicle_ID: 'VEH-9001', Driver_ID: 'DRV-9001' })),
    { Trip_Date: '2026-12-14', Vehicle_ID: '', Vehicle_No: 'test01a0001', Driver_ID: '', Driver_Name: 'Testdriver Two' }, // old row: by plate and name
    { Trip_Date: '2026-12-20', Vehicle_ID: 'VEH-9001', Driver_ID: 'DRV-9002' },
    ...[1, 2, 3, 4, 5, 6].map((d) => ({ Trip_Date: `2026-12-0${d}`, Vehicle_ID: 'VEH-9001', Driver_ID: 'DRV-9003' })), // inactive
  ],
};
const db = { repo: (e) => ({ findAll: async () => tabs[e] }) };
const call = async (role, query) => {
  let status = 200; let body;
  await vehicleDriverHandler({ db, clock: () => new Date('2026-12-22T05:00:00Z') })({ user: { role }, query }, { status(s) { status = s; return this; }, json(b) { body = b; } });
  return { status, data: body.data };
};

test('vehicle → driver: that day first, else the most trips; employee ID; inactive left out', async () => {
  let r = await call('OPERATOR', { vehicle: 'VEH-9001', date: '2026-12-20' });
  assert.equal(r.data.driver.Driver_ID, 'DRV-9002');
  assert.equal(r.data.driver.how, 'that day');
  assert.equal(r.data.others[0].Driver_ID, 'DRV-9001');
  r = await call('OPERATOR', { vehicle: 'veh-9001', date: '2026-12-21' });
  assert.deepEqual([r.data.driver.Driver_ID, r.data.driver.how, r.data.driver.trips, r.data.driver.Employee_ID], ['DRV-9001', 'usual', 4, '9001']);
  assert.ok(!r.data.others.some((x) => x.Driver_ID === 'DRV-9003'));
  assert.equal(r.data.others[0].trips, 2); // plate + name matched the old row
  r = await call('OPERATOR', { vehicle: 'VEH-0000' });
  assert.equal(r.data.driver, null);
  assert.equal((await call('APPROVER', { vehicle: 'VEH-9001' })).status, 403);
});
