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

// Fleet MIS lists (24 Dec 2026).
const EXPENSE_CATEGORIES = ['Insurance', 'Road tax', 'Permit', 'Fitness (FC)', 'EMI / lease / hire', 'Parking', 'Fine / challan',
  'Toll (cash)', 'Driver allowance', 'Driver salary', 'Bonus / benefits', 'Cleaning / washing', 'Other'];
const FIXED_CATEGORIES = new Set(['Insurance', 'Road tax', 'Permit', 'Fitness (FC)', 'EMI / lease / hire', 'Driver salary', 'Bonus / benefits']);
const TYRE_POSITIONS = ['Front left', 'Front right', 'Rear left outer', 'Rear left inner', 'Rear right outer', 'Rear right inner',
  'Middle left', 'Middle right', 'Spare'];
const BUDGET_CATEGORIES = ['Fuel', 'AdBlue', 'Maintenance', 'Tyres', 'Tolls', 'Food allowance', 'Overtime', 'Accidents',
  'Other variable', 'EMI / lease / hire', 'Insurance, tax, permit', 'Driver salary + benefits', 'Overall'];
const SETTING_KEYS = ['kmplBelowPct', 'costAbovePct', 'idleDays', 'deadKmPct', 'docDays', 'repeatRepairDays', 'odometerGapKm', 'serviceDueDays'];

const MASTERS = Object.freeze({
  vehicles: {
    entity: 'vehicles', path: 'vehicles', perm: 'vehicles', label: 'Vehicle',
    // 29 Dec 2026: cost fields – only Super Admin and Admin (reports:read) see or change them.
    costFields: ['Purchase_Cost', 'EMI_Lease_Monthly', 'Insurance_Annual_Cost', 'Road_Tax_Annual_Cost', 'Permit_Annual_Cost'],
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
      Ownership: { type: 'enum', values: ['Own', 'Leased', 'Hired'] }, // kept for existing data; not on the form (all vehicles are own)
      Branch: { type: 'text', max: 60 },
      Benchmark_KMPL: { type: 'number', min: 0.5, max: 50 },
      Monthly_Target_KM: { type: 'number', min: 0, max: 100000 },
      Purchase_Date: { type: 'date', notFuture: true },
      Purchase_Cost: { type: 'number', min: 0, max: 100000000 },
      EMI_Lease_Monthly: { type: 'number', min: 0, max: 10000000 },
      Insurance_Annual_Cost: { type: 'number', min: 0, max: 10000000 },
      Road_Tax_Annual_Cost: { type: 'number', min: 0, max: 10000000 },
      Permit_Annual_Cost: { type: 'number', min: 0, max: 10000000 },
      // Preventive service due: every N KM or N days after the last Preventive maintenance bill.
      Service_Interval_KM: { type: 'number', min: 0, max: 200000 },
      Service_Interval_Days: { type: 'int', min: 0, max: 1000 },
      // 28 Dec 2026: Yes = counted in Reports; No = left out. Empty = worked out from the type (Bus, Gv, Tanker = Yes).
      Include_In_MIS: { type: 'enum', values: ['Yes', 'No'] },
    },
    // Age in years, worked out from Registration_Date on every save and read.
    computed: { Vehicle_Ageing: (r, today) => yearsBetween(r.Registration_Date, today) },
  },
  drivers: {
    entity: 'drivers', path: 'drivers', perm: 'drivers', label: 'Driver',
    costFields: ['Monthly_Salary', 'Monthly_Benefits'], // 29 Dec 2026: salary only for Super Admin and Admin
    fields: {
      Employee_ID: { type: 'upper', max: 30, unique: true },
      Driver_Name: { type: 'text', required: true, max: 100 },
      Mobile: { type: 'phone' },
      License_No: { type: 'upper', max: 30, unique: true },
      License_Expiry: { type: 'date' },
      Employment_Type: { type: 'enum', values: ['DAYSCHOLAR', 'HOSTEL'] },
      Driver_Type: { type: 'text', max: 30 }, // Bus, Tanker, Gv, Car (Tanker/Bus when both)
      Bank_Acc_No: { type: 'text', max: 24, pattern: /^[0-9A-Za-z]{6,24}$/, patternMessage: '6 to 24 letters or digits, no spaces' },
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

  // ---------- Fleet MIS registers (24 Dec 2026) – same screens and rules as the masters ----------
  otherExpenses: {
    entity: 'otherExpenses', path: 'other-expenses', perm: 'otherExpenses', label: 'Expense', noStatus: true,
    // 29 Dec 2026: no duplicate entries – same date, vehicle, category, amount and bill number is refused.
    uniqueTogether: [['Expense_Date', 'Vehicle_ID', 'Category', 'Amount', 'Bill_No']],
    fields: {
      Expense_Date: { type: 'date', required: true, notFuture: true },
      Vehicle_ID: { type: 'ref', ref: 'vehicles' },
      Category: { type: 'enum', required: true, values: EXPENSE_CATEGORIES },
      Cost_Type: { type: 'enum', values: ['Fixed', 'Variable'] },
      Amount: { type: 'number', required: true, min: 0, max: 100000000 },
      // A yearly insurance bill = 12: the amount is spread evenly over 12 months from the expense month.
      Spread_Months: { type: 'int', min: 1, max: 60 },
      Bill_No: { type: 'upper', max: 40 },
      Paid_To: { type: 'text', max: 100 },
      Remarks: { type: 'text', max: 500 },
    },
    snapshots: { Vehicle_No: { from: 'Vehicle_ID', ref: 'vehicles', field: 'Vehicle_No' } },
    computed: { Cost_Type: (r) => r.Cost_Type || (FIXED_CATEGORIES.has(r.Category) ? 'Fixed' : (r.Category ? 'Variable' : '')) },
  },
  tyres: {
    entity: 'tyres', path: 'tyres', perm: 'tyres', label: 'Tyre', noStatus: true,
    fields: {
      Serial_No: { type: 'upper', required: true, max: 40, unique: true },
      Brand: { type: 'text', max: 50 },
      Size: { type: 'text', max: 30 },
      Vehicle_ID: { type: 'ref', ref: 'vehicles' },
      Position: { type: 'enum', values: TYRE_POSITIONS },
      Fitted_Date: { type: 'date', notFuture: true },
      Fitted_KM: { type: 'number', min: 0, max: 9999999 },
      Removed_Date: { type: 'date', notFuture: true },
      Removed_KM: { type: 'number', min: 0, max: 9999999 },
      Tyre_Cost: { type: 'number', min: 0, max: 10000000 },
      Retread_Count: { type: 'int', min: 0, max: 10 },
      Retread_Cost: { type: 'number', min: 0, max: 10000000 },
      Status: { type: 'enum', values: ['In use', 'Removed', 'Scrapped'], default: 'In use' },
      Remarks: { type: 'text', max: 500 },
    },
    snapshots: { Vehicle_No: { from: 'Vehicle_ID', ref: 'vehicles', field: 'Vehicle_No' } },
    check: (r) => {
      const e = {};
      if (r.Removed_KM !== '' && r.Fitted_KM !== '' && r.Removed_KM !== undefined && r.Fitted_KM !== undefined && Number(r.Removed_KM) < Number(r.Fitted_KM)) e.Removed_KM = 'cannot be below the fitted KM';
      if (r.Removed_Date && r.Fitted_Date && r.Removed_Date < r.Fitted_Date) e.Removed_Date = 'cannot be before the fitted date';
      return e;
    },
  },
  accidents: {
    entity: 'accidents', path: 'accidents', perm: 'accidents', label: 'Accident', noStatus: true,
    uniqueTogether: [['Accident_Date', 'Vehicle_ID']], // 29 Dec 2026: one accident per vehicle per day
    fields: {
      Accident_Date: { type: 'date', required: true, notFuture: true },
      Vehicle_ID: { type: 'ref', ref: 'vehicles', required: true },
      Driver_ID: { type: 'ref', ref: 'drivers' },
      Location: { type: 'text', max: 150 },
      Description: { type: 'text', required: true, max: 500 },
      Repair_Cost: { type: 'number', min: 0, max: 100000000 },
      Third_Party_Cost: { type: 'number', min: 0, max: 100000000 },
      Claim_Status: { type: 'enum', values: ['Not claimed', 'Claimed', 'Settled', 'Rejected'], default: 'Not claimed' },
      Claim_Amount: { type: 'number', min: 0, max: 100000000 },
      Remarks: { type: 'text', max: 500 },
    },
    snapshots: {
      Vehicle_No: { from: 'Vehicle_ID', ref: 'vehicles', field: 'Vehicle_No' },
      Driver_Name: { from: 'Driver_ID', ref: 'drivers', field: 'Driver_Name' },
    },
  },
  busAllocations: {
    entity: 'busAllocations', path: 'bus-allocations', perm: 'busAllocations', label: 'Bus allocation', noStatus: true,
    uniqueTogether: [['Allocation_Date', 'Vehicle_ID']],
    fields: {
      Allocation_Date: { type: 'date', required: true },
      Vehicle_ID: { type: 'ref', ref: 'vehicles', required: true, where: (v) => String(v.Vehicle_Type || '').toLowerCase() === 'bus', whereMessage: 'must be a bus' },
      Route_ID: { type: 'ref', ref: 'routes', required: true },
      Driver_ID: { type: 'ref', ref: 'drivers' },
      Remarks: { type: 'text', max: 300 },
    },
    snapshots: {
      Vehicle_No: { from: 'Vehicle_ID', ref: 'vehicles', field: 'Vehicle_No' },
      Route_Name: { from: 'Route_ID', ref: 'routes', field: 'Route_Name' },
      Driver_Name: { from: 'Driver_ID', ref: 'drivers', field: 'Driver_Name' },
      Employee_ID: { from: 'Driver_ID', ref: 'drivers', field: 'Employee_ID' }, // 30 Dec 2026
    },
  },
  budgets: {
    entity: 'budgets', path: 'budgets', perm: 'budgets', label: 'Budget', noStatus: true,
    uniqueTogether: [['Month', 'Branch', 'Category']],
    fields: {
      Month: { type: 'text', required: true, pattern: /^\d{4}-(0[1-9]|1[0-2])$/, patternMessage: 'month as YYYY-MM, e.g. 2027-01' },
      Branch: { type: 'text', max: 60 },
      Category: { type: 'enum', required: true, values: BUDGET_CATEGORIES },
      Budget_Amount: { type: 'number', required: true, min: 0, max: 1000000000 },
      Notes: { type: 'text', max: 300 },
    },
  },
  savings: {
    entity: 'savings', path: 'savings', perm: 'savings', label: 'Saving', noStatus: true,
    fields: {
      Issue: { type: 'text', required: true, max: 200, unique: true }, // 29 Dec 2026: no duplicate issues
      Action: { type: 'text', max: 300 },
      Owner: { type: 'text', max: 80 },
      Deadline: { type: 'date' },
      Expected_Saving: { type: 'number', min: 0, max: 100000000 },
      Actual_Saving: { type: 'number', min: 0, max: 100000000 },
      Status: { type: 'enum', values: ['Open', 'In progress', 'Done'], default: 'Open' },
      Remarks: { type: 'text', max: 500 },
    },
  },
  monthLocks: {
    entity: 'monthLocks', path: 'month-locks', perm: 'monthLocks', label: 'Month lock', noStatus: true,
    fields: {
      Month: { type: 'text', required: true, unique: true, pattern: /^\d{4}-(0[1-9]|1[0-2])$/, patternMessage: 'month as YYYY-MM, e.g. 2026-11' },
      Status: { type: 'enum', values: ['Locked', 'Open'], default: 'Locked' },
      Notes: { type: 'text', max: 300 },
    },
  },
  settings: {
    entity: 'settings', path: 'settings', perm: 'settings', label: 'Setting', noStatus: true,
    fields: {
      Setting_Key: { type: 'enum', required: true, unique: true, values: SETTING_KEYS },
      Setting_Value: { type: 'number', required: true, min: 0, max: 100000 },
      Notes: { type: 'text', max: 300 },
    },
  },
});

function yearsBetween(ymd, today) {
  if (!ymd) return '';
  const start = Date.parse(`${ymd}T00:00:00Z`);
  const end = Date.parse(`${today}T00:00:00Z`);
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return '';
  return Math.round(((end - start) / (365.25 * 24 * 3600 * 1000)) * 10) / 10;
}

module.exports = { MASTERS, yearsBetween, EXPENSE_CATEGORIES, FIXED_CATEGORIES, TYRE_POSITIONS, BUDGET_CATEGORIES, SETTING_KEYS };
