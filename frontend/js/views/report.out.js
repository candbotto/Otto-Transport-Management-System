import { h, formatDate, todayIst } from '../core/dom.js';
import { auth } from '../core/auth.js';
import { api } from '../core/api.js';
import { toast } from './expense.parts.js';

/**
 * Report output shared by every report tab:
 *   PDF            – a clean printable page (company header, report name, period, every table) that the browser
 *                    saves with "Save as PDF" (or sends to a printer).
 *   Download (CSV) – every table on the tab in one file that opens in Excel: each table under its heading,
 *                    amounts as plain numbers so Excel can total them.
 */
const slug = (s) => String(s || 'report').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const cellText = (el) => String(el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
// A table cell's main value: small grey notes under it (class "s", e.g. "1 fills") are left out of the download.
function mainText(el) {
  const c = el.cloneNode(true);
  c.querySelectorAll('.s, small').forEach((x) => x.remove());
  return String(c.textContent || '').replace(/\s+/g, ' ').trim() || cellText(el);
}
// "₹1,23,456.50" → 123456.5 and "1,234" → 1234, so Excel sees numbers; anything else stays as text.
function plain(v) {
  const t = v.replace(/^₹\s?/, '');
  return /^-?[\d,]+(\.\d+)?$/.test(t) && /\d/.test(t) ? t.replace(/,/g, '') : v;
}
const csvCell = (v) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/** Every heading and table in `root`, in page order, as CSV lines. */
function tablesToCsv(root, title, period) {
  const lines = [csvCell(title), csvCell(period), ''];
  let heading = '';
  root.querySelectorAll('h2, table, .tiles').forEach((el) => {
    if (el.tagName === 'H2') { heading = cellText(el); return; }
    if (el.classList.contains('tiles')) { // summary boxes: one "label, value, note" line each
      if (heading) lines.push(csvCell(heading));
      el.querySelectorAll('.tile').forEach((t) => {
        const k = t.querySelector('.k'); const v = t.querySelector('.v'); const n = t.querySelector('.s, .sub, small');
        lines.push([k ? cellText(k) : '', v ? plain(cellText(v)) : '', n ? cellText(n) : ''].map(csvCell).join(','));
      });
      lines.push('');
      return;
    }
    if (el.closest('dialog')) return;
    const rows = [...el.querySelectorAll('tr')].filter((tr) => !tr.querySelector('td.empty'));
    if (rows.length <= 1) return;
    if (heading) lines.push(csvCell(heading));
    for (const tr of rows) lines.push([...tr.children].map((c) => csvCell(plain(c.tagName === 'TH' ? cellText(c) : mainText(c)))).join(','));
    lines.push('');
  });
  return lines.join('\r\n');
}

function download(name, text) {
  const a = h('a', { href: URL.createObjectURL(new Blob([`\ufeff${text}`], { type: 'text/csv;charset=utf-8' })), download: name });
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

// ---------------------------------------------------------------- acknowledgement (every printout)
// Checked & Prepared by the signed-in user · Approved by Manager – Fleet · Approved by Sr. Manager – Admin ·
// Final Authorization by Head – Factory & WH (names from User_Master notes, GET /api/v1/signatories).
let signers = null;
function getSigners() {
  if (!signers) signers = api.get('/api/v1/signatories').catch(() => { signers = null; return {}; });
  return signers;
}
export async function ackBlock() {
  const s = (await getSigners()) || {};
  const user = auth.user || {};
  const box = (role, title, name) => h('div', {}, h('div', { class: 'ack-line' }), h('b', {}, role), title ? h('div', { class: 'ack-title' }, title) : null, h('div', { class: 'ack-name' }, name || '\u00a0'));
  return h('div', { class: 'print-ack' },
    box('Checked & Prepared by', user.role ? roleName(user.role) : '', user.displayName || user.username || ''),
    box('Approved by', (s.managerFleet || {}).title || 'FLEET MANAGER', (s.managerFleet || {}).name),
    box('Approved by', (s.managerAdmin || {}).title || 'Sr. MANAGER - ADMIN', (s.managerAdmin || {}).name),
    box('Final Authorization by', (s.headFactory || {}).title || 'HEAD - FACTORY & WH', (s.headFactory || {}).name));
}
const roleName = (r) => ({ OPERATOR: 'Data entry', SUPERVISOR: 'Supervisor', MANAGER: 'Manager', ADMIN: 'Admin', SUPER_ADMIN: 'Super Admin', CB_ADMIN: 'C&B Admin', APPROVER: 'Approver', VIEWER: 'Viewer' }[r] || r);

/** Shows `sheet` alone and opens the print window (A4; landscape when asked). */
export function printNow(sheet, { title, landscape = false }) {
  // Wide tables: landscape from 9 columns, smaller text from 12, scaled down from 15 – so no column falls off the paper.
  const cols = Math.max(0, ...[...sheet.querySelectorAll('table')].map((t) => Math.max(0, ...[...t.rows].map((r) => [...r.cells].reduce((n, c) => n + (c.colSpan || 1), 0)))));
  if (cols >= 9) landscape = true;
  if (cols >= 12) sheet.classList.add('wide');
  if (cols >= 15) sheet.classList.add('wider');
  document.body.appendChild(sheet);
  document.body.classList.add('printing');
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
export const masthead = () => h('div', { class: 'masthead' }, h('img', { class: 'logo-l', width: 56, height: 56, src: 'assets/img/otto-logo.png', alt: 'OTTO' }),
  h('div', { class: 'company' }, 'Otto Clothing Pvt Ltd'), h('img', { class: 'logo-r', width: 119, height: 38, src: 'assets/img/cb-logo.jpg', alt: 'C&B Consulting & Beyond' }));
export const printedLine = () => h('p', { class: 'note' }, `Printed ${formatDate(todayIst())} ${new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })} by ${(auth.user || {}).displayName || ''} from OTMS.`);

/**
 * A payment / register sheet: masthead, title, info band, one table (numbers right-aligned), notes, acknowledgement.
 * head: [label, isNumber?][], rows: cell[][], total: cell[] | null.
 */
export async function printTable({ title, info = [], head, rows, total = null, notes = [], landscape = false, file }) {
  const sheet = h('div', { class: `print-sheet${landscape ? ' landscape' : ''}` }, masthead(),
    h('div', { class: 'report-title' }, title),
    info.length ? h('div', { class: 'header' }, info.map(([k, v]) => h('span', {}, h('b', {}, `${k}: `), v))) : null,
    h('table', { class: 'pay-table' },
      h('thead', {}, h('tr', {}, head.map(([label, num]) => h('th', { class: num ? 'num' : '' }, label)))),
      h('tbody', {}, rows.map((r) => h('tr', {}, r.map((c, i) => h('td', { class: head[i] && head[i][1] ? 'num' : '' }, c ?? '')))),
        total ? h('tr', { class: 'total' }, total.map((c, i) => h('td', { class: head[i] && head[i][1] ? 'num' : '' }, c ?? ''))) : null)),
    notes.map((n) => h('p', { class: 'note' }, n)),
    await ackBlock(), printedLine());
  printNow(sheet, { title: file || `OTMS ${title}`, landscape });
}

/** Opens the print dialog with a clean copy of `root` (buttons, filters and boxes left out). */
export async function printReport(root, { title, period = '', landscape = false, ack = false }) {
  const copy = root.cloneNode(true);
  copy.querySelectorAll('button, input, select, .filter-bar, .tbl-tools button, .progress, .no-print, dialog').forEach((el) => el.remove());
  copy.querySelectorAll('details').forEach((d) => d.setAttribute('open', ''));
  const sheet = h('div', { class: 'print-sheet' }, masthead(),
    h('div', { class: 'report-title' }, title),
    period ? h('div', { class: 'header' }, h('span', {}, h('b', {}, 'Period: '), period)) : null,
    copy,
    ack ? await ackBlock() : null, printedLine()); // 26 Dec 2026: the sign-off is only on entry-module sheets (food, cleaning, overtime)
  printNow(sheet, { title: `OTMS ${title}${period ? ` ${period}` : ''}`, landscape });
}

/**
 * The two buttons for a report tab. getRoot() returns the element holding the report; info() returns
 * { title, period, file } at click time (so the current period is used).
 */
export function reportButtons(getRoot, info) {
  const pdf = h('button', { class: 'btn', type: 'button', title: 'Opens the print window – choose "Save as PDF" to keep a PDF' }, 'PDF');
  const csv = h('button', { class: 'btn', type: 'button', title: 'Every table on this tab in one file that opens in Excel' }, 'Download (Excel / CSV)');
  pdf.addEventListener('click', () => {
    const root = getRoot();
    if (!root || !root.querySelector('table')) { toast('Nothing to print yet', 'warn'); return; }
    printReport(root, info());
  });
  csv.addEventListener('click', () => {
    const root = getRoot();
    const i = info();
    if (!root || !root.querySelector('table')) { toast('Nothing to download yet', 'warn'); return; }
    download(`otms-${slug(i.file || i.title)}.csv`, tablesToCsv(root, `OTMS – ${i.title}`, i.period ? `Period: ${i.period}` : ''));
  });
  return [csv, pdf];
}
