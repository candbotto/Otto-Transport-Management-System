/**
 * Screen definitions for the master-data pages. The server applies the real
 * rules (masters.config.js on the backend); these only drive the forms/tables.
 *
 * Form field types: text | upper | number | date | status | suggest | vehicle | textarea | choice
 *   choice  – one of `values` (3 or fewer show as buttons), with "Not set"
 *   suggest – free text with suggestions taken from values already used
 *   vehicle – pick from active vehicles
 * `expiry` – a date column shown as Valid / Expiring / Expired, with a filter.
 */
export const MASTER_SCREENS = {
  vehicles: {
    path: 'vehicles', perm: 'vehicles', title: 'Vehicles', singular: 'vehicle', idField: 'Vehicle_ID', nameField: 'Vehicle_No',
    columns: [
      { key: 'Vehicle_ID', label: 'ID' },
      { key: 'Vehicle_No', label: 'Vehicle No', strong: true },
      { key: 'Vehicle_Type', label: 'Type' },
      { key: 'Fuel_Type', label: 'Fuel' },
      { key: 'Capacity', label: 'Seats' },
      { key: 'Make_Model', label: 'Make / model' },
      { key: 'Vehicle_Ageing', label: 'Age', num: true, suffix: ' yrs' },
      { key: 'FC_Expiry', label: 'FC', date: true, expiry: true },
      { key: 'Insurance_Expiry', label: 'Insurance', date: true, expiry: true },
      { key: 'Permit_Expiry', label: 'Permit', date: true, expiry: true },
      { key: 'PUC_Expiry', label: 'PUC', date: true, expiry: true },
      { key: 'Road_Tax_Expiry', label: 'Road tax', date: true, expiry: true },
      { key: 'Status', label: 'Status', status: true },
    ],
    fields: [
      { key: 'Vehicle_No', label: 'Vehicle number', type: 'upper', required: true, max: 20, hint: 'e.g. TN 01 AB 1234' },
      { key: 'Vehicle_Type', label: 'Vehicle type', type: 'suggest', max: 50 },
      { key: 'Fuel_Type', label: 'Fuel type', type: 'suggest', max: 30 },
      { key: 'Capacity', label: 'Seating capacity', type: 'text', max: 10, hint: 'Seats, e.g. 55 or 55+1 (seats + driver)' },
      { key: 'Make_Model', label: 'Make / model', type: 'text', max: 100 },
      { key: 'Registration_Date', label: 'Registration date', type: 'date', hint: 'Vehicle age is worked out from this.' },
      { key: 'Tank_Capacity', label: 'Fuel tank size (litres)', type: 'number', min: 1, max: 2000, step: 1, hint: 'A fill above this is flagged in Reports.' },
      { key: 'Insurance_Expiry', label: 'Insurance expiry', type: 'date' },
      { key: 'FC_Expiry', label: 'FC expiry', type: 'date' },
      { key: 'Permit_Expiry', label: 'Permit expiry', type: 'date' },
      { key: 'PUC_Expiry', label: 'PUC (pollution) expiry', type: 'date' },
      { key: 'Road_Tax_Expiry', label: 'Road tax expiry', type: 'date' },
      // Fleet MIS (optional – fill when available): used for cost per KM, targets and alerts in Reports.
      { key: 'Ownership', label: 'Ownership', type: 'choice', values: ['Own', 'Leased', 'Hired'] },
      { key: 'Branch', label: 'Branch / site', type: 'suggest', max: 60 },
      { key: 'Benchmark_KMPL', label: 'Benchmark KM per litre', type: 'number', min: 0.5, max: 50, step: 0.1, hint: 'Expected mileage – used for excess fuel and low-mileage alerts.' },
      { key: 'Monthly_Target_KM', label: 'Monthly target KM', type: 'number', min: 0, max: 100000, step: 1, hint: 'For KM utilization %.' },
      { key: 'Purchase_Date', label: 'Purchase date', type: 'date' },
      { key: 'Purchase_Cost', label: 'Purchase cost (₹)', type: 'number', min: 0, step: 1 },
      { key: 'EMI_Lease_Monthly', label: 'EMI / lease / hire per month (₹)', type: 'number', min: 0, step: 1, hint: 'Fixed cost each month.' },
      { key: 'Insurance_Annual_Cost', label: 'Insurance per year (₹)', type: 'number', min: 0, step: 1, hint: 'Spread evenly over 12 months.' },
      { key: 'Road_Tax_Annual_Cost', label: 'Road tax per year (₹)', type: 'number', min: 0, step: 1, hint: 'Spread evenly over 12 months.' },
      { key: 'Permit_Annual_Cost', label: 'Permit per year (₹)', type: 'number', min: 0, step: 1, hint: 'Spread evenly over 12 months.' },
      { key: 'Status', label: 'Status', type: 'status' },
      { key: 'Notes', label: 'Notes', type: 'textarea', max: 500 },
    ],
  },
  drivers: {
    path: 'drivers', perm: 'drivers', title: 'Drivers', singular: 'driver', idField: 'Driver_ID', nameField: 'Driver_Name',
    expiry: { key: 'License_Expiry', label: 'Licence' },
    columns: [
      { key: 'Driver_ID', label: 'ID' },
      { key: 'Driver_Name', label: 'Name', strong: true },
      { key: 'Employee_ID', label: 'Employee ID' },
      { key: 'Mobile', label: 'Mobile' },
      { key: 'License_No', label: 'Licence No' },
      { key: 'License_Expiry', label: 'Licence expiry', date: true, expiry: true },
      { key: 'Employment_Type', label: 'Employment' },
      { key: 'Status', label: 'Status', status: true },
    ],
    fields: [
      { key: 'Driver_Name', label: 'Driver name', type: 'text', required: true, max: 100 },
      { key: 'Employee_ID', label: 'Employee ID', type: 'upper', max: 30 },
      { key: 'Mobile', label: 'Mobile number', type: 'text', max: 16, inputmode: 'tel', hint: '10-digit Indian mobile' },
      { key: 'License_No', label: 'Driving licence number', type: 'upper', max: 30 },
      { key: 'License_Expiry', label: 'Licence expiry', type: 'date' },
      { key: 'Employment_Type', label: 'Employment type', type: 'suggest', max: 30 },
      // Fleet MIS (optional – fill when available): employee cost per KM in Reports.
      { key: 'Joining_Date', label: 'Joining date', type: 'date' },
      { key: 'Monthly_Salary', label: 'Monthly salary (₹)', type: 'number', min: 0, step: 1 },
      { key: 'Monthly_Benefits', label: 'Monthly benefits – PF, ESI, bonus share (₹)', type: 'number', min: 0, step: 1 },
      { key: 'Status', label: 'Status', type: 'status' },
    ],
  },
  routes: {
    path: 'routes', perm: 'routes', title: 'Routes', singular: 'route', idField: 'Route_ID', nameField: 'Route_Name',
    columns: [
      { key: 'Route_ID', label: 'ID' },
      { key: 'Route_Name', label: 'Route', strong: true },
      { key: 'From_Location', label: 'From' },
      { key: 'To_Location', label: 'To' },
      { key: 'Standard_KM', label: 'Standard KM', num: true },
      { key: 'Route_Type', label: 'Type' },
      { key: 'Status', label: 'Status', status: true },
    ],
    fields: [
      { key: 'Route_Name', label: 'Route name', type: 'text', required: true, max: 150 },
      { key: 'From_Location', label: 'From', type: 'suggest', max: 100 },
      { key: 'To_Location', label: 'To', type: 'suggest', max: 100 },
      { key: 'Standard_KM', label: 'Standard distance (KM)', type: 'number', min: 0, max: 10000, step: 0.1 },
      { key: 'Route_Type', label: 'Route type', type: 'suggest', max: 50 },
      { key: 'Status', label: 'Status', type: 'status' },
    ],
  },
  vendors: {
    path: 'vendors', perm: 'vendors', title: 'Vendors', singular: 'vendor', idField: 'Vendor_ID', nameField: 'Vendor_Name',
    columns: [
      { key: 'Vendor_ID', label: 'ID' },
      { key: 'Vendor_Name', label: 'Vendor', strong: true },
      { key: 'Vendor_Category', label: 'Category' },
      { key: 'GSTIN', label: 'GSTIN' },
      { key: 'Address', label: 'Address' },
      { key: 'Status', label: 'Status', status: true },
    ],
    fields: [
      { key: 'Vendor_Name', label: 'Vendor name', type: 'text', required: true, max: 150 },
      { key: 'Vendor_Category', label: 'Category', type: 'suggest', max: 50, hint: 'e.g. fuel bunk, workshop, tyres' },
      { key: 'GSTIN', label: 'GSTIN', type: 'upper', max: 15, hint: '15 characters, optional' },
      { key: 'Address', label: 'Address', type: 'textarea', max: 300 },
      { key: 'Status', label: 'Status', type: 'status' },
    ],
  },
  'fuel-cards': {
    path: 'fuel-cards', perm: 'fuelCards', title: 'Fuel cards', singular: 'fuel card', idField: 'Card_ID', nameField: 'Card_Reference',
    columns: [
      { key: 'Card_ID', label: 'ID' },
      { key: 'Card_Reference', label: 'Card reference', strong: true },
      { key: 'Card_Type', label: 'Type' },
      { key: 'Vehicle_No', label: 'Vehicle no on card' },
      { key: 'Status', label: 'Status', status: true },
    ],
    fields: [
      { key: 'Card_Reference', label: 'Card reference', type: 'upper', required: true, max: 40, hint: 'Fleet card reference only. Never a bank card number or PIN.' },
      { key: 'Card_Type', label: 'Card type', type: 'suggest', max: 30 },
      { key: 'Vehicle_ID', label: 'Vehicle no printed on the card', type: 'vehicle', hint: 'For reference only – cards are a pool: any GV can use any card on outstation trips. Buses never use cards.' },
      { key: 'Status', label: 'Status', type: 'status' },
      { key: 'Notes', label: 'Notes', type: 'textarea', max: 500 },
    ],
  },
};
