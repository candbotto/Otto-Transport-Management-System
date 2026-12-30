// Keyboard-only check (audit Phase 4, 30 Dec 2026) on the fake-data copy: start e2e/server.js, then NODE_PATH=... node e2e/keyboard-check.js
const { chromium } = require('playwright');
const SITE='http://localhost:5500/index.html';
(async () => { const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1366, height: 860 } });
  const res = [];
  const focus = () => p.evaluate(() => { const e = document.activeElement; const cs = getComputedStyle(e);
    return { tag: e.tagName, name: (e.getAttribute('aria-label') || e.textContent || e.placeholder || e.name || '').trim().slice(0, 40), outline: cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0, shadow: cs.boxShadow !== 'none' }; });
  await p.goto(SITE); await p.waitForSelector('input[autocomplete="username"]');
  // 1. sign in with the keyboard only
  const seq = [];
  for (let i = 0; i < 6; i++) { await p.keyboard.press('Tab'); seq.push(await focus()); }
  res.push(['Sign-in page Tab order', seq.map((f) => `${f.tag}:${f.name}${f.outline || f.shadow ? '' : ' (NO FOCUS RING)'}`).join(' → ')]);
  await p.focus('input[autocomplete="username"]'); await p.keyboard.type('op'); await p.keyboard.press('Tab'); await p.keyboard.type('Test-pass-123'); await p.keyboard.press('Enter');
  await p.waitForSelector('.tiles', { timeout: 15000 }).then(() => res.push(['Sign in with keyboard (Tab, type, Enter)', 'OK'])).catch(() => res.push(['Sign in with keyboard', 'FAILED']));
  // 2. Tab through the top bar and menu
  const nav = []; let noRing = 0;
  for (let i = 0; i < 14; i++) { await p.keyboard.press('Tab'); const f = await focus(); nav.push(`${f.tag}:${f.name.slice(0,18)}`); if (!f.outline && !f.shadow) noRing++; }
  res.push(['First 14 Tab stops after sign-in', nav.join(' → ')]); res.push(['Tab stops without a visible focus ring', String(noRing)]);
  // 3. open a menu with Enter, move with keys
  await p.goto(SITE + '#/daily/trips'); await p.waitForSelector('button:has-text("Add entry")');
  await p.focus('button:has-text("Add entry")'); await p.keyboard.press('Enter');
  const opened = await p.waitForSelector('dialog[open]', { timeout: 5000 }).then(() => true).catch(() => false);
  const inDialog = opened && await p.evaluate(() => !!document.activeElement.closest('dialog[open]'));
  res.push(['Add entry opens with Enter', opened ? 'OK' : 'FAILED']); res.push(['Focus moves into the form', inDialog ? 'OK' : 'NO']);
  // Tab stays inside the dialog
  let left = false; for (let i = 0; i < 40; i++) { await p.keyboard.press('Tab'); if (!(await p.evaluate(() => !!document.activeElement.closest('dialog[open]')))) { left = true; break; } }
  const modal = await p.evaluate(() => document.querySelector('dialog[open]').matches(':modal'));
  const behind = await p.evaluate(() => { const b = document.querySelector('button:not(dialog button)'); b.focus(); return document.activeElement === b; });
  res.push(['Form is a true modal (page behind locked)', modal && !behind ? 'OK' : `NO (modal=${modal}, page behind focusable=${behind})`]);
  await p.focus('dialog[open] input');
  await p.keyboard.press('Escape'); await p.waitForTimeout(300);
  const closed = await p.evaluate(() => !document.querySelector('dialog[open]'));
  const back = await p.evaluate(() => (document.activeElement.textContent || '').trim());
  res.push(['Escape closes the form', closed ? 'OK' : 'NO']); res.push(['Focus returns to the button', back.includes('Add entry') ? 'OK' : `NO (on "${back.slice(0,30)}")`]);
  // 4. form errors announced
  await p.focus('button:has-text("Add entry")'); await p.keyboard.press('Enter'); await p.waitForSelector('dialog[open]');
  await p.evaluate(() => { for (const f of document.querySelectorAll('dialog[open] .field')) { const l = f.querySelector('label'); const i = f.querySelector('input[type=number], input:not([type])'); if (l && i && /start km/i.test(l.textContent)) { i.value = '100'; i.dispatchEvent(new Event('input', { bubbles: true })); } if (l && i && /closing km/i.test(l.textContent)) { i.value = '50'; i.dispatchEvent(new Event('input', { bubbles: true })); } } });
  await p.evaluate(() => { const b = [...document.querySelectorAll('dialog[open] button')].find((x) => /save/i.test(x.textContent)); b && b.click(); });
  await p.waitForTimeout(800);
  const err = await p.evaluate(() => [...document.querySelectorAll('dialog[open] .field-error:not(:empty)')].map((e) => { const f = e.closest('.field, label, .stack'); const box = f && f.querySelector('input:not([type=hidden]):not(.ss-hidden), select:not(.ss-hidden), textarea'); return { t: e.textContent.slice(0, 25), role: e.getAttribute('role'), box: !!box, linked: !!(box && box.getAttribute('aria-invalid') === 'true' && (box.getAttribute('aria-describedby') || '').includes(e.id)) }; }));
  res.push(['Field errors after Save', `${err.length} shown · announced (role=alert) ${err.filter((x) => x.role === 'alert').length} · tied to a text box ${err.filter((x) => x.linked).length} of ${err.filter((x) => x.box).length} (the rest are button choices)`]);
  // 5. skip link and landmarks
  const lm = await p.evaluate(() => ({ main: !!document.querySelector('main'), nav: !!document.querySelector('nav,[role=navigation]'), skip: !![...document.querySelectorAll('a')].find((a) => /skip/i.test(a.textContent)), h1: document.querySelectorAll('h1').length }));
  res.push(['Page landmarks', JSON.stringify(lm)]);
  for (const [k, v] of res) console.log(`${k.padEnd(42)} ${v}`);
  await b.close(); })();
