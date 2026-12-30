'use strict';

/**
 * Map of every Google Sheets tab the backend uses.
 *
 * Column names here MUST match row 1 of each tab exactly. The repository
 * reads the live header row and maps fields by name, so column ORDER in the
 * sheet does not matter, but spelling does.
 *
 * kind:
 *   'master'      – reference data (vehicles, drivers, …)
 *   'transaction' – one row per event
 *   'system'      – created and used only by the backend
 *   'report'      – calculated by the backend / formulas; never written by the API
 *
 * idPrefix / idPad: new IDs look like `${idPrefix}-${number padded to idPad}`,
 * matching the format already used in the sheet (e.g. VEH-0001).
 */

/** Columns the backend adds to every writable tab (appended at the right-hand end). */
const SYSTEM_COLUMNS = Object.freeze([
  'Created_At',
  'Created_By',
  'Updated_At',
  'Updated_By',
  'Is_Deleted',
  'Version',
]);

const TABS = Object.freeze({
  // ---------- Master data ----------
  vehicles: {
    tab: 'Vehicle_Master', kind: 'master', idColumn: 'Vehicle_ID', idPrefix: 'VEH', idPad: 4,
    columns: ['Vehicle_ID', 'Vehicle_No', 'Vehicle_Type', 'Fuel_Type', 'Capacity', 'Make_Model',
      'Registration_Date', 'Status', 'Vehicle_Ageing', 'Notes',
      // Added 22 Dec 2026 (after the system columns in the test sheet): over-fill check and expiry alerts.
      'Tank_Capacity', 'Insurance_Expiry', 'FC_Expiry', 'Permit_Expiry', 'PUC_Expiry', 'Road_Tax_Expiry',
      // Added 24 Dec 2026 (Fleet MIS, empty until filled): ownership, targets and fixed costs.
      'Ownership', 'Branch', 'Benchmark_KMPL', 'Monthly_Target_KM', 'Purchase_Date', 'Purchase_Cost',
      'EMI_Lease_Monthly', 'Insurance_Annual_Cost', 'Road_Tax_Annual_Cost', 'Permit_Annual_Cost',
      'Service_Interval_KM', 'Service_Interval_Days', // preventive service due alert
      // Added 28 Dec 2026: Yes = counted in Reports (MIS, alerts, cost reports); No = left out (cars, bikes …).
      'Include_In_MIS'],
  },
  drivers: {
    tab: 'Driver_Master', kind: 'master', idColumn: 'Driver_ID', idPrefix: 'DRV', idPad: 4,
    columns: ['Driver_ID', 'Employee_ID', 'Driver_Name', 'Mobile', 'License_No', 'License_Expiry',
      'Employment_Type', 'Status',
      // Added 24 Dec 2026 (Fleet MIS, empty until filled): employee cost per KM.
      'Joining_Date', 'Monthly_Salary', 'Monthly_Benefits',
      // 26 Dec 2026: bank account for the cleaning and food allowance payment sheets.
      'Bank_Acc_No',
      // 26 Dec 2026: Bus / Tanker / Gv / Car – the duty plan uses Bus drivers only.
      'Driver_Type'],
  },
  routes: {
    tab: 'Route_Master', kind: 'master', idColumn: 'Route_ID', idPrefix: 'RTE', idPad: 4,
    columns: ['Route_ID', 'Route_Name', 'From_Location', 'To_Location', 'Standard_KM', 'Route_Type', 'Status'],
  },
  vendors: {
    tab: 'Vendor_Master', kind: 'master', idColumn: 'Vendor_ID', idPrefix: 'VEN', idPad: 4,
    columns: ['Vendor_ID', 'Vendor_Name', 'Vendor_Category', 'Address', 'GSTIN', 'Status'],
  },
  fuelCards: {
    tab: 'Fuel_Card_Master', kind: 'master', idColumn: 'Card_ID', idPrefix: 'FCD', idPad: 4,
    columns: ['Card_ID', 'Card_Reference', 'Card_Type', 'Vehicle_ID', 'Vehicle_No', 'Status', 'Notes'],
  },
  users: {
    tab: 'User_Master', kind: 'master', idColumn: 'User_ID', idPrefix: 'USR', idPad: 4,
    // Profile and role only. Password hashes are NEVER stored in this workbook.
    columns: ['User_ID', 'Username', 'Display_Name', 'Role', 'Status', 'Email', 'Notes'],
  },
  otSlabs: {
    tab: 'OT_Slab_Master', kind: 'master', idColumn: 'Slab_ID', idPrefix: 'OT', idPad: 3,
    columns: ['Slab_ID', 'OT_Category', 'From_Hours', 'To_Hours', 'Rate_Type', 'OT_Rate', 'Currency',
      'Effective_From', 'Effective_To', 'Status', 'Remarks'],
  },

  // ---------- Transactions ----------
  trips: {
    tab: 'Trip_Transactions', dateColumn: 'Trip_Date', kind: 'transaction', idColumn: 'Trip_ID', idPrefix: 'TRP', idPad: 6,
    columns: ['Trip_ID', 'Trip_Date', 'Vehicle_No', 'Driver_Name', 'Route_Name', 'Start_KM', 'Closing_KM',
      'Total_KM', 'Trip_Type', 'Employees_Travelled',
      'Seating_Capacity', 'Load_Status', // server-filled: seats from the vehicle master, Overloaded / Within capacity
      'Start_Time', 'End_Time',
      'Shift', 'Factory_Reach_Time', 'Arrival_Status', // server-filled: Morning/Evening, 24-hour HH:MM, On time / Late
      'Driver_ID', 'Vehicle_ID', 'Route_ID', 'Entered_By_User_ID', 'Entry_Timestamp', 'Remarks',
      'Empty_KM'], // 24 Dec 2026: KM run without passengers (dead KM %), optional
  },
  fuel: {
    tab: 'Fuel_Transactions', dateColumn: 'Transaction_Date', kind: 'transaction', idColumn: 'Fuel_ID', idPrefix: 'FUL', idPad: 6,
    columns: ['Vendor_ID', 'Bunk_Vendor_Name', 'Fuel_ID', 'Fuel_Card_ID', 'Transaction_Date', 'Driver_ID',
      'Driver_Name', 'Vehicle_ID', 'Vehicle_No', 'Vehicle_Type', 'Odometer_KM', 'Product_Type', 'Quantity',
      'Rate_Per_Unit', 'Total_Amount', 'Invoice_Receipt_No', 'Attachment_URL', 'Entered_By_User_ID', 'Remarks',
      'Full_Tank'], // 24 Dec 2026: Yes / No – full-to-full KM per litre
  },
  maintenance: {
    tab: 'Maintenance_Transactions', dateColumn: 'Maintenance_Date', kind: 'transaction', idColumn: 'Maintenance_ID', idPrefix: 'MNT', idPad: 6,
    columns: ['Maintenance_ID', 'Maintenance_Date', 'Bill_No', 'Bill_Date', 'Vendor_ID', 'Vendor_Name',
      'Vehicle_ID', 'Vehicle_No', 'Odometer_KM', 'Driver_ID', 'Driver_Name', 'Work_Category',
      'Work_Description', 'Spare_Amount', 'Labour_Amount', 'Other_Amount', 'Total_Amount', 'Attachment_URL',
      'Entered_By_User_ID', 'Remarks',
      // 24 Dec 2026: Preventive / Breakdown and workshop days (downtime, availability).
      'Service_Type', 'Workshop_In', 'Workshop_Out',
      // 27 Dec 2026: job card approval (Approvals › Maintenance job cards)
      'Approval_Status', 'Approved_By', 'Approved_At', 'Approval_Comment'],
  },
  fastag: {
    tab: 'FASTag_Transactions', dateColumn: 'Transaction_Date', kind: 'transaction', idColumn: 'FASTag_Transaction_ID', idPrefix: 'FTG', idPad: 6,
    columns: ['FASTag_Transaction_ID', 'Transaction_Date', 'Vehicle_ID', 'Vehicle_No_Snapshot', 'FASTag_Card_ID',
      'Plaza_Name', 'Plaza_Location', 'Lane_ID', 'Toll_Amount', 'Transaction_Reference', 'Transaction_Status',
      'Entered_By_User_ID', 'Remarks'],
  },
  food: {
    tab: 'Food_Allowance', dateColumn: 'Allowance_Date', kind: 'transaction', idColumn: 'Food_ID', idPrefix: 'FOD', idPad: 6,
    columns: ['Food_ID', 'Allowance_Date', 'Driver_ID', 'Driver_Name', 'Employee_No', 'Vehicle_ID', 'Vehicle_No',
      'Allocation_Type', 'Route_ID', 'Purpose_Of_Work', 'Allowance_Amount', 'Entered_By_User_ID', 'Remarks'],
  },
  cleaning: {
    tab: 'Cleaning_Transactions', dateColumn: 'Cleaning_Date', kind: 'transaction', idColumn: 'Cleaning_ID', idPrefix: 'CLN', idPad: 6,
    columns: ['Cleaning_ID', 'Cleaning_Date', 'Vehicle_ID', 'Vehicle_No', 'Driver_ID', 'Driver_Name', 'Route_ID', 'Route_Name',
      'Cleaning_Status', 'Alcohol_Check', 'Uniform_Check', 'Eligible', 'Entered_By_User_ID', 'Remarks'],
  },
  overtime: {
    tab: 'OT_Transactions', dateColumn: 'OT_Date', kind: 'transaction', idColumn: 'OT_ID', idPrefix: 'OTX', idPad: 6,
    columns: ['OT_ID', 'OT_Date', 'OT_Category', 'Driver_ID', 'Driver_Name', 'Vehicle_ID', 'Vehicle_No',
      'Purpose_Conference_Name', 'From_Location', 'To_Location', 'Duty_Start_DateTime', 'Duty_End_DateTime',
      'Normal_Duty_Hours', 'Actual_Duty_Hours', 'Eligible_OT_Hours', 'Applied_Slab_ID', 'Applied_Rate',
      'Calculated_OT_Amount', 'Entered_By_User_ID', 'Remarks',
      // Phase 5 (added after the system columns): what the rule needs, and the approval.
      // Duty_Start/End and the *_Hours columns are not used – OT here is per trip / load / meal, not per hour.
      'Quantity', 'Trip_KM', 'Start_Time', 'Back_Time', 'Day_Salary',
      'Approval_Status', 'Approved_By', 'Approved_At', 'Approval_Comment',
      // 23 Dec 2026: odometer at the start and end of the OT duty (Trip_KM = End − Start).
      'Start_KM', 'End_KM'],
  },

  // ---------- Bus allocation and duty plan (26 Dec 2026) ----------
  busAllocations: {
    tab: 'Bus_Allocations', kind: 'transaction', idColumn: 'Allocation_ID', idPrefix: 'BAL', idPad: 6, dateColumn: 'Allocation_Date',
    // Which bus runs which route (and, optionally, with which driver) on a date. Buses only.
    columns: ['Allocation_ID', 'Allocation_Date', 'Vehicle_ID', 'Vehicle_No', 'Route_ID', 'Route_Name', 'Driver_ID', 'Driver_Name', 'Employee_ID', 'Remarks'],
  },
  duties: {
    tab: 'Duty_Allocations', kind: 'transaction', idColumn: 'Duty_ID', idPrefix: 'DTY', idPad: 6, dateColumn: 'Duty_Date',
    // Saved weekly duty plan: scrap loadman lunch, Friday Namaz, evening warehouse pickup (GRT WH / IW WH).
    columns: ['Duty_ID', 'Duty_Date', 'Duty', 'Slot', 'Driver_ID', 'Driver_Name', 'Vehicle_No', 'Priority', 'Reason', 'Remarks'],
  },

  // ---------- Driver salary (29 Dec 2026) ----------
  // One row per driver per month from the salary registers: Fixed Gross and Earned (fixed) Gross, without OT,
  // bonus or incentive (OT and food are counted on their own in Fleet MIS). Read by Fleet MIS only (Super Admin, Admin).
  driverSalary: {
    tab: 'Driver_Salary', kind: 'master', idColumn: 'Salary_ID', idPrefix: 'SAL', idPad: 5,
    columns: ['Salary_ID', 'Salary_Month', 'Driver_ID', 'Employee_ID', 'Driver_Name', 'Fixed_Gross', 'Earned_Gross', 'Notes'],
  },

  // ---------- Fleet MIS registers (24 Dec 2026) ----------
  otherExpenses: {
    tab: 'Other_Expenses', kind: 'transaction', idColumn: 'Expense_ID', idPrefix: 'OEX', idPad: 6, dateColumn: 'Expense_Date',
    // Insurance, road tax, permit, EMI, parking, fines, allowances… A yearly bill is spread over Spread_Months.
    columns: ['Expense_ID', 'Expense_Date', 'Vehicle_ID', 'Vehicle_No', 'Category', 'Cost_Type', 'Amount', 'Spread_Months',
      'Bill_No', 'Paid_To', 'Remarks'],
  },
  tyres: {
    tab: 'Tyre_Register', kind: 'master', idColumn: 'Tyre_ID', idPrefix: 'TYR', idPad: 5,
    columns: ['Tyre_ID', 'Serial_No', 'Brand', 'Size', 'Vehicle_ID', 'Vehicle_No', 'Position', 'Fitted_Date', 'Fitted_KM',
      'Removed_Date', 'Removed_KM', 'Tyre_Cost', 'Retread_Count', 'Retread_Cost', 'Status', 'Remarks'],
  },
  accidents: {
    tab: 'Accident_Register', kind: 'transaction', idColumn: 'Accident_ID', idPrefix: 'ACC', idPad: 5, dateColumn: 'Accident_Date',
    columns: ['Accident_ID', 'Accident_Date', 'Vehicle_ID', 'Vehicle_No', 'Driver_ID', 'Driver_Name', 'Location', 'Description',
      'Repair_Cost', 'Third_Party_Cost', 'Claim_Status', 'Claim_Amount', 'Remarks'],
  },
  budgets: {
    tab: 'Budget_Master', kind: 'master', idColumn: 'Budget_ID', idPrefix: 'BUD', idPad: 5,
    columns: ['Budget_ID', 'Month', 'Branch', 'Category', 'Budget_Amount', 'Notes'],
  },
  savings: {
    tab: 'Savings_Tracker', kind: 'master', idColumn: 'Saving_ID', idPrefix: 'SAV', idPad: 4,
    columns: ['Saving_ID', 'Issue', 'Action', 'Owner', 'Deadline', 'Expected_Saving', 'Actual_Saving', 'Status', 'Remarks'],
  },
  monthLocks: {
    tab: 'Month_Locks', kind: 'master', idColumn: 'Lock_ID', idPrefix: 'LCK', idPad: 4,
    // A month with Status = Locked accepts no new entry, edit or delete in any daily entry or expense tab.
    columns: ['Lock_ID', 'Month', 'Status', 'Notes'],
  },
  bills: {
    tab: 'Monthly_Bills', kind: 'master', idColumn: 'Bill_ID', idPrefix: 'BIL', idPad: 5,
    // 27 Dec 2026: one bill per data entry module per month; Manager – Fleet → Sr. Manager – Admin → Head – Factory & WH.
    // Stage: L1 | L2 | L3 | Approved | Rejected. While sent (L1–L3) or Approved, that module-month cannot be changed.
    columns: ['Bill_ID', 'Module', 'Month', 'Stage', 'Entries', 'Amount', 'Submitted_By', 'Submitted_At',
      'L1_By', 'L1_At', 'L1_Comment', 'L2_By', 'L2_At', 'L2_Comment', 'L3_By', 'L3_At', 'L3_Comment',
      'Rejected_By', 'Rejected_At', 'Rejected_Level', 'Reject_Reason', 'Notes'],
  },
  // ---------- SMS (29 Dec 2026): OpenSMS gateway – bus breakdown and alternate bus messages ----------
  smsLog: {
    tab: 'SMS_Log', kind: 'master', idColumn: 'SMS_ID', idPrefix: 'SMS', idPad: 6,
    // One row per message to one person. Status: queued (in OTMS) → pending / scheduled (at the phone) → sent / failed /
    // unconfirmed / cancelled; or expired / duplicate / test-skipped (never sent). Job_ID = the OpenSMS id.
    columns: ['SMS_ID', 'Event_ID', 'Kind', 'Template_ID', 'Recipient_Name', 'Recipient_No', 'Sent_To', 'Message', 'Parts', 'Mode',
      'Status', 'Job_ID', 'Attempts', 'Error_Code', 'Error_Label', 'Retryable', 'Delivery_Status', 'Queued_At', 'Submitted_At',
      'Status_At', 'Last_Checked', 'Retry_Of', 'Dedupe_Key', 'Requested_By'],
  },
  smsTemplates: {
    tab: 'SMS_Templates', kind: 'master', idColumn: 'Template_ID', idPrefix: 'SMT', idPad: 3,
    columns: ['Template_ID', 'Template_Name', 'Event_Type', 'Body', 'Status', 'Notes'],
  },
  transportEmployees: {
    tab: 'Transport_Employees', kind: 'master', idColumn: 'Staff_ID', idPrefix: 'TEM', idPad: 5,
    // Employees who use the company bus: their mobile and the place (route) they board – who to tell when a bus breaks down.
    columns: ['Staff_ID', 'Employee_No', 'Employee_Name', 'Mobile', 'Route_Place', 'Phone_Call_Needed', 'User_Type', 'Status', 'Notes'],
  },
  breakdowns: {
    tab: 'Breakdown_Events', kind: 'master', idColumn: 'Event_ID', idPrefix: 'BRK', idPad: 5,
    columns: ['Event_ID', 'Event_Date', 'Event_Time', 'Shift', 'Vehicle_ID', 'Vehicle_No', 'Route_Places', 'Reason', 'Location',
      'Alt_Vehicle_ID', 'Alt_Vehicle_No', 'Expected_Time', 'Status', 'Recipients', 'SMS_Queued', 'Notes'],
  },
  entryDocs: {
    tab: 'Entry_Documents', kind: 'master', idColumn: 'Doc_ID', idPrefix: 'DOC', idPad: 5,
    // 28 Dec 2026: photocopies attached to each Maintenance / Overtime / Cleaning / Food entry (required from the form).
    // The file itself is in OTMS storage (File_ID). One row per entry and file; a daily cleaning sheet shares one file.
    // Doc_Type: bill | entry-pass | gate-register | gps | alcohol-report
    columns: ['Doc_ID', 'Module', 'Entry_ID', 'Entry_Date', 'Doc_Type', 'File_Name', 'File_ID', 'Mime_Type', 'Size_KB', 'Notes'],
  },
  settings: {
    tab: 'App_Settings', kind: 'master', idColumn: 'Setting_ID', idPrefix: 'SET', idPad: 3,
    // Alert limits (kmplBelowPct, costAbovePct, idleDays, deadKmPct, docDays, repeatRepairDays, odometerGapKm, serviceDueDays).
    columns: ['Setting_ID', 'Setting_Key', 'Setting_Value', 'Notes'],
  },

  // ---------- Reports (read-only through the API) ----------
  cleaningSummary: {
    tab: 'Cleaning_Monthly_Summary', kind: 'report', idColumn: null,
    // Written by "Save to sheet" on the Cleaning screen (one block of rows per month).
    columns: ['Month', 'Driver_ID', 'Employee_ID', 'Driver_Name', 'Days_Checked', 'Cleaning_OK_Days', 'Alcohol_OK_Days',
      'Uniform_OK_Days', 'Eligible_Days', 'Working_Days', 'Monthly_Fixed_Amount', 'Daily_Rate', 'Payable_Amount', 'Generated_At'],
  },
  cleaningMonths: {
    tab: 'Cleaning_Working_Days', kind: 'master', idColumn: 'Month', idStrategy: 'provided',
    columns: ['Month', 'Working_Days', 'Fixed_Amount', 'Notes'],
  },

  // ---------- System tabs (to be added to the spreadsheet) ----------
  counters: {
    tab: 'Counters', kind: 'system', idColumn: 'Counter_Key',
    columns: ['Counter_Key', 'Prefix', 'Next_Number', 'Pad_Length', 'Updated_At'],
  },
  auditLog: {
    tab: 'Audit_Log', kind: 'system', idColumn: 'Audit_ID',
    columns: ['Audit_ID', 'Timestamp', 'User_ID', 'Action', 'Entity', 'Record_ID', 'Before_JSON',
      'After_JSON', 'Request_ID'],
  },
  approvals: {
    // The tab is itself a history, so its own inserts are not copied into Audit_Log.
    tab: 'Approvals', kind: 'system', idColumn: 'Approval_ID', idPrefix: 'APR', idPad: 6, audit: false,
    columns: ['Approval_ID', 'Entity', 'Record_ID', 'Requested_By', 'Requested_At', 'Status', 'Decided_By',
      'Decided_At', 'Comment'],
  },

  // ---------- Login data: SEPARATE "OTMS Auth" spreadsheet (store: 'auth') ----------
  // Shared ONLY with the service account. Never with people.
  // Both tabs also carry the six system columns. Changes are not copied into
  // Audit_Log row by row; the auth service logs login events instead.
  credentials: {
    tab: 'Credentials', kind: 'system', store: 'auth', audit: false,
    idColumn: 'User_ID', idStrategy: 'provided',
    columns: ['User_ID', 'Password_Hash', 'Password_Updated_At', 'Must_Change_Password', 'Failed_Attempts',
      'Locked_Until', 'Last_Login_At',
      // 25 Dec 2026: a one-time code typed here by the owner of this private sheet (forgotten password, new user).
      // Signing in with it once replaces the password with it, wipes it, and forces a new password at once.
      'Reset_Code'],
  },
  sessions: {
    tab: 'Sessions', kind: 'system', store: 'auth', audit: false,
    idColumn: 'Session_ID', idStrategy: 'uuid',
    columns: ['Session_ID', 'User_ID', 'Token_Hash', 'Previous_Token_Hash', 'Rotated_At', 'Expires_At',
      'Revoked_At', 'Revoke_Reason', 'Auth_Method', 'User_Agent', 'IP_Address'],
  },
});

function getTab(entity) {
  const def = TABS[entity];
  if (!def) throw new Error(`Unknown entity "${entity}"`);
  return def;
}

module.exports = { TABS, SYSTEM_COLUMNS, getTab };
