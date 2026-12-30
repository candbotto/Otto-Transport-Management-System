import { h, mount, clear, toast, formatDate, formatNumber, todayIst, icon } from '../core/dom.js';
import { api } from '../core/api.js';
import { confirmDialog, dialog } from '../core/dialog.js';
import { searchable } from '../core/searchselect.js';
import { downloadXlsx, label } from '../core/xlsx.js';
import { chooseExport, isAdminRole, downloadCsvFile } from '../core/export.js';

/** Pieces shared by the expense screens: money, tiles, vehicle table, pager, CSV, add / edit form. */

const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 });
export const money = (n) => (n === '' || n === null || n === undefined ? '' : inr.format(n));
export const monthStart = () => `${todayIst().slice(0, 8)}01`;

export function tiles(el, items) {
  // 4th item (optional, 30 Dec 2026): icon name shown in a small circle at the top right of the tile.
  mount(el, items.map(([k, v, sub, ic]) => h('div', { class: ic ? 'tile has-ic' : 'tile' }, ic ? h('span', { class: 'tile-ic', 'aria-hidden': 'true' }, icon(ic)) : null,
    h('div', { class: 'k' }, k), h('div', { class: 'v' }, v),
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

// "1 fill", not "1 fills" (30 Dec 2026). "entries" → "entry"; words that don't end in a plain -s ("SMS") stay as they are.
export function singular(noun) {
  if (/ies$/.test(noun)) return noun.replace(/ies$/, 'y');
  if (/[a-z]s$/.test(noun) && !/ss$/.test(noun)) return noun.slice(0, -1);
  return noun;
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
    h('span', { class: 'info' }, `${formatNumber(total)} ${total === 1 ? singular(noun) : noun} · Page ${page} of ${pages}`),
    h('button', { disabled: page === 1, onclick: () => go(page - 1) }, 'Previous'),
    nums.map((p) => (p === '…' ? h('span', { class: 'gap' }, '…') : h('button', { class: page === p ? 'on' : '', onclick: () => go(p) }, String(p)))),
    h('button', { disabled: page === pages, onclick: () => go(page + 1) }, 'Next'));
}

/**
 * List download (27 Dec 2026: an Excel file, was CSV): `name` like "otms-fuel-2026-12-01-to-2026-12-27.csv" becomes
 * "OTMS fuel 2026-12-01 to 2026-12-27.xlsx" with one sheet – title, header row with readable names, the rows.
 * opts: { title, notes, total } (notes = lines under the table, e.g. approvals).
 */
// Cost fields that are named after the cost itself ("fuel", "emi" …): shown with ₹ in Excel.
const MONEY_KEYS = new Set(['fuel', 'adblue', 'maintenance', 'tyres', 'tolls', 'fastag', 'food', 'overtime', 'accidents', 'otherVariable', 'emi', 'insuranceTaxPermit',
  'salaryExpenses', 'operating', 'fixed', 'overall', 'total', 'costPerKm', 'costPerEmployee', 'operatingPerKm', 'costPerTrip', 'excessCost', 'spares', 'labour', 'gross', 'capCut', 'payable', 'pendingAmount', 'budget', 'actual', 'variance', 'cost']);
export function downloadCsv(name, cols, rows, opts = {}) {
  const base = niceName(String(name).replace(/\.(csv|xlsx)$/i, '').replace(/^otms-/i, ''));
  const Base = `${base.charAt(0).toUpperCase()}${base.slice(1)}`;
  const title = opts.title || `OTMS – ${Base}`;
  const meta = [`Downloaded ${formatDate(todayIst())} from OTMS · ${rows.length} rows`];
  const types = cols.map((c) => (MONEY_KEYS.has(c) ? 'money' : undefined));
  const sheet = (working) => [{ name: base.replace(/\s*\d{2}-[A-Za-z]{3}-\d{4}.*$|\s*\d{4}-\d{2}.*$/, '') || 'Data', title, meta, head: cols.map(label),
    rows: rows.map((r) => cols.map((c) => r[c])), total: opts.total || null, notes: opts.notes || [], types, working }];
  // 28 Dec 2026: one Export button – Excel or PDF for everyone; Excel with working and CSV for admins.
  const admin = isAdminRole();
  chooseExport(`Export – ${Base}`, [
    { label: 'Excel', hint: `${formatNumber(rows.length)} rows, ready to filter and total`, run: () => downloadXlsx(`OTMS ${Base}.xlsx`, sheet(false), { title }) },
    { label: 'PDF', hint: 'Opens the print window – choose "Save as PDF"', run: () => listPdf(title, cols, rows, types, opts, Base) },
    admin ? { label: 'Excel with working', hint: 'Totals and rates as live formulas, with a "How it is worked out" sheet', run: () => downloadXlsx(`OTMS ${Base} (working).xlsx`, sheet(true), { title, howNotes: opts.notes || [] }) } : null,
    admin ? { label: 'CSV', hint: 'Plain data for Tally or other systems', run: () => downloadCsvFile(`OTMS ${Base}`, [{ head: cols.map(label), rows: rows.map((r) => cols.map((c) => r[c])) }]) } : null,
  ]);
}

/** A list as a printable table (PDF via the print window). */
async function listPdf(title, cols, rows, types, opts, Base) {
  const { printTable } = await import('./report.out.js');
  const isNum = cols.map((c) => rows.length > 0 && rows.every((r) => r[c] === null || r[c] === undefined || r[c] === '' || typeof r[c] === 'number'));
  const fmt = (v, i) => {
    if (v === null || v === undefined || v === '') return '';
    if (typeof v === 'boolean') return v ? 'Yes' : 'No';
    if (typeof v === 'number') return types[i] === 'money' ? `₹${v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : formatNumber(v);
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(v))) return formatDate(String(v));
    return String(v);
  };
  await printTable({
    title: title.replace(/^OTMS – /, ''), file: `OTMS ${Base}`, landscape: cols.length > 6, compact: cols.length > 10,
    info: [['Rows', formatNumber(rows.length)], ['Printed', formatDate(todayIst())]],
    head: cols.map((c, i) => [label(c), isNum[i]]),
    rows: rows.map((r) => cols.map((c, i) => fmt(r[c], i))),
    total: opts.total ? opts.total.map((v, i) => fmt(v, i)) : null,
    notes: opts.notes || [],
  });
}
const MON3 = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "fleet-mis-2026-12-01-to-2026-12-27" → "fleet mis 01-Dec-2026 to 27-Dec-2026" (file names and titles). */
export function niceName(s) {
  return String(s).replace(/(\d{4})-(\d{2})-(\d{2})/g, (m, y, mo, d) => `${d}#${MON3[Number(mo) - 1]}#${y}`).replace(/(\d{4})-(\d{2})(?!\d|-)/g, (m, y, mo) => `${MON3[Number(mo) - 1]}#${y}`)
    .replace(/-to-/g, ' to ').replace(/-/g, ' ').replace(/#/g, '-').replace(/\s+/g, ' ').trim();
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
/**
 * 29 Dec 2026: options carried in the link, e.g. #/daily/trips?vehicle=VEH-0012&from=2026-11-01&to=2026-11-30
 * (Ask OTMS answers link straight to the screen with the same vehicle and dates).
 */
export function linkParams() {
  const q = new URLSearchParams(window.location.hash.split('?')[1] || '');
  const iso = (k) => (/^\d{4}-\d{2}-\d{2}$/.test(q.get(k) || '') ? q.get(k) : '');
  const from = iso('from'); const to = iso('to');
  return { from: from && to ? (from <= to ? from : to) : '', to: from && to ? (from <= to ? to : from) : '', day: iso('day'), vehicle: (q.get('vehicle') || '').trim(), q: (q.get('q') || '').trim() };
}

export function autoLatestMonth(res, state, set) {
  if (res.total || !res.latestDate || !state.from || res.latestDate >= state.from) return false;
  const [f, t] = monthRange(res.latestDate);
  set(f, t);
  toast(`Nothing yet this month – showing ${formatDate(res.latestDate).replace(/^\d+ /, '')}, the latest month with data.`, 'warn');
  return true;
}

/**
 * Add entry / Edit form shared by the expense screens.
 * fields: [{ key, label, type: 'date'|'number'|'text'|'select'|'textarea'|'time', options: [[value, label]],
 *            required, wide, max, step, placeholder, list (datalist values), hint }]
 * extra(els): optional — wire live hints between fields; may return a node shown under the fields.
 * save(payload): POST or PATCH; the form shows the server's field errors.
 * docs: optional docsBox (entry.docs.js) – required copies for new entries; files added while editing are linked
 *       to docsEntryId after saving (28 Dec 2026).
 */
export function entryForm(opts) {
  const { title, fields, record, save, extra, note, saveLabel, prefill, sticky, docs, docsEntryId } = opts;
  const editing = Boolean(record);
  const els = {};
  const errs = {};
  let again = false;
  const val = (f) => {
    if (record) return record[f.key] !== undefined && record[f.key] !== null ? String(record[f.key]) : '';
    if (prefill && prefill[f.key] !== undefined && prefill[f.key] !== null && prefill[f.key] !== '') return String(prefill[f.key]);
    return f.value ?? '';
  };
  const initial = (f) => (editing ? val(f) : '');
  const nodes = fields.map((f) => {
    const id = `ef-${f.key}`;
    let el;
    if (f.type === 'select') {
      el = h('select', { id }, h('option', { value: '' }, f.required ? '— Choose —' : (f.emptyLabel || '— None —')),
        (f.options || []).map(([v, l]) => h('option', { value: v, selected: val(f) === String(v) }, l)));
      if (val(f) && !(f.options || []).some(([v]) => String(v) === val(f))) el.appendChild(h('option', { value: val(f), selected: true }, f.missingLabel ? f.missingLabel(record) : val(f)));
    } else if (f.type === 'textarea') {
      el = h('textarea', { id, rows: 2, maxlength: f.max || 500 }, val(f));
    } else {
      el = h('input', {
        id, type: f.type || 'text', value: val(f), step: f.step, min: f.min, max: f.type === 'date' ? todayIst() : undefined,
        maxlength: f.type === 'text' || !f.type ? (f.max || 120) : undefined, placeholder: f.placeholder || '', class: f.upper ? 'upper' : '',
        list: f.list ? `${id}-list` : undefined,
      });
    }
    els[f.key] = el;
    errs[f.key] = h('div', { class: 'field-error', role: 'alert' });
    return h('div', { class: `field${f.wide ? ' wide' : ''}` },
      h('label', { for: id }, f.label, f.required ? h('span', { class: 'req' }, ' *') : null), el,
      f.list ? h('datalist', { id: `${id}-list` }, f.list.map((v) => h('option', { value: v }))) : null,
      f.hint ? h('div', { class: 's' }, f.hint) : null, errs[f.key]);
  });
  const live = extra ? extra(els) : null;
  const dlg = dialog(editing ? `Edit ${title}` : `Add ${title}`, h('div', { class: 'form-grid' }, nodes,
    live ? h('div', { class: 'wide' }, live) : null, docs ? docs.el : null, note ? h('p', { class: 'note wide' }, note) : null),
  async (setError) => {
    Object.values(errs).forEach((e) => { e.textContent = ''; });
    const payload = {};
    for (const f of fields) {
      if (f.skip) continue;
      const v = els[f.key].value.trim();
      if (editing ? v === initial(f) : v === '') continue;
      payload[f.key] = f.type === 'number' && v !== '' ? Number(v) : v;
    }
    if (docs && docs.busy()) { setError('Wait – a file is still uploading.'); return false; }
    if (docs && !editing) {
      const miss = docs.missing();
      if (miss.length) { setError(`Attach first: ${miss.join(', ')}`); return false; }
      payload.documents = docs.documents();
    }
    if (editing && !Object.keys(payload).length) {
      if (!docs || !docs.documents().length) return true;
      try { await docs.linkTo(docsEntryId); toast('Documents added'); return true; } catch (err) { setError(err.message); return false; }
    }
    try {
      await save(payload);
      if (docs && editing && docs.documents().length) await docs.linkTo(docsEntryId);
      if (again && !editing) {
        const keep = {};
        (sticky || []).forEach((k) => { if (els[k]) keep[k] = els[k].value; });
        setTimeout(() => entryForm({ ...opts, record: null, prefill: keep }), 0);
      }
      return true;
    } catch (err) {
      again = false;
      const fe = (err.details && err.details.fields) || {};
      Object.entries(fe).forEach(([k, m]) => { if (errs[k]) errs[k].textContent = m; });
      if (err.code === 'CONFLICT') setError('Someone else changed this entry. Close and try again.');
      else if (!Object.keys(fe).some((k) => errs[k])) setError(err.message);
      return false;
    }
  }, saveLabel || 'Save');
  dlg.classList.add('wide-modal');
  if (!editing && sticky) {
    // "Save & next": saves, then opens a fresh form keeping the date and other repeating fields.
    const form = dlg.querySelector('form');
    const saveBtn = form.querySelector('button[type=submit]');
    saveBtn.before(h('button', { class: 'btn', type: 'button', title: `Save and start the next entry with the same ${sticky.length > 1 ? 'date and details' : 'date'}`,
      onclick: () => { again = true; form.requestSubmit(saveBtn); } }, 'Save & next'));
  }
  return { dlg, els };
}

/**
 * One filter bar for every screen, built from the screen's own filter controls:
 *   [ search (wide) ] [ period ▾ (+ From/To when Custom) ] [ vehicle – type to search ] [ More filters ▾ ]
 * The other selects move under "More filters" (the button shows how many are in use).
 * setRange(from, to) is the screen's own date setter; leave it out for screens without a date range.
 */
export function filterBar(filters, setRange, { years = false } = {}) {
  const bar = h('div', { class: 'fbar' });
  const search = filters.querySelector('input[type=search]');
  if (search) bar.appendChild(h('div', { class: 'f-search' }, search));
  const from = filters.querySelector('#f-from');
  const to = filters.querySelector('#f-to');
  if (from && to && setRange) {
    const today = todayIst();
    const [y, m] = today.split('-').map(Number);
    const lastM = monthRange(ymd(new Date(Date.UTC(y, m - 2, 1))));
    const presets = {
      month: [monthStart(), today], last: lastM, q3: [ymd(new Date(Date.UTC(y, m - 3, 1))), today], year: [`${y}-01-01`, today], all: ['', ''],
    };
    const choices = [['month', 'This month'], ['last', 'Last month'], ['q3', 'Last 3 months'], ['year', 'This year']];
    // Reports: quarters (April – June, July – September, October – December, January – March), 6 and 12 months.
    if (years) {
      const qStart = (yy, mm) => { const sm = mm >= 4 ? Math.floor((mm - 4) / 3) * 3 + 4 : 1; return [yy, sm]; };
      const [qy, qm] = qStart(y, m);
      const lastQ = new Date(Date.UTC(qy, qm - 4, 1));
      presets.thisq = [ymd(new Date(Date.UTC(qy, qm - 1, 1))), today];
      presets.lastq = [ymd(lastQ), ymd(new Date(Date.UTC(qy, qm - 1, 0)))];
      presets.q6 = [ymd(new Date(Date.UTC(y, m - 6, 1))), today];
      presets.m12 = [ymd(new Date(Date.UTC(y, m - 12, 1))), today];
      choices.splice(3, 0, ['thisq', 'This quarter'], ['lastq', 'Last quarter'], ['q6', 'Last 6 months'], ['m12', 'Last 12 months']);
    }
    // Reports: financial years (April – March), this one and the five before it – older ones come from the archive.
    if (years) {
      const fyStart = m >= 4 ? y : y - 1;
      for (let k = 0; k < 6; k += 1) {
        const a = fyStart - k;
        const key = `fy${a}`;
        presets[key] = [`${a}-04-01`, k === 0 ? today : `${a + 1}-03-31`];
        choices.push([key, `FY ${a}–${String(a + 1).slice(2)}${k === 0 ? ' (this year)' : ''}`]);
      }
    }
    choices.push(['all', 'All dates'], ['custom', 'Custom dates…']);
    const sel = h('select', { 'aria-label': 'Period', 'data-no-seg': '' }, choices.map(([v, t]) => h('option', { value: v }, t)));
    const dates = h('div', { class: 'f-dates' }, from.closest('label') || from, to.closest('label') || to);
    const refresh = () => {
      const hit = Object.entries(presets).find(([, [a, b]]) => a === from.value && b === to.value);
      if (sel.value !== 'custom' || hit) sel.value = hit ? hit[0] : 'custom';
      dates.hidden = sel.value !== 'custom';
    };
    sel.addEventListener('change', () => {
      if (sel.value === 'custom') { dates.hidden = false; from.focus(); return; }
      setRange(...presets[sel.value]);
    });
    // The screen sets the dates itself too (e.g. it opens on the latest month with data).
    const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    for (const el of [from, to]) {
      Object.defineProperty(el, 'value', { configurable: true, get() { return desc.get.call(this); }, set(v) { desc.set.call(this, v); refresh(); } });
    }
    bar.append(sel, dates);
    refresh();
  }
  filters.querySelectorAll('input[type=month]').forEach((el) => bar.appendChild(el.closest('label') || el));
  const vehicle = filters.querySelector('#f-vehicle');
  if (vehicle) { bar.appendChild(vehicle); searchable(vehicle, { placeholder: 'Every vehicle' }); }
  const rest = [...filters.querySelectorAll('select')].filter((el) => el !== vehicle && !bar.contains(el));
  if (rest.length) {
    const more = h('div', { class: 'f-more', hidden: true }, rest.map((el) => el.closest('label') || el));
    const count = h('b', { hidden: true });
    const btn = h('button', { class: 'btn f-more-btn', type: 'button', 'aria-expanded': 'false', onclick: () => { more.hidden = !more.hidden; btn.setAttribute('aria-expanded', String(!more.hidden)); } }, 'More filters ▾', count);
    const used = () => { const n = rest.filter((el) => el.value !== '' && el.selectedIndex > 0).length; count.textContent = String(n); count.hidden = !n; };
    rest.forEach((el) => el.addEventListener('change', used));
    used();
    bar.append(btn, more);
  }
  // Anything else the screen had (checkboxes, buttons) stays at the end.
  [...filters.children].forEach((el) => { if (!bar.contains(el)) bar.appendChild(el); });
  return bar;
}

