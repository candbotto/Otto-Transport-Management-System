'use strict';

/**
 * Backup → restore round trip (30 Dec 2026, audit priority 3).
 * Takes a backup of sheet tabs holding awkward values, downloads it the way Admin › Storage does (the same Excel
 * builder the browser uses), opens the Excel file again and checks every tab gives back exactly the rows that were
 * in the sheet – from the header row down, cell for cell. docs/backup-restore.md says how a person does the restore.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createFakeSheets } = require('./helpers/fakeSheets');
const { getTab, SYSTEM_COLUMNS } = require('../src/config/sheets.map');
const { createBackupService, memoryStore } = require('../src/modules/storage/backup.service');

const W = (e) => [...getTab(e).columns, ...SYSTEM_COLUMNS];

// The .xlsx from the browser builder is a plain (stored) zip: read its parts without a library.
function unzip(bytes) {
  const files = {};
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let o = 0;
  while (o + 30 <= bytes.length && dv.getUint32(o, true) === 0x04034b50) {
    const method = dv.getUint16(o + 8, true);
    const size = dv.getUint32(o + 18, true);
    const nameLen = dv.getUint16(o + 26, true);
    const extra = dv.getUint16(o + 28, true);
    const name = new TextDecoder().decode(bytes.slice(o + 30, o + 30 + nameLen));
    assert.equal(method, 0, 'stored zip expected');
    const start = o + 30 + nameLen + extra;
    files[name] = new TextDecoder().decode(bytes.slice(start, start + size));
    o = start + size;
  }
  return files;
}
const unesc = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const colIndex = (ref) => [...ref.replace(/\d+$/, '')].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
function sheetRows(xml) {
  const rows = [];
  for (const [, rn, inner] of xml.matchAll(/<row r="(\d+)">(.*?)<\/row>/g)) {
    const row = [];
    for (const [, ref, body] of inner.matchAll(/<c r="([A-Z]+\d+)"[^>]*>(.*?)<\/c>/g)) {
      const t = /<t[^>]*>([\s\S]*?)<\/t>/.exec(body);
      const v = /<v>([\s\S]*?)<\/v>/.exec(body);
      row[colIndex(ref)] = t ? unesc(t[1]) : v ? v[1] : '';
    }
    rows[Number(rn) - 1] = Array.from(row, (x) => x ?? '');
  }
  return Array.from(rows, (x) => x || []);
}
const trimEnd = (r) => { const c = [...r]; while (c.length && c[c.length - 1] === '') c.pop(); return c; };

test('backup → Excel download → back: every tab returns the same rows, cell for cell', async () => {
  const { buildXlsx } = await import(pathToFileURL(path.join(__dirname, '../../frontend/js/core/xlsx.js')).href);
  const vehicles = [W('vehicles'),
    ['VEH-0001', 'TEST 01 A 0001', '007', '', 'Bus'],              // leading zero, empty cell
    ['VEH-0002', 'TEST 02 B 0002', '123456789012345678', 'Yes'],   // long digits stay text (no 1.2E+17)
    ['VEH-0003', 'சோதனை பேருந்து', 'a, "quoted" & <tag>', '2026-12-01'], // Tamil, comma, quotes, XML characters, date-like text
  ];
  const fuel = [W('fuel'), ['FUL-1', '2026-12-01', 'TEST 01 A 0001', '45.5', '₹4,550.00', '12/01/2026'], ['FUL-2', '2026-12-02', 'TEST 02 B 0002', '-3', '0', 'TRUE']];
  const client = createFakeSheets({ Vehicle_Master: vehicles, Fuel_Transactions: fuel });
  const svc = createBackupService({ client, store: memoryStore(), clock: () => new Date(Date.UTC(2026, 11, 29, 18, 0)) });
  const meta = await svc.run({ trigger: 'manual' });
  const b = await svc.get(meta.date);

  // Exactly what storage.view.js builds for "Download Excel".
  const sheets = Object.entries(b.tabs).map(([name, rows]) => ({
    name, title: `OTMS backup ${meta.date} – ${name}`, meta: [`Taken ${b.at} · values exactly as stored in the sheet`],
    head: rows[0] || [], rows: rows.slice(1), types: (rows[0] || []).map(() => 'text'),
  }));
  const blob = buildXlsx(sheets, { title: `OTMS backup ${meta.date}` });
  const files = unzip(new Uint8Array(await blob.arrayBuffer()));
  const names = [...files['xl/workbook.xml'].matchAll(/<sheet name="([^"]+)"/g)].map((m) => unesc(m[1]));
  assert.deepEqual(names, Object.keys(b.tabs), 'one Excel sheet per tab, same names');

  const source = { Vehicle_Master: vehicles, Fuel_Transactions: fuel };
  names.forEach((name, i) => {
    const grid = sheetRows(files[`xl/worksheets/sheet${i + 1}.xml`]);
    // Rows 1–3 are the title, the "Taken …" line and a blank line; the sheet's own header is row 4.
    assert.match(grid[0][0], /^OTMS backup/);
    const restored = grid.slice(3).map(trimEnd);
    assert.deepEqual(restored, source[name].map(trimEnd), `${name}: restored rows match the sheet`);
  });
});
