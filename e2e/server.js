'use strict';
/**
 * Screen tests (27 Dec 2026): the real backend on an in-memory copy of the sheet, filled with clearly FAKE vehicles,
 * drivers and entries (TEST …), plus the frontend served as GitHub Pages does. Nothing here is company data, and no
 * Google account or secret is used. Backend: http://localhost:3000 · Frontend: http://localhost:5500
 */
const path = require('path');
const B = path.join(__dirname, '..', 'backend');
const http = require('http');
const fs = require('fs');
// In CI the backend's packages are installed; on a machine without them, use the built-in Express the Cloudflare
// build uses.
try { require.resolve(path.join(B, 'node_modules', 'express')); } catch { require(path.join(B, 'tests/helpers/lite-preload.js')); }
const { createFakeSheets } = require(path.join(B, 'tests/helpers/fakeSheets'));
const { createDb } = require(path.join(B, 'src/db'));
const { TABS, getTab, SYSTEM_COLUMNS } = require(path.join(B, 'src/config/sheets.map'));
const { hashPassword } = require(path.join(B, 'src/auth/password'));
const { createApp } = require(path.join(B, 'src/app'));
const { memoryStore } = require(path.join(B, 'src/modules/storage/backup.service'));

const PASSWORD = 'Test-pass-123'; // fake users of this in-memory test only
const FAST = { N: 1024, r: 8, p: 1, keyLen: 64 };
const W = (k) => [...getTab(k).columns, ...(['counters', 'auditLog'].includes(k) ? [] : SYSTEM_COLUMNS)];

function ym(offset) { const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + offset); return d.toISOString().slice(0, 7); }

async function main() {
  const tabs = {};
  for (const [k, t] of Object.entries(TABS)) if (t.store !== 'auth' && t.kind !== 'report') tabs[t.tab] = [W(k)];
  tabs.Counters = [getTab('counters').columns]; tabs.Audit_Log = [getTab('auditLog').columns];
  const db = createDb({ client: createFakeSheets(tabs), authClient: createFakeSheets({ Credentials: [W('credentials')], Sessions: [W('sessions')] }), cacheTtlMs: 600000 });
  const ctx = { userId: 'TEST' };

  const vehicles = [];
  for (let i = 1; i <= 3; i += 1) vehicles.push(await db.repo('vehicles').insert({ Vehicle_No: `TN 99 Z 000${i}`, Vehicle_Type: 'Bus', Capacity: 40, Status: 'Active' }, ctx));
  const drivers = [];
  for (const [i, n] of ['TESTDRIVER ONE', 'TESTDRIVER TWO', 'TESTDRIVER THREE'].entries()) drivers.push(await db.repo('drivers').insert({ Driver_Name: n, Employee_ID: `T-${9001 + i}`, Status: 'Active', Driver_Type: 'Bus' }, ctx));
  await db.repo('otSlabs').insert({ OT_Category: 'Test', From_Hours: 0, To_Hours: 4, Rate_Type: 'Per Hour', OT_Rate: 50, Currency: 'INR', Effective_From: '2024-01-01', Status: 'Active' }, ctx);
  const last = ym(-1);
  // Fake salary register rows for last month (Fleet MIS driver salary, 29 Dec 2026) – test drivers only.
  for (const [i, dr] of drivers.entries()) await db.repo('driverSalary').insert({ Salary_Month: last, Driver_ID: dr.Driver_ID, Driver_Name: dr.Driver_Name, Employee_ID: String(9001 + i), Fixed_Gross: 20000, Earned_Gross: 18000 + i * 1000, Notes: 'Test data' }, ctx);
  const foodRows = [];
  for (let d = 1; d <= 10; d += 1) {
    const v = vehicles[d % 3]; const dr = drivers[d % 3]; const day = `${last}-${String(d).padStart(2, '0')}`;
    await db.repo('trips').insert({ Trip_Date: day, Vehicle_ID: v.Vehicle_ID, Vehicle_No: v.Vehicle_No, Driver_ID: dr.Driver_ID, Driver_Name: dr.Driver_Name, Start_KM: 1000 + d * 50, Closing_KM: 1040 + d * 50, Total_KM: 40, Trip_Type: 'Pickup', Employees_Travelled: 30, Seating_Capacity: 40 }, ctx);
    if (d <= 3) foodRows.push(await db.repo('food').insert({ Allowance_Date: day, Driver_ID: dr.Driver_ID, Driver_Name: dr.Driver_Name, Vehicle_No: v.Vehicle_No, Purpose_Of_Work: 'Night duty', Allowance_Amount: 150 }, ctx));
    await db.repo('fuel').insert({ Transaction_Date: day, Vehicle_ID: v.Vehicle_ID, Vehicle_No: v.Vehicle_No, Driver_ID: dr.Driver_ID, Driver_Name: dr.Driver_Name, Quantity: 20, Rate_Per_Unit: 90, Total_Amount: 1800, Odometer_KM: 5000 + d * 100 }, ctx);
  }

  // Month before (29 Dec 2026, Executive Fleet MIS comparison) – fake test rows only.
  const before = ym(-2);
  for (let d = 1; d <= 8; d += 1) {
    const v = vehicles[d % 3]; const dr = drivers[d % 3]; const day = `${before}-${String(d).padStart(2, '0')}`;
    await db.repo('trips').insert({ Trip_Date: day, Vehicle_ID: v.Vehicle_ID, Vehicle_No: v.Vehicle_No, Driver_ID: dr.Driver_ID, Driver_Name: dr.Driver_Name, Start_KM: 500 + d * 50, Closing_KM: 535 + d * 50, Total_KM: 35, Trip_Type: 'Pickup', Employees_Travelled: 28, Seating_Capacity: 40 }, ctx);
    await db.repo('fuel').insert({ Transaction_Date: day, Vehicle_ID: v.Vehicle_ID, Vehicle_No: v.Vehicle_No, Driver_ID: dr.Driver_ID, Driver_Name: dr.Driver_Name, Quantity: 18, Rate_Per_Unit: 90, Total_Amount: 1620, Odometer_KM: 4000 + d * 100 }, ctx);
  }
  await db.repo('maintenance').insert({ Maintenance_Date: `${before}-05`, Vehicle_ID: vehicles[1].Vehicle_ID, Vehicle_No: vehicles[1].Vehicle_No, Work_Category: 'Service', Total_Amount: 3500, Approval_Status: 'Approved' }, ctx);
  for (const [mo, amt] of [[before, 120], [last, 160]]) await db.repo('fastag').insert({ Transaction_Date: `${mo}-04T08:00:00`, Vehicle_ID: vehicles[1].Vehicle_ID, Vehicle_No_Snapshot: vehicles[1].Vehicle_No, Plaza_Name: 'TEST PLAZA', Toll_Amount: amt, Transaction_Status: 'Toll' }, ctx);
  await db.repo('fastag').insert({ Transaction_Date: `${last}-12T08:00:00`, Vehicle_ID: vehicles[2].Vehicle_ID, Vehicle_No_Snapshot: vehicles[2].Vehicle_No, Plaza_Name: 'TEST PLAZA', Toll_Amount: 95, Transaction_Status: 'Toll' }, ctx);

  const people = [['op', 'OPERATOR', 'TEST DATA ENTRY'], ['l1', 'MANAGER', 'TEST MANAGER FLEET'], ['l2', 'MANAGER', 'TEST SR MANAGER ADMIN'], ['l3', 'APPROVER', 'TEST FACTORY HEAD'], ['ad', 'ADMIN', 'TEST ADMIN'], ['sa', 'SUPER_ADMIN', 'TEST SUPER ADMIN']];
  const ids = {};
  for (const [u, role, name] of people) {
    const user = await db.repo('users').insert({ Username: u, Display_Name: name, Role: role, Status: 'Active' }, ctx);
    ids[u] = user.User_ID;
    await db.repo('credentials').insert({ User_ID: user.User_ID, Password_Hash: await hashPassword(PASSWORD, FAST), Password_Updated_At: '', Must_Change_Password: false, Failed_Attempts: 0, Locked_Until: '', Last_Login_At: '' }, ctx);
  }
  // A fake data-entry user who has never had a password (first sign-in test, 31 Dec 2026).
  await db.repo('users').insert({ Username: 'nw', Display_Name: 'TEST NEW USER', Role: 'OPERATOR', Status: 'Active' }, ctx);
  for (const n of [1, 2, 3]) await db.repo('settings').insert({ Setting_Key: `approvalLevel${n}User`, Setting_Value: ids[`l${n}`], Notes: 'test' }, ctx);

  const config = { isProd: false, corsOrigins: ['http://localhost:5500'],
    jwt: { accessSecret: 'e2e-only-access-secret-0123456789abcdef', refreshSecret: 'e2e-only-refresh-secret-0123456789abcdef' },
    auth: { accessTtlSeconds: 3600, refreshTtlDays: 1, cookieSameSite: null, googleClientId: null, googleAllowedDomains: [], firstSignin: true, loginRateLimit: 500 } }; // many test sign-ins from one address
  const quiet = { debug() {}, info() {}, warn() {}, error(m, x) { console.error('backend error:', m, x && x.error ? x.error.message : ''); } };
  // A fake Google Drive in memory for bill documents (nothing leaves this machine).
  const files = new Map();
  const drive = { enabled: true, async upload({ name, mimeType, bytes }) { const id = `FAKE-${files.size + 1}`; files.set(id, { name, mimeType, bytes }); return { id }; },
    async download(id) { const f = files.get(id); return { bytes: f.bytes, mimeType: f.mimeType }; } };
  const app = createApp({ store: memoryStore(), config, db, logger: quiet, googleVerify: null, passwordParams: FAST, drive });
  // The seeded food entries get a fake gate-register copy, as the form would attach it.
  const token = await app.locals.entryDocs.upload({ module: 'food', type: 'gate-register', fileName: 'gate-register.pdf', mimeType: 'application/pdf', data: Buffer.from('%PDF-1.4 fake test copy').toString('base64') }, { userId: 'TEST', role: 'OPERATOR' });
  await app.locals.entryDocs.link('food', foodRows.map((r) => ({ id: r.Food_ID, date: r.Allowance_Date })), [token], ctx);
  await new Promise((r) => app.listen(3000, r));
  // OTMS_FRONTEND_DIR (30 Dec 2026): serve another copy of the site, e.g. the minified one CI checks before publishing.
  const root = path.resolve(process.env.OTMS_FRONTEND_DIR || path.join(__dirname, '..', 'frontend'));
  const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };
  const site = http.createServer((req, res) => {
    const file = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (!file.startsWith(root)) { res.writeHead(403); res.end(); return; }
    fs.readFile(file.endsWith(path.sep) ? path.join(file, 'index.html') : file, (err, body) => {
      if (err) { res.writeHead(404); res.end('not found'); return; }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
      res.end(body);
    });
  });
  await new Promise((r) => site.listen(5500, r));
  console.log(`ready – fake data for ${last}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
