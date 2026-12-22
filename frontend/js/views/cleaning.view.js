import { h, mount, clear, formatDate, formatNumber, todayIst } from '../core/dom.js';
import { api } from '../core/api.js';
import { auth } from '../core/auth.js';
import { dialog, confirmDialog } from '../core/dialog.js';
import { money, tiles, pager, downloadCsv, toast } from './expense.parts.js';

/**
 * Cleaning: daily check of each vehicle's driver – cleaning, alcohol, uniform (OK / Not OK).
 * A day counts for the cleaning amount only when all three are OK.
 * Monthly amount per driver = fixed amount (₹2,500) ÷ working days of the month × eligible days.
 */
const CHECKS = [['Cleaning_Status', 'Cleaning'], ['Alcohol_Check', 'Alcohol check'], ['Uniform_Check', 'Uniform']];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthName = (ym) => { const [y, m] = ym.split('-').map(Number); return `${MONTHS[m - 1]} ${y}`; };
const longMonth = (ym) => new Date(`${ym}-01T00:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const statusPill = (v) => (v === 'OK' ? h('span', { class: 'pill good' }, 'OK') : h('span', { class: 'status-red' }, v || 'Not OK'));
const rupees = (n) => (n === null || n === undefined || n === '' ? '—' : `₹${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`);

export async function render(outlet) {
  const can = { create: auth.can('cleaning:create'), update: auth.can('cleaning:update'), delete: auth.can('cleaning:delete') };
  const [vehicles, drivers, routes] = await Promise.all([
    api.get('/api/v1/vehicles').catch(() => []), api.get('/api/v1/drivers?active=1').catch(() => []), api.get('/api/v1/routes').catch(() => []),
  ]);
  const activeVehicles = vehicles.filter((v) => v.Status !== 'Inactive');
  const state = { month: todayIst().slice(0, 7), vehicle: '', result: '', driverKey: '', q: '', page: 1 };

  // ---------------- filters
  const change = (key) => (e) => { state[key] = e.target.value.trim(); state.page = 1; loadAll(); };
  const typed = (key) => { let t; return (e) => { clearTimeout(t); t = setTimeout(() => change(key)(e), 400); }; };
  const monthInput = h('input', { type: 'month', id: 'f-month', value: state.month, max: todayIst().slice(0, 7), 'aria-label': 'Month', onchange: change('month') });
  const filters = h('div', { class: 'filters trip-filters' },
    h('label', {}, h('b', {}, 'Month '), monthInput),
    h('select', { 'aria-label': 'Vehicle', id: 'f-vehicle', onchange: change('vehicle') }, h('option', { value: '' }, 'Every vehicle'),
      vehicles.map((v) => h('option', { value: v.Vehicle_ID }, v.Vehicle_No))),
    h('select', { 'aria-label': 'Result', onchange: (e) => { const v = e.target.value; state.result = ['eligible', 'not-eligible'].includes(v) ? v : ''; state.failed = v.startsWith('fail:') ? v.slice(5) : ''; state.page = 1; load(); } },
      h('option', { value: '' }, 'All checks'), h('option', { value: 'eligible' }, 'Eligible (all three OK)'), h('option', { value: 'not-eligible' }, 'Not eligible'),
      CHECKS.map(([k, l]) => h('option', { value: `fail:${k}` }, `${l} – Not OK`))),
    h('input', { type: 'search', placeholder: 'Search driver, vehicle, route…', 'aria-label': 'Search', oninput: typed('q') }));
  const setMonth = (m) => { state.month = m; monthInput.value = m; state.page = 1; state.driverKey = ''; loadAll(); };

  const tileBox = h('div', { class: 'tiles' });
  const reportBox = h('div', { class: 'card' });
  const monthsBox = h('div', { class: 'card' });
  const driverChip = h('span');
  const tbody = h('tbody');
  const pagerBox = h('div', { class: 'pager' });
  const busy = h('div', { class: 'progress', hidden: true }, h('i'));
  const qs = (extra = {}) => new URLSearchParams(Object.entries({ ...state, ...extra }).filter(([, v]) => v !== '' && v !== undefined)).toString();

  let report = null;
  let seq = 0;
  async function load() {
    const mine = ++seq;
    busy.hidden = false;
    try {
      const res = await api.get(`/api/v1/cleaning?${qs({ pageSize: 15, sort: 'entered' })}`, { full: true });
      if (mine !== seq) return;
      state.page = res.page;
      drawChecks(res);
    } catch (err) { if (mine === seq) toast(err.message, 'bad'); } finally { if (mine === seq) busy.hidden = true; }
  }
  async function loadReport() {
    try {
      report = await api.get(`/api/v1/cleaning/summary/${state.month}`);
      drawReport();
    } catch (err) { toast(err.message, 'bad'); }
  }
  async function loadMonths() {
    try { drawMonths(await api.get('/api/v1/cleaning/months')); } catch (err) { toast(err.message, 'bad'); }
  }
  let firstLoad = true;
  async function loadAll() {
    if (firstLoad) {
      firstLoad = false;
      // Nothing this month yet but older checks exist → open the latest month with checks.
      const months = await api.get('/api/v1/cleaning/months').catch(() => []);
      if (months.length && !months.some((m) => m.month === state.month)) { state.month = months[0].month; monthInput.value = state.month; }
    }
    await Promise.all([load(), loadReport(), loadMonths()]);
  }

  // ---------------- drawing
  function drawChecks(res) {
    const s = res.summary;
    tiles(tileBox, [
      ['Checks', formatNumber(s.checks), `${formatNumber(s.drivers)} drivers · ${formatNumber(s.vehicles)} vehicles`],
      ['Eligible days', formatNumber(s.eligible), s.checks ? `${((s.eligible / s.checks) * 100).toFixed(1)}% of checks` : ''],
      ['Not eligible', formatNumber(s.checks - s.eligible), `Cleaning ${formatNumber(s.cleaningNotOk)} · Alcohol ${formatNumber(s.alcoholNotOk)} · Uniform ${formatNumber(s.uniformNotOk)}`],
      ['Cleaning amount', report && report.workingDays ? money(report.totals.payable) : '—', report && report.workingDays ? `${monthName(state.month)} · ${formatNumber(report.totals.eligibleDrivers)} drivers` : 'Enter the working days'],
    ]);
    const dName = state.driverKey && report ? ((report.rows.find((r) => keyOf(r) === state.driverKey) || {}).Driver_Name || '') : '';
    mount(driverChip, state.driverKey ? h('span', { class: 'pill warn' }, `Driver: ${dName || state.driverKey.replace(/^NAME:/, '')} `,
      h('button', { class: 'link', title: 'Show all drivers', onclick: () => { state.driverKey = ''; state.page = 1; load(); } }, '✕')) : null);
    const actions = can.update || can.delete;
    clear(tbody);
    if (!res.data.length) tbody.appendChild(h('tr', {}, h('td', { colspan: 10, class: 'empty' }, `No checks match these filters in ${monthName(state.month)}.`)));
    for (const r of res.data) {
      tbody.appendChild(h('tr', {},
        h('td', {}, r.Cleaning_ID),
        h('td', { class: 'nowrap' }, formatDate(r.Cleaning_Date)),
        h('td', { class: 'nowrap' }, h('b', {}, r.Vehicle_No)),
        h('td', {}, r.Driver_Name),
        h('td', {}, r.Route_Name || h('span', { class: 's' }, '—'), r.Remarks ? h('div', { class: 's' }, r.Remarks) : null),
        CHECKS.map(([k]) => h('td', {}, statusPill(r[k]))),
        h('td', {}, r.Eligible === 'Yes' ? h('span', { class: 'pill good' }, 'Eligible') : h('span', { class: 'pill muted' }, 'Not eligible')),
        actions ? h('td', { class: 'actions' },
          can.update ? h('button', { class: 'btn small', onclick: () => openForm(r) }, 'Edit') : null,
          can.delete ? h('button', { class: 'btn small', onclick: () => remove(r) }, 'Delete') : null) : null));
    }
    pager(pagerBox, { page: res.page, pages: res.pages, total: res.total, noun: 'checks', go: (p) => { state.page = p; load(); } });
  }

  const keyOf = (r) => r.Driver_ID || `NAME:${String(r.Driver_Name || '').toUpperCase().replace(/[^A-Z]/g, '')}`;

  function drawReport() {
    const r = report;
    const wdInput = h('input', { type: 'number', min: 1, max: r.daysInMonth, step: 1, id: 'f-wd', value: r.workingDays ?? '', placeholder: String(r.suggestedWorkingDays), 'aria-label': 'Working days', class: 'small-num' });
    const faInput = h('input', { type: 'number', min: 0, step: 1, id: 'f-fa', value: r.fixedAmount, 'aria-label': 'Fixed cleaning amount', class: 'small-num' });
    const saveWd = h('button', { class: 'btn small primary', type: 'button' }, r.saved ? 'Update' : 'Save');
    saveWd.addEventListener('click', async () => {
      saveWd.disabled = true;
      try {
        await api.put(`/api/v1/cleaning/working-days/${r.month}`, { Working_Days: wdInput.value === '' ? '' : Number(wdInput.value), Fixed_Amount: faInput.value === '' ? '' : Number(faInput.value) });
        toast(`Working days for ${monthName(r.month)} saved`);
        await Promise.all([loadReport(), loadMonths()]);
        load();
      } catch (err) {
        const f = (err.details && err.details.fields) || {};
        toast(f.Working_Days ? `Working days ${f.Working_Days}` : (f.Fixed_Amount ? `Fixed amount ${f.Fixed_Amount}` : err.message), 'bad');
      } finally { saveWd.disabled = false; }
    });

    const setup = h('div', { class: 'cln-setup' },
      h('label', {}, h('b', {}, 'Working days '), can.update ? wdInput : h('span', {}, r.workingDays ?? 'not entered')),
      h('label', {}, h('b', {}, 'Fixed amount ₹ '), can.update ? faInput : h('span', {}, formatNumber(r.fixedAmount))),
      can.update ? saveWd : null,
      h('span', { class: 's' }, r.workingDays
        ? `Daily rate ${rupees(r.dailyRate)} (₹${formatNumber(r.fixedAmount)} ÷ ${r.workingDays} days)`
        : `Not entered yet – ${monthName(r.month)} has ${r.suggestedWorkingDays} days without Sundays.`));

    const t = r.totals;
    const body = r.rows.length ? r.rows.map((d) => h('tr', {},
      h('td', {}, h('button', { class: 'link', title: 'Show this driver\'s checks', onclick: () => { state.driverKey = keyOf(d); state.page = 1; load(); } }, h('b', {}, d.Driver_Name))),
      h('td', {}, d.Employee_ID || h('span', { class: 's' }, '—')),
      h('td', { class: 'num' }, formatNumber(d.Days_Checked)),
      h('td', { class: 'num' }, formatNumber(d.Cleaning_OK_Days)),
      h('td', { class: 'num' }, formatNumber(d.Alcohol_OK_Days)),
      h('td', { class: 'num' }, formatNumber(d.Uniform_OK_Days)),
      h('td', { class: 'num' }, h('b', {}, formatNumber(d.Eligible_Days))),
      h('td', { class: 'num', title: d.Not_Eligible_Dates.map(formatDate).join(', ') }, d.Not_Eligible_Days ? h('span', { class: 'status-red' }, formatNumber(d.Not_Eligible_Days)) : '0'),
      h('td', { class: 'num' }, r.workingDays ? h('b', {}, money(d.Payable_Amount)) : h('span', { class: 's' }, '—')))) : [h('tr', {}, h('td', { colspan: 9, class: 'empty' }, `No checks entered for ${monthName(r.month)} yet.`))];

    const tools = h('div', { class: 'cln-tools' },
      h('button', { class: 'btn small', type: 'button', disabled: !r.rows.length, onclick: downloadReport }, 'Download report (CSV)'),
      h('button', { class: 'btn small', type: 'button', disabled: !r.rows.length, onclick: printReport }, 'Print / save as PDF'),
      can.update ? h('button', { class: 'btn small', type: 'button', disabled: !r.rows.length || !r.workingDays, title: 'Write this report into the Cleaning_Monthly_Summary sheet', onclick: saveToSheet }, 'Save to sheet') : null);

    mount(reportBox,
      h('h2', {}, `Monthly cleaning amount – ${longMonth(r.month)}`, h('small', {}, ' eligible = Cleaning, Alcohol check and Uniform all OK on the day')),
      setup, tools,
      h('div', { class: 'tbl-wrap scroll' }, h('table', {},
        h('thead', {}, h('tr', {}, h('th', {}, 'Driver'), h('th', {}, 'Emp no'),
          ['Days checked', 'Cleaning OK', 'Alcohol OK', 'Uniform OK', 'Eligible days', 'Not eligible', 'Cleaning amount'].map((x) => h('th', { class: 'num' }, x)))),
        h('tbody', {}, body,
          r.rows.length ? h('tr', { class: 'total' }, h('td', {}, `Total – ${formatNumber(t.drivers)} drivers`), h('td', {}),
            h('td', { class: 'num' }, formatNumber(t.checks)), h('td', {}), h('td', {}), h('td', {}),
            h('td', { class: 'num' }, formatNumber(t.eligibleDays)), h('td', { class: 'num' }, formatNumber(t.checks - t.eligibleDays)),
            h('td', { class: 'num' }, r.workingDays ? money(t.payable) : '—')) : null))),
      h('p', { class: 'note' }, r.workingDays
        ? `Cleaning amount = ${rupees(r.dailyRate)} × eligible days, rounded to the rupee. Eligible days above the ${r.workingDays} working days are not paid extra. Hover "Not eligible" to see the dates.`
        : 'Enter the working days for this month to work out the cleaning amount.'));
    // tiles show the payable figure too
    const amountTile = tileBox.children[3];
    if (amountTile) {
      amountTile.querySelector('.v').textContent = r.workingDays ? money(t.payable) : '—';
      const sub = amountTile.querySelector('.s');
      if (sub) sub.textContent = r.workingDays ? `${monthName(r.month)} · ${formatNumber(t.eligibleDrivers)} drivers` : 'Enter the working days';
    }
  }

  function drawMonths(list) {
    const tot = list.reduce((a, m) => ({ checks: a.checks + m.checks, eligibleDays: a.eligibleDays + m.eligibleDays, payable: a.payable + (m.payable || 0) }), { checks: 0, eligibleDays: 0, payable: 0 });
    mount(monthsBox, h('h2', {}, 'Every month', h('small', {}, ' click a month to open it')),
      h('div', { class: 'tbl-wrap scroll' }, h('table', {},
        h('thead', {}, h('tr', {}, h('th', {}, 'Month'), ['Working days', 'Drivers', 'Drivers eligible', 'Full-month drivers', 'Checks', 'Eligible days', 'Cleaning amount'].map((x) => h('th', { class: 'num' }, x)))),
        h('tbody', {},
          list.length ? null : h('tr', {}, h('td', { colspan: 8, class: 'empty' }, 'No checks entered yet.')),
          list.map((m) => h('tr', { class: m.month === state.month ? 'cur-month' : '' },
            h('td', {}, h('button', { class: 'link', onclick: () => setMonth(m.month) }, monthName(m.month))),
            h('td', { class: 'num' }, m.workingDays ?? h('span', { class: 'pill warn' }, 'Not entered')),
            h('td', { class: 'num' }, formatNumber(m.drivers)), h('td', { class: 'num' }, formatNumber(m.eligibleDrivers)),
            h('td', { class: 'num' }, m.workingDays ? formatNumber(m.fullDrivers) : '—'),
            h('td', { class: 'num' }, formatNumber(m.checks)), h('td', { class: 'num' }, formatNumber(m.eligibleDays)),
            h('td', { class: 'num' }, m.payable === null ? '—' : money(m.payable)))),
          list.length ? h('tr', { class: 'total' }, h('td', {}, 'Overall'), h('td', {}), h('td', {}), h('td', {}), h('td', {}),
            h('td', { class: 'num' }, formatNumber(tot.checks)), h('td', { class: 'num' }, formatNumber(tot.eligibleDays)), h('td', { class: 'num' }, money(tot.payable))) : null))));
  }

  // ---------------- report download / print / save
  function downloadReport() {
    const r = report;
    const rows = r.rows.map((d, i) => ({
      'S.No': i + 1, Month: longMonth(r.month), 'Driver ID': d.Driver_ID, 'Emp No': d.Employee_ID, 'Driver Name': d.Driver_Name,
      'Days Checked': d.Days_Checked, 'Cleaning OK': d.Cleaning_OK_Days, 'Alcohol OK': d.Alcohol_OK_Days, 'Uniform OK': d.Uniform_OK_Days,
      'Eligible Days': d.Eligible_Days, 'Not Eligible Days': d.Not_Eligible_Days, 'Not Eligible Dates': d.Not_Eligible_Dates.map(formatDate).join('; '),
      'Working Days': r.workingDays ?? 'Not entered', 'Fixed Amount': r.fixedAmount, 'Daily Rate': r.dailyRate ?? '', 'Cleaning Amount': r.workingDays ? d.Payable_Amount : '',
    }));
    rows.push({ 'Driver Name': 'TOTAL', 'Days Checked': r.totals.checks, 'Eligible Days': r.totals.eligibleDays, 'Not Eligible Days': r.totals.checks - r.totals.eligibleDays, 'Cleaning Amount': r.workingDays ? r.totals.payable : '' });
    downloadCsv(`otms-cleaning-amount-${r.month}.csv`, Object.keys(rows[0]), rows);
  }

  function printReport() {
    const r = report;
    const sheet = h('div', { class: 'print-sheet' },
      h('div', { class: 'masthead' }, h('img', { class: 'logo-l', src: 'assets/img/otto-logo.png', alt: 'OTTO' }),
        h('div', { class: 'company' }, 'Otto Clothing Pvt Ltd'), h('img', { class: 'logo-r', src: 'assets/img/cb-logo.jpg', alt: 'C&B Consulting & Beyond' })),
      h('div', { class: 'report-title' }, 'Driver Cleaning Amount Report'),
      h('div', { class: 'header' }, h('span', {}, h('b', {}, 'Month: '), longMonth(r.month)), h('span', {}, h('b', {}, 'Working days: '), r.workingDays ?? 'not entered'),
        h('span', {}, h('b', {}, 'Fixed amount: '), rupees(r.fixedAmount)), h('span', {}, h('b', {}, 'Daily rate: '), rupees(r.dailyRate))),
      h('table', {},
        h('thead', {}, h('tr', {}, ['S.No', 'Driver', 'Emp no', 'Days checked', 'Cleaning OK', 'Alcohol OK', 'Uniform OK', 'Eligible days', 'Not eligible', 'Cleaning amount', 'Signature'].map((x, i) => h('th', { class: i >= 3 && i <= 9 ? 'num' : '' }, x)))),
        h('tbody', {}, r.rows.map((d, i) => h('tr', {}, h('td', {}, String(i + 1)), h('td', {}, d.Driver_Name), h('td', {}, d.Employee_ID || ''),
          [d.Days_Checked, d.Cleaning_OK_Days, d.Alcohol_OK_Days, d.Uniform_OK_Days, d.Eligible_Days, d.Not_Eligible_Days].map((n) => h('td', { class: 'num' }, formatNumber(n))),
          h('td', { class: 'num' }, r.workingDays ? money(d.Payable_Amount) : '—'), h('td', { class: 'sign' }, ''))),
        h('tr', { class: 'total' }, h('td', {}), h('td', {}, 'Total'), h('td', {}), h('td', { class: 'num' }, formatNumber(r.totals.checks)), h('td', {}), h('td', {}), h('td', {}),
          h('td', { class: 'num' }, formatNumber(r.totals.eligibleDays)), h('td', { class: 'num' }, formatNumber(r.totals.checks - r.totals.eligibleDays)),
          h('td', { class: 'num' }, r.workingDays ? money(r.totals.payable) : '—'), h('td', {})))),
      h('p', { class: 'note' }, `A day is eligible only when Cleaning, Alcohol check and Uniform are all OK. Cleaning amount = ${rupees(r.fixedAmount)} ÷ ${r.workingDays ?? '—'} working days × eligible days (rounded to the rupee).`),
      h('div', { class: 'print-signs' }, ['Prepared by', 'Checked by', 'Approved by'].map((x) => h('div', {}, h('span', {}, x)))),
      h('p', { class: 'note' }, `Printed ${formatDate(todayIst())} from OTMS.`));
    document.body.appendChild(sheet);
    document.body.classList.add('printing');
    const done = () => { document.body.classList.remove('printing'); sheet.remove(); window.removeEventListener('afterprint', done); };
    window.addEventListener('afterprint', done);
    setTimeout(() => window.print(), 50);
  }

  async function saveToSheet() {
    const r = report;
    if (!await confirmDialog('Save report to sheet?', `Writes ${formatNumber(r.rows.length)} driver rows for ${monthName(r.month)} (${money(r.totals.payable)}) into the Cleaning_Monthly_Summary sheet. Rows already saved for this month are replaced.`, 'Save')) return;
    try {
      const res = await api.post(`/api/v1/cleaning/summary/${r.month}/save`, {});
      toast(`Saved ${formatNumber(res.rows)} rows for ${monthName(res.month)} to Cleaning_Monthly_Summary`);
    } catch (err) { toast(err.message, 'bad'); }
  }

  // ---------------- entry
  const okSelect = (id, value) => h('select', { id }, h('option', { value: '' }, '— Choose —'),
    ['OK', 'Not OK'].map((v) => h('option', { value: v, selected: value === v }, v)));

  function openForm(record) {
    const editing = Boolean(record);
    const src = record || { Cleaning_Date: todayIst(), Cleaning_Status: 'OK', Alcohol_Check: 'OK', Uniform_Check: 'OK' };
    const errs = {};
    const field = (key, label, el, req, hint) => {
      errs[key] = h('div', { class: 'field-error' });
      return h('div', { class: 'field' }, h('label', { for: el.id }, label, req ? h('span', { class: 'req' }, ' *') : null), el, hint || null, errs[key]);
    };
    const date = h('input', { id: 'c-date', type: 'date', max: todayIst(), value: src.Cleaning_Date || '' });
    const veh = h('select', { id: 'c-veh' }, h('option', { value: '' }, '— Choose —'),
      activeVehicles.map((v) => h('option', { value: v.Vehicle_ID, selected: src.Vehicle_ID === v.Vehicle_ID }, v.Vehicle_No)));
    if (src.Vehicle_ID && !activeVehicles.some((v) => v.Vehicle_ID === src.Vehicle_ID)) veh.appendChild(h('option', { value: src.Vehicle_ID, selected: true }, `${src.Vehicle_No} (inactive)`));
    const OTHER = '__other__';
    const drv = h('select', { id: 'c-drv' }, h('option', { value: '' }, '— Choose —'),
      drivers.map((d) => h('option', { value: d.Driver_ID, selected: src.Driver_ID === d.Driver_ID }, d.Driver_Name)),
      h('option', { value: OTHER, selected: !src.Driver_ID && Boolean(src.Driver_Name) }, 'Other – type the name'));
    const drvName = h('input', { id: 'c-drv-name', class: 'upper', maxlength: 80, placeholder: 'Type the name', value: src.Driver_ID ? '' : (src.Driver_Name || '') });
    const syncDrv = () => { drvName.hidden = drv.value !== OTHER; };
    drv.addEventListener('change', syncDrv); syncDrv();
    const rte = h('select', { id: 'c-rte' }, h('option', { value: '' }, '— No route —'),
      routes.filter((r) => r.Status !== 'Inactive' || r.Route_ID === src.Route_ID).map((r) => h('option', { value: r.Route_ID, selected: src.Route_ID === r.Route_ID }, r.Route_Name)));
    const selects = Object.fromEntries(CHECKS.map(([k]) => [k, okSelect(`c-${k}`, src[k])]));
    const result = h('div', { class: 'cln-result', role: 'status' });
    const showResult = () => {
      const vals = CHECKS.map(([k]) => selects[k].value);
      mount(result, vals.some((v) => !v) ? null : (vals.every((v) => v === 'OK')
        ? h('span', { class: 'pill good' }, 'Eligible for the cleaning amount today')
        : h('span', { class: 'status-red' }, 'Not eligible today')));
    };
    Object.values(selects).forEach((s) => s.addEventListener('change', showResult)); showResult();
    const hint = h('div', { class: 's' });
    async function fillFromTrip() {
      if (editing || !date.value || !veh.value) return;
      try {
        const t = await api.get(`/api/v1/cleaning/suggest?date=${date.value}&vehicle=${encodeURIComponent(veh.value)}`);
        if (!t) { hint.textContent = ''; return; }
        if (t.Driver_ID && drivers.some((d) => d.Driver_ID === t.Driver_ID)) drv.value = t.Driver_ID;
        else if (t.Driver_Name) { drv.value = OTHER; drvName.value = t.Driver_Name; }
        if (t.Route_ID && routes.some((x) => x.Route_ID === t.Route_ID)) rte.value = t.Route_ID;
        syncDrv();
        hint.textContent = `Driver and route filled from that day's trip${t.Route_Name && !t.Route_ID ? ` (${t.Route_Name})` : ''}.`;
      } catch { /* optional help only */ }
    }
    date.addEventListener('change', fillFromTrip); veh.addEventListener('change', fillFromTrip);
    const remarks = h('textarea', { id: 'c-rem', rows: 2, maxlength: 500 }, src.Remarks || '');

    dialog(editing ? `Edit ${record.Cleaning_ID}` : 'Add cleaning check', h('div', { class: 'form-grid' },
      field('Cleaning_Date', 'Date', date, true),
      field('Vehicle_ID', 'Vehicle no', veh, true, hint),
      field('Driver_ID', 'Driver name', h('div', { class: 'stack' }, drv, drvName), true),
      field('Route_ID', 'Route', rte),
      CHECKS.map(([k, l]) => field(k, l === 'Cleaning' ? 'Cleaning status' : l, selects[k], true)),
      h('div', { class: 'wide' }, result),
      h('div', { class: 'wide' }, field('Remarks', 'Remarks', remarks)),
      h('p', { class: 'note wide' }, 'One check per driver per day. Eligible only when all three are OK.')),
    async (setError) => {
      Object.values(errs).forEach((e) => { e.textContent = ''; });
      const v = {
        Cleaning_Date: date.value, Vehicle_ID: veh.value, Route_ID: rte.value,
        Driver_ID: drv.value === OTHER ? '' : drv.value, Driver_Name: drv.value === OTHER ? drvName.value.trim() : undefined,
        ...Object.fromEntries(CHECKS.map(([k]) => [k, selects[k].value])), Remarks: remarks.value.trim(),
      };
      if (drv.value === OTHER && !v.Driver_Name) { errs.Driver_ID.textContent = 'type the driver name'; return false; }
      const payload = {};
      for (const [k, val] of Object.entries(v)) {
        if (val === undefined) continue;
        if (editing ? String(val) === String(record[k] ?? '') : val === '') continue;
        payload[k] = val;
      }
      if (editing && payload.Driver_Name !== undefined && record.Driver_ID) payload.Driver_ID = '';
      try {
        if (editing && !Object.keys(payload).length) return true;
        const saved = editing
          ? await api.patch(`/api/v1/cleaning/${encodeURIComponent(record.Cleaning_ID)}`, { expectedVersion: record.Version, ...payload })
          : await api.post('/api/v1/cleaning', payload);
        toast(editing ? `${saved.Cleaning_ID} updated` : `Added ${saved.Cleaning_ID} · ${saved.Eligible === 'Yes' ? 'eligible' : 'not eligible'}`);
        if (saved.Cleaning_Date.slice(0, 7) !== state.month) setMonth(saved.Cleaning_Date.slice(0, 7)); else loadAll();
        return true;
      } catch (err) {
        const fields = (err.details && err.details.fields) || {};
        Object.entries(fields).forEach(([k, m]) => { if (errs[k]) errs[k].textContent = m; });
        if (err.code === 'CONFLICT') { load(); setError('Someone else changed this check. Reload and try again.'); } else if (!Object.keys(fields).some((k) => errs[k])) setError(err.message);
        return false;
      }
    }).classList.add('wide-modal');
  }

  /** Daily sheet: every driver who ran a trip that day, with the three checks, saved together. */
  async function openDaySheet() {
    const dateInput = h('input', { type: 'date', id: 'd-date', max: todayIst(), value: todayIst(), 'aria-label': 'Date' });
    const list = h('div', { class: 'tbl-wrap scroll day-sheet' });
    const info = h('div', { class: 's' });
    let lines = [];
    const addVeh = h('select', { 'aria-label': 'Add vehicle' }, h('option', { value: '' }, '+ Add a vehicle not in trips'),
      activeVehicles.map((v) => h('option', { value: v.Vehicle_ID }, v.Vehicle_No)));
    async function loadDay() {
      mount(list, h('p', { class: 's' }, 'Loading…'));
      try {
        const d = await api.get(`/api/v1/cleaning/day?date=${dateInput.value}`);
        lines = d.lines.map((l) => ({ ...l, sel: Object.fromEntries(CHECKS.map(([k]) => [k, l.check ? l.check[k] : 'OK'])) }));
        info.textContent = `${formatNumber(d.lines.length)} drivers from that day's trips · ${formatNumber(d.entered)} already entered (shown greyed, not saved again).`;
        drawDay();
      } catch (err) { mount(list, h('p', { class: 'status error' }, err.message)); }
    }
    function drawDay() {
      const drvOptions = (l) => {
        const s = h('select', { 'aria-label': 'Driver', onchange: (e) => { const d = drivers.find((x) => x.Driver_ID === e.target.value); l.Driver_ID = e.target.value; l.Driver_Name = d ? d.Driver_Name : ''; } },
          h('option', { value: '' }, '— Driver —'), drivers.map((d) => h('option', { value: d.Driver_ID, selected: l.Driver_ID === d.Driver_ID }, d.Driver_Name)));
        return s;
      };
      mount(list, h('table', {},
        h('thead', {}, h('tr', {}, ['Vehicle', 'Driver', 'Route', 'Cleaning', 'Alcohol', 'Uniform', ''].map((x) => h('th', {}, x)))),
        h('tbody', {}, lines.length ? lines.map((l, i) => h('tr', { class: l.check ? 'done' : '' },
          h('td', { class: 'nowrap' }, h('b', {}, l.Vehicle_No)),
          h('td', {}, l.check || l.Driver_ID || l.Driver_Name ? l.Driver_Name || '—' : drvOptions(l)),
          h('td', { class: 's' }, l.Route_Name || '—'),
          CHECKS.map(([k]) => h('td', {}, l.check ? statusPill(l.check[k]) : h('select', { 'aria-label': k, class: l.sel[k] === 'OK' ? '' : 'bad-select', onchange: (e) => { l.sel[k] = e.target.value; e.target.className = e.target.value === 'OK' ? '' : 'bad-select'; } },
            ['OK', 'Not OK'].map((v) => h('option', { value: v, selected: l.sel[k] === v }, v))))),
          h('td', {}, l.check ? h('span', { class: 's' }, l.check.Cleaning_ID) : h('button', { class: 'link', type: 'button', title: 'Leave out', onclick: () => { lines.splice(i, 1); drawDay(); } }, '✕'))))
          : h('tr', {}, h('td', { colspan: 7, class: 'empty' }, 'No trips on this day. Add vehicles below.')))));
    }
    addVeh.addEventListener('change', () => {
      const v = activeVehicles.find((x) => x.Vehicle_ID === addVeh.value);
      if (v) { lines.push({ Vehicle_ID: v.Vehicle_ID, Vehicle_No: v.Vehicle_No, Driver_ID: '', Driver_Name: '', Route_ID: '', Route_Name: '', sel: { Cleaning_Status: 'OK', Alcohol_Check: 'OK', Uniform_Check: 'OK' } }); drawDay(); }
      addVeh.value = '';
    });
    dateInput.addEventListener('change', loadDay);
    dialog('Daily cleaning sheet', h('div', {},
      h('div', { class: 'cln-setup' }, h('label', {}, h('b', {}, 'Date '), dateInput), info),
      h('p', { class: 's' }, 'Everything starts as OK – change only what was Not OK, then save.'),
      list, addVeh),
    async (setError) => {
      const todo = lines.filter((l) => !l.check);
      if (!todo.length) { setError('Nothing new to save for this day.'); return false; }
      if (todo.some((l) => !l.Driver_ID && !l.Driver_Name)) { setError('Choose the driver for every added vehicle.'); return false; }
      try {
        const res = await api.post('/api/v1/cleaning/day', {
          date: dateInput.value,
          entries: todo.map((l) => ({ Vehicle_ID: l.Vehicle_ID, Driver_ID: l.Driver_ID || undefined, Driver_Name: l.Driver_ID ? undefined : l.Driver_Name, Route_ID: l.Route_ID || undefined, ...l.sel })),
        });
        toast(`Saved ${formatNumber(res.saved)} checks for ${formatDate(res.date)}${res.skipped ? ` · ${res.skipped} already entered` : ''}`);
        if (res.date.slice(0, 7) !== state.month) setMonth(res.date.slice(0, 7)); else loadAll();
        return true;
      } catch (err) {
        const lineErr = err.details && err.details.lines && err.details.lines[0];
        setError(lineErr ? `Line ${lineErr.line}: ${Object.entries(lineErr.fields || {}).map(([k, m]) => `${k} ${m}`).join(', ') || lineErr.message}` : err.message);
        return false;
      }
    }, 'Save checks').classList.add('wide-modal');
    loadDay();
  }

  async function remove(r) {
    if (!await confirmDialog('Delete check?', `${r.Cleaning_ID} – ${r.Driver_Name}, ${r.Vehicle_No}, ${formatDate(r.Cleaning_Date)}. It stays in the sheet marked as deleted.`, 'Delete')) return;
    try { await api.del(`/api/v1/cleaning/${encodeURIComponent(r.Cleaning_ID)}?expectedVersion=${r.Version}`); toast(`Deleted ${r.Cleaning_ID}`); } catch (err) { toast(err.message, 'bad'); }
    loadAll();
  }

  async function exportChecks(btn) {
    btn.disabled = true;
    try {
      const res = await api.get(`/api/v1/cleaning?${qs({ export: '1', pageSize: 50000, page: 1 })}`, { full: true });
      downloadCsv(`otms-cleaning-checks-${state.month}.csv`, ['Cleaning_ID', 'Cleaning_Date', 'Vehicle_No', 'Driver_ID', 'Driver_Name', 'Route_Name',
        'Cleaning_Status', 'Alcohol_Check', 'Uniform_Check', 'Eligible', 'Remarks'], res.data);
    } catch (err) { toast(err.message, 'bad'); } finally { btn.disabled = false; }
  }

  const exportBtn = h('button', { class: 'btn' }, 'Export checks');
  exportBtn.addEventListener('click', () => exportChecks(exportBtn));
  mount(outlet,
    h('header', {}, filters),
    h('div', { class: 'tbl-tools' }, h('h2', { class: 'sec-title grow' }, 'Daily checks ', h('small', {}, ' latest entered first'), ' ', driverChip),
      exportBtn,
      can.create ? h('button', { class: 'btn', onclick: openDaySheet }, 'Daily sheet') : null,
      can.create ? h('button', { class: 'btn primary', onclick: () => openForm(null) }, 'Add check') : null),
    h('div', { class: 'tbl-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, ['ID', 'Date', 'Vehicle no', 'Driver name', 'Route', 'Cleaning', 'Alcohol check', 'Uniform', 'Result'].map((x) => h('th', {}, x)), (can.update || can.delete) ? h('th', {}, '') : null)),
      tbody)),
    pagerBox,
    busy,
    tileBox,
    reportBox,
    monthsBox,
    h('p', { class: 'note' }, 'Saved in the Cleaning_Transactions sheet; working days in Cleaning_Working_Days. Deleted checks stay in the sheet marked as deleted.'));
  await loadAll();
}
