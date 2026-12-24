'use strict';

/**
 * Prepare a value for writing to Google Sheets.
 *
 * Values are written with valueInputOption=USER_ENTERED so numbers and dates
 * keep their types. That also means a text starting with = + - @ would be run
 * as a FORMULA. To block "formula injection" (a user typing
 * =IMPORTXML(...) into a remarks box, for example), such text is prefixed with
 * an apostrophe, which Sheets stores as plain text.
 *
 * Real numbers (JS number type) pass through unchanged, so negative amounts
 * still work. Validation code should convert numeric input to numbers first.
 */
const FORMULA_START = /^[=+\-@\t\r]/;
// ISO dates and timestamps (2026-12-21, 2026-12-21T21:05:09+05:30) are stored
// as text so Sheets never reformats them by locale; they read back unchanged.
// ISO dates, timestamps and months ("2026-11") stay text, so Sheets does not turn them into dates.
const ISO_DATETIME = /^\d{4}-\d{2}(-\d{2}(T\d{2}:\d{2}.*)?)?$/;
// Clock times ("21:30") too, so they read back as typed instead of a locale time like "9:30:00 PM".
const CLOCK_TIME = /^\d{1,2}:\d{2}(:\d{2})?$/;

function sanitizeCell(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('Cannot write a non-finite number');
    return value;
  }
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (value instanceof Date) throw new TypeError('Convert dates to strings before writing');
  if (typeof value === 'object') throw new TypeError('Cannot write an object to a cell');
  const text = String(value);
  return FORMULA_START.test(text) || ISO_DATETIME.test(text) || CLOCK_TIME.test(text) ? `'${text}` : text;
}

/**
 * How Google Sheets reads a written value back (USER_ENTERED in, UNFORMATTED_VALUE out), so the server's kept copy
 * of a tab matches what a fresh read would give: numbers stay numbers, TRUE / FALSE become booleans, numeric text
 * becomes a number, text kept as text (the leading ' is not part of the value).
 */
function readBack(value) {
  const cell = sanitizeCell(value);
  if (typeof cell === 'number') return cell;
  if (cell === 'TRUE') return true;
  if (cell === 'FALSE') return false;
  if (cell.startsWith("'")) return cell.slice(1);
  if (/^-?\d+(\.\d+)?$/.test(cell.trim()) && cell.trim() !== '') return Number(cell);
  return cell;
}

module.exports = { sanitizeCell, readBack };
