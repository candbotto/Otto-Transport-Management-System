'use strict';

/**
 * In-memory stand-in for the Google Sheets client used in unit tests.
 * It mimics what matters: A1 ranges, USER_ENTERED parsing of TRUE/FALSE and
 * the leading-apostrophe text marker, and "append after the last used row".
 * Contains NO company data — tests build their own clearly fake rows.
 */
function letterToIndex(letters) {
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}

function parseRange(range) {
  const m = /^'((?:[^']|'')+)'!([A-Z]+)(\d*)(?::([A-Z]+)(\d*))?$/.exec(range);
  if (!m) throw Object.assign(new Error(`Bad range ${range}`), { status: 400 });
  return {
    tab: m[1].replace(/''/g, "'"),
    c1: letterToIndex(m[2]), r1: m[3] ? Number(m[3]) : 1,
    c2: m[4] ? letterToIndex(m[4]) : letterToIndex(m[2]), r2: m[5] ? Number(m[5]) : Infinity,
  };
}

function userEntered(v) {
  if (v === 'TRUE') return true;
  if (v === 'FALSE') return false;
  if (typeof v === 'string' && v.startsWith("'")) return v.slice(1);
  return v;
}

function createFakeSheets(initial = {}) {
  const tabs = new Map(Object.entries(initial).map(([k, rows]) => [k, rows.map((r) => [...r])]));
  const calls = [];

  const tabRows = (tab) => {
    if (!tabs.has(tab)) throw Object.assign(new Error(`Unable to parse range: ${tab}`), { status: 400 });
    return tabs.get(tab);
  };
  const trimRow = (row) => {
    const out = [...row];
    while (out.length && (out[out.length - 1] === '' || out[out.length - 1] === undefined)) out.pop();
    return out;
  };

  return {
    calls,
    tabs,
    async getValues(range) {
      calls.push(['get', range]);
      const { tab, c1, r1, c2, r2 } = parseRange(range);
      const rows = tabRows(tab);
      const out = [];
      for (let r = r1; r <= Math.min(r2, rows.length); r += 1) {
        out.push(trimRow((rows[r - 1] || []).slice(c1 - 1, c2)));
      }
      while (out.length && out[out.length - 1].length === 0) out.pop();
      return out;
    },
    async batchGetValues(ranges) {
      return Promise.all(ranges.map((r) => this.getValues(r)));
    },
    async appendRow(tab, row) {
      calls.push(['append', tab]);
      const rows = tabRows(tab);
      let last = rows.length;
      while (last > 0 && !(rows[last - 1] || []).some((c) => c !== '' && c !== undefined)) last -= 1;
      rows[last] = row.map(userEntered);
      return { updatedRange: `'${tab}'!A${last + 1}:Z${last + 1}` };
    },
    async appendRows(tab, list) {
      calls.push(['appendMany', tab, list.length]);
      const rows = tabRows(tab);
      let last = rows.length;
      while (last > 0 && !(rows[last - 1] || []).some((c) => c !== '' && c !== undefined)) last -= 1;
      list.forEach((row, i) => { rows[last + i] = row.map(userEntered); });
      return { updatedRange: `'${tab}'!A${last + 1}:Z${last + list.length}` };
    },
    async clearRange(range) {
      calls.push(['clear', range]);
      const { tab, r1, r2 } = parseRange(range);
      const rows = tabRows(tab);
      for (let r = r1; r <= Math.min(r2, rows.length); r += 1) rows[r - 1] = [];
    },
    async updateRange(range, values) {
      calls.push(['update', range]);
      const { tab, r1, c1 } = parseRange(range);
      const rows = tabRows(tab);
      const start = c1 - letterToIndex('A'); // 0-based column the range starts at
      values.forEach((row, i) => {
        const target = rows[r1 - 1 + i] ? [...rows[r1 - 1 + i]] : [];
        row.forEach((v, j) => { target[start + j] = userEntered(v); });
        for (let k = 0; k < target.length; k += 1) if (target[k] === undefined) target[k] = '';
        rows[r1 - 1 + i] = target;
      });
    },
    async getSheetTitles() {
      return [...tabs.keys()];
    },
    async getSheetInfo() {
      return {
        title: 'Fake spreadsheet',
        sheets: [...tabs.keys()].map((title, i) => {
          const rows = tabs.get(title);
          return { sheetId: i, title, rows: Math.max(rows.length, 1), cols: Math.max(1, ...rows.map((r) => (r || []).length)) };
        }),
      };
    },
    async addSheet(title) {
      calls.push(['addSheet', title]);
      if (!tabs.has(title)) tabs.set(title, []);
      return [...tabs.keys()].indexOf(title);
    },
    async deleteRows(sheetId, ranges) {
      calls.push(['deleteRows', sheetId, ranges.length]);
      const title = [...tabs.keys()][sheetId];
      const rows = tabs.get(title);
      for (const r of [...ranges].sort((a, b) => b.start - a.start)) rows.splice(r.start - 1, r.end - r.start + 1);
    },
  };
}

module.exports = { createFakeSheets };
