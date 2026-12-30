import { h, mount, icon, toast } from './core/dom.js';
import { watchIdle, markUsed, clearUsed, idleTooLong, IDLE_HOURS } from './core/idle.js';
import { auth, G_SIGNED_IN } from './core/auth.js';
import { createRouter } from './core/router.js';
import { renderLogin } from './views/login.view.js';
import { NAV, GROUPS, TAB_ICONS, buildRoutes } from './nav.js';
import { MASTER_SCREENS } from './masters.js';
import { API_BASE, COMPANY } from './config.js';
import { lastConnectionError, api, onSlowRequest } from './core/api.js';
import { watchSelects } from './core/segselect.js';
import { watchListCards } from './core/cardify.js';
import { showAssistant } from './assistant.js';

/**
 * App start-up: try to continue the session; show the sign-in screen or the
 * app shell (sidebar + masthead + page). Signing out in any tab returns here.
 */
const $ = (id) => document.getElementById(id);
const loginView = $('login-view');
const shell = $('shell');
const outlet = $('view');
watchListCards(outlet);
let router;

function buildSidebar() {
  const nav = $('nav');
  const items = [];
  let pendingSection = null;
  for (const item of NAV) {
    if (item.section) { pendingSection = item.section; continue; }
    if (item.perms ? !item.perms.some((p) => auth.can(p)) : !auth.can(item.perm)) continue;
    if (pendingSection) { items.push(h('div', { class: 'nav-section' }, pendingSection)); pendingSection = null; }
    const subs = subScreens(item.name);
    const a = h('a', { class: `nav-btn${subs.length > 1 ? ' has-sub' : ''}`, href: `#/${item.name}`, dataset: { name: item.name }, title: item.label },
      icon(item.icon), h('span', {}, item.label));
    if (subs.length > 1) wireSubMenu(a, subs);
    items.push(a);
  }
  mount(nav, items);
  refreshApprovalBadge();
}

/** 28 Dec 2026: a module's screens drop down under it in the top menu (hover or click). Desktop only. */
const MASTER_ORDER = ['vehicles', 'drivers', 'routes', 'vendors', 'fuel-cards'];
function subScreens(name) {
  if (GROUPS[name]) return GROUPS[name].tabs.filter((t) => auth.can(t.perm)).map((t) => ({ href: `#/${name}/${t.key}`, label: t.label, part: t.part || null, key: t.key }));
  if (name === 'masters') return MASTER_ORDER.filter((k) => MASTER_SCREENS[k] && auth.can(`${MASTER_SCREENS[k].perm}:read`)).map((k) => ({ href: `#/masters/${k}`, label: MASTER_SCREENS[k].title, part: null, key: k }));
  return [];
}
const desktop = window.matchMedia('(min-width: 1100px)');
const subMenu = h('div', { class: 'top-sub', role: 'menu', hidden: true });
document.body.appendChild(subMenu);
let subFor = null; let subTimer = 0; let subByClick = false;
function openSub(a, subs) {
  clearTimeout(subTimer);
  if (subFor === a && !subMenu.hidden) return;
  subFor = a;
  const here = window.location.hash.split('?')[0];
  let part = null;
  mount(subMenu, subs.flatMap((x) => {
    const head = x.part && x.part !== part ? h('div', { class: 'top-sub-part' }, x.part) : null;
    part = x.part || part;
    const ic = (TAB_ICONS[x.href.split('/')[1]] || {})[x.key];
    const link = h('a', { href: x.href, role: 'menuitem', class: here === x.href ? 'on' : '', onclick: () => closeSub(true) }, ic ? icon(ic) : null, h('span', {}, x.label));
    return head ? [head, link] : [link];
  }));
  const r = a.getBoundingClientRect();
  subMenu.hidden = false;
  const w = subMenu.offsetWidth;
  subMenu.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - w - 8))}px`;
  subMenu.style.top = `${r.bottom}px`;
  a.setAttribute('aria-expanded', 'true');
}
function closeSub(now) {
  clearTimeout(subTimer);
  const go = () => { subMenu.hidden = true; if (subFor) subFor.setAttribute('aria-expanded', 'false'); subFor = null; };
  if (now) go(); else subTimer = setTimeout(go, 220);
}
function wireSubMenu(a, subs) {
  a.setAttribute('aria-haspopup', 'menu'); a.setAttribute('aria-expanded', 'false');
  a.addEventListener('mouseenter', () => { if (desktop.matches) { if (subFor !== a) subByClick = false; openSub(a, subs); } });
  a.addEventListener('mouseleave', () => { if (desktop.matches) closeSub(); });
  a.addEventListener('click', (e) => { if (!desktop.matches) return; e.preventDefault(); if (subFor === a && !subMenu.hidden && subByClick) { closeSub(true); return; } subByClick = true; openSub(a, subs); });
  a.addEventListener('keydown', (e) => { if (desktop.matches && e.key === 'ArrowDown') { e.preventDefault(); openSub(a, subs); const f = subMenu.querySelector('a'); if (f) f.focus(); } });
}
subMenu.addEventListener('mouseenter', () => clearTimeout(subTimer));
subMenu.addEventListener('mouseleave', () => closeSub());
document.addEventListener('click', (e) => { if (!e.target.closest('.top-sub, .nav-btn.has-sub')) closeSub(true); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !subMenu.hidden) { const a = subFor; closeSub(true); if (a) a.focus(); } });
window.addEventListener('resize', () => closeSub(true));

/** Approvers see how many bills and entries wait for them next to "Approvals" in the menu. */
let badgeAt = 0;
window.addEventListener('otms:approvals-changed', () => refreshApprovalBadge(true));
async function refreshApprovalBadge(force = false) {
  if (!(auth.can('approvals:approve') || auth.can('bills:approve')) || (!force && Date.now() - badgeAt < 20000)) return;
  badgeAt = Date.now();
  const link = document.querySelector('#nav .nav-btn[data-name="approvals"]');
  if (!link) return;
  // 27 Dec 2026: monthly bills waiting at my level, plus overtime / job cards for the managers (the Factory Head
  // approves bills only).
  const entries = auth.can('approvals:approve') && (auth.user || {}).role !== 'APPROVER';
  const [counts, bills] = await Promise.all([
    entries ? api.get('/api/v1/approvals/count').catch(() => null) : null,
    auth.can('bills:approve') ? api.get('/api/v1/bills?view=mine', { full: true }).catch(() => null) : null,
  ]);
  const n = (counts ? Object.values(counts).reduce((a, b) => a + b, 0) : 0) + (bills ? bills.waitingForMe : 0);
  let badge = link.querySelector('.nav-badge');
  if (!badge) { badge = h('span', { class: 'nav-badge', 'aria-label': 'waiting for approval' }); link.appendChild(badge); }
  badge.textContent = n ? String(n) : '';
  badge.hidden = !n;
}

/** C&B (Super Admin, C&B Admin): a red count on Storage when the server had errors in the last 24 hours (27 Dec 2026). */
let healthAt = 0;
async function refreshHealthBadge() {
  if (!auth.can('storage:read') || Date.now() - healthAt < 120000) return;
  healthAt = Date.now();
  const link = document.querySelector('#nav .nav-btn[data-name="storage"]');
  if (!link) return;
  const d = await api.get('/api/v1/system/health').catch(() => null);
  const n = d && d.last24 ? (d.last24.errors || 0) + (d.last24.limits || 0) + (d.daily && !d.daily.ok ? 1 : 0) : 0;
  let badge = link.querySelector('.nav-badge');
  if (!badge) { badge = h('span', { class: 'nav-badge', 'aria-label': 'problems in the last 24 hours' }); link.appendChild(badge); }
  badge.textContent = n ? String(n) : '';
  badge.hidden = !n;
}

/**
 * The bell (27 Dec 2026): bills and duty plans waiting for me, sent back, or fully approved. Read / unread is kept
 * per person in this browser; a new step on the same bill is a new, unread item.
 */
let bellAt = 0;
let bellItems = [];
const readKey = () => `otms.bell.read.${(auth.user || {}).id || ''}`;
function readSet() { try { return new Set(JSON.parse(localStorage.getItem(readKey()) || '[]')); } catch { return new Set(); } }
function saveRead(set) { try { localStorage.setItem(readKey(), JSON.stringify([...set].slice(-300))); } catch { /* private mode: nothing kept */ } }
function bellDate(at) {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' });
}
function drawBell() {
  const read = readSet();
  const unread = bellItems.filter((n) => !read.has(n.id)).length;
  $('bell-count').textContent = unread > 9 ? '9+' : String(unread);
  $('bell-count').hidden = !unread;
  $('bell-btn').setAttribute('aria-label', unread ? `Notifications, ${unread} new` : 'Notifications');
  const KIND = { waiting: 'Waiting', rejected: 'Sent back', approved: 'Approved' };
  const PILL = { waiting: 'warn', rejected: 'bad', approved: 'good' };
  mount($('bell-pop'),
    h('div', { class: 'bell-head' }, h('b', {}, 'Notifications'),
      unread ? h('button', { class: 'btn small', type: 'button', onclick: (e) => { e.stopPropagation(); const s = readSet(); bellItems.forEach((n) => s.add(n.id)); saveRead(s); drawBell(); } }, 'Mark all read') : null),
    bellItems.length
      ? h('ul', { class: 'bell-list' }, bellItems.map((n) => h('li', { class: read.has(n.id) ? '' : 'unread' },
        h('a', { href: `#/${auth.can('bills:approve') ? n.link.replace(/^bills\/status/, 'approvals/bills') : n.link}`, onclick: () => { const s = readSet(); s.add(n.id); saveRead(s); drawBell(); setBell(false); } },
          h('span', { class: `pill ${PILL[n.kind] || 'muted'}` }, KIND[n.kind] || n.kind),
          h('span', { class: 'bell-text' }, h('b', {}, n.title), h('small', {}, `${n.text}${n.at ? ` · ${bellDate(n.at)}` : ''}`))))))
      : h('p', { class: 'muted bell-empty' }, 'Nothing new. Bills and duty plans that need you will show here.'));
}
async function refreshBell(force = false) {
  const wrap = document.querySelector('.bell-menu');
  if (!auth.can('bills:read')) { wrap.hidden = true; return; }
  wrap.hidden = false;
  if (!force && Date.now() - bellAt < 60000) return;
  bellAt = Date.now();
  const d = await api.get('/api/v1/bills/notifications', { full: true }).catch(() => null);
  if (!d) return;
  bellItems = d.data || [];
  drawBell();
}
function setBell(open) {
  $('bell-pop').hidden = !open;
  $('bell-btn').setAttribute('aria-expanded', String(open));
}
$('bell-btn').prepend(icon('bell'));
$('bell-btn').addEventListener('click', (e) => { e.stopPropagation(); const open = $('bell-pop').hidden; setBell(open); if (open) refreshBell(true); });
document.addEventListener('click', (e) => { if (!e.target.closest('.bell-menu')) setBell(false); });
window.addEventListener('otms:approvals-changed', () => refreshBell(true));
// Every 2 minutes while OTMS is open and visible.
setInterval(() => { if (!document.hidden && !shell.classList.contains('hidden')) refreshBell(true); }, 2 * 60 * 1000);

/** "Install as app" in the user menu when the browser offers it (Chrome / Edge on Android and computers). */
let installPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installPrompt = e; $('btn-install').hidden = false; });
window.addEventListener('appinstalled', () => { installPrompt = null; $('btn-install').hidden = true; toast('OTMS is installed – open it from your home screen or apps'); });
$('btn-install').addEventListener('click', async () => {
  setUserMenu(false);
  if (!installPrompt) return;
  installPrompt.prompt();
  await installPrompt.userChoice.catch(() => null);
  installPrompt = null; $('btn-install').hidden = true;
});

function setActive({ name, title }) {
  $('page-title').textContent = title;
  document.title = `${title} · OTMS`;
  const top = String(name || '').split('/')[0];
  refreshApprovalBadge();
  refreshHealthBadge();
  refreshBell();
  // The Otto logo, company name and C&B logo show on the Dashboard only.
  $('app-masthead').hidden = top !== 'dashboard';
  document.querySelectorAll('#nav .nav-btn').forEach((a) => {
    const on = a.dataset.name === name || a.dataset.name === top;
    a.classList.toggle('active', on);
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
}

function showShell(user) {
  markUsed(); // a fresh sign-in (or an opened OTMS) starts the 6 hours again
  loginView.classList.add('hidden');
  shell.classList.remove('hidden');
  showAssistant(true);
  document.body.classList.remove('signed-out');
  $('user-name').textContent = user.displayName;
  $('user-role').textContent = user.roleLabel || user.role;
  document.body.classList.toggle('forced', Boolean(user.mustChangePassword));
  buildSidebar();
  if (!router) router = createRouter({ routes: buildRoutes(), outlet, onNavigate: setActive });
  router.render();
}

function showLogin(message) {
  shell.classList.add('hidden');
  showAssistant(false);
  loginView.classList.remove('hidden');
  document.body.classList.add('signed-out');
  document.body.classList.remove('forced');
  mount(outlet);
  renderLogin(loginView, { message, onSignedIn: (user) => showShell(user) });
}

// Keep the screen in step with the session (role changes, sign-out in another tab, expiry).
let wasSignedIn = false;
auth.onChange((user) => {
  if (user && !shell.classList.contains('hidden')) {
    $('user-name').textContent = user.displayName;
    $('user-role').textContent = user.roleLabel || user.role;
    document.body.classList.toggle('forced', Boolean(user.mustChangePassword));
    buildSidebar();
  }
  if (!user && wasSignedIn) showLogin('You have been signed out.');
  wasSignedIn = Boolean(user);
});

// Menu: in the top bar on wide screens; on phones / small tablets ☰ slides it in over the page.
function setDrawer(open) {
  document.body.classList.toggle('nav-open', open);
  $('nav-backdrop').hidden = !open;
  $('toggle').setAttribute('aria-expanded', String(open));
  $('toggle').setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
  if (open) { const first = document.querySelector('#nav .nav-btn.active') || document.querySelector('#nav .nav-btn'); if (first) first.focus(); }
}
$('toggle').prepend(icon('menu'));
$('toggle').addEventListener('click', () => setDrawer(!document.body.classList.contains('nav-open')));
$('nav-close').addEventListener('click', () => { setDrawer(false); $('toggle').focus(); });
$('nav-backdrop').addEventListener('click', () => setDrawer(false));
$('nav').addEventListener('click', (e) => { if (e.target.closest('.nav-btn')) setDrawer(false); });
// Name button → Change password / Sign out.
function setUserMenu(open) {
  $('user-pop').hidden = !open;
  $('user-btn').setAttribute('aria-expanded', String(open));
}
$('user-btn').addEventListener('click', (e) => { e.stopPropagation(); setUserMenu($('user-pop').hidden); });
document.addEventListener('click', (e) => { if (!e.target.closest('.user-menu')) setUserMenu(false); });
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (document.body.classList.contains('nav-open')) { setDrawer(false); $('toggle').focus(); }
  if (!$('user-pop').hidden) { setUserMenu(false); $('user-btn').focus(); }
  if (!$('bell-pop').hidden) { setBell(false); $('bell-btn').focus(); }
});
window.addEventListener('hashchange', () => { setDrawer(false); setUserMenu(false); setBell(false); });
// Refresh (every screen): ask the server to re-read the sheet, then reload the current screen.
// Keep the server awake while OTMS is open: Render's free plan sleeps after 15 minutes without requests,
// and waking takes 30–60 s. A tiny health ping every 5 minutes (no data, no Google call) prevents that.
setInterval(() => {
  if (shell.classList.contains('hidden')) return;
  fetch(`${API_BASE}/api/v1/health`, { cache: 'no-store' }).catch(() => {});
}, 5 * 60 * 1000);
// A request taking longer than 4 s: tell the user the server is waking up rather than leaving them guessing.
let slowCount = 0;
const slowNote = h('div', { class: 'slow-note', role: 'status', hidden: true }, 'Server is waking up… this can take up to a minute.');
document.body.appendChild(slowNote);
onSlowRequest((on) => {
  slowCount = Math.max(0, slowCount + (on ? 1 : -1));
  slowNote.hidden = slowCount === 0;
});
// Dropdowns with 3 choices or fewer become buttons, on every screen and in every form.
watchSelects(document.body);
$('btn-refresh').prepend(icon('refresh'));
$('btn-refresh').addEventListener('click', async () => {
  const btn = $('btn-refresh');
  if (btn.disabled || !router) return;
  btn.disabled = true; btn.classList.add('spinning');
  try {
    await api.post('/api/v1/refresh', {}).catch(() => null);
    badgeAt = 0; bellAt = 0;
    await router.render();
    toast('Refreshed with the latest data');
  } finally { btn.disabled = false; btn.classList.remove('spinning'); }
});
$('btn-password').prepend(icon('key'));
$('btn-guide').addEventListener('click', () => { setUserMenu(false); window.location.hash = '#/help'; });
$('btn-password').addEventListener('click', () => { setUserMenu(false); window.location.hash = '#/account/password'; });
$('btn-logout').prepend(icon('logout'));
$('btn-logout').addEventListener('click', async () => { setUserMenu(false); wasSignedIn = false; clearUsed(); await auth.logout(); showLogin('You have signed out.'); });
// 6 hours without use: sign out (every user).
const IDLE_MESSAGE = `You were signed out after ${IDLE_HOURS} hours without use. Please sign in again.`;
let idleSigningOut = false;
watchIdle({
  signedIn: () => Boolean(auth.user) && !shell.classList.contains('hidden'),
  onIdle: async () => {
    if (idleSigningOut) return;
    idleSigningOut = true;
    setUserMenu(false); wasSignedIn = false;
    clearUsed();
    try { await auth.logout(); } finally { idleSigningOut = false; }
    showLogin(IDLE_MESSAGE);
  },
});

// 30 Dec 2026 (accessibility, audit Phase 4): "Skip to content" for keyboard users (hash routes, so no #main link),
// and every field error is tied to its box – the box is marked invalid and points to the message, so a screen reader
// reads the message when the box is reached.
$('skip-link').addEventListener('click', (e) => { e.preventDefault(); document.getElementById('main').focus(); });
let errSeq = 0;
new MutationObserver((changes) => {
  for (const c of changes) {
    const el = c.target.nodeType === 1 ? c.target : c.target.parentElement;
    const err = el && el.closest && el.closest('.field-error');
    if (!err) continue;
    const box = err.closest('.field, label, .stack')?.querySelector('input:not([type=hidden]):not(.ss-hidden), select:not(.ss-hidden), textarea');
    if (!box) continue;
    if (!err.id) { errSeq += 1; err.id = `field-error-${errSeq}`; }
    const has = err.textContent.trim() !== '';
    const ids = (box.getAttribute('aria-describedby') || '').split(/\s+/).filter((x) => x && x !== err.id);
    if (has) { box.setAttribute('aria-invalid', 'true'); ids.push(err.id); } else box.removeAttribute('aria-invalid');
    if (ids.length) box.setAttribute('aria-describedby', ids.join(' ')); else box.removeAttribute('aria-describedby');
  }
}).observe(document.body, { subtree: true, childList: true, characterData: true });

/** Shown while the first request is in flight (a sleeping server can take a minute to wake). */
function showConnecting() {
  const slow = h('p', { class: 'compare hidden' }, 'The server is waking up. This can take up to a minute the first time.');
  mount(loginView, h('div', { class: 'login-wrap' }, h('div', { class: 'login-card', 'aria-busy': 'true' },
    h('div', { class: 'masthead' },
      h('img', { class: 'logo-l', width: 56, height: 56, src: 'assets/img/otto-logo.png', alt: 'OTTO' }),
      h('p', { class: 'company' }, COMPANY),
      h('img', { class: 'logo-r', width: 119, height: 38, src: 'assets/img/cb-logo.jpg', alt: 'C&B Consulting & Beyond' })),
    h('h1', { class: 'report-title' }, 'Connecting to OTMS…'),
    h('div', { class: 'progress', role: 'progressbar', 'aria-label': 'Connecting' }, h('i')),
    slow)));
  setTimeout(() => slow.classList.remove('hidden'), 5000);
}

(async function start() {
  if (!API_BASE) {
    showLogin('This site is not connected to the OTMS server yet (API address missing in js/config.js).');
    return;
  }
  showConnecting();
  // Back from Google sign-in by redirect (phones, 30 Dec 2026): ?g=1 = signed in, ?gerr=… = why not. The query is
  // removed from the address at once; nothing secret is in it.
  const back = new URLSearchParams(window.location.search);
  let googleMsg = '';
  if (back.has('g') || back.has('gerr')) {
    const err = back.get('gerr');
    if (!err) { markUsed(); try { sessionStorage.setItem(G_SIGNED_IN, '1'); } catch { /* storage may be off */ } }
    googleMsg = err ? ({
      not_registered: 'This Google account is not registered in OTMS. Contact an administrator.',
      expired: 'The sign-in page was open too long. Please tap "Sign in with Google" again.',
      busy: 'Too many sign-in attempts. Please wait 15 minutes.',
      cancelled: 'Google sign-in was cancelled.',
    }[err] || 'Google sign-in did not work. Please try again.') : '';
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.hash || '#/'}`);
  }
  if (googleMsg) { showLogin(googleMsg); return; }
  // Opened again after 6 hours without use: sign out first instead of carrying on the old session.
  if (idleTooLong()) {
    clearUsed();
    await auth.logout({ broadcast: false });
    showLogin(`You were signed out after ${IDLE_HOURS} hours without use. Please sign in again.`);
    return;
  }
  const user = await auth.restore();
  if (user) showShell(user);
  else showLogin(lastConnectionError ? lastConnectionError.message : undefined);
}());
