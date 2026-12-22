'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readTable } = require('../src/utils/tableFile');

test('reads an HTML-table statement and a CSV', () => {
  const html = '<table class="x"><tr><td>Transaction Date Time</td><td>Amount(DR)</td></tr><tr><td>01/11/2026 10:00:00</td><td>100.00</td></tr><tr><td></td><td>Total &amp; more</td></tr></table>';
  assert.deepEqual(readTable(Buffer.from(html)), [
    { 'Transaction Date Time': '01/11/2026 10:00:00', 'Amount(DR)': '100.00' }, { 'Transaction Date Time': '', 'Amount(DR)': 'Total & more' }]);
  assert.deepEqual(readTable(Buffer.from('\ufeffDate,Amt\n2026-11-01,"1,000"\n')), [{ Date: '2026-11-01', Amt: '1,000' }]);
});
