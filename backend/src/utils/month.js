'use strict';

const NAMES = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/**
 * A month cell as YYYY-MM, however it was typed in the sheet: "2026-11", "2026-11-01", "Nov 2026", "November-2026",
 * or a date Sheets made of it ("01/11/2026" or "11/1/2026" – the day is the 1st, so the other part is the month).
 * Returns '' when it is not a month.
 */
function monthKey(value) {
  const v = String(value ?? '').trim();
  let m = /^(\d{4})-(\d{1,2})(?:-\d{1,2})?/.exec(v);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}`;
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(v);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    const month = a === 1 && b !== 1 ? b : b === 1 && a !== 1 ? a : b; // dd/mm with dd = 1, or mm/dd with dd = 1
    return month >= 1 && month <= 12 ? `${m[3]}-${String(month).padStart(2, '0')}` : '';
  }
  m = /^([a-z]{3})[a-z]*[\s,-]+(\d{4})$/i.exec(v);
  if (m && NAMES.includes(m[1].toLowerCase())) return `${m[2]}-${String(NAMES.indexOf(m[1].toLowerCase()) + 1).padStart(2, '0')}`;
  return '';
}

module.exports = { monthKey };
