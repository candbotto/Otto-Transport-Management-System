import { docButtons } from './entry.docs.js';
import { h, formatDate, formatDateTime, formatNumber } from '../core/dom.js';
import { api } from '../core/api.js';
import { auth } from '../core/auth.js';
import { dialog } from '../core/dialog.js';
import { money, toast } from './expense.parts.js';

/**
 * "View": every entry's full details, read-only, from any list (Trips, Cleaning checks, Overtime, Fuel,
 * Maintenance, FASTag, Food allowance). Shows who entered it and when, and who changed it last.
 * Super Admin / Admin / Manager also get the entry's change history from the audit log.
 */
const date = (v) => (v ? formatDate(String(v).slice(0, 10)) : '');
const dateTime = (v) => {
  if (!v) return '';
  const s = String(v);
  return /T\d{2}:\d{2}/.test(s) ? `${formatDate(s.slice(0, 10))} ${s.slice(11, 16)}` : formatDate(s.slice(0, 10));
};
const num = (v) => (v === '' || v === null || v === undefined ? '' : formatNumber(Number(v)));
const rupees = (v) => (v === '' || v === null || v === undefined ? '' : money(Number(v)));

// [label, key or (record) => value, formatter]
const MODULES = {
  trips: { title: 'Trip', id: 'Trip_ID', fields: [
    ['Trip ID', 'Trip_ID'], ['Date', 'Trip_Date', date], ['Shift', 'Shift'], ['Vehicle', 'Vehicle_No'], ['Driver', 'Driver_Name'],
    ['Trip type', 'Trip_Type'], ['Route', 'Route_Name'], ['Start KM', 'Start_KM', num], ['Closing KM', 'Closing_KM', num],
    ['Distance (KM)', 'Total_KM', num], ['Passengers', 'Employees_Travelled', num], ['Seats', 'Seating_Capacity'],
    ['Load status', 'Load_Status'], ['Start time', 'Start_Time'], ['End time', 'End_Time'],
    ['Factory reach time', 'Factory_Reach_Time'], ['Arrival status', 'Arrival_Status'], ['Remarks', 'Remarks'],
  ] },
  cleaning: { title: 'Cleaning check', id: 'Cleaning_ID', fields: [
    ['Check ID', 'Cleaning_ID'], ['Date', 'Cleaning_Date', date], ['Vehicle', 'Vehicle_No'], ['Driver', 'Driver_Name'],
    ['Route', 'Route_Name'], ['Cleaning status', 'Cleaning_Status'], ['Alcohol check', 'Alcohol_Check'], ['Uniform', 'Uniform_Check'],
    ['Result', (r) => (String(r.Eligible).toUpperCase() === 'TRUE' || r.Eligible === true ? 'Eligible (all OK)' : 'Not eligible')], ['Remarks', 'Remarks'],
  ] },
  overtime: { title: 'Overtime', id: 'OT_ID', fields: [
    ['OT No', 'OT_ID'], ['OT date', 'OT_Date', date], ['Driver', 'Driver_Name'], ['Emp Id', 'Employee_ID'], ['Vehicle', 'Vehicle_No'],
    ['Start KM', 'Start_KM', num], ['End KM', 'End_KM', num], ['Distance (KM)', 'Trip_KM', num], ['Purpose', 'Purpose_Conference_Name'],
    ['In time', 'Start_Time'], ['Out time', 'Back_Time'], ['OT rule', (r) => [r.Applied_Slab_ID, r.OT_Category].filter(Boolean).join(' – ')],
    ['Trips / loads / meals', 'Quantity', num], ['Day salary', 'Day_Salary', rupees], ['Rate', 'Applied_Rate', rupees],
    ['Amount', 'Calculated_OT_Amount', rupees], ['Approval', 'Approval_Status'], ['Decided by', 'Approved_By', 'user'],
    ['Decided at', 'Approved_At', dateTime], ['Approval comment', 'Approval_Comment'], ['Remarks', 'Remarks'],
  ] },
  fuel: { title: 'Fuel fill', id: 'Fuel_ID', fields: [
    ['Fuel ID', 'Fuel_ID'], ['Date', 'Transaction_Date', date], ['Card no', 'Card_Ref'], ['Vehicle', 'Vehicle_No'],
    ['Vehicle type', 'Vehicle_Type'], ['Driver', 'Driver_Name'], ['Bunk', 'Bunk_Vendor_Name'], ['Product', 'Product_Type'],
    ['Litres', 'Quantity', num], ['Rate per litre', 'Rate_Per_Unit', rupees], ['Amount', 'Total_Amount', rupees],
    ['Odometer KM', 'Odometer_KM', num], ['Bill / receipt no', 'Invoice_Receipt_No'], ['Remarks', 'Remarks'],
  ] },
  maintenance: { title: 'Maintenance bill', id: 'Maintenance_ID', fields: [
    ['Bill ID', 'Maintenance_ID'], ['Date', 'Maintenance_Date', date], ['Bill no', 'Bill_No'], ['Bill date', 'Bill_Date', date],
    ['Vendor', 'Vendor_Name'], ['Vehicle', 'Vehicle_No'], ['Driver', 'Driver_Name'], ['Odometer KM', 'Odometer_KM', num],
    ['Work category', 'Work_Category'], ['Work done', 'Work_Description'], ['Spares', 'Spare_Amount', rupees],
    ['Labour', 'Labour_Amount', rupees], ['Other', 'Other_Amount', rupees], ['Total bill amount', 'Total_Amount', rupees], ['Remarks', 'Remarks'],
  ] },
  fastag: { title: 'FASTag transaction', id: 'FASTag_Transaction_ID', fields: [
    ['ID', 'FASTag_Transaction_ID'], ['Date and time', 'Transaction_Date', dateTime], ['Vehicle', 'Vehicle_No_Snapshot'],
    ['Type', 'Transaction_Status'], ['Plaza', 'Plaza_Name'], ['Plaza location', 'Plaza_Location'], ['Lane', 'Lane_ID'],
    ['Amount', 'Toll_Amount', rupees], ['Bank transaction ID', (r) => (String(r.Transaction_Reference || '').startsWith('MANUAL-') ? 'Typed in (no bank ID)' : r.Transaction_Reference)],
    ['Remarks', 'Remarks'],
  ] },
  food: { title: 'Food allowance', id: 'Food_ID', fields: [
    ['ID', 'Food_ID'], ['Date', 'Allowance_Date', date], ['Driver', 'Driver_Name'], ['Emp no', 'Employee_No'], ['Vehicle', 'Vehicle_No'],
    ['Allowance type', 'Allocation_Type'], ['Purpose', 'Purpose_Of_Work'], ['Amount', 'Allowance_Amount', rupees], ['Remarks', 'Remarks'],
  ] },
};

// Who is who: display names, loaded once per session.
let namesPromise = null;
const SYSTEM = { IMPORT: 'Imported from the old sheets', 'DOC-SYNC': 'Reminder sheet sync', 'DOC-IMPORT': 'Reminder sheet import', 'CARD-SETUP': 'Card setup', CLEANUP: 'Clean-up', TEST: 'Test' };
async function nameOf(id) {
  if (!id) return '';
  if (SYSTEM[id]) return SYSTEM[id];
  if (!namesPromise) namesPromise = api.get('/api/v1/users/names').then((list) => new Map(list.map((u) => [u.id, u.name]))).catch(() => new Map());
  const names = await namesPromise;
  return names.get(id) || id;
}

async function historyTable(id) {
  const res = await api.get(`/api/v1/audit?record=${encodeURIComponent(id)}&pageSize=50`, { full: true });
  if (!res.data.length) return h('p', { class: 's' }, 'No changes recorded.');
  return h('div', { class: 'tbl-wrap scroll' }, h('table', {},
    h('thead', {}, h('tr', {}, ['When', 'Who', 'What', 'Changes'].map((x) => h('th', {}, x)))),
    h('tbody', {}, res.data.map((a) => h('tr', {},
      h('td', { class: 'nowrap' }, formatDateTime(a.Timestamp)), h('td', {}, a.User_Name),
      h('td', {}, { CREATE: 'Added', UPDATE: 'Changed', DELETE: 'Deleted', UPDATE_MANY: 'Approval / bulk change' }[a.Action] || a.Action),
      h('td', { class: 's' }, a.Action === 'UPDATE' && a.changes.length
        ? a.changes.map((c) => h('div', {}, h('b', {}, c.field.replace(/_/g, ' ')), `: ${c.before === '' ? '—' : c.before} → ${c.after === '' ? '—' : c.after}`))
        : '—'))))));
}

/** Opens the details of one entry. `module` is a key of MODULES; `record` the row as the list shows it. */
export async function viewEntry(module, record) {
  const cfg = MODULES[module];
  if (!cfg || !record) return;
  const value = (f, how) => {
    const raw = typeof f === 'function' ? f(record) : record[f];
    if (raw === null || raw === undefined || raw === '') return '';
    return typeof how === 'function' ? how(raw) : String(raw);
  };
  const rows = [];
  for (const [label, key, how] of cfg.fields) {
    const v = how === 'user' ? await nameOf(record[key]) : value(key, how);
    if (v !== '') rows.push(h('tr', {}, h('th', {}, label), h('td', {}, v)));
  }
  const enteredBy = await nameOf(record.Entered_By_User_ID || record.Created_By);
  const changedBy = await nameOf(record.Updated_By);
  const changed = record.Updated_At && record.Updated_At !== record.Created_At;
  const footer = h('div', { class: 'view-meta' },
    h('div', {}, h('b', {}, 'Entered by: '), enteredBy || '—', record.Created_At ? ` · ${formatDateTime(record.Created_At)}` : ''),
    changed ? h('div', {}, h('b', {}, 'Last changed by: '), changedBy || '—', ` · ${formatDateTime(record.Updated_At)}`) : null,
    record.Version ? h('div', { class: 's' }, `Saved ${record.Version} time${Number(record.Version) === 1 ? '' : 's'}`) : null);
  const historyBox = h('div', {});
  // Attached copies (Maintenance / Overtime / Cleaning / Food – 28 Dec 2026).
  let docsList = null;
  if (['maintenance', 'overtime', 'cleaning', 'food'].includes(module)) {
    const docs = await api.get(`/api/v1/entry-docs/${module}/${encodeURIComponent(record[cfg.id])}`).catch(() => null);
    if (docs) {
      docsList = h('div', { class: 'view-docs' }, h('h3', {}, 'Documents'),
        docs.length ? docs.map((d) => h('div', { class: 'doc-file' }, h('span', { class: 'doc-name' }, d.name), ' ', docButtons(d))) : h('p', { class: 's' }, 'No documents attached.'));
    }
  }
  const content = [
    h('table', { class: 'kv view-kv' }, h('tbody', {}, rows)),
    docsList,
    footer,
    auth.can('audit:read') ? h('div', { class: 'view-history' },
      h('button', {
        type: 'button', class: 'btn small',
        onclick: async (e) => {
          e.target.disabled = true;
          try { historyBox.replaceChildren(await historyTable(record[cfg.id])); } catch (err) { toast(err.message, 'bad'); e.target.disabled = false; }
        },
      }, 'Show change history'), historyBox) : null,
  ];
  const dlg = dialog(`${cfg.title} ${record[cfg.id] || ''}`, content, async () => true, 'Close');
  if (dlg) {
    dlg.classList.add('view-modal');
    const cancel = [...dlg.querySelectorAll('.modal-actions button')].find((b) => /cancel/i.test(b.textContent));
    if (cancel) cancel.remove(); // read-only: one "Close" button is enough
  }
}

/** The "View" button for a list row. */
export const viewButton = (module, record) => h('button', { class: 'btn small', type: 'button', title: 'See every detail of this entry', onclick: () => viewEntry(module, record) }, 'View');
