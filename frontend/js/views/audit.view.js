import { h, mount, clear, formatDateTime, todayIst } from '../core/dom.js';
import { api } from '../core/api.js';
import { dialog } from '../core/dialog.js';
import { pager, toast, filterBar, monthStart, downloadCsv } from './expense.parts.js';
import { auth } from '../core/auth.js';

const PILL = {
  CREATE: 'good', UPDATE: 'warn', DELETE: 'bad', IMPORT: 'muted', UPDATE_MANY: 'warn',
  LOGIN_SUCCESS: 'muted', LOGIN_FAILED: 'bad', LOGOUT: 'muted', PASSWORD_CHANGED: 'warn',
};
const WORD = { CREATE: 'Added', UPDATE: 'Changed', DELETE: 'Deleted', IMPORT: 'Imported', UPDATE_MANY: 'Bulk change' };
const show = (v) => {
  if (v === null || v === undefined || v === '') return '—';
  return typeof v === 'object' ? JSON.stringify(v) : String(v);
};

/** Admin › Audit log: who added, changed, deleted, imported, approved or signed in – and what changed. Read only. */
export async function render(outlet) {
  const state = { from: monthStart(), to: todayIst(), entity: '', user: '', action: '', q: '', page: 1 };
  const change = (key) => (e) => { state[key] = e.target.value.trim(); state.page = 1; load(); };
  let t;
  const fromIn = h('input', { type: 'date', id: 'f-from', value: state.from, onchange: change('from') });
  const toIn = h('input', { type: 'date', id: 'f-to', value: state.to, onchange: change('to') });
  const entitySel = h('select', { 'aria-label': 'Module', onchange: change('entity') }, h('option', { value: '' }, 'Every module'));
  const userSel = h('select', { 'aria-label': 'User', onchange: change('user') }, h('option', { value: '' }, 'Every user'));
  const actionSel = h('select', { 'aria-label': 'Action', onchange: change('action') }, h('option', { value: '' }, 'Every action'));
  const filters = h('div', {},
    h('label', {}, h('b', {}, 'From '), fromIn), h('label', {}, h('b', {}, 'To '), toIn),
    entitySel, userSel, actionSel,
    h('input', { type: 'search', placeholder: 'Search record no, value…', 'aria-label': 'Search', oninput: (e) => { clearTimeout(t); t = setTimeout(() => change('q')(e), 400); } }));
  const setRange = (from, to) => { state.from = from; state.to = to; fromIn.value = from; toIn.value = to; state.page = 1; load(); };

  const tbody = h('tbody');
  const pagerBox = h('div', { class: 'pager' });
  const busy = h('div', { class: 'progress', hidden: true }, h('i'));
  const qs = () => new URLSearchParams(Object.entries(state).filter(([, v]) => v !== '' && v !== undefined)).toString();
  let filled = false;
  let seq = 0;

  const fill = (sel, items) => {
    const keep = sel.value;
    while (sel.options.length > 1) sel.remove(1);
    items.forEach((o) => sel.appendChild(h('option', { value: o.value }, o.label)));
    sel.value = keep;
  };

  async function load() {
    const mine = ++seq;
    busy.hidden = false;
    try {
      const res = await api.get(`/api/v1/audit?${qs()}`, { full: true });
      if (mine !== seq) return;
      if (!filled) {
        filled = true;
        fill(entitySel, res.options.entities);
        fill(userSel, res.options.users);
        fill(actionSel, res.options.actions.map((a) => ({ value: a, label: WORD[a] || a.replace(/_/g, ' ').toLowerCase().replace(/^./, (c) => c.toUpperCase()) })));
      }
      draw(res);
    } catch (err) { if (mine === seq) toast(err.message, 'bad'); } finally { if (mine === seq) busy.hidden = true; }
  }

  function draw(res) {
    clear(tbody);
    if (!res.data.length) tbody.appendChild(h('tr', {}, h('td', { colspan: 6, class: 'empty' }, 'Nothing recorded for these filters.')));
    for (const r of res.data) {
      tbody.appendChild(h('tr', {},
        h('td', { class: 'nowrap' }, formatDateTime(r.Timestamp)),
        h('td', {}, r.User_Name),
        h('td', {}, h('span', { class: `pill ${PILL[r.Action] || 'muted'}` }, WORD[r.Action] || r.Action.replace(/_/g, ' ').toLowerCase())),
        h('td', {}, r.Entity_Label, h('div', { class: 's' }, r.Record_ID)),
        h('td', { class: 's audit-changes' }, r.changes.length
          ? r.changes.map((c) => h('div', {}, h('b', {}, c.field.replace(/_/g, ' ')), ': ',
            r.Action === 'UPDATE' ? [h('span', { class: 'was' }, show(c.before)), ' → '] : null, show(c.after)))
          : '—',
        r.more ? h('div', {}, `… and ${r.more} more`) : null),
        h('td', { class: 'actions' }, h('button', { class: 'btn small', onclick: () => details(r.Audit_ID) }, 'Details'))));
    }
    pager(pagerBox, { page: res.page, pages: res.pages, total: res.total, noun: 'entries', go: (p) => { state.page = p; load(); } });
  }

  // 28 Dec 2026 (Super Admin): every audit entry matching the filters.
  async function exportAll(e) {
    const btn = e.currentTarget; btn.disabled = true;
    try {
      const res = await api.get(`/api/v1/audit?${qs()}&export=1&page=1&pageSize=50000`, { full: true });
      const rows = res.data.map((r) => ({
        When: formatDateTime(r.Timestamp), User: r.User_Name, Action: WORD[r.Action] || r.Action, Module: r.Entity_Label, Record: r.Record_ID,
        Changes: r.changes.map((c) => `${c.field.replace(/_/g, ' ')}: ${r.Action === 'UPDATE' ? `${show(c.before)} → ` : ''}${show(c.after)}`).join('; ') + (r.more ? ` … and ${r.more} more` : ''),
      }));
      downloadCsv(`otms-audit-log-${state.from || 'start'}-to-${state.to || todayIst()}`, ['When', 'User', 'Action', 'Module', 'Record', 'Changes'], rows);
    } catch (err) { toast(err.message, 'bad'); } finally { btn.disabled = false; }
  }

  async function details(id) {
    try {
      const r = await api.get(`/api/v1/audit/${encodeURIComponent(id)}`);
      const keys = [...new Set([...Object.keys(r.before || {}), ...Object.keys(r.after || {})])];
      const changed = new Set(r.changes.map((c) => c.field));
      const dlg = dialog(`${WORD[r.Action] || r.Action} · ${r.Entity_Label} ${r.Record_ID}`, [
        h('p', { class: 's' }, `${r.User_Name} · ${formatDateTime(r.Timestamp)} · request ${r.Request_ID || '—'}`),
        h('div', { class: 'tbl-wrap scroll' }, h('table', {},
          h('thead', {}, h('tr', {}, h('th', {}, 'Field'), h('th', {}, 'Before'), h('th', {}, 'After'))),
          h('tbody', {}, keys.length ? keys.map((k) => h('tr', { class: changed.has(k) ? 'sub' : null },
            h('td', {}, k), h('td', { class: 's' }, show((r.before || {})[k])), h('td', { class: 's' }, show((r.after || {})[k]))))
            : h('tr', {}, h('td', { colspan: 3, class: 'empty' }, 'No details recorded.'))))),
      ], async () => true, 'Close');
      dlg.classList.add('wide-modal');
    } catch (err) { toast(err.message, 'bad'); }
  }

  mount(outlet,
    h('header', { class: 'filter-bar' }, filterBar(filters, setRange)),
    h('div', { class: 'tbl-tools' }, h('h2', { class: 'sec-title grow' }, 'Audit log', h('small', {}, ' newest first · read only')),
      (auth.user || {}).role === 'SUPER_ADMIN' ? h('button', { class: 'btn', type: 'button', title: 'Every entry matching the filters – Excel, PDF or CSV', onclick: exportAll }, 'Export') : null),
    busy,
    h('div', { class: 'tbl-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, ['When', 'User', 'Action', 'Module / record', 'What changed', ''].map((x) => h('th', {}, x)))),
      tbody)),
    pagerBox,
    h('p', { class: 'note' }, 'Every save, delete, import, approval and sign-in is written to the Audit_Log sheet and can never be edited from OTMS. Highlighted rows in Details are the fields that changed. Passwords and tokens are never recorded.'));
  await load();
}
