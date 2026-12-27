import { h, mount, formatNumber, todayIst } from '../core/dom.js';
import { api } from '../core/api.js';
import { money, toast } from './expense.parts.js';
import { printOvertimePayment } from './overtime.view.js';

/**
 * Monthly Bills › Overtime payment (27 Dec 2026): approved overtime of one month per driver, after the daily cap,
 * with the payment sheet print (the sign-off carries the month's Overtime bill approvals once approved).
 */
const lastDay = (ym) => new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).toISOString().slice(0, 10);

export async function renderOvertimePayment(outlet) {
  const state = { month: todayIst().slice(0, 7) };
  const body = h('div');
  const monthIn = h('input', { type: 'month', value: state.month, max: todayIst().slice(0, 7), 'aria-label': 'Month', onchange: (e) => { if (e.target.value) { state.month = e.target.value; load(); } } });
  const range = () => ({ from: `${state.month}-01`, to: lastDay(state.month) });

  async function load() {
    mount(body, h('p', { class: 'note' }, 'Loading…'));
    try {
      const { from, to } = range();
      const p = await api.get(`/api/v1/overtime/payment?from=${from}&to=${to}`);
      mount(body,
        p.pendingCount ? h('div', { class: 'status warn', role: 'alert' }, `${formatNumber(p.pendingCount)} overtime entr${p.pendingCount === 1 ? 'y is' : 'ies are'} still waiting for approval and not included (Approvals › Overtime entries).`) : null,
        h('div', { class: 'tbl-wrap' }, h('table', { class: 'list-cards' },
          h('thead', {}, h('tr', {}, ['S.No', 'Emp Id', 'Driver', 'Bank Acc No', 'OT days', 'Entries', 'Approved OT', 'Daily cap cut', 'Total amount'].map((x, i) => h('th', { class: i >= 4 || i === 0 ? 'num' : null }, x)))),
          h('tbody', {}, p.rows.length ? p.rows.map((r, i) => h('tr', {},
            h('td', { class: 'num' }, String(i + 1)), h('td', {}, r.Employee_ID || '—'), h('td', {}, h('b', {}, r.Driver_Name)), h('td', {}, r.Bank_Acc_No || '—'),
            h('td', { class: 'num' }, formatNumber(r.days)), h('td', { class: 'num' }, formatNumber(r.entries)), h('td', { class: 'num' }, money(r.gross)),
            h('td', { class: 'num' }, r.capCut ? money(r.capCut) : '—'), h('td', { class: 'num' }, h('b', {}, money(r.payable)))))
            : h('tr', {}, h('td', { colspan: 9, class: 'empty' }, 'No approved overtime in this month.'))),
          p.rows.length ? h('tfoot', {}, h('tr', { class: 'total' }, h('td', { colspan: 8 }, h('b', {}, 'Total')), h('td', { class: 'num' }, h('b', {}, money(p.total))))) : null)));
    } catch (err) { mount(body, h('div', { class: 'status error', role: 'alert' }, err.message)); }
  }

  const printBtn = h('button', { class: 'btn primary', type: 'button', onclick: async () => {
    printBtn.disabled = true;
    try { const { from, to } = range(); await printOvertimePayment(from, to); } catch (err) { toast(err.message, 'bad'); } finally { printBtn.disabled = false; }
  } }, 'Payment sheet (Print / Save as PDF)');

  mount(outlet,
    h('header', { class: 'filter-bar' }, h('div', { class: 'filters' }, h('label', {}, h('b', {}, 'Month '), monthIn))),
    h('div', { class: 'tbl-tools' }, h('h2', { class: 'sec-title grow' }, 'Overtime payment', h('small', {}, ' approved overtime per driver, daily cap applied')), printBtn),
    body);
  await load();
}
