'use strict';

// 29 Dec 2026: no duplicate entries – bill numbers per vehicle (fuel, maintenance) and the registers.
const test = require('node:test');
const assert = require('node:assert/strict');
const MC = require('../src/modules/masters/masters.config.js');

test('registers refuse duplicates', () => {
  const M = MC.MASTERS || Object.values(MC).find((x) => x && x.otherExpenses);
  assert.deepEqual(M.otherExpenses.uniqueTogether, [['Expense_Date', 'Vehicle_ID', 'Category', 'Amount', 'Bill_No']]);
  assert.deepEqual(M.accidents.uniqueTogether, [['Accident_Date', 'Vehicle_ID']]);
  assert.equal(M.savings.fields.Issue.unique, true);
});
