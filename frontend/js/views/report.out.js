import { h, formatDate, todayIst } from '../core/dom.js';
import { auth } from '../core/auth.js';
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

/** Opens the print dialog with a clean copy of `root` (buttons, filters and boxes left out). */
export function printReport(root, { title, period = '' }) {
  const copy = root.cloneNode(true);
  copy.querySelectorAll('button, input, select, .filter-bar, .tbl-tools button, .progress, .no-print, dialog').forEach((el) => el.remove());
  copy.querySelectorAll('details').forEach((d) => d.setAttribute('open', ''));
  const user = auth.user || {};
  const sheet = h('div', { class: 'print-sheet' },
    h('div', { class: 'masthead' }, h('img', { class: 'logo-l', width: 56, height: 56, src: 'assets/img/otto-logo.png', alt: 'OTTO' }),
      h('div', { class: 'company' }, 'Otto Clothing Pvt Ltd'), h('img', { class: 'logo-r', width: 119, height: 38, src: 'assets/img/cb-logo.jpg', alt: 'C&B Consulting & Beyond' })),
    h('div', { class: 'report-title' }, title),
    period ? h('div', { class: 'header' }, h('span', {}, h('b', {}, 'Period: '), period)) : null,
    copy,
    h('p', { class: 'note' }, `Printed ${formatDate(todayIst())} ${new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })} by ${user.displayName || ''} from OTMS.`));
  document.body.appendChild(sheet);
  document.body.classList.add('printing');
  const before = document.title;
  document.title = `OTMS ${title}${period ? ` ${period}` : ''}`; // becomes the PDF file name
  const done = () => {
    document.body.classList.remove('printing'); sheet.remove(); document.title = before;
    window.removeEventListener('afterprint', done);
  };
  window.addEventListener('afterprint', done);
  setTimeout(() => window.print(), 80);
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
