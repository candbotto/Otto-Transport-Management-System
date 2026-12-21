'use strict';

/**
 * READ-ONLY check of the spreadsheet against backend/src/config/sheets.map.js.
 *
 *   cd backend && npm run check:sheets      (uses backend/.env)
 *
 * Reads ONLY row 1 (headers) of each tab. Never reads data rows and never
 * writes anything. Reports:
 *   - tabs that are missing
 *   - expected columns that are missing / unexpected extra columns
 *   - writable tabs that still need the six system columns
 * Exit code 1 if anything blocks writing.
 */
const { loadEnv } = require('../src/config/env');
const { createSheetsClient } = require('../src/db/sheetsClient');
const { TABS, SYSTEM_COLUMNS } = require('../src/config/sheets.map');
const { quoteTab } = require('../src/db/a1');

async function main() {
  const config = loadEnv();
  const client = createSheetsClient(config.sheets);
  const titles = new Set(await client.getSheetTitles());

  const defs = Object.values(TABS);
  const present = defs.filter((d) => titles.has(d.tab));
  const headers = await client.batchGetValues(present.map((d) => `${quoteTab(d.tab)}!1:1`));
  const headerOf = new Map(present.map((d, i) => [d.tab, (headers[i][0] || []).map((h) => String(h).trim())]));

  let blocking = 0;
  for (const def of defs) {
    const lines = [];
    if (!titles.has(def.tab)) {
      lines.push(def.kind === 'system' ? 'MISSING – create this tab' : 'MISSING');
      blocking += 1;
    } else {
      const header = headerOf.get(def.tab);
      const missing = def.columns.filter((c) => !header.includes(c));
      const expected = new Set([...def.columns, ...SYSTEM_COLUMNS]);
      const extra = header.filter((h) => h && !expected.has(h));
      const missingSys = ['master', 'transaction'].includes(def.kind)
        ? SYSTEM_COLUMNS.filter((c) => !header.includes(c)) : [];
      if (def.kind === 'system' && def.columns.some((c, i) => header[i] !== c)) {
        lines.push(`row 1 must be exactly: ${def.columns.join(', ')}`); blocking += 1;
      }
      if (missing.length) { lines.push(`missing columns: ${missing.join(', ')}`); blocking += 1; }
      if (extra.length) lines.push(`extra columns (ignored by the API): ${extra.join(', ')}`);
      if (missingSys.length) { lines.push(`add system columns at the end: ${missingSys.join(', ')}`); blocking += 1; }
    }
    process.stdout.write(`${lines.length ? '✗' : '✓'} ${def.tab}${lines.length ? `\n    ${lines.join('\n    ')}` : ''}\n`);
  }
  process.stdout.write(blocking ? `\n${blocking} issue(s) must be fixed before the API can write.\n` : '\nAll tabs ready.\n');
  process.exitCode = blocking ? 1 : 0;
}

main().catch((err) => {
  process.stderr.write(`check failed: ${err.message}\n`);
  process.exitCode = 1;
});
