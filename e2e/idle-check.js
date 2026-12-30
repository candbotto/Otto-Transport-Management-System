'use strict';
/**
 * 6 hours without use (30 Dec 2026). Needs server.js running.
 * 1) Signed in, the last use is set to 7 hours ago, the tab comes back into view → signed out with the message.
 * 2) Signed in, last use 7 hours ago, OTMS opened again → the sign-in page with the message, not the old session.
 * 3) Last use 5 hours ago → still signed in.   Run:  node e2e/server.js &  then  node e2e/idle-check.js
 */
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = require('/opt/npm-tools/node_modules/playwright')); }

const SITE = 'http://localhost:5500/index.html';
const PASSWORD = 'Test-pass-123'; // fake users of the in-memory test server only
const H = 60 * 60 * 1000;

async function signedIn(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(SITE);
  await page.fill('input[autocomplete="username"], input[name="username"]', 'op');
  await page.fill('input[type="password"]', PASSWORD);
  await page.click('button:has-text("Sign in")');
  await page.waitForSelector('.tiles', { timeout: 20000 });
  return { ctx, page };
}
const setLastUse = (page, agoMs) => page.evaluate((ms) => localStorage.setItem('otms_last_used', String(Date.now() - ms)), agoMs);
const backInView = (page) => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
const onLogin = (page) => page.waitForSelector('text=/signed out after 6 hours without use/i', { timeout: 10000 }).then(() => true).catch(() => false);

(async () => {
  const browser = await chromium.launch();
  const problems = [];
  try {
    let { ctx, page } = await signedIn(browser);
    await setLastUse(page, 7 * H);
    await backInView(page);
    if (!(await onLogin(page))) problems.push('an open tab idle for 7 hours was not signed out');
    await ctx.close();

    ({ ctx, page } = await signedIn(browser));
    await setLastUse(page, 7 * H);
    await page.reload();
    if (!(await onLogin(page))) problems.push('OTMS opened after 7 idle hours carried on the old session');
    await ctx.close();

    ({ ctx, page } = await signedIn(browser));
    await setLastUse(page, 5 * H);
    await backInView(page);
    await page.waitForTimeout(1500);
    if (!(await page.$('.tiles'))) problems.push('a tab idle for only 5 hours was signed out');
    await ctx.close();
  } catch (err) {
    problems.push(`check could not finish: ${err.message.split('\n')[0]}`);
  } finally {
    await browser.close();
  }
  if (problems.length) { console.log(`6 hours without use: ${problems.length} problem(s)`); problems.forEach((p) => console.log(`  ✗ ${p}`)); process.exit(1); }
  console.log('6 hours without use: OK – idle tab signed out, reopened page signed out, 5 hours still signed in.');
})();
