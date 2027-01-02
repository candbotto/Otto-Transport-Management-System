'use strict';
/**
 * Bus allocation › PDF for a date (30 Dec 2026). Needs server.js running.
 * Plans two buses on a Sunday and one on a Monday (fake data), then prints each day: only that day's buses, and the
 * Tamil note about idle or clubbed buses on the Sunday sheet only.   Run:  node e2e/server.js &  then  node e2e/allocation-pdf-check.js
 */
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = require('/opt/npm-tools/node_modules/playwright')); }

const SITE = 'http://localhost:5500/index.html';
const API = 'http://localhost:3000/api/v1';
const PASSWORD = 'Test-pass-123'; // fake users of the in-memory test server only
const SUNDAY = '2027-01-03'; const MONDAY = '2027-01-04';
const NOTE = 'பேருந்துகள் இணைக்கப்படலாம்';

(async () => {
  const problems = [];
  const browser = await chromium.launch();
  try {
    const login = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'op', password: PASSWORD }) }).then((r) => r.json());
    const auth = { 'Content-Type': 'application/json', Authorization: `Bearer ${login.data.accessToken}` };
    const vehicles = (await fetch(`${API}/vehicles?active=1`, { headers: auth }).then((r) => r.json())).data.filter((v) => /bus/i.test(v.Vehicle_Type || ''));
    let routes = (await fetch(`${API}/routes?active=1`, { headers: auth }).then((r) => r.json())).data;
    if (routes.length < 3) { // the fake data may have no routes: add three (TEST) as the fake admin
      const ad = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'ad', password: PASSWORD }) }).then((r) => r.json());
      const adAuth = { 'Content-Type': 'application/json', Authorization: `Bearer ${ad.data.accessToken}` };
      for (const n of ['A', 'B', 'C']) {
        const res = await fetch(`${API}/routes`, { method: 'POST', headers: adAuth, body: JSON.stringify({ Route_Name: `TEST ROUTE ${n}`, From_Location: 'TEST', To_Location: 'OTTO', Standard_KM: 40, Status: 'Active' }) });
        if (!res.ok) problems.push(`could not add a fake route (${res.status} ${(await res.text()).slice(0, 160)})`);
      }
      routes = (await fetch(`${API}/routes?active=1`, { headers: auth }).then((r) => r.json())).data;
    }
    const plan = [[SUNDAY, 0], [SUNDAY, 1], [MONDAY, 2]];
    for (const [day, i] of plan) {
      const res = await fetch(`${API}/bus-allocations`, { method: 'POST', headers: auth, body: JSON.stringify({ Allocation_Date: day, Vehicle_ID: vehicles[i % vehicles.length].Vehicle_ID, Route_ID: routes[i % routes.length].Route_ID, Remarks: 'TEST' }) });
      if (!res.ok) problems.push(`could not add a fake allocation (${res.status} ${(await res.text()).slice(0, 120)})`);
    }
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    await ctx.addInitScript(() => { window.print = () => {}; });
    const page = await ctx.newPage();
    const errs = []; page.on('pageerror', (e) => errs.push(e.message)); page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
    await page.goto(SITE);
    await page.fill('input[autocomplete="username"], input[name="username"]', 'op');
    await page.fill('input[type="password"]', PASSWORD);
    await page.click('button:has-text("Sign in")');
    await page.waitForSelector('.tiles', { timeout: 20000 });
    const printDay = async (day) => {
      await page.goto(`${SITE}#/planning/bus-allocation`);
      await page.click('button:has-text("PDF for a date")', { timeout: 15000 });
      await page.fill('dialog[open] input[type=date]', day);
      await page.click('dialog[open] button[type=submit]');
      await page.waitForSelector('.print-sheet', { timeout: 10000, state: 'attached' }).catch(async () => { throw new Error('no print sheet; dialog says: ' + await page.textContent('dialog[open] .status.error').catch(() => '(closed)')); });
      const out = await page.evaluate(() => ({ text: document.querySelector('.print-sheet').textContent, rows: document.querySelectorAll('.print-sheet tbody tr').length, cb: !!document.querySelector('.print-sheet img[src*="cb-logo"]'), otto: !!document.querySelector('.print-sheet img[src*="otto-logo"]'), ack: (document.querySelector('.print-sheet .print-ack') || {}).textContent || '', empCol: [...document.querySelectorAll('.print-sheet th')].some((t) => t.textContent.trim() === 'Emp Id') }));
      await page.evaluate(() => { document.querySelectorAll('.print-sheet').forEach((e) => e.remove()); document.body.classList.remove('printing'); });
      return out;
    };
    const sun = await printDay(SUNDAY);
    if (sun.rows !== 2) problems.push(`Sunday sheet has ${sun.rows} buses, expected 2`);
    if (sun.cb) problems.push('Fleet Planning sheet still shows the C&B logo');
    if (!/DGM – HR & IR/.test(sun.ack) || /Sr\. Manager – Admin/.test(sun.ack)) problems.push('signature should read DGM – HR & IR, not Sr. Manager – Admin');
    if (!sun.empCol) problems.push('no Emp Id column on the bus allocation sheet');
    if (!sun.otto) problems.push('Fleet Planning sheet lost the OTTO logo');
    if (!sun.text.includes(NOTE)) problems.push('Sunday sheet has no Tamil note');
    if (!sun.text.includes('ஞாயிறு')) problems.push('Sunday sheet does not name the day in Tamil');
    const mon = await printDay(MONDAY);
    if (mon.rows !== 1) problems.push(`Monday sheet has ${mon.rows} buses, expected 1`);
    if (mon.text.includes(NOTE)) problems.push('Monday sheet shows the Sunday note');
  } catch (err) {
    problems.push(`check could not finish: ${err.message.split('\n')[0]}`);
  } finally {
    await browser.close();
  }
  if (problems.length) { console.log(`Bus allocation PDF: ${problems.length} problem(s)`); problems.forEach((p) => console.log(`  ✗ ${p}`)); process.exit(1); }
  console.log('Bus allocation PDF: OK – one day per sheet, Tamil note on the Sunday sheet only.');
})();
