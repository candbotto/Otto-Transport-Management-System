'use strict';
const test = require('node:test');
const assert = require('node:assert');
let signatoriesHandler = null;
try { ({ signatoriesHandler } = require('../src/modules/payments/payments.routes')); } catch { /* express not installed here */ }
const skip = signatoriesHandler ? false : 'dependencies not installed (run npm install)';

test('signatories: client managers shown as "Mr. NAME", Fleet Manager title', { skip }, async () => {
  const users = [
    { Display_Name: 'TEST FLEET', Status: 'Active', Notes: 'MANAGER - FLEET' },
    { Display_Name: 'TEST ADMINMGR', Status: 'Active', Notes: 'Sr.MANAGER - ADMIN' },
    { Display_Name: 'Mr. TEST HEAD', Status: 'Active', Notes: 'HEAD - FACTORY & WH; Final Authorization' },
  ];
  const db = { repo: () => ({ findAll: async () => users }) };
  let out;
  await signatoriesHandler({ db })({}, { json: (b) => { out = b.data; } });
  assert.deepEqual(out.managerFleet, { title: 'FLEET MANAGER', name: 'Mr. TEST FLEET' });
  assert.equal(out.managerAdmin.name, 'Mr. TEST ADMINMGR');
  assert.equal(out.headFactory.name, 'Mr. TEST HEAD'); // not doubled
});
