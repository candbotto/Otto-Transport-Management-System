import { h, mount } from '../core/dom.js';

/** Holding page for modules that are planned but not built yet. */
export async function render(outlet, { route }) {
  mount(outlet, h('div', { class: 'card' },
    h('h2', {}, route.title),
    h('p', { class: 'empty' }, `This module is planned for ${route.pending}. Your access to it is already set up.`)));
}
