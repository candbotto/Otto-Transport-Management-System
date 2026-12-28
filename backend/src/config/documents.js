'use strict';

/**
 * Documents each entry needs (28 Dec 2026, owner): attached in the data entry form, required before Save.
 * Entries created before DOCS_REQUIRED_FROM are not asked for documents (they were entered before this rule).
 */
const DOCS_REQUIRED_FROM = '2026-12-28';

const ENTRY_DOCS = Object.freeze({
  maintenance: { repo: 'maintenance', id: 'Maintenance_ID', date: 'Maintenance_Date', label: 'Maintenance',
    types: [{ type: 'bill', label: 'Maintenance bill copy', required: true }] },
  overtime: { repo: 'overtime', id: 'OT_ID', date: 'OT_Date', label: 'Overtime',
    types: [{ type: 'entry-pass', label: 'Vehicle entry pass', required: true }, { type: 'gate-register', label: 'Gate entry register', required: true }, { type: 'gps', label: 'GPS data', required: false }] },
  cleaning: { repo: 'cleaning', id: 'Cleaning_ID', date: 'Cleaning_Date', label: 'Cleaning',
    types: [{ type: 'gate-register', label: 'Gate entry register', required: true }, { type: 'alcohol-report', label: 'Alcohol check report', required: true }] },
  food: { repo: 'food', id: 'Food_ID', date: 'Allowance_Date', label: 'Food allowance',
    types: [{ type: 'gate-register', label: 'Gate entry register', required: true }, { type: 'gps', label: 'Bus GPS data', required: false }] },
});

module.exports = { ENTRY_DOCS, DOCS_REQUIRED_FROM };
