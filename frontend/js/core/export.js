import { h } from './dom.js';
import { auth } from './auth.js';

/**
 * Downloads by role (28 Dec 2026).
 *   Data entry, approvers, others: Excel, PDF.
 *   Admin, C&B Admin, Super Admin: also "Excel with working" (live formulas + a "How it is worked out" sheet) and CSV.
 * Report tabs keep their PPT button; Super Admin also has the backups (Admin › Storage) and the Audit log export.
 */
const ADMIN_ROLES = new Set(['SUPER_ADMIN', 'ADMIN']); // 29 Dec 2026: costs (Excel with working totals) only for Super Admin and Admin
export const isAdminRole = () => ADMIN_ROLES.has((auth.user || {}).role);

/**
 * A small "Download as" list. options: [{ label, hint, run }]; run() may be async. With one option it runs at once.
 */
export function chooseExport(title, options) {
  const list = options.filter(Boolean);
  if (list.length === 1) { list[0].run(); return; }
  const dlg = h('dialog', { class: 'modal export-modal', 'aria-label': title });
  const close = () => dlg.close();
  dlg.appendChild(h('div', {},
    h('h2', {}, title),
    h('div', { class: 'export-list' }, list.map((o) => h('button', {
      type: 'button', class: 'export-option',
      onclick: async () => { close(); await o.run(); },
    }, h('b', {}, o.label), o.hint ? h('span', {}, o.hint) : null))),
    h('div', { class: 'modal-actions' }, h('button', { class: 'btn', type: 'button', onclick: close }, 'Cancel'))));
  dlg.addEventListener('close', () => dlg.remove());
  document.body.appendChild(dlg);
  dlg.showModal();
  const first = dlg.querySelector('.export-option');
  if (first) first.focus();
}

/** Plain numbers for CSV: "₹1,23,456.00" → 123456.00, "12.5%" stays, text unchanged. */
const plain = (v) => {
  if (v === null || v === undefined) return '';
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  const s = String(v).trim();
  if (s === '—' || s === '-') return '';
  const m = /^(-?)₹\s?(-?[\d,]+(?:\.\d+)?)$/.exec(s) || /^(-?)(-?\d{1,3}(?:,\d{2,3})+(?:\.\d+)?)$/.exec(s);
  return m ? `${m[1]}${m[2].replace(/,/g, '')}` : s;
};
const csvCell = (v) => {
  let s = plain(v);
  if (/^[=+@\t\r]/.test(s) || (/^-/.test(s) && !/^-?\d/.test(s))) s = `'${s}`; // no formulas from data
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/**
 * CSV for other systems (Tally, Excel imports): UTF-8 with BOM so ₹ and Tamil names open correctly.
 * blocks: [{ heading, head, rows }] – several tables are written one after another.
 */
export function downloadCsvFile(fileName, blocks) {
  const lines = [];
  blocks.forEach((b, i) => {
    if (blocks.length > 1) { if (i) lines.push(''); lines.push(csvCell(b.heading || `Table ${i + 1}`)); }
    lines.push(b.head.map(csvCell).join(','));
    for (const r of b.rows) lines.push(r.map(csvCell).join(','));
  });
  const name = `${String(fileName).replace(/\.(csv|xlsx)$/i, '')}.csv`.replace(/[\\/:*?"<>|]+/g, ' ');
  const blob = new Blob([`\ufeff${lines.join('\r\n')}\r\n`], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
