import { h } from './dom.js';
import { inr } from './report.insights.js';

/**
 * The C&B view box at the top of every report (29 Dec 2026): Objective · Gap · Leakage · C&B recommendation,
 * numbers first, one short line each. `view` comes from core/report.insights.js.
 */
export function cbPanel(view) {
  if (!view) return null;
  const share = view.base && view.leakTotal ? ` · ${((view.leakTotal / view.base) * 100).toFixed(1)}% of cost` : '';
  const gap = (g) => h('li', { class: `cb-gap ${g.tone || ''}` }, h('div', { class: 'cb-num' }, g.value), h('div', { class: 'cb-lbl' }, h('b', {}, g.label), g.target ? ` · ${g.target}` : ''));
  const leak = (l) => h('li', { class: `cb-leak ${l.tone || 'bad'}` },
    h('div', { class: 'cb-num' }, l.amount === null ? '!' : inr(l.amount)),
    h('div', { class: 'cb-lbl' }, h('b', {}, l.label), l.how ? h('div', { class: 's' }, l.how) : null));
  return h('section', { class: 'card cb-view', 'aria-label': 'C&B view' },
    h('div', { class: 'cb-head' }, h('h2', {}, 'C&B view'), h('span', { class: 'cb-obj' }, h('b', {}, 'Objective: '), view.objective)),
    h('div', { class: 'cb-grid' },
      h('div', { class: 'cb-col' }, h('h3', {}, 'Gap'), view.gaps.length ? h('ul', {}, view.gaps.map(gap)) : h('p', { class: 's' }, view.empty ? '—' : 'Not enough data yet.')),
      h('div', { class: 'cb-col' }, h('h3', {}, 'Leakage', view.leakTotal ? h('span', { class: 'cb-total' }, ` ${inr(view.leakTotal)}${share}`) : null),
        view.leaks.length ? h('ul', {}, view.leaks.map(leak)) : h('p', { class: 's' }, view.empty ? '—' : 'No leakage found in this period.')),
      h('div', { class: 'cb-col cb-reco' }, h('h3', {}, 'C&B recommendation'), h('ol', {}, view.actions.map((a) => h('li', {}, a))))));
}

/** "How these numbers are worked out" – short formulas, closed by default (replaces the long notes). */
export function howBox(lines) {
  return h('details', { class: 'how-box' }, h('summary', {}, 'How these numbers are worked out'),
    h('ul', {}, lines.map((l) => (Array.isArray(l) ? h('li', {}, h('b', {}, `${l[0]} = `), l[1]) : h('li', {}, l)))));
}

/** Hide table columns that are empty for every row (only —, N/A, 0 or blank) so the numbers that matter stand out. */
const EMPTY = /^(—|-|N\/A|0|₹0(\.00)?|0 L|)$/;
export function pruneTables(root) {
  if (!root) return;
  root.querySelectorAll('table:not([data-keep])').forEach((tbl) => {
    const body = [...tbl.querySelectorAll('tbody tr')].filter((tr) => !tr.classList.contains('total') && !tr.classList.contains('sub') && !tr.querySelector('td[colspan]'));
    if (!body.length) return;
    const head = tbl.querySelectorAll('thead th');
    for (let c = head.length - 1; c >= 1; c -= 1) {
      const allEmpty = body.every((tr) => { const td = tr.children[c]; return !td || EMPTY.test(td.textContent.trim()); });
      if (!allEmpty) continue;
      head[c].hidden = true;
      tbl.querySelectorAll('tbody tr, tfoot tr').forEach((tr) => { if (!tr.querySelector('td[colspan]') && tr.children[c]) tr.children[c].hidden = true; });
    }
  });
}
