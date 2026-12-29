import { docsBox } from './entry.docs.js';
import { h, mount, clear, formatDate, formatNumber, todayIst } from '../core/dom.js';
import { api } from '../core/api.js';
import { viewButton } from './entry.view.js';
import { auth } from '../core/auth.js';
import { confirmDialog } from '../core/dialog.js';
import { printTable, wholeMonth } from './report.out.js';
import {
  money, monthStart, pager, downloadCsv, toast, autoLatestMonth, entryForm, filterBar,
} from './expense.parts.js';

const PILL = { Pending: 'warn', Approved: 'good', Rejected: 'bad' };
// Same order on screen and in the CSV download.
const COLS = ['OT No', 'OT Date', 'Emp Id', 'Driver Name', 'Vehicle No', 'Start KM', 'End KM', 'Purpose', 'In Time', 'Out Time', 'OT Rule', 'Amount'];
const NIGHT_FROM = 6 * 60; // a time before 06:00 belongs to the night that started the evening before
const nightMin = (t) => {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(t || ''));
  if (!m) return null;
  const v = Number(m[1]) * 60 + Number(m[2]);
  return v < NIGHT_FROM ? v + 1440 : v;
};
/** Which group of OT rules a vehicle type uses, from the rule wording in OT_Slab_Master. */
const groupOfType = (type) => {
  const t = String(type || '').trim().toLowerCase();
  if (t === 'bus') return 'bus';
  if (/^(g\.?\s*v|car|auto)$/.test(t)) return 'small';
  if (t === 'tractor') return 'tractor';
  return '';
};
const groupOfRule = (r) => (/^bus\b/i.test(r.category) ? 'bus' : /^auto\s*\/\s*car\s*\/\s*gv/i.test(r.category) ? 'small' : /^tractor/i.test(r.category) ? 'tractor' : '');
/**
 * The OT rule that fits the vehicle type, in time and distance:
 *   the timed rules of the group whose start time has passed (the latest one wins: 10.30 PM trip over night OT),
 *   else the group's untimed rule (bus replacement duty, tractor loads); KM bands decide up-to / above.
 * Returns { rule } or { why } when it cannot be decided yet.
 */
export function suggestRule(rules, vehicleType, inTime, km) {
  const group = groupOfType(vehicleType);
  if (!group) return { why: vehicleType ? `No automatic OT rule for a ${vehicleType} – pick the rule.` : '' };
  const needTime = group !== 'tractor';
  if (needTime && !inTime) return { why: 'Type the in time (and start / end KM) to pick the OT rule automatically.' };
  const fits = (r) => (r.kmMax === null && r.kmAbove === null) || (km !== null && (r.kmMax !== null ? km <= r.kmMax : km > r.kmAbove));
  const cands = rules.filter((r) => groupOfRule(r) === group && fits(r));
  const t = nightMin(inTime);
  const timed = cands.filter((r) => r.from && t !== null && t >= nightMin(r.from)).sort((a, b) => nightMin(b.from) - nightMin(a.from));
  if (timed.length) return { rule: timed[0] };
  const untimed = cands.filter((r) => !r.from);
  if (untimed.length === 1) return { rule: untimed[0] };
  const banded = rules.some((r) => groupOfRule(r) === group && (r.kmMax !== null || r.kmAbove !== null));
  if (km === null && banded) return { why: 'Type the start and end KM to pick the OT rule automatically.' };
  return { why: 'No OT rule matches this in time – pick the rule if OT applies.' };
}

const UNIT = { trips: 'Trips', loads: 'Total loads that day', meals: 'Meals (BF / LU / DI)', 'night trips': 'Night trips' };

/**
 * Daily entry › Overtime. The operator picks the OT rule (from OT_Slab_Master) and types what it asks for;
 * the server works out the amount. New and edited entries wait for approval (Approvals screen);
 * approved entries are locked. Monthly OT per driver, with the daily cap, is in Reports › Overtime.
 */
/** Payment sheet (26 Dec 2026): approved OT after the daily cap, per driver, with the sign-off block. Also used by Monthly Bills › Overtime payment. */
export async function printOvertimePayment(from, to) {
  try {
    const p = await api.get(`/api/v1/overtime/payment?from=${from}&to=${to}`);
    if (!p.rows.length) { toast('No approved overtime to pay in this period', 'warn'); return; }
    const inr = (v) => `₹${new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v)}`;
    await printTable({
      title: 'Overtime – payment sheet', landscape: true, file: `OTMS Overtime ${from} to ${to}`, bill: wholeMonth(p.from, p.to, 'overtime'),
      info: [['Period', `${formatDate(p.from)} – ${formatDate(p.to)}`], ['Drivers', formatNumber(p.rows.length)]],
      head: [['S.no', true], ['Emp Id'], ['Driver Name'], ['Bank Acc No'], ['OT days', true], ['Entries', true], ['Approved OT', true], ['Daily cap cut', true], ['Total Amount', true]],
      rows: p.rows.map((r, i) => [String(i + 1), r.Employee_ID || '', h('b', {}, r.Driver_Name), r.Bank_Acc_No || '', formatNumber(r.days), formatNumber(r.entries), inr(r.gross), r.capCut ? inr(r.capCut) : '—', h('b', {}, inr(r.payable))]),
      total: ['', '', h('b', {}, 'Total'), '', '', '', '', '', h('b', {}, inr(p.total))],
      notes: [`Only approved entries; the daily cap is applied per driver per day.${p.pendingCount ? ` ${formatNumber(p.pendingCount)} entries (${inr(p.pendingAmount)}) are still waiting for approval and are not included.` : ''}`],
    });
  } catch (err) { toast(err.message, 'bad'); }
}

export async function render(outlet) {
  const can = { create: auth.can('overtime:create'), update: auth.can('overtime:update'), delete: auth.can('overtime:delete') };
  const [vehicles, drivers, ruleSet] = await Promise.all([
    api.get('/api/v1/vehicles').catch(() => []),
    api.get('/api/v1/drivers').catch(() => []),
    api.get('/api/v1/overtime/rules').catch(() => ({ rules: [], cap: 0 })),
  ]);
  const rules = ruleSet.rules || [];
  const ruleOf = (id) => rules.find((r) => r.id === id);
  const short = (r) => `${r.id} · ${r.category}`;
  const rateText = (r) => (r.salary ? 'one day salary' : `${money(r.rate)} / ${r.unit === 'loads' ? 'load' : r.unit === 'meals' ? 'meal' : 'trip'}`);
  const state = { from: monthStart(), to: todayIst(), vehicle: '', driver: '', status: '', slab: '', q: '', page: 1 };

  const change = (key) => (e) => { state[key] = e.target.value.trim(); state.page = 1; load(); };
  let t;
  const filters = h('div', { class: 'filters' },
    h('label', {}, h('b', {}, 'From '), h('input', { type: 'date', id: 'f-from', value: state.from, 'aria-label': 'From date', onchange: change('from') })),
    h('label', {}, h('b', {}, 'To '), h('input', { type: 'date', id: 'f-to', value: state.to, 'aria-label': 'To date', onchange: change('to') })),
    h('select', { 'aria-label': 'Vehicle', onchange: change('vehicle'), id: 'f-vehicle' }, h('option', { value: '' }, 'Every vehicle'),
      vehicles.map((v) => h('option', { value: v.Vehicle_ID }, v.Vehicle_No))),
    h('select', { 'aria-label': 'Driver', onchange: change('driver') }, h('option', { value: '' }, 'Every driver'),
      drivers.map((d) => h('option', { value: d.Driver_ID }, d.Driver_Name))),
    h('select', { 'aria-label': 'Approval', onchange: change('status') }, h('option', { value: '' }, 'Any approval status'),
      ['Pending', 'Approved', 'Rejected'].map((s) => h('option', { value: s }, s))),
    h('select', { 'aria-label': 'OT rule', onchange: change('slab') }, h('option', { value: '' }, 'Every OT rule'),
      rules.map((r) => h('option', { value: r.id }, short(r)))),
    h('input', { type: 'search', placeholder: 'Search driver, vehicle, place, OT no…', 'aria-label': 'Search', oninput: (e) => { clearTimeout(t); t = setTimeout(() => change('q')(e), 400); } }));

  const tbody = h('tbody');
  const pagerBox = h('div', { class: 'pager' });
  const countsLine = h('small');
  const busy = h('div', { class: 'progress', hidden: true }, h('i'));
  const qs = (extra = {}) => new URLSearchParams(Object.entries({ ...state, ...extra }).filter(([, v]) => v !== '' && v !== undefined)).toString();

  // Kept before filterBar() moves the date boxes; the screen may not be on the page yet when the first load jumps to the latest month.
  const fromBox = filters.querySelector('#f-from'); const toBox = filters.querySelector('#f-to');
  function setRange(from, to) {
    state.from = from; state.to = to; state.page = 1;
    fromBox.value = from; toBox.value = to;
    load();
  }
  let first = true;
  let seq = 0;
  async function load() {
    const mine = ++seq;
    busy.hidden = false;
    try {
      const res = await api.get(`/api/v1/overtime?${qs({ pageSize: 15, sort: 'entered' })}`, { full: true });
      if (mine !== seq) return;
      if (first) { first = false; if (autoLatestMonth(res, state, setRange)) return; }
      state.page = res.page;
      draw(res);
    } catch (err) {
      if (mine === seq) toast(err.message, 'bad');
    } finally { if (mine === seq) busy.hidden = true; }
  }

  const detailOf = (r) => {
    const rule = ruleOf(r.Applied_Slab_ID);
    const unit = rule ? rule.unit : 'trips';
    return [
      r.Quantity && !(rule && rule.salary) ? `${r.Quantity} ${unit}${rule && rule.beyond !== null && r.Quantity > rule.beyond ? ` (${r.Quantity - rule.beyond} paid)` : ''}` : '',
      r.Trip_KM !== null && r.Trip_KM !== undefined && r.Trip_KM !== '' ? `${r.Trip_KM} KM` : '',
    ].filter(Boolean).join(' · ');
  };

  function draw(res) {
    countsLine.textContent = ` latest entered first · ${res.counts.Pending} pending · ${res.counts.Approved} approved · ${res.counts.Rejected} rejected`;
    clear(tbody);
    if (!res.data.length) tbody.appendChild(h('tr', {}, h('td', { colspan: 15, class: 'empty' }, 'No overtime matches these filters.')));
    for (const r of res.data) {
      const editable = r.Approval_Status !== 'Approved';
      tbody.appendChild(h('tr', {},
        h('td', { class: 'nowrap' }, r.OT_ID),
        h('td', { class: 'nowrap' }, formatDate(r.OT_Date)),
        h('td', {}, r.Employee_ID || h('span', { class: 's' }, '—')),
        h('td', {}, h('b', {}, r.Driver_Name)),
        h('td', { class: 'nowrap' }, r.Vehicle_No),
        h('td', { class: 'num' }, r.Start_KM !== null && r.Start_KM !== undefined ? formatNumber(r.Start_KM) : '—'),
        h('td', { class: 'num' }, r.End_KM !== null && r.End_KM !== undefined ? formatNumber(r.End_KM) : '—'),
        h('td', {}, r.Purpose_Conference_Name || '—'),
        h('td', { class: 'nowrap' }, r.Start_Time || '—'),
        h('td', { class: 'nowrap' }, r.Back_Time || '—'),
        h('td', { title: `${r.OT_Category}${detailOf(r) ? ` · ${detailOf(r)}` : ''}` }, h('b', {}, r.Applied_Slab_ID), h('div', { class: 's' }, r.OT_Category)),
        h('td', { class: 'num' }, money(r.Calculated_OT_Amount)),
        h('td', {}, h('span', { class: `pill ${PILL[r.Approval_Status]}` }, r.Approval_Status),
          r.Approval_Status === 'Rejected' && r.Approval_Comment ? h('div', { class: 's bad-text' }, r.Approval_Comment) : null),
        h('td', { class: 'actions' }, viewButton('overtime', r),
          can.update && editable ? h('button', { class: 'btn small', onclick: () => openForm(r) }, r.Approval_Status === 'Rejected' ? 'Fix' : 'Edit') : null,
          can.delete && editable ? h('button', { class: 'btn small', onclick: () => remove(r) }, 'Delete') : null,
          !editable ? h('span', { class: 's', title: 'Approved entries are locked. An approver can reopen it.' }, 'Locked') : null)));
    }
    pager(pagerBox, { page: res.page, pages: res.pages, total: res.total, noun: 'entries', go: (p) => { state.page = p; load(); } });
  }

  function openForm(record, prefill) {
    const { els } = entryForm({
      title: record ? record.OT_ID : 'overtime',
      record,
      prefill,
      docs: docsBox('overtime', { entryId: record && record.OT_ID, title: 'Documents – vehicle entry pass and gate entry register (GPS if available)' }),
      docsEntryId: record && record.OT_ID,
      sticky: ['OT_Date', 'Driver_ID', 'Vehicle_ID', 'Day_Salary'],
      fields: [
        { key: 'OT_Date', label: 'OT date', type: 'date', required: true, value: todayIst() },
        { key: 'Driver_ID', label: 'Driver', type: 'select', required: true, options: drivers.filter((d) => d.Status !== 'Inactive').map((d) => [d.Driver_ID, d.Employee_ID ? `${d.Driver_Name} (${d.Employee_ID})` : d.Driver_Name]), missingLabel: (r) => r.Driver_Name },
        { key: 'Vehicle_ID', label: 'Vehicle no', type: 'select', required: true, options: vehicles.filter((v) => v.Status !== 'Inactive').map((v) => [v.Vehicle_ID, v.Vehicle_No]), missingLabel: (r) => r.Vehicle_No },
        { key: 'Start_KM', label: 'Start KM', type: 'number', step: '1', min: 0 },
        { key: 'End_KM', label: 'End KM', type: 'number', step: '1', min: 0 },
        { key: 'Purpose_Conference_Name', label: 'Purpose', max: 120, wide: true },
        { key: 'Start_Time', label: 'In time', type: 'time' },
        { key: 'Back_Time', label: 'Out time', type: 'time' },
        { key: 'Applied_Slab_ID', label: 'OT rule', type: 'select', required: true, wide: true, options: rules.map((r) => [r.id, `${short(r)} – ${rateText(r)}`]) },
        { key: 'Trip_KM', label: 'Distance KM', type: 'number', step: '0.1', min: 0 },
        { key: 'Quantity', label: 'Trips', type: 'number', step: '1', min: 1, placeholder: '1' },
        { key: 'Day_Salary', label: 'Day salary (₹)', type: 'number', step: '1', min: 0 },
        { key: 'Remarks', label: 'Remarks', type: 'textarea', wide: true },
      ],
      extra: (fieldEls) => {
        const info = h('div', { class: 'ot-rule-info' });
        const wrap = (k) => fieldEls[k].closest('.field');
        const label = (k) => wrap(k).querySelector('label');
        const setLabel = (k, text, req) => { const l = label(k); clear(l); l.append(text, req ? h('span', { class: 'req' }, ' *') : ''); };
        const show = (k, on, userChange) => {
          wrap(k).hidden = !on;
          if (!on && userChange) fieldEls[k].value = '';
        };
        const refresh = (userChange) => {
          const r = ruleOf(fieldEls.Applied_Slab_ID.value);
          clear(info);
          if (!r) {
            ['Quantity', 'Day_Salary'].forEach((k) => show(k, false, false));
            setLabel('Start_Time', 'In time', false); setLabel('Back_Time', 'Out time', false);
            if (autoNote) info.append(autoNote);
            return;
          }
          const banded = r.kmMax !== null || r.kmAbove !== null;
          setLabel('Trip_KM', `Distance KM${kmAuto() ? ' (end − start)' : ''}${r.kmMax !== null ? ` – up to ${r.kmMax} for this rule` : r.kmAbove !== null ? ` – above ${r.kmAbove} for this rule` : ''}`, banded);
          setLabel('Start_Time', r.from ? `In time (${r.from} or later)` : 'In time', Boolean(r.from));
          setLabel('Back_Time', r.backAfter ? `Out time – back at factory (OT only if ${r.backAfter} or later)` : 'Out time', Boolean(r.backAfter));
          show('Quantity', !r.salary, userChange);
          setLabel('Quantity', r.beyond !== null ? `${UNIT.loads} (OT only beyond ${r.beyond})` : UNIT[r.unit] || 'Trips', r.beyond !== null);
          show('Day_Salary', r.salary || r.capped, userChange);
          setLabel('Day_Salary', r.salary ? 'Day salary (₹) – paid for this rule' : 'Day salary (₹) – optional, for the daily cap', r.salary);
          const qty = Number(fieldEls.Quantity.value) || 1;
          const paid = r.beyond !== null ? Math.max(0, qty - r.beyond) : qty;
          const amount = r.salary ? Number(fieldEls.Day_Salary.value) || 0 : (r.rate || 0) * paid;
          info.append(
            autoNote || '',
            h('div', {}, h('b', {}, 'Rule: '), r.category, ' – ', rateText(r)),
            r.remarks ? h('div', { class: 's' }, r.remarks) : null,
            h('div', {}, h('b', {}, 'OT amount: '), amount ? money(amount) : '—',
              r.capped ? h('span', { class: 's' }, ` · counts towards the daily cap (${money(ruleSet.cap)} or one day salary, whichever is higher)`) : null),
            h('div', { class: 's' }, 'Saved as Pending until an approver approves it.'));
        };
        // Distance = End KM − Start KM when both are typed (the box is then read-only).
        const kmAuto = () => fieldEls.Start_KM.value !== '' && fieldEls.End_KM.value !== '';
        const syncKm = () => {
          if (kmAuto()) {
            const d = Number(fieldEls.End_KM.value) - Number(fieldEls.Start_KM.value);
            fieldEls.Trip_KM.value = d >= 0 ? String(Math.round(d * 10) / 10) : '';
          }
          fieldEls.Trip_KM.readOnly = kmAuto();
        };
        // OT rule picked automatically from the vehicle type (Bus / Auto-Car-GV / Tractor), in time and distance,
        // until the user picks a rule themselves.
        let ruleTouched = Boolean(record);
        let autoNote = null;
        const autoPick = () => {
          syncKm();
          if (ruleTouched) { refresh(false); return; }
          const veh = vehicles.find((v) => v.Vehicle_ID === fieldEls.Vehicle_ID.value);
          const km = fieldEls.Trip_KM.value === '' ? null : Number(fieldEls.Trip_KM.value);
          const pick = suggestRule(rules, veh && veh.Vehicle_Type, fieldEls.Start_Time.value, km);
          autoNote = pick.rule
            ? h('div', { class: 'auto-rule' }, h('b', {}, 'Picked automatically: '), `${veh.Vehicle_Type} · in time ${fieldEls.Start_Time.value || '—'} · ${km !== null ? `${km} KM` : 'no KM'} – change the OT rule if needed.`)
            : (pick.why ? h('div', { class: 's' }, pick.why) : null);
          if (pick.rule && fieldEls.Applied_Slab_ID.value !== pick.rule.id) fieldEls.Applied_Slab_ID.value = pick.rule.id;
          refresh(true);
        };
        ['Vehicle_ID', 'Start_Time'].forEach((k) => fieldEls[k].addEventListener('change', autoPick));
        ['Start_KM', 'End_KM', 'Trip_KM', 'Start_Time'].forEach((k) => fieldEls[k].addEventListener('input', autoPick));
        fieldEls.Applied_Slab_ID.addEventListener('change', () => { ruleTouched = true; autoNote = null; refresh(true); });
        for (const k of ['Quantity', 'Day_Salary']) fieldEls[k].addEventListener('input', () => refresh(false));
        if (!record) {
          fieldEls.Driver_ID.addEventListener('change', async () => {
            const id = fieldEls.Driver_ID.value;
            if (!id) return;
            const hint = await api.get(`/api/v1/overtime/hints?driver=${encodeURIComponent(id)}`).catch(() => null);
            if (!hint) return;
            if (!fieldEls.Vehicle_ID.value && hint.Vehicle_ID) fieldEls.Vehicle_ID.value = hint.Vehicle_ID;
            if (!fieldEls.Day_Salary.value && hint.Day_Salary) fieldEls.Day_Salary.value = hint.Day_Salary;
            autoPick();
          });
        }
        setTimeout(() => { syncKm(); if (record) refresh(false); else autoPick(); }, 0);
        return info;
      },
      note: record && record.Approval_Status === 'Rejected' ? `Rejected: ${record.Approval_Comment || 'no reason given'}. Saving the fix sends it for approval again.` : null,
      save: async (payload) => {
        const saved = record
          ? await api.patch(`/api/v1/overtime/${encodeURIComponent(record.OT_ID)}`, { expectedVersion: record.Version, ...payload })
          : await api.post('/api/v1/overtime', payload);
        window.dispatchEvent(new Event('otms:approvals-changed'));
        toast(record ? `${saved.OT_ID} updated – pending approval` : `Added ${saved.OT_ID} · ${money(saved.Calculated_OT_Amount)} – pending approval`);
        load();
      },
    });
    return els;
  }

  async function remove(r) {
    if (!await confirmDialog('Delete overtime?', `${r.OT_ID} – ${r.Driver_Name}, ${formatDate(r.OT_Date)}, ${money(r.Calculated_OT_Amount)}. It stays in the sheet marked as deleted.`, 'Delete')) return;
    try { await api.del(`/api/v1/overtime/${encodeURIComponent(r.OT_ID)}?expectedVersion=${r.Version}`); toast(`Deleted ${r.OT_ID}`); } catch (err) { toast(err.message, 'bad'); }
    load();
  }

  async function exportCsv(btn) {
    btn.disabled = true;
    try {
      const res = await api.get(`/api/v1/overtime?${qs({ export: '1', pageSize: 50000, page: 1 })}`, { full: true });
      const rows = res.data.map((r) => ({
        'OT No': r.OT_ID, 'OT Date': formatDate(r.OT_Date), 'Emp Id': r.Employee_ID, 'Driver Name': r.Driver_Name, 'Vehicle No': r.Vehicle_No,
        'Start KM': r.Start_KM ?? '', 'End KM': r.End_KM ?? '', Purpose: r.Purpose_Conference_Name,
        'In Time': r.Start_Time, 'Out Time': r.Back_Time, 'OT Rule': `${r.Applied_Slab_ID} – ${r.OT_Category}`, Amount: r.Calculated_OT_Amount,
      }));
      downloadCsv(`otms-overtime-${state.from || 'all'}-to-${state.to || 'all'}.csv`, COLS, rows);
    } catch (err) { toast(err.message, 'bad'); } finally { btn.disabled = false; }
  }

  const printPayment = () => printOvertimePayment(state.from, state.to);
  const exportBtn = h('button', { class: 'btn' }, 'Export');
  exportBtn.addEventListener('click', () => exportCsv(exportBtn));
  mount(outlet,
    h('header', { class: 'filter-bar' }, filterBar(filters, setRange)),
    h('div', { class: 'tbl-tools' }, h('h2', { class: 'sec-title grow' }, 'Overtime', countsLine),
      exportBtn,
      h('button', { class: 'btn', type: 'button', onclick: printPayment }, 'Payment sheet (Print / Save as PDF)'),
      can.create ? h('button', { class: 'btn primary', onclick: () => openForm(null) }, 'Add entry') : null),
    busy,
    h('div', { class: 'tbl-wrap' }, h('table', { class: 'list-cards' },
      h('thead', {}, h('tr', {}, COLS.slice(0, -1).map((x) => h('th', {}, x)), h('th', { class: 'num' }, 'Amount'), h('th', {}, 'Approval'), h('th', {}, ''))),
      tbody)),
    pagerBox,
    rules.length ? null : h('div', { class: 'status error' }, 'No active OT rules found in OT_Slab_Master.'),
    h('p', { class: 'note' }, 'Amounts are worked out from OT_Slab_Master; nobody types them. Every entry waits for approval; approved entries are locked. The daily cap and monthly OT per driver are in Reports › Overtime. Saved in the OT_Transactions sheet.'));
  await load();
}
