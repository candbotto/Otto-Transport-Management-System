'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createDriverMatcher } = require('../src/utils/driverMatch');

const D = [['DRV-9001', 'S TESTRAJA', '9001', '50100001'], ['DRV-9002', 'C TESTRANJITH', '9002', '50100002'], ['DRV-9003', 'TESTRAJESH K N', '9003', '50100003'],
  ['DRV-9004', 'TESTSOMU S', '9004', '50100004'], ['DRV-9005', 'TESTVIJAY', '9005', '50100005'], ['DRV-9006', 'TESTVIJAY K', '9006', '50100006'],
  ['DRV-9007', 'TESTTWIN', '9007', '1'], ['DRV-9008', 'TESTTWIN', '9008', '2']].map(([Driver_ID, Driver_Name, Employee_ID, Bank_Acc_No]) => ({ Driver_ID, Driver_Name, Employee_ID, Bank_Acc_No }));

test('driver match: same name with initials in any order links; guesses and look-alikes do not', () => {
  const m = createDriverMatcher(D);
  const id = (name, drid = '') => (m(drid, name) || {}).Driver_ID || null;
  assert.equal(id('TESTRAJA S'), 'DRV-9001');
  assert.equal(id('TESTRANJITH.C'), 'DRV-9002');
  assert.equal(id('TESTRAJESH KN'), 'DRV-9003');
  assert.equal(id('testsomu.s'), 'DRV-9004');
  assert.equal(id('TESTVIJAY'), 'DRV-9005');
  assert.equal(id('TESTVIJAY K'), 'DRV-9006');
  assert.equal(id('TESTSOMU'), null); // bare name: may be someone else
  assert.equal(id('TESTRAJAA S'), null); // spelling guess
  assert.equal(id('TESTVIJAY M'), null); // different initial
  assert.equal(id('TESTTWIN'), null); // two masters with the same name
  assert.equal(id('ANY NAME', 'drv-9004'), 'DRV-9004'); // the ID wins
});
