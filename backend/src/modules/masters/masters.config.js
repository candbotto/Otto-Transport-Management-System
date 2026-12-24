'use strict';

/**
 * Master-data definitions. One entry per master; the generic service and
 * routes read everything from here (fields, rules, uniqueness, permissions).
 *
 * Field types:
 *   text    – trimmed text            upper – trimmed, UPPER-CASE text
 *   number  – decimal number          int   – whole number
 *   date    – YYYY-MM-DD              enum  – one of `values`
 *   phone   – Indian mobile (10 digits, +91 / 0 prefix removed)
 *   gstin   – 15-character GSTIN      ref   – ID of a record in another master
 *
 * `unique: true` – no two active records may share the value
 *   (compared case-insensitively, ignoring spaces, dots and hyphens).
 * `uniqueTogether` – lists of fields whose COMBINATION must be unique.
 * Free-text categories (Vehicle_Type, Fuel_Type …) are NOT fixed lists: the
 * screens suggest values already used, so the team's own wording is kept.
 */
const STATUS = { type: 'enum', values: ['Active', 'Inactive'], default: 'Active' };

const MASTERS = Object.freeze({
  vehicles: {
    entity: 'vehicles', path: 'vehicles', perm: 'vehicles', label: 'Vehicle',
    fields: {
      Vehicle_No: { type: 'upper', required: true, max: 20, unique: true, pattern: /^[A-Z0-9][A-Z0-9 -]{2,19}$/, patternMessage: 'letters, numbers, spaces and hyphens only' },
      Vehicle_Type: { type: 'text', max: 50 },
      Fuel_Type: { type: 'text', max: 30 },
      // Seats, optionally + crew, as written in the sheet: "55" or "55+1".
      Capacity: { type: 'text', max: 10, pattern: /^\d{1,3}( ?\+ ?\d{1,2})?$/, patternMessage: 'seats, e.g. 55 or 55+1' },
      Make_Model: { type: 'text', max: 100 },
      Registration_Date: { type: 'date', notFuture: true },
      Status: STATUS,
      Notes: { type: 'text', max: 500 },
      // Tank size in litres (a fill above it is flagged in Reports) and document expiry dates (Dashboard alerts).
      Tank_Capacity: { type: 'number', min: 1, max: 2000 },
      Insurance_Expiry: { type: 'date' },
      FC_Expiry: { type: 'date' },
      Permit_Expiry: { type: 'date' },
      PUC_Expiry: { type: 'date' },
      Road_Tax_Expiry: { type: 'date' },
      // Fleet MIS (24 Dec 2026), all optional: ownership, targets and fixed costs (yearly costs are spread over 12 months).
      Ownership: { type: 'enum', values: ['Own', 'Leased', 'Hired'] },
      Branch: { type: 'text', max: 60 },
      Benchmark_KMPL: { type: 'number', min: 0.5, max: 50 },
      Monthly_Target_KM: { type: 'number', min: 0, max: 100000 },
      Purchase_Date: { type: 'date', notFuture: true },
      Purchase_Cost: { type: 'number', min: 0, max: 100000000 },
      EMI_Lease_Monthly: { type: 'number', min: 0, max: 10000000 },
      Insurance_Annual_Cost: { type: 'number', min: 0, max: 10000000 },
      Road_Tax_Annual_Cost: { type: 'number', min: 0, max: 10000000 },
      Permit_Annual_Cost: { type: 'number', min: 0, max: 10000000 },
    },
    // Age in years, worked out from Registration_Date on every save and read.
    computed: { Vehicle_Ageing: (r, today) => yearsBetween(r.Registration_Date, today) },
  },
  drivers: {
    entity: 'drivers', path: 'drivers', perm: 'drivers', label: 'Driver',
    fields: {
      Employee_ID: { type: 'upper', max: 30, unique: true },
      Driver_Name: { type: 'text', required: true, max: 100 },
      Mobile: { type: 'phone' },
      License_No: { type: 'upper', max: 30, unique: true },
      License_Expiry: { type: 'date' },
      Employment_Type: { type: 'text', max: 30 },
      Status: STATUS,
      // Fleet MIS (24 Dec 2026), optional: employee cost per KM.
      Joining_Date: { type: 'date', notFuture: true },
      Monthly_Salary: { type: 'number', min: 0, max: 10000000 },
      Monthly_Benefits: { type: 'number', min: 0, max: 10000000 },
    },
  },
  routes: {
    entity: 'routes', path: 'routes', perm: 'routes', label: 'Route',
    // The same route name is used for the morning and evening trips (From/To
    // swapped), so only the combination name + From + To must be unique.
    uniqueTogether: [['Route_Name', 'From_Location', 'To_Location']],
    fields: {
      Route_Name: { type: 'text', required: true, max: 150 },
      From_Location: { type: 'text', max: 100 },
      To_Location: { type: 'text', max: 100 },
      Standard_KM: { type: 'number', min: 0, max: 10000 },
      Route_Type: { type: 'text', max: 50 },
      Status: STATUS,
    },
  },
  vendors: {
    entity: 'vendors', path: 'vendors', perm: 'vendors', label: 'Vendor',
    fields: {
      Vendor_Name: { type: 'text', required: true, max: 150, unique: true },
      Vendor_Category: { type: 'text', max: 50 },
      Address: { type: 'text', max: 300 },
      GSTIN: { type: 'gstin', unique: true },
      Status: STATUS,
    },
  },
  fuelCards: {
    entity: 'fuelCards', path: 'fuel-cards', perm: 'fuelCards', label: 'Fuel card',
    fields: {
      // Fleet fuel-card reference. Never a bank card number or PIN.
      Card_Reference: { type: 'upper', required: true, max: 40, unique: true },
      Card_Type: { type: 'text', max: 30 },
      Vehicle_ID: { type: 'ref', ref: 'vehicles' },
      Status: STATUS,
      Notes: { type: 'text', max: 500 },
    },
    // Vehicle_No is a snapshot filled by the server from the chosen Vehicle_ID.
    snapshots: { Vehicle_No: { from: 'Vehicle_ID', ref: 'vehicles', field: 'Vehicle_No' } },
  },
});

function yearsBetween(ymd, today) {
  if (!ymd) return '';
  const start = Date.parse(`${ymd}T00:00:00Z`);
  const end = Date.parse(`${today}T00:00:00Z`);
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return '';
  return Math.round(((end - start) / (365.25 * 24 * 3600 * 1000)) * 10) / 10;
}

module.exports = { MASTERS, yearsBetween };
