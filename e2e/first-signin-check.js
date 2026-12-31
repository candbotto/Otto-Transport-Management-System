'use strict';
/**
 * First sign-in (31 Dec 2026): a user who has never had a password signs in with the username alone, gets
 * "Set your password" (no current password asked), sets one, and the app opens. Blank no longer works after.
 * Fake user "nw" of the in-memory test server only.
 */
const { chromium } = require('playwright');
const SITE = process.env.OTMS_SITE || 'http://localhost:5500/index.html';
const NEW_PW = 'Test-first-2027';

(async () => {
  const problems = [];
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.goto(SITE);
  await page.waitForSelector('#username');
  await page.fill('#username', 'nw');
  await page.click('button:has-text("Sign in")');
  await page.waitForSelector('h2:has-text("Set your password")', { timeout: 15000 }).catch(() => problems.push('no "Set your password" screen'));
  if (await page.$('#currentPassword')) problems.push('first sign-in still asks for a current password');
  await page.fill('#newPassword', NEW_PW);
  await page.fill('#confirmPassword', NEW_PW);
  await page.click('form.form button[type=submit]');
  await page.waitForSelector('.tiles', { timeout: 15000 }).catch(() => problems.push('app did not open after setting the password'));
  // Signed out again: blank password must now be refused, the new one accepted.
  const ctx2 = await browser.newContext(); const p2 = await ctx2.newPage();
  await p2.goto(SITE); await p2.waitForSelector('#username');
  await p2.fill('#username', 'nw'); await p2.click('button:has-text("Sign in")');
  await p2.waitForSelector('.status.error', { timeout: 10000 }).catch(() => problems.push('blank password was not refused after the password was set'));
  await p2.fill('#username', 'nw'); await p2.fill('#password', NEW_PW); await p2.click('button:has-text("Sign in")');
  await p2.waitForSelector('.tiles', { timeout: 15000 }).catch(() => problems.push('new password did not sign in'));
  await browser.close();
  if (problems.length) { console.error(`First sign-in: FAILED\n- ${problems.join('\n- ')}`); process.exit(1); }
  console.log('First sign-in: OK – username only, set password (no current one), app opens; blank refused afterwards.');
})().catch((e) => { console.error(e); process.exit(1); });
