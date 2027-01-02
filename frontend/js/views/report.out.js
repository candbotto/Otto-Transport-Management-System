import { h, formatDate, todayIst } from '../core/dom.js';
import { auth } from '../core/auth.js';
import { api } from '../core/api.js';
import { toast, niceName } from './expense.parts.js';
import { downloadXlsx } from '../core/xlsx.js';
import { isAdminRole, downloadCsvFile } from '../core/export.js';

/**
 * Report output shared by every report tab:
 *   PDF            – a clean printable page (company header, report name, period, every table) that the browser
 *                    saves with "Save as PDF" (or sends to a printer).
 *   Download Excel – every table on the tab in one .xlsx: a Summary sheet and a sheet per table, numbers and dates
 *                    as real Excel values (see core/xlsx.js).
 */
const slug = (s) => String(s || 'report').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const cellText = (el) => String(el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
// A table cell's main value: small grey notes under it (class "s", e.g. "1 fills") are left out of the download.
function mainText(el) {
  const c = el.cloneNode(true);
  c.querySelectorAll('.s, small').forEach((x) => x.remove());
  return String(c.textContent || '').replace(/\s+/g, ' ').trim() || cellText(el);
}
/**
 * Every summary box and table in `root`, in page order, as Excel sheets (27 Dec 2026, was CSV):
 * a "Summary" sheet with the boxes (label, value, note), then one sheet per table named after its heading.
 */
export function tablesToSheets(root, title, period, notes = []) {
  const meta = [period, `Downloaded ${formatDate(todayIst())} ${new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })} by ${(auth.user || {}).displayName || ''} from OTMS`];
  const sheets = [];
  const summary = [];
  let heading = '';
  root.querySelectorAll('h2, table, .tiles').forEach((el) => {
    if (el.closest('dialog')) return;
    if (el.tagName === 'H2') { heading = cellText(el); return; }
    if (el.classList.contains('tiles')) {
      el.querySelectorAll('.tile').forEach((t) => {
        const k = t.querySelector('.k'); const v = t.querySelector('.v'); const n = t.querySelector('.s, .sub, small');
        summary.push([k ? cellText(k) : '', v ? cellText(v) : '', n ? cellText(n) : '']);
      });
      return;
    }
    const all = [...el.querySelectorAll('tr')].filter((tr) => !tr.querySelector('td.empty'));
    const headRows = all.filter((tr) => tr.parentElement && tr.parentElement.tagName === 'THEAD');
    const head = headRows.length ? [...headRows[headRows.length - 1].children].map(cellText) : [...(all[0] ? all[0].children : [])].map(cellText);
    const body = all.filter((tr) => !headRows.includes(tr) && (headRows.length || tr !== all[0]));
    if (!body.length) return;
    const totalTr = body.find((tr) => tr.classList.contains('total') || (tr.parentElement && tr.parentElement.tagName === 'TFOOT'));
    const rows = body.filter((tr) => tr !== totalTr).map((tr) => [...tr.children].map(mainText));
    sheets.push({ name: heading || `Table ${sheets.length + 1}`, title: `${title}${heading ? ` – ${heading}` : ''}`, meta, head, rows,
      total: totalTr ? [...totalTr.children].flatMap((c) => [mainText(c), ...Array(Math.max(0, (c.colSpan || 1) - 1)).fill('')]) : null, notes });
  });
  if (summary.length) sheets.unshift({ name: 'Summary', title, meta, head: ['Item', 'Value', 'Note'], rows: summary, notes });
  return sheets;
}

/** Approvals of a month's bill as text lines for downloads (empty when the bill was not sent). */
export async function signoffNotes(bill) {
  if (!bill || !bill.module) return [];
  const so = await api.get(`/api/v1/bills/${bill.module}/${bill.month}/signoff`).catch(() => null);
  if (!so) return [];
  const at = (iso) => (iso ? `${formatDate(String(iso).slice(0, 10))} ${String(iso).slice(11, 16)}` : 'waiting');
  return [`Status: ${so.stageText}`, so.preparedBy ? `Checked & prepared by: ${so.preparedBy} (sent ${at(so.preparedAt)})` : '',
    ...so.steps.map((st) => `${st.title}: ${st.name || '—'} – ${st.at ? `approved ${at(st.at)}` : 'not approved yet'}`)].filter(Boolean);
}

// ---------------------------------------------------------------- acknowledgement (every printout)
// Checked & Prepared by the signed-in user · Approved by Manager – Fleet · Approved by Sr. Manager – Admin ·
// Final Authorization by Head – Factory & WH (28 Dec 2026: designations only, no names).
/** { module, month } when from–to lies within one calendar month, starting on the 1st (so the sheet can carry that month's bill approvals). */
export function wholeMonth(from, to, module) {
  // From the 1st to any day of the same month (the rest of the month may not have happened yet).
  if (!/^\d{4}-\d{2}-01$/.test(String(from || '')) || String(to || '').slice(0, 7) !== String(from).slice(0, 7)) return null;
  return { module, month: from.slice(0, 7) };
}

/**
 * The four sign-off boxes. With `bill` ({ module, month }) and a monthly bill in approval, the boxes carry the
 * real approvers and the date each one approved (27 Dec 2026); otherwise names only, for signing by hand.
 */
const PRINT_DESIG = { 1: 'Manager – Fleet', 2: 'Sr. Manager – Admin', 3: 'Head – Factory & WH' };
/** Fleet Planning prints (duty plan, bus allocation): the 2nd signature is the DGM – HR & IR (owner, 2 Jan 2027). */
export const FLEET_PLAN_DESIG = { 2: 'DGM – HR & IR' };
export async function ackBlock(bill = null, desigOverride = null) {
  const user = auth.user || {};
  // 2 Jan 2027 (owner): some prints name a different post (Fleet Planning: DGM – HR & IR instead of Sr. Manager – Admin).
  const D = { ...PRINT_DESIG, ...(desigOverride || {}) };
  let so = null;
  if (bill && bill.module && /^\d{4}-\d{2}(-\d{2})?$/.test(bill.month || '')) so = await api.get(`/api/v1/bills/${bill.module}/${bill.month}/signoff`).catch(() => null);
  const when = (iso) => (iso ? `Approved ${formatDate(String(iso).slice(0, 10))} ${String(iso).slice(11, 16)}` : '');
  const box = (role, title, name, stamp = '') => h('div', {}, h('div', { class: 'ack-line' }, stamp ? h('span', { class: 'ack-stamp' }, stamp) : null), h('b', {}, role), title ? h('div', { class: 'ack-title' }, title) : null, h('div', { class: 'ack-name' }, name || '\u00a0'));
  const step = (n) => (so && so.steps[n - 1]) || {};
  const pending = (n) => (so && !step(n).at && ['L1', 'L2', 'L3'].includes(so.stage) ? 'Waiting' : '');
  return h('div', { class: 'print-ack' },
    so && so.preparedBy
      ? box('Checked & Prepared by', '', so.preparedBy, so.preparedAt ? `Sent ${formatDate(String(so.preparedAt).slice(0, 10))}` : '')
      : box('Checked & Prepared by', user.role ? roleName(user.role) : '', user.displayName || user.username || ''),
    // 28 Dec 2026: designations only, never the approvers' names (people change; the post stays).
    box('Approved by', '', D[1], when(step(1).at) || pending(1)),
    box('Approved by', '', D[2], when(step(2).at) || pending(2)),
    box('Final Authorization by', '', D[3], when(step(3).at) || pending(3)));
}
const roleName = (r) => ({ OPERATOR: 'Data entry', SUPERVISOR: 'Supervisor', MANAGER: 'Manager', ADMIN: 'Admin', SUPER_ADMIN: 'Super Admin', CB_ADMIN: 'C&B Admin', APPROVER: 'Approver', VIEWER: 'Viewer' }[r] || r);

/** Shows `sheet` alone and opens the print window (A4; landscape when asked). */
/**
 * Fit to the paper (27 Dec 2026): the sheet is measured as it will print (A4, 10 mm margins). Print styles apply only
 * while printing, so they are copied in for the measurement and taken out again in the same moment (nothing is drawn
 * in between).
 */
const MM = 96 / 25.4;
function printRules() {
  const out = [];
  for (const ss of [...document.styleSheets]) {
    let rules; try { rules = ss.cssRules; } catch { continue; }
    for (const r of [...rules]) {
      if (r.media && /\bprint\b/.test(r.media.mediaText)) for (const inner of [...r.cssRules]) out.push(inner.cssText);
    }
  }
  return out;
}
/**
 * Picks the paper for a sheet (27 Dec 2026): tries the asked orientation and – when every column still fits across –
 * the other one, and a slight scale-down (not below 75 %) when that saves a sheet; the choice with the fewest sheets
 * wins (the asked orientation and full size on a tie). Sets the scale on the sheet; returns { landscape, zoom, pages }.
 */
export function choosePaper(sheet, landscape, canTurn = true) {
  const keep = { landscape, zoom: 1, pages: 0 };
  try {
    if (typeof CSSStyleSheet === 'undefined' || !('adoptedStyleSheets' in document)) return keep;
    const extra = new CSSStyleSheet();
    for (const css of printRules()) { try { extra.insertRule(css, extra.cssRules.length); } catch { /* rule this browser does not take */ } }
    const before = [...document.adoptedStyleSheets]; // a copy: the browser's list is live
    document.adoptedStyleSheets = [...before, extra];
    let base = 1;
    const tries = [];
    try {
    sheet.style.zoom = '';
    base = Number(getComputedStyle(sheet).zoom) || 1; // e.g. 0.8 for very wide tables
    const measure = (land) => {
      const pageW = (land ? 297 : 210) * MM - 20 * MM;
      const pageH = ((land ? 210 : 297) * MM - 20 * MM) * 0.97; // a little room for rounding by the printer
      sheet.style.width = `${pageW / base}px`;
      const height = sheet.getBoundingClientRect().height;
      const fits = sheet.scrollWidth <= pageW / base + 4; // nothing sticks out on the right
      return { land, height, pageH, fits };
    };
    tries.push(measure(landscape));
    if (canTurn) tries.push(measure(!landscape));
    } finally {
      sheet.style.width = '';
      document.adoptedStyleSheets = before;
    }
    const options = [];
    for (const t of tries) {
      if (!t.height || (t.land !== landscape && !t.fits)) continue;
      const pages = Math.max(1, Math.ceil(t.height / t.pageH));
      options.push({ landscape: t.land, zoom: base, pages, rank: t.land === landscape ? 0 : 1 });
      if (pages > 1) {
        const factor = ((pages - 1) * t.pageH) / t.height;
        if (factor >= 0.75) options.push({ landscape: t.land, zoom: Math.floor(base * factor * 1000) / 1000, pages: pages - 1, rank: (t.land === landscape ? 0 : 1) + 0.5 });
      }
    }
    if (!options.length) return keep;
    options.sort((a, b) => a.pages - b.pages || a.rank - b.rank);
    const best = options[0];
    if (best.zoom !== base) sheet.style.zoom = String(best.zoom);
    return best;
  } catch { return keep; }
}

export function printNow(sheet, { title, landscape = false }) {
  // Wide tables: landscape from 9 columns, smaller text from 12, scaled down from 15 – so no column falls off the paper.
  const cols = Math.max(0, ...[...sheet.querySelectorAll('table')].map((t) => Math.max(0, ...[...t.rows].map((r) => [...r.cells].reduce((n, c) => n + (c.colSpan || 1), 0)))));
  if (cols >= 9) landscape = true;
  if (cols >= 12) sheet.classList.add('wide');
  if (cols >= 15) sheet.classList.add('wider');
  document.body.appendChild(sheet);
  document.body.classList.add('printing');
  // Fewest sheets: orientation (portrait allowed only below 9 columns) and a slight scale-down when it saves one.
  landscape = choosePaper(sheet, landscape, cols < 9).landscape;
  // A stylesheet file, not an inline <style>: the page security policy (style-src 'self') blocks inline styles.
  const page = h('link', { rel: 'stylesheet', id: 'print-page', href: `assets/css/page-${landscape ? 'landscape' : 'portrait'}.css` });
  const before = document.title;
  document.title = title; // becomes the PDF file name
  const done = () => {
    document.body.classList.remove('printing'); sheet.remove(); page.remove(); document.title = before;
    window.removeEventListener('afterprint', done);
  };
  window.addEventListener('afterprint', done);
  let started = false;
  const go = () => { if (started) return; started = true; setTimeout(() => window.print(), 80); };
  page.addEventListener('load', go);
  page.addEventListener('error', go);
  setTimeout(go, 1500); // never wait longer than this
  document.head.appendChild(page);
}
/**
 * 30 Dec 2026 (owner): the C&B logo is printed only on the Reports and Admin pages. Downloads from Daily Entry,
 * Monthly Bills, Fleet Planning, Approvals and Masters carry the OTTO logo alone (an empty spacer keeps the name centred).
 */
export const showCbLogo = (hash = (typeof window !== 'undefined' ? window.location.hash : '')) => /^#\/?(reports|admin)(\/|\?|$)/.test(String(hash || ''));
export const masthead = () => h('div', { class: 'masthead' }, h('img', { class: 'logo-l', width: 56, height: 56, src: 'assets/img/otto-logo.png', alt: 'OTTO' }),
  h('div', { class: 'company' }, 'Otto Clothing Pvt Ltd'),
  showCbLogo() ? h('img', { class: 'logo-r', width: 119, height: 38, src: 'assets/img/cb-logo.jpg', alt: 'C&B Consulting & Beyond' }) : h('span', { class: 'logo-r', 'aria-hidden': 'true' }));
export const printedLine = () => h('p', { class: 'note' }, `Printed ${formatDate(todayIst())} ${new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })} by ${(auth.user || {}).displayName || ''} from OTMS.`);

/**
 * A payment / register sheet: masthead, title, info band, one table (numbers right-aligned), notes, acknowledgement.
 * head: [label, isNumber?][], rows: cell[][], total: cell[] | null.
 */
export async function printTable({ title, info = [], head, rows, total = null, notes = [], landscape = false, file, bill = null, compact = false, desig = null }) {
  const sheet = h('div', { class: `print-sheet${landscape ? ' landscape' : ''}${compact ? ' compact' : ''}` }, masthead(),
    h('div', { class: 'report-title' }, title),
    info.length ? h('div', { class: 'header' }, info.map(([k, v]) => h('span', {}, h('b', {}, `${k}: `), v))) : null,
    h('table', { class: 'pay-table' },
      h('thead', {}, h('tr', {}, head.map(([label, num]) => h('th', { class: num ? 'num' : '' }, label)))),
      h('tbody', {}, rows.map((r) => h('tr', {}, r.map((c, i) => h('td', { class: head[i] && head[i][1] ? 'num' : '' }, c ?? '')))),
        total ? h('tr', { class: 'total' }, total.map((c, i) => h('td', { class: head[i] && head[i][1] ? 'num' : '' }, c ?? ''))) : null)),
    notes.map((n) => h('p', { class: 'note' }, n)),
    await ackBlock(bill, desig), printedLine());
  printNow(sheet, { title: file || `OTMS ${title}`, landscape });
}

/** Opens the print dialog with a clean copy of `root` (buttons, filters and boxes left out). */
export async function printReport(root, { title, period = '', landscape = false, ack = false, bill = null }) {
  const copy = root.cloneNode(true);
  copy.querySelectorAll('button, input, select, .filter-bar, .tbl-tools button, .progress, .no-print, dialog').forEach((el) => el.remove());
  copy.querySelectorAll('details').forEach((d) => d.setAttribute('open', ''));
  copy.querySelectorAll('.chart-table[hidden]').forEach((d) => d.removeAttribute('hidden')); // chart tables print as before
  const sheet = h('div', { class: 'print-sheet' }, masthead(),
    h('div', { class: 'report-title' }, title),
    period ? h('div', { class: 'header' }, h('span', {}, h('b', {}, 'Period: '), period)) : null,
    copy,
    ack ? await ackBlock(bill) : null, printedLine()); // 26 Dec 2026: the sign-off is only on entry-module sheets (food, cleaning, overtime)
  printNow(sheet, { title: `OTMS ${title}${period ? ` ${period}` : ''}`, landscape });
}

/**
 * The two buttons for a report tab. getRoot() returns the element holding the report; info() returns
 * { title, period, file } at click time (so the current period is used).
 */
export function reportButtons(getRoot, info) {
  const pdf = h('button', { class: 'btn', type: 'button', title: 'Opens the print window – choose "Save as PDF" to keep a PDF' }, 'PDF');
  const csv = h('button', { class: 'btn', type: 'button', title: 'Every table on this tab in one Excel file – a sheet per table, ready to total and filter' }, 'Download Excel');
  pdf.addEventListener('click', () => {
    const root = getRoot();
    if (!root || !root.querySelector('table')) { toast('Nothing to print yet', 'warn'); return; }
    printReport(root, info());
  });
  csv.addEventListener('click', () => {
    const root = getRoot();
    const i = info();
    if (!root || !root.querySelector('table')) { toast('Nothing to download yet', 'warn'); return; }
    signoffNotes(i.bill).then((notes) => downloadXlsx(`OTMS ${niceName(i.file || i.title)}.xlsx`.replace(/[\\/:*?"<>|]+/g, ' '),
      tablesToSheets(root, `OTMS – ${i.title}`, i.period ? `Period: ${i.period}` : '', notes), { title: i.title }));
  });
  // 27 Dec 2026: a two-slide PowerPoint of the tab (summary + chart, detail table).
  const ppt = h('button', { class: 'btn', type: 'button', title: 'Two slides: the headline figures with a chart, and the table' }, 'PPT (2 slides)');
  ppt.addEventListener('click', async () => {
    const root = getRoot();
    const i = info();
    if (!root || !root.querySelector('table, .tile')) { toast('Nothing to put on slides yet', 'warn'); return; }
    ppt.disabled = true;
    try {
      const { downloadReportDeck } = await import('./report.deck.js');
      await downloadReportDeck(root, { title: i.title, period: i.period || '', file: `OTMS ${niceName(i.file || i.title)}`, preparedBy: (auth.user || {}).displayName || '' });
    } catch (err) { toast(err.message || 'Could not make the slides', 'error'); } finally { ppt.disabled = false; }
  });
  if (!isAdminRole()) return [csv, pdf, ppt];
  // 28 Dec 2026 (admins): Excel with live formulas and a "How it is worked out" sheet; CSV for other systems.
  const work = h('button', { class: 'btn', type: 'button', title: 'Totals and rates as live formulas, plus a sheet that explains every figure' }, 'Excel with working');
  work.addEventListener('click', () => {
    const root = getRoot();
    const i = info();
    if (!root || !root.querySelector('table')) { toast('Nothing to download yet', 'warn'); return; }
    const how = [...root.querySelectorAll('.note, .scope-note')].map((el) => cellText(el)).filter(Boolean);
    signoffNotes(i.bill).then((notes) => downloadXlsx(`OTMS ${niceName(i.file || i.title)} (working).xlsx`.replace(/[\\/:*?"<>|]+/g, ' '),
      tablesToSheets(root, `OTMS – ${i.title}`, i.period ? `Period: ${i.period}` : '', notes).map((sh) => ({ ...sh, working: true })), { title: i.title, howNotes: how }));
  });
  const csvBtn = h('button', { class: 'btn', type: 'button', title: 'Every table as plain data (CSV) for Tally or other systems' }, 'CSV');
  csvBtn.addEventListener('click', () => {
    const root = getRoot();
    const i = info();
    if (!root || !root.querySelector('table')) { toast('Nothing to download yet', 'warn'); return; }
    const sheets = tablesToSheets(root, `OTMS – ${i.title}`, '', []).filter((sh) => sh.name !== 'Summary');
    downloadCsvFile(`OTMS ${niceName(i.file || i.title)}`, sheets.map((sh) => ({ heading: sh.name, head: sh.head, rows: sh.total ? [...sh.rows, sh.total] : sh.rows })));
  });
  return [csv, work, pdf, ppt, csvBtn];
}
