import { h, mount, clear, toast, formatDate, formatNumber, todayIst } from '../core/dom.js';
import { api } from '../core/api.js';
import { confirmDialog } from '../core/dialog.js';
import { readTableFile } from '../core/fileread.js';

/** Pieces shared by the expense screens (FASTag, food): money, tiles, vehicle table, pager, CSV, file import. */

const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 });
export const money = (n) => (n === '' || n === null || n === undefined ? '' : inr.format(n));
export const monthStart = () => `${todayIst().slice(0, 8)}01`;

export function tiles(el, items) {
  mount(el, items.map(([k, v, sub]) => h('div', { class: 'tile' }, h('div', { class: 'k' }, k), h('div', { class: 'v' }, v),
    sub ? h('div', { class: 's' }, sub) : null)));
}

/** Vehicle-wise expense for vehicles in the vehicle master, with the rest shown as one line. */
export function vehicleTable(el, { list, outside, countLabel, onPick, showOutside = true, extra = null, showType = false }) {
  const total = list.reduce((s, r) => s + r.amount, 0);
  const max = Math.max(1, ...list.map((r) => r.amount));
  mount(el, h('div', { class: 'tbl-wrap' }, h('table', {},
    h('thead', {}, h('tr', {}, h('th', {}, 'Vehicle'), showType ? h('th', {}, 'Vehicle type') : null, h('th', { class: 'num' }, countLabel), extra ? h('th', { class: 'num' }, extra.label) : null, h('th', { class: 'num' }, 'Expense'), h('th', {}, 'Share'))),
    h('tbody', {},
      list.length ? null : h('tr', {}, h('td', { colspan: 4 + (extra ? 1 : 0) + (showType ? 1 : 0), class: 'empty' }, 'No expenses for vehicles in the vehicle master in this period.')),
      list.map((r) => h('tr', {},
        h('td', {}, h('button', { class: 'link', title: 'Show this vehicle only', onclick: () => onPick(r.Vehicle_ID) }, h('b', {}, r.Vehicle_No))),
        showType ? h('td', {}, r.Vehicle_Type || h('span', { class: 's' }, '—')) : null,
        h('td', { class: 'num' }, formatNumber(r.count)),
        extra ? h('td', { class: 'num' }, formatNumber(r[extra.key])) : null,
        h('td', { class: 'num' }, money(r.amount)),
        h('td', { class: 'bar-cell' }, h('span', { class: 'bar' }, h('i', { style: { width: `${(r.amount / max) * 100}%` } })),
          h('span', { class: 's' }, ` ${total ? ((r.amount / total) * 100).toFixed(1) : '0.0'}%`)))),
      list.length ? h('tr', { class: 'total' }, h('td', {}, 'Total – vehicle master'), showType ? h('td', {}) : null, h('td', { class: 'num' }, formatNumber(list.reduce((s, r) => s + r.count, 0))),
        extra ? h('td', { class: 'num' }, formatNumber(Math.round(list.reduce((s2, r) => s2 + (r[extra.key] || 0), 0) * 100) / 100)) : null,
        h('td', { class: 'num' }, money(total)), h('td', {})) : null,
      showOutside && outside && outside.rows ? h('tr', { class: 'sub' }, h('td', {}, 'Not linked to a vehicle in the master (not in totals above)'), showType ? h('td', {}) : null,
        h('td', { class: 'num' }, formatNumber(outside.rows)), extra ? h('td', {}) : null, h('td', { class: 'num' }, money(outside.amount)), h('td', {})) : null))));
}

export function pager(el, { page, pages, total, noun, go }) {
  const nums = (() => {
    if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1);
    const set = new Set([1, pages, page - 1, page, page + 1].filter((x) => x >= 1 && x <= pages));
    const out = [];
    [...set].sort((a, b) => a - b).forEach((x, i, arr) => { if (i && x - arr[i - 1] > 1) out.push('…'); out.push(x); });
    return out;
  })();
  mount(el,
    h('span', { class: 'info' }, `${formatNumber(total)} ${noun} · Page ${page} of ${pages}`),
    h('button', { disabled: page === 1, onclick: () => go(page - 1) }, 'Previous'),
    nums.map((p) => (p === '…' ? h('span', { class: 'gap' }, '…') : h('button', { class: page === p ? 'on' : '', onclick: () => go(p) }, String(p)))),
    h('button', { disabled: page === pages, onclick: () => go(page + 1) }, 'Next'));
}

function csvCell(v) {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export function downloadCsv(name, cols, rows) {
  const lines = [cols.join(','), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(','))];
  const a = h('a', { href: URL.createObjectURL(new Blob([`\ufeff${lines.join('\r\n')}`], { type: 'text/csv;charset=utf-8' })), download: name });
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

/**
 * File import dialog: pick one or more files → read in the browser → preview
 * (nothing saved) → import. `summaryRows(result)` lists what the preview shows.
 */
export function importDialog({ title, intro, endpoint, accept, multiple, summaryRows, onDone }) {
  const picker = h('input', { type: 'file', accept, multiple, 'aria-label': 'Choose files' });
  const status = h('div', { class: 'status', role: 'status' });
  const out = h('div', { class: 'import-out' });
  const previewBtn = h('button', { class: 'btn', type: 'button' }, 'Preview');
  const runBtn = h('button', { class: 'btn primary', type: 'button', hidden: true }, 'Import');
  const dlg = h('dialog', { class: 'modal wide-modal', 'aria-label': title },
    h('h2', {}, title), h('p', {}, intro), h('div', { class: 'field' }, picker), status, out,
    h('div', { class: 'modal-actions' }, h('button', { class: 'btn', type: 'button', onclick: () => dlg.close() }, 'Close'), previewBtn, runBtn));
  dlg.addEventListener('close', () => dlg.remove());
  document.body.appendChild(dlg);
  dlg.showModal();

  let files = [];
  picker.addEventListener('change', () => { files = [...picker.files]; runBtn.hidden = true; clear(out); status.textContent = ''; });

  const add = (a, b) => {
    const o = { ...a };
    for (const [k, v] of Object.entries(b)) {
      if (typeof v === 'number') o[k] = (o[k] || 0) + v;
      else if (k === 'firstDate') o[k] = !o[k] || (v && v < o[k]) ? v : o[k];
      else if (k === 'lastDate') o[k] = !o[k] || (v && v > o[k]) ? v : o[k];
    }
    return o;
  };

  async function go(dryRun) {
    if (!files.length) { status.className = 'status error'; status.textContent = 'Choose a file first.'; return; }
    previewBtn.disabled = true; runBtn.disabled = true; clear(out); status.className = 'status';
    let total = {};
    const perFile = [];
    try {
      for (const [i, f] of files.entries()) {
        status.textContent = `${dryRun ? 'Checking' : 'Importing'} ${f.name} (${i + 1} of ${files.length})…`;
        const rows = await readTableFile(f);
        if (!rows.length) throw new Error(`${f.name}: no table found`);
        const r = await api.post(endpoint, { rows, file: f.name, dryRun });
        perFile.push([f.name, r]);
        total = add(total, r);
      }
      mount(out,
        h('table', { class: 'kv' }, h('tbody', {}, summaryRows(total, dryRun).filter(Boolean).map(([k, v, tone]) =>
          h('tr', {}, h('td', {}, k), h('td', { class: `num${tone ? ` tone-${tone}` : ''}` }, typeof v === 'number' ? formatNumber(v) : (v || '—')))))),
        files.length > 1 ? h('details', {}, h('summary', {}, 'Per file'), h('table', { class: 'kv' }, h('tbody', {},
          perFile.map(([n, r]) => h('tr', {}, h('td', {}, n), h('td', { class: 'num' }, `${formatNumber(dryRun ? r.toImport : r.imported)} new · ${formatNumber(r.alreadyIn)} already in`)))))) : null);
      if (dryRun) {
        status.textContent = total.toImport ? 'Preview ready – nothing has been saved yet.' : 'Nothing new to import: everything in these files is already in OTMS.';
        runBtn.hidden = !total.toImport;
        runBtn.textContent = `Import ${formatNumber(total.toImport)} rows`;
      } else {
        status.className = 'status ok';
        status.textContent = `Done. ${formatNumber(total.imported)} rows imported.`;
        runBtn.hidden = true;
        onDone();
      }
    } catch (err) {
      status.className = 'status error';
      status.textContent = err.message;
    } finally {
      previewBtn.disabled = false; runBtn.disabled = false;
    }
  }
  previewBtn.addEventListener('click', () => go(true));
  runBtn.addEventListener('click', async () => {
    if (await confirmDialog(`${title}?`, `${runBtn.textContent}. This adds rows to the sheet and is recorded in the audit log.`, 'Import')) go(false);
  });
}

export const dateRange = (a, b) => (a ? `${formatDate(a)} – ${formatDate(b)}` : '');
export { toast };

// ---------- periods ----------
const ymd = (d) => d.toISOString().slice(0, 10);
export function monthRange(anyDay) {
  const [y, m] = anyDay.slice(0, 7).split('-').map(Number);
  return [`${anyDay.slice(0, 7)}-01`, ymd(new Date(Date.UTC(y, m, 0)))];
}
/** Quick period buttons. `set(from, to)` applies the range. */
export function periodButtons(set) {
  const today = todayIst();
  const [y, m] = today.split('-').map(Number);
  const last = ymd(new Date(Date.UTC(y, m - 2, 1)));
  const opts = [
    ['This month', () => set(monthStart(), today)],
    ['Last month', () => set(...monthRange(last))],
    ['Last 3 months', () => set(ymd(new Date(Date.UTC(y, m - 3, 1))), today)],
    ['This year', () => set(`${y}-01-01`, today)],
    ['All', () => set('', '')],
  ];
  return h('div', { class: 'periods', role: 'group', 'aria-label': 'Period' }, opts.map(([t, fn]) => h('button', { class: 'btn small', type: 'button', onclick: fn }, t)));
}
/**
 * On first load: if nothing is in the current month but there is older data,
 * jump to the latest month that has data (e.g. statements end last month).
 */
export function autoLatestMonth(res, state, set) {
  if (res.total || !res.latestDate || !state.from || res.latestDate >= state.from) return false;
  const [f, t] = monthRange(res.latestDate);
  set(f, t);
  toast(`Nothing yet this month – showing ${formatDate(res.latestDate).replace(/^\d+ /, '')}, the latest month with data.`, 'warn');
  return true;
}
