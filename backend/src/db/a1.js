'use strict';

/** Helpers for Google Sheets A1 notation. */

/** 1 -> "A", 26 -> "Z", 27 -> "AA". */
function columnLetter(index1) {
  if (!Number.isInteger(index1) || index1 < 1) throw new Error(`Invalid column index ${index1}`);
  let n = index1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

/** Quote a tab name for use in a range: Trip_Transactions -> 'Trip_Transactions'. */
function quoteTab(tab) {
  return `'${String(tab).replace(/'/g, "''")}'`;
}

/** Range covering one full row from column A to the given width. */
function rowRange(tab, rowNumber, width) {
  return `${quoteTab(tab)}!A${rowNumber}:${columnLetter(width)}${rowNumber}`;
}

/** Parse the starting row from a range like "'Tab'!A27:R27". */
function firstRowOf(range) {
  const m = /![A-Z]+(\d+)/.exec(range || '');
  return m ? Number(m[1]) : undefined;
}

module.exports = { columnLetter, quoteTab, rowRange, firstRowOf };
