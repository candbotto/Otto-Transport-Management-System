import { h, mount, clear, formatDate, formatDateTime } from '../core/dom.js';
import { api } from '../core/api.js';
import { auth } from '../core/auth.js';
import { dialog } from '../core/dialog.js';
import { money, pager, toast, filterBar } from './expense.parts.js';

const PILL = { Pending: 'warn', Approved: 'good', Rejected: 'bad', Reopened: 'muted' };

/**
 * Approvals: overtime entries wait here until an approver (Supervisor, Manager, Admin, Super Admin) decides.
 *   Pending  – tick entries and Approve / Reject (a reason is required to reject)
 *   Approved / Rejected – Reopen sends an entry back to Pending
 *   History  – every decision (Approvals sheet)
 * Nobody approves their own entry, except a Super Admin.
 */
const KINDS = {
  overtime: { noun: 'overtime', title: 'Overtime', cols: ['Date', 'Driver', 'Vehicle', 'OT rule', 'Details'], search: 'Search driver, vehicle, rule, OT no…',
    note: 'Approved overtime is locked and counts in Reports › Overtime and in the monthly Overtime bill. Rejected entries go back to the person who entered them with your reason. Nobody approves their own entry (except a Super Admin). Every decision is kept in the Approvals sheet.' },
  maintenance: { noun: 'job cards', title: 'Maintenance job cards', cols: ['Date', 'Workshop / vendor', 'Vehicle', 'Work', 'Details'], search: 'Search vendor, vehicle, work, bill no…',
    note: 'Every new or changed maintenance entry is a job card: approve the work and the bill here before the month\'s Maintenance bill is sent. Entries made before 27 Dec 2026 count as approved. Every decision is kept in the Approvals sheet.' },
};

export async function render(outlet, { route } = {}) {
  const entity = route && route.name === 'maintenance' ? 'maintenance' : 'overtime';
  const K = KINDS[entity];
  const canDecide = auth.can('approvals:approve');
  const state = { status: 'Pending', from: '', to: '', q: '', page: 1 };
  const picked = new Map();
  const tabsBar = h('div', { class: 'sheet-tabs', role: 'tablist', 'aria-label': 'Approvals' });
  const tabBtn = {};
  for (const [k, label] of [['Pending', 'Waiting'], ['Approved', 'Approved'], ['Rejected', 'Rejected'], ['History', 'History']]) {
    tabBtn[k] = h('button', { type: 'button', role: 'tab', class: 'sheet-tab', onclick: () => { state.status = k; state.page = 1; picked.clear(); load(); } }, label);
    tabsBar.appendChild(tabBtn[k]);
  }

  let t;
  const fromIn = h('input', { type: 'date', id: 'f-from', onchange: (e) => { state.from = e.target.value; state.page = 1; load(); } });
  const toIn = h('input', { type: 'date', id: 'f-to', onchange: (e) => { state.to = e.target.value; state.page = 1; load(); } });
  const filters = h('div', {},
    h('label', {}, h('b', {}, 'From '), fromIn), h('label', {}, h('b', {}, 'To '), toIn),
    h('input', { type: 'search', placeholder: K.search, 'aria-label': 'Search', oninput: (e) => { clearTimeout(t); t = setTimeout(() => { state.q = e.target.value.trim(); state.page = 1; load(); }, 400); } }));
  const setRange = (from, to) => { state.from = from; state.to = to; fromIn.value = from; toIn.value = to; state.page = 1; load(); };

  const head = h('thead');
  const tbody = h('tbody');
  const tools = h('div', { class: 'tbl-tools' });
  const pagerBox = h('div', { class: 'pager' });
  const busy = h('div', { class: 'progress', hidden: true }, h('i'));
  const qs = (extra = {}) => new URLSearchParams(Object.entries({ ...state, ...extra }).filter(([, v]) => v !== '' && v !== undefined)).toString();
  let rows = [];
  let seq = 0;

  async function load() {
    const mine = ++seq;
    busy.hidden = false;
    Object.entries(tabBtn).forEach(([k, b]) => { b.classList.toggle('active', k === state.status); b.setAttribute('aria-selected', String(k === state.status)); });
    try {
      if (state.status === 'History') {
        const res = await api.get(`/api/v1/approvals/history?${qs({ status: '', pageSize: 50, entity })}`, { full: true });
        if (mine === seq) drawHistory(res);
      } else {
        const res = await api.get(`/api/v1/approvals?entity=${entity}&${qs()}`, { full: true });
        if (mine === seq) drawList(res);
      }
    } catch (err) { if (mine === seq) toast(err.message, 'bad'); } finally { if (mine === seq) busy.hidden = true; }
  }

  function decideButtons() {
    clear(tools);
    tools.appendChild(h('h2', { class: 'sec-title grow' }, state.status === 'Pending' ? `${K.title} waiting for approval` : `${state.status} ${K.noun}`,
      h('small', {}, picked.size ? ` · ${picked.size} ticked` : '')));
    if (!canDecide) return;
    const sel = () => [...picked.values()];
    if (state.status === 'Pending') {
      tools.append(
        h('button', { class: 'btn', disabled: !picked.size, onclick: () => askReject(sel()) }, 'Reject ticked'),
        h('button', { class: 'btn primary', disabled: !picked.size, onclick: () => decide('approve', sel()) }, 'Approve ticked'));
    } else if (state.status !== 'History') {
      tools.append(h('button', { class: 'btn', disabled: !picked.size, onclick: () => decide('reopen', sel()) }, 'Reopen ticked'));
    }
  }

  function drawList(res) {
    rows = res.data;
    tabBtn.Pending.textContent = `Waiting (${res.counts.Pending})`;
    tabBtn.Approved.textContent = `Approved (${res.counts.Approved})`;
    tabBtn.Rejected.textContent = `Rejected (${res.counts.Rejected})`;
    const pickable = rows.filter((r) => r.canDecide);
    const all = h('input', {
      type: 'checkbox', 'aria-label': 'Tick all on this page', disabled: !canDecide || !pickable.length,
      checked: pickable.length > 0 && pickable.every((r) => picked.has(r.id)),
      onchange: (e) => { pickable.forEach((r) => (e.target.checked ? picked.set(r.id, r) : picked.delete(r.id))); drawList(res); },
    });
    mount(head, h('tr', {}, h('th', {}, all), K.cols.map((x) => h('th', {}, x)), h('th', { class: 'num' }, 'Amount'),
      h('th', {}, state.status === 'Pending' ? 'Entered by' : 'Decision'), canDecide ? h('th', {}, '') : null));
    clear(tbody);
    if (!rows.length) tbody.appendChild(h('tr', {}, h('td', { colspan: 9, class: 'empty' }, state.status === 'Pending' ? 'Nothing is waiting for approval.' : 'No entries here.')));
    for (const r of rows) {
      const box = h('input', {
        type: 'checkbox', 'aria-label': `Tick ${r.id}`, checked: picked.has(r.id), disabled: !r.canDecide,
        title: r.ownEntry && !r.canDecide ? 'Your own entry – another approver must decide it' : '',
        onchange: (e) => { if (e.target.checked) picked.set(r.id, r); else picked.delete(r.id); decideButtons(); },
      });
      tbody.appendChild(h('tr', {},
        h('td', {}, box),
        h('td', { class: 'nowrap' }, formatDate(r.date), h('div', { class: 's' }, r.id)),
        h('td', {}, h('b', {}, r.who)),
        h('td', { class: 'nowrap' }, r.vehicle),
        h('td', { class: 's' }, r.title),
        h('td', { class: 's' }, r.detail || '—', r.remarks ? h('div', {}, r.remarks) : null),
        h('td', { class: 'num' }, money(r.amount)),
        state.status === 'Pending'
          ? h('td', { class: 's' }, r.enteredBy, h('div', {}, formatDateTime(r.enteredAt)), r.ownEntry ? h('div', {}, h('span', { class: 'pill muted' }, 'Your entry')) : null)
          : h('td', { class: 's' }, h('span', { class: `pill ${PILL[r.status]}` }, r.status), h('div', {}, `${r.decidedBy} · ${formatDateTime(r.decidedAt)}`), r.comment ? h('div', {}, r.comment) : null),
        canDecide ? h('td', { class: 'actions' }, r.canDecide ? (state.status === 'Pending'
          ? [h('button', { class: 'btn small', onclick: () => decide('approve', [r]) }, 'Approve'), h('button', { class: 'btn small', onclick: () => askReject([r]) }, 'Reject')]
          : h('button', { class: 'btn small', onclick: () => decide('reopen', [r]) }, 'Reopen')) : null) : null));
    }
    decideButtons();
    pager(pagerBox, { page: res.page, pages: res.pages, total: res.total, noun: 'entries', go: (p) => { state.page = p; load(); } });
  }

  function drawHistory(res) {
    clear(tools);
    tools.appendChild(h('h2', { class: 'sec-title grow' }, 'Decisions', h('small', {}, ' newest first')));
    mount(head, h('tr', {}, ['When', 'Entry', 'Decision', 'By', 'Entered by', 'Reason / comment'].map((x) => h('th', {}, x))));
    clear(tbody);
    if (!res.data.length) tbody.appendChild(h('tr', {}, h('td', { colspan: 6, class: 'empty' }, 'No decisions yet.')));
    for (const r of res.data) {
      tbody.appendChild(h('tr', {},
        h('td', { class: 'nowrap' }, formatDateTime(r.Decided_At)),
        h('td', {}, h('b', {}, r.Record_ID), h('div', { class: 's' }, r.Entity === 'overtime' ? 'Overtime' : r.Entity === 'maintenance' ? 'Maintenance job card' : r.Entity)),
        h('td', {}, h('span', { class: `pill ${PILL[r.Status] || 'muted'}` }, r.Status)),
        h('td', {}, r.Decided_By_Name),
        h('td', { class: 's' }, r.Requested_By_Name),
        h('td', { class: 's' }, r.Comment || '')));
    }
    pager(pagerBox, { page: res.page, pages: res.pages, total: res.total, noun: 'decisions', go: (p) => { state.page = p; load(); } });
  }

  async function decide(action, list, comment = '') {
    try {
      const out = await api.post('/api/v1/approvals/decide', { entity, action, comment, items: list.map((r) => ({ id: r.id, version: r.version })) });
      const verb = { approve: 'Approved', reject: 'Rejected', reopen: 'Reopened' }[action];
      if (out.done.length) toast(`${verb} ${out.done.length} ${out.done.length === 1 ? 'entry' : 'entries'}`);
      if (out.failed.length) toast(`${out.failed.length} not changed: ${out.failed.map((f) => `${f.id} ${f.message}`).join('; ')}`, 'warn');
      if (out.historySaved === false) toast('Decision saved, but the Approvals history sheet could not be written.', 'warn');
      list.forEach((r) => picked.delete(r.id));
      window.dispatchEvent(new Event('otms:approvals-changed'));
      load();
      return true;
    } catch (err) {
      toast(err.message, 'bad');
      return false;
    }
  }

  function askReject(list) {
    const reason = h('textarea', { rows: 3, maxlength: 500, id: 'rej-reason', required: true });
    dialog(`Reject ${list.length === 1 ? list[0].id : `${list.length} entries`}?`, [
      h('div', { class: 'field wide' }, h('label', { for: 'rej-reason' }, 'Reason', h('span', { class: 'req' }, ' *')), reason,
        h('div', { class: 's' }, 'The person who entered it sees this reason and can fix the entry; the fix comes back here.')),
    ], async (setError) => {
      if (!reason.value.trim()) { setError('Please give a reason.'); return false; }
      return decide('reject', list, reason.value.trim());
    }, 'Reject');
  }

  mount(outlet, tabsBar,
    h('header', { class: 'filter-bar' }, filterBar(filters, setRange)),
    tools, busy,
    h('div', { class: 'tbl-wrap' }, h('table', {}, head, tbody)),
    pagerBox,
    h('p', { class: 'note' }, K.note));
  await load();
}
