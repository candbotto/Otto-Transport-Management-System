import { h, mount, icon } from '../core/dom.js';
import { auth } from '../core/auth.js';
import { GROUPS, TAB_ICONS } from '../nav.js';

/**
 * A menu group with sheet-style tabs (Daily Entry, Monthly Bills, Approvals, Fleet Planning, Registers, Reports, Admin) – same look as Masters.
 * A tab swaps only the area below it; the address (#/daily/fuel …) follows the tab, so a refresh
 * or a shared link opens the same tab. Tabs the user's role cannot open are not shown.
 */
export const tabLabel = (name, label) => [name ? icon(name) : null, h('span', {}, label)];

export async function render(outlet, { route, name }) {
  const group = GROUPS[route.group];
  const tabs = group.tabs.filter((t) => auth.can(t.perm));
  if (!tabs.length) { mount(outlet, h('div', { class: 'card' }, h('p', { class: 'empty' }, 'You do not have access to this area.'))); return; }
  const wanted = String(name || '').split('/')[1];
  let current = (tabs.find((t) => t.key === wanted) || tabs[0]).key;
  const area = h('div', { class: 'group-area' });
  const buttons = {};
  let run = 0;

  async function show(key) {
    current = key;
    const mine = ++run;
    const tab = tabs.find((t) => t.key === key);
    Object.entries(buttons).forEach(([k, b]) => {
      b.classList.toggle('active', k === key);
      b.setAttribute('aria-selected', String(k === key));
      b.tabIndex = k === key ? 0 : -1;
    });
    const url = `#/${route.group}/${key}`;
    // Keep ?module=…&month=… (a link from the bell) when it is for this same tab.
    if (window.location.hash.split('?')[0] !== url) history.replaceState(null, '', url);
    document.getElementById('page-title').textContent = `${group.title} · ${tab.label}`;
    document.title = `${group.title} · ${tab.label} · OTMS`;
    mount(area, h('p', { class: 'note' }, 'Loading…'));
    try {
      const renderTab = await tab.load();
      const box = h('div');
      await renderTab(box, { route: { ...route, name: tab.key, pending: tab.pending, title: tab.label }, name: tab.key });
      if (mine === run) mount(area, box);
    } catch (err) {
      if (mine === run) mount(area, h('div', { class: 'status error', role: 'alert' }, err.message || 'Something went wrong.'));
    }
  }

  // Reports are shown in parts (Management · Cost · Drivers & compliance): a small label before each part's first tab.
  let lastPart = null;
  const bar = h('div', { class: 'sheet-tabs module-tabs', role: 'tablist', 'aria-label': group.title },
    tabs.flatMap((t) => {
      const label = t.part && t.part !== lastPart ? h('span', { class: 'sheet-part', 'aria-hidden': 'true' }, t.part) : null;
      lastPart = t.part || lastPart;
      const b = h('button', { type: 'button', role: 'tab', class: 'sheet-tab', onclick: () => { if (t.key !== current) show(t.key); } }, tabLabel((TAB_ICONS[route.group] || {})[t.key], t.label));
      b.addEventListener('keydown', (e) => {
        if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
        const i = tabs.findIndex((x) => x.key === current) + (e.key === 'ArrowRight' ? 1 : -1);
        const next = tabs[(i + tabs.length) % tabs.length].key;
        show(next); buttons[next].focus();
      });
      buttons[t.key] = b;
      return label ? [label, b] : [b];
    }));
  mount(outlet, tabs.length > 1 ? bar : null, area);
  await show(current);
}
