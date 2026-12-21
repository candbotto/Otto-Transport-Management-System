import { h, mount } from '../core/dom.js';
import { auth } from '../core/auth.js';
import { NAV } from '../nav.js';

/**
 * Dashboard. Real figures arrive with the transport modules (Phase 6);
 * until then it shows who is signed in and what they can open.
 * It never shows made-up numbers.
 */
export async function render(outlet) {
  const user = auth.user;
  const open = NAV.filter((n) => n.name && auth.can(n.perm));
  mount(outlet,
    h('div', { class: 'card' },
      h('h2', {}, `Welcome, ${user.displayName}`),
      h('dl', { class: 'kv' },
        h('dt', {}, 'Role'), h('dd', {}, user.roleLabel || user.role),
        h('dt', {}, 'Username'), h('dd', {}, user.username),
        user.email ? [h('dt', {}, 'Email'), h('dd', {}, user.email)] : null)),
    h('div', { class: 'sec-title' }, 'Your access', h('small', {}, `${open.length} areas`)),
    h('div', { class: 'tiles' }, open.map((n) => h('a', { class: 'tile link-tile', href: `#/${n.name}` },
      h('div', { class: 'k' }, n.label),
      h('div', { class: 's' }, n.pending ? `Coming in ${n.pending}` : 'Available')))),
    h('p', { class: 'note' }, 'Transport figures (trips, fuel, maintenance and costs) will appear here once those modules are connected.'));
}
