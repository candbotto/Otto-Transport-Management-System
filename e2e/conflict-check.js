'use strict';
/**
 * Two people edit the same entry (30 Dec 2026, audit: testing). Needs server.js running.
 * Two data-entry sessions open the same fuel fill. The first saves; the second then saves its older copy.
 * Expected: the second save is refused as changed by someone else, its form stays open (nothing typed is lost),
 * and the first person's change is what the list shows. Run:  node e2e/server.js &  then  node e2e/conflict-check.js
 */
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = require('/opt/npm-tools/node_modules/playwright')); }

const SITE = 'http://localhost:5500/index.html';
const PASSWORD = 'Test-pass-123'; // fake users of the in-memory test server only

async function session(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(SITE);
  await page.fill('input[autocomplete="username"], input[name="username"]', 'op');
  await page.fill('input[type="password"]', PASSWORD);
  await page.click('button:has-text("Sign in")');
  await page.waitForSelector('.tiles', { timeout: 20000 });
  await page.goto(`${SITE}#/daily/fuel`);
  await page.selectOption('select[aria-label="Period"]', { label: 'All dates' });
  await page.waitForTimeout(1500);
  await page.waitForSelector('main table tbody tr button:has-text("Edit")', { timeout: 15000 });
  return page;
}

async function openFirst(page) {
  const id = (await page.textContent('main table tbody tr td')).trim();
  await page.click('main table tbody tr button:has-text("Edit")');
  await page.waitForSelector('dialog[open]', { timeout: 10000 });
  return id;
}

(async () => {
  const browser = await chromium.launch();
  const problems = [];
  try {
    const a = await session(browser);
    const b = await session(browser);
    const idA = await openFirst(a);
    const idB = await openFirst(b);
    if (idA !== idB) problems.push(`the two sessions opened different rows (${idA} / ${idB})`);
    const remarks = 'dialog[open] textarea';
    await a.fill(remarks, 'Saved first – TEST');
    await a.click('dialog[open] button[type=submit]');
    await a.waitForSelector('dialog[open]', { state: 'detached', timeout: 10000 }).catch(() => problems.push('first save did not close its form'));
    await b.fill(remarks, 'Saved second – TEST');
    await b.click('dialog[open] button[type=submit]');
    const msg = await b.waitForSelector('text=/changed by someone else|someone else changed/i', { timeout: 10000 }).catch(() => null);
    if (!msg) problems.push(`the second save was not refused as changed by someone else (form says: ${(await b.textContent('dialog[open] .status.error').catch(() => '')) || 'nothing'})`);
    const stillOpen = await b.$('dialog[open]');
    if (!stillOpen) problems.push('the second form closed – what was typed would be lost');
    else if ((await b.inputValue(remarks)) !== 'Saved second – TEST') problems.push('the second form lost what was typed');
    await a.reload();
    await a.selectOption('select[aria-label="Period"]', { label: 'All dates' });
    await a.waitForSelector('main table tbody tr', { timeout: 15000 });
    const row = await a.textContent('main table tbody tr');
    if (!/Saved first/.test(row)) problems.push('the list does not show the first person’s change');
    if (/Saved second/.test(row)) problems.push('the refused second change was saved anyway');
  } catch (err) {
    problems.push(`check could not finish: ${err.message.split('\n').slice(0, 3).join(' ')}`);
  } finally {
    await browser.close();
  }
  if (problems.length) { console.log(`Two people editing the same entry: ${problems.length} problem(s)`); problems.forEach((p) => console.log(`  ✗ ${p}`)); process.exit(1); }
  console.log('Two people editing the same entry: OK – second save refused, its form kept, first change kept.');
})();
