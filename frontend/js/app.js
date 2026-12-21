import { h, mount, icon } from './core/dom.js';
import { auth } from './core/auth.js';
import { createRouter } from './core/router.js';
import { renderLogin } from './views/login.view.js';
import { NAV, buildRoutes } from './nav.js';
import { API_BASE } from './config.js';

/**
 * App start-up: try to continue the session; show the sign-in screen or the
 * app shell (sidebar + masthead + page). Signing out in any tab returns here.
 */
const $ = (id) => document.getElementById(id);
const loginView = $('login-view');
const shell = $('shell');
const outlet = $('view');
let router;

function buildSidebar() {
  const nav = $('nav');
  const items = [];
  let pendingSection = null;
  for (const item of NAV) {
    if (item.section) { pendingSection = item.section; continue; }
    if (!auth.can(item.perm)) continue;
    if (pendingSection) { items.push(h('div', { class: 'nav-section' }, pendingSection)); pendingSection = null; }
    items.push(h('a', { class: 'nav-btn', href: `#/${item.name}`, dataset: { name: item.name }, title: item.label },
      icon(item.icon), h('span', {}, item.label)));
  }
  mount(nav, items);
}

function setActive({ name, title }) {
  $('page-title').textContent = title;
  document.title = `${title} · OTMS`;
  document.querySelectorAll('#nav .nav-btn').forEach((a) => {
    a.classList.toggle('active', a.dataset.name === name);
    if (a.dataset.name === name) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
}

function showShell(user) {
  loginView.classList.add('hidden');
  shell.classList.remove('hidden');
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

$('toggle').addEventListener('click', () => {
  const sb = $('sidebar');
  sb.classList.toggle('collapsed');
  $('toggle').setAttribute('aria-expanded', String(!sb.classList.contains('collapsed')));
});
$('toggle').prepend(icon('menu'));
$('btn-password').prepend(icon('key'));
$('btn-password').addEventListener('click', () => { window.location.hash = '#/account/password'; });
$('btn-logout').prepend(icon('logout'));
$('btn-logout').addEventListener('click', async () => { wasSignedIn = false; await auth.logout(); showLogin('You have signed out.'); });

(async function start() {
  if (!API_BASE) {
    showLogin('This site is not connected to the OTMS server yet (API address missing in js/config.js).');
    return;
  }
  const user = await auth.restore();
  if (user) showShell(user); else showLogin();
}());
