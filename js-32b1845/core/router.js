import { auth } from './auth.js';
import { h, mount } from './dom.js';

/**
 * Hash router: #/dashboard, #/users … (hash URLs work on any static host).
 * Each route can require a permission; pages the user may not open are
 * refused here AND by the backend.
 */
export function createRouter({ routes, outlet, onNavigate, fallback = 'dashboard' }) {
  let active = 0;

  async function render() {
    const name = (window.location.hash.replace(/^#\/?/, '') || fallback).split('?')[0];
    const user = auth.user;
    if (!user) return;

    if (user.mustChangePassword && name !== 'account/password') {
      window.location.hash = '#/account/password';
      return;
    }
    const route = routes[name];
    const run = ++active;
    if (!route) {
      onNavigate({ name, title: 'Page not found' });
      mount(outlet, h('div', { class: 'card' }, h('p', { class: 'empty' }, 'This page does not exist.')));
      return;
    }
    onNavigate({ name, title: route.title });
    if ((route.perm && !auth.can(route.perm)) || (route.perms && !route.perms.some((p) => auth.can(p)))) {
      mount(outlet, h('div', { class: 'card' }, h('p', { class: 'empty' }, 'You do not have access to this page.')));
      return;
    }
    mount(outlet, h('p', { class: 'note' }, 'Loading…'));
    try {
      const view = await route.view();
      if (run !== active) return; // user already moved on
      await view.render(outlet, { route, name });
    } catch (err) {
      if (run !== active) return;
      mount(outlet, h('div', { class: 'status error', role: 'alert' }, err.message || 'Something went wrong.'));
    }
  }

  window.addEventListener('hashchange', render);
  return { render, go: (name) => { window.location.hash = `#/${name}`; } };
}
