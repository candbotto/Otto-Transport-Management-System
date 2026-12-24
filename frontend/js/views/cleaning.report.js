import { h, mount, formatDate, formatNumber, todayIst } from '../core/dom.js';
import { api } from '../core/api.js';
import { auth } from '../core/auth.js';
import { confirmDialog } from '../core/dialog.js';
import { money, downloadCsv, toast } from './expense.parts.js';

/**
 * Reports › Cleaning amount (Super Admin / Admin). Per driver, per month:
 * cleaning amount = fixed amount (₹2,500) ÷ working days of the month × eligible days
 * (a day is eligible when Cleaning, Alcohol check and Uniform are all OK).
 * Working days are set here; the report can be downloaded, printed or saved to Cleaning_Monthly_Summary.
 */
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthName = (ym) => { const [y, m] = ym.split('-').map(Number); return `${MONTHS[m - 1]} ${y}`; };
const longMonth = (ym) => new Date(`${ym}-01T00:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const rupees = (n) => (n === null || n === undefined || n === '' ? '—' : `₹${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`);

export async function renderCleaningAmount(outlet) {
  const can = { update: auth.can('cleaning:update') };
  const state = { month: todayIst().slice(0, 7) };
  const reportBox = h('div', { class: 'card' });
  const monthsBox = h('div', { class: 'card' });
  const monthInput = h('input', { type: 'month', value: state.month, max: todayIst().slice(0, 7), 'aria-label': 'Month', onchange: (e) => setMonth(e.target.value) });
  let report = null;
  const keyOf = (r) => r.Driver_ID || `NAME:${String(r.Driver_Name || '').toUpperCase().replace(/[^A-Z]/g, '')}`;
  const setMonth = (m) => { if (!m) return; state.month = m; monthInput.value = m; loadReport(); loadMonths(); };
  async function loadReport() {
    try { report = await api.get(`/api/v1/cleaning/summary/${state.month}`); drawReport(); } catch (err) { toast(err.message, 'bad'); }
  }
  async function loadMonths() {
    try { drawMonths(await api.get('/api/v1/cleaning/months')); } catch (err) { toast(err.message, 'bad'); }
  }
  const load = () => {};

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
      h('td', {}, h('b', {}, d.Driver_Name)),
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
      h('div', { class: 'masthead' }, h('img', { class: 'logo-l', width: 56, height: 56, src: 'assets/img/otto-logo.png', alt: 'OTTO' }),
        h('div', { class: 'company' }, 'Otto Clothing Pvt Ltd'), h('img', { class: 'logo-r', width: 119, height: 38, src: 'assets/img/cb-logo.jpg', alt: 'C&B Consulting & Beyond' })),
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


  const first = await api.get('/api/v1/cleaning/months').catch(() => []);
  if (first.length && !first.some((m) => m.month === state.month)) { state.month = first[0].month; monthInput.value = state.month; }
  mount(outlet,
    h('header', { class: 'filter-bar' }, h('div', { class: 'fbar' }, h('label', {}, h('b', {}, 'Month '), monthInput))),
    reportBox, monthsBox);
  await Promise.all([loadReport(), loadMonths()]);
}
