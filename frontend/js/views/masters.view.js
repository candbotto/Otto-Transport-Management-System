import { h, mount, icon } from '../core/dom.js';
import { auth } from '../core/auth.js';
import { MASTER_SCREENS } from '../masters.js';
import { TAB_ICONS } from '../nav.js';
import { render as renderMaster } from './master.view.js';

/**
 * Masters: one menu item with sheet-style tabs (Vehicles · Drivers · Routes · Vendors · Fuel cards).
 * A tab swaps only the area below it – list, search and Add entry for that master – without reloading the page.
 * The address (#/masters/vehicles …) follows the tab, so a refresh or a shared link opens the same tab.
 */
export const MASTER_TABS = ['vehicles', 'drivers', 'routes', 'vendors', 'fuel-cards'];

export async function render(outlet, { name }) {
  const tabs = MASTER_TABS.filter((k) => auth.can(`${MASTER_SCREENS[k].perm}:read`));
  if (!tabs.length) { mount(outlet, h('div', { class: 'card' }, h('p', { class: 'empty' }, 'You do not have access to any master.'))); return; }
  const wanted = String(name || '').split('/')[1];
  let current = tabs.includes(wanted) ? wanted : tabs[0];
  const area = h('div', { class: 'master-area' });
  const buttons = {};
  let run = 0;

  async function show(key) {
    current = key;
    const mine = ++run;
    Object.entries(buttons).forEach(([k, b]) => {
      b.classList.toggle('active', k === key);
      b.setAttribute('aria-selected', String(k === key));
      b.tabIndex = k === key ? 0 : -1;
    });
    const url = `#/masters/${key}`;
    if (window.location.hash.split('?')[0] !== url) history.replaceState(null, '', url); // keeps ?q=… from an Ask OTMS link
    document.getElementById('page-title').textContent = `Masters · ${MASTER_SCREENS[key].title}`;
    document.title = `Masters · ${MASTER_SCREENS[key].title} · OTMS`;
    mount(area, h('p', { class: 'note' }, 'Loading…'));
    try {
      const box = h('div');
      await renderMaster(box, { route: { master: key } });
      if (mine === run) mount(area, box);
    } catch (err) {
      if (mine === run) mount(area, h('div', { class: 'status error', role: 'alert' }, err.message || 'Something went wrong.'));
    }
  }

  const bar = h('div', { class: 'sheet-tabs module-tabs', role: 'tablist', 'aria-label': 'Masters' },
    tabs.map((k) => {
      const b = h('button', { type: 'button', role: 'tab', class: 'sheet-tab', onclick: () => { if (k !== current) show(k); } }, [icon(TAB_ICONS.masters[k] || 'database'), h('span', {}, MASTER_SCREENS[k].title)]);
      b.addEventListener('keydown', (e) => {
        if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
        const i = tabs.indexOf(current) + (e.key === 'ArrowRight' ? 1 : -1);
        const next = tabs[(i + tabs.length) % tabs.length];
        show(next); buttons[next].focus();
      });
      buttons[k] = b;
      return b;
    }));
  mount(outlet, bar, area);
  await show(current);
}
