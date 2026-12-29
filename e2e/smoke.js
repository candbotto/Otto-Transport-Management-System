'use strict';
/**
 * Screen tests (27 Dec 2026). Needs server.js running. Signs in as each role, opens every screen that role has,
 * and fails on a script error, an error box, a page that scrolls sideways on a phone, or a broken approval flow.
 * Run:  node e2e/server.js &  then  node e2e/smoke.js
 */
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = require('/opt/npm-tools/node_modules/playwright')); }

const SITE = 'http://localhost:5500/index.html';
const PASSWORD = 'Test-pass-123'; // fake users of the in-memory test server only
const ROUTES = {
  op: ['dashboard', 'daily/trips', 'daily/fuel', 'daily/fastag', 'daily/maintenance', 'daily/food', 'daily/cleaning', 'daily/overtime', 'daily/other', 'bills/status', 'bills/food', 'bills/cleaning-amount', 'planning/duty-plan', 'planning/bus-allocation', 'masters/vehicles', 'masters/drivers'],
  l1: ['dashboard', 'approvals/bills', 'approvals/overtime', 'approvals/maintenance', 'reports/mis'],
  l3: ['dashboard', 'approvals/bills', 'help'],
  ad: ['dashboard', 'reports/mis', 'reports/costs', 'reports/fuel', 'reports/overtime', 'reports/drivers', 'reports/alerts', 'reports/accidents', 'bills/status', 'bills/overtime', 'bills/tyres', 'admin/users', 'admin/audit', 'admin/locks', 'admin/cleanup'],
  sa: ['admin/storage', 'admin/users', 'help'],
};
const failures = [];
const fail = (who, where, what) => { failures.push(`${who} · ${where}: ${what}`); console.log(`  ✗ ${where}: ${what}`); };

async function signIn(browser, user, viewport = { width: 1366, height: 900 }, mobile = false) {
  const ctx = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(SITE);
  await page.fill('input[autocomplete="username"], input[name="username"]', user);
  await page.fill('input[type="password"]', PASSWORD);
  await page.click('button:has-text("Sign in")');
  await page.waitForSelector('.tiles', { timeout: 20000 });
  return { ctx, page, errors };
}

async function visit(page, errors, who, route) {
  const before = errors.length;
  const t0 = Date.now();
  await page.goto(`${SITE}#/${route}`);
  await page.waitForFunction(() => !document.querySelector('main .note') || !/^Loading/.test(document.querySelector('main .note').textContent), null, { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(600);
  const ms = Date.now() - t0;
  const state = await page.evaluate(() => {
    const err = [...document.querySelectorAll('main .status.error, main [role=alert].error')].filter((x) => x.offsetParent && x.textContent.trim()).map((x) => x.textContent.trim().slice(0, 120));
    // 30 Dec 2026 (audit priority 3): basic accessibility – every visible box has a label or name, every button and
    // link has a name, every image has alt text, the page states its language.
    const vis = (e) => !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length) && getComputedStyle(e).visibility !== 'hidden';
    const named = (e) => (e.getAttribute('aria-label') || e.getAttribute('title') || (e.getAttribute('aria-labelledby') && (document.getElementById(e.getAttribute('aria-labelledby')) || {}).textContent) || '').trim();
    const a11y = [];
    for (const e of document.querySelectorAll('input:not([type=hidden]), select, textarea')) {
      if (vis(e) && !((e.id && document.querySelector(`label[for="${CSS.escape(e.id)}"]`)) || e.closest('label') || named(e))) a11y.push(`box without a label (${e.placeholder || e.name || e.className || e.tagName})`);
    }
    for (const e of document.querySelectorAll('button, a[href], [role=button], [role=tab]')) {
      if (vis(e) && !e.textContent.trim() && !named(e)) a11y.push(`button without a name (${e.outerHTML.slice(0, 60)})`);
    }
    for (const e of document.querySelectorAll('img:not([alt])')) a11y.push(`image without alt (${e.src.split('/').pop()})`);
    if (!document.documentElement.lang) a11y.push('page has no language');
    return { err, a11y: [...new Set(a11y)], sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth, title: document.getElementById('page-title').textContent };
  });
  if (state.a11y.length) fail(who, route, `accessibility: ${state.a11y.slice(0, 5).join(' | ')}`);
  if (errors.length > before) fail(who, route, `script error: ${errors.slice(before).join(' | ')}`);
  if (state.err.length) fail(who, route, `error shown: ${state.err.join(' | ')}`);
  if (state.sideways > 2) fail(who, route, `page scrolls sideways by ${state.sideways}px`);
  if (/not allowed|no access/i.test(state.title)) fail(who, route, 'screen not allowed for this role');
  console.log(`  ${state.err.length || errors.length > before ? '✗' : '✓'} ${route} (${ms} ms)`);
}

(async () => {
  const browser = await chromium.launch();
  for (const [who, routes] of Object.entries(ROUTES)) {
    console.log(`${who}:`);
    const { ctx, page, errors } = await signIn(browser, who);
    for (const r of routes) await visit(page, errors, who, r);
    await ctx.close();
  }

  console.log('downloads: Excel and 2-slide PowerPoint of a report tab:');
  {
    const ctx = await browser.newContext({ acceptDownloads: true, viewport: { width: 1366, height: 900 } });
    const page = await ctx.newPage();
    await page.goto(SITE); await page.fill('input[autocomplete="username"], input[name="username"]', 'ad'); await page.fill('input[type="password"]', PASSWORD); await page.click('button:has-text("Sign in")'); await page.waitForSelector('.tiles');
    await page.goto(`${SITE}#/reports/fuel`); await page.waitForTimeout(1500);
    for (const label of ['Download Excel', 'PPT (2 slides)']) {
      const dl = await Promise.all([page.waitForEvent('download', { timeout: 20000 }), page.locator(`button:has-text("${label}")`).first().click()]).then(([d]) => d).catch(() => null);
      if (!dl) fail('ad', `reports/fuel ${label}`, 'no file downloaded'); else console.log(`  ✓ ${label}: ${dl.suggestedFilename()}`);
    }
    await ctx.close();
  }

  console.log('phone (390 px):');
  {
    const { ctx, page, errors } = await signIn(browser, 'ad', { width: 390, height: 844 }, true);
    for (const r of ['dashboard', 'daily/trips', 'bills/food', 'reports/fuel', 'planning/duty-plan', 'admin/cleanup']) await visit(page, errors, 'ad-phone', r);
    await ctx.close();
  }

  console.log('approval flow: data entry attaches the gate register, sends the food bill, the three approvers approve it:');
  {
    const month = (() => { const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - 1); return d.toISOString().slice(0, 7); })();
    const { ctx, page } = await signIn(browser, 'op');
    // The Food form refuses Save without the gate register copy.
    await page.goto(`${SITE}#/daily/food`);
    await page.locator('button:has-text("Add")').first().click();
    await page.waitForSelector('dialog[open] .docs-box .docs-row', { timeout: 15000 });
    await page.locator('dialog[open] button[type=submit]').click();
    const formErr = await page.locator('dialog[open] .status.error').first().textContent();
    if (!/Attach first: Gate entry register/.test(formErr)) fail('op', 'food form', `Save without documents was not refused (${formErr})`); else console.log('  ✓ food form needs the gate register copy');
    await page.locator('dialog[open] .docs-row:has-text("Gate entry register") input[type=file]').setInputFiles({ name: 'gate-register.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 fake test copy') });
    await page.waitForSelector('dialog[open] .doc-file.new', { timeout: 15000 });
    console.log('  ✓ copy uploaded in the form');
    await page.locator('dialog[open] button:has-text("Cancel")').click();
    // The bill lists the entries' copies and can be sent.
    await page.goto(`${SITE}#/bills/status?module=food&month=${month}`);
    await page.waitForSelector('.docs-table .doc-file', { timeout: 15000 });
    console.log('  ✓ bill shows the entries\' documents');
    await page.locator('.bill-actions button:has-text("Send for approval")').click();
    await page.waitForTimeout(2500);
    const sent = await page.evaluate(async (m) => { const { api } = await import('./js/core/api.js'); return (await api.get(`/api/v1/bills/food/${m}`)).stage; }, month);
    if (sent !== 'L1') fail('op', 'send bill', `expected L1, got ${sent}`); else console.log('  ✓ sent');
    await ctx.close();
    for (const who of ['l1', 'l2', 'l3']) {
      const s = await signIn(browser, who);
      await s.page.waitForTimeout(1200);
      const bell = await s.page.$eval('#bell-count', (x) => (x.hidden ? '0' : x.textContent));
      if (bell !== '1') fail(who, 'bell', `expected 1 new, got ${bell}`);
      await s.page.click('#bell-btn');
      await s.page.click('.bell-list li a');
      await s.page.waitForSelector('.bill-card', { timeout: 15000 });
      if (who === 'l1') {
        const dl = await Promise.all([s.page.waitForEvent('download', { timeout: 15000 }), s.page.locator('.doc-file button:has-text("Download")').first().click()]).then(([d]) => d).catch(() => null);
        if (!dl) fail(who, 'bill documents', 'approver could not download the attached copy'); else console.log(`  ✓ approver downloaded ${dl.suggestedFilename()}`);
      }
      await s.page.locator('.bill-actions button.primary').click();
      await s.page.locator('dialog[open] button[type=submit]').click();
      await s.page.waitForTimeout(1500);
      console.log(`  ✓ ${who} approved (bell showed ${bell})`);
      await s.ctx.close();
    }
    const s = await signIn(browser, 'op');
    const stage = await s.page.evaluate(async (m) => { const { api } = await import('./js/core/api.js'); return (await api.get(`/api/v1/bills/food/${m}`)).stage; }, month);
    if (stage !== 'Approved') fail('op', 'approval flow', `expected Approved, got ${stage}`); else console.log('  ✓ fully approved, food month locked');
    await s.ctx.close();
  }

  await browser.close();
  if (failures.length) { console.log(`\n${failures.length} problem(s):\n${failures.join('\n')}`); process.exit(1); }
  console.log('\nAll screens OK.');
})().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
