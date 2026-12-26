/**
 * Dates as they come from the sheet: ISO "2011-04-01", or typed by hand as "01-04-2011" / "01/04/2011" (day first).
 */

/** Any of those forms → "YYYY-MM-DD", or '' when it is not a date. */
export function toIso(value) {
  const v = String(value ?? '').trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(v);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return '';
}

/** Years and months since a date (e.g. date of joining → "13 yrs 8 mths"); '' when unknown. */
export function experience(value, today = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10)) {
  const iso = toIso(value);
  if (!iso || iso > today) return '';
  let months = (Number(today.slice(0, 4)) - Number(iso.slice(0, 4))) * 12 + (Number(today.slice(5, 7)) - Number(iso.slice(5, 7)));
  if (Number(today.slice(8, 10)) < Number(iso.slice(8, 10))) months -= 1;
  const y = Math.floor(months / 12); const mth = months % 12;
  if (!y && !mth) return 'Under 1 month';
  return [y ? `${y} yr${y === 1 ? '' : 's'}` : '', mth ? `${mth} mth${mth === 1 ? '' : 's'}` : ''].filter(Boolean).join(' ');
}
