import { h, mount, formatNumber } from '../core/dom.js';
import { api } from '../core/api.js';
import { auth } from '../core/auth.js';
import { dialog } from '../core/dialog.js';
import { toast, tiles } from './expense.parts.js';

/**
 * Admin › Data clean-up (27 Dec 2026): entries where the driver or vehicle was typed but is not linked to the master.
 * The Admin ticks the names to link (sure matches come ticked, guesses do not) and presses "Link selected".
 * Only the master ID is written – the typed name, amounts and dates stay as they are, so every figure stays the same.
 * Fuel (2024–2026), FASTag, locked months and months whose bill is in approval are never changed.
 */
export async function render(outlet) {
  const canLink = auth.can('cleanup:manage');
  const state = { kind: 'driver', show: 'all', picks: new Map(), ticked: new Set() };
  const tileBox = h('div', { class: 'tiles' });
  const box = h('div');
  const busy = h('div', { class: 'progress', hidden: true }, h('i'));
  let scan = null;

  const kindSel = h('select', { 'aria-label': 'Names of', onchange: (e) => { state.kind = e.target.value; draw(); } },
    h('option', { value: 'driver' }, 'Drivers'), h('option', { value: 'vehicle' }, 'Vehicles'));
  const showSel = h('select', { 'aria-label': 'Show', onchange: (e) => { state.show = e.target.value; draw(); } },
    h('option', { value: 'all' }, 'All'), h('option', { value: 'sure' }, 'Sure matches'), h('option', { value: 'check' }, 'Need a check'));
  const linkBtn = h('button', { class: 'btn primary', type: 'button', onclick: () => confirmLink() }, 'Link selected');

  async function load() {
    busy.hidden = false;
    try {
      scan = await api.get('/api/v1/cleanup', { full: true });
      state.picks.clear(); state.ticked.clear();
      for (const g of scan.data) {
        if (g.suggestion) state.picks.set(g.key, g.suggestion.id);
        if (g.suggestion && g.suggestion.sure && g.rows > g.kept) state.ticked.add(g.key);
      }
      const s = scan.summary;
      tiles(tileBox, [
        ['Sure matches', formatNumber(s.sure), 'entries – same name or vehicle number'],
        ['Need a check', formatNumber(s.check), 'entries – close spelling, please confirm'],
        ['No match', formatNumber(s.none), 'entries – add to the master first, or pick one'],
        ['Kept as is', formatNumber(s.kept), 'fuel entries – never changed'],
      ]);
      draw();
    } catch (err) {
      mount(box, h('div', { class: 'status error', role: 'alert' }, err.message || 'Could not load.'));
    } finally { busy.hidden = true; }
  }

  function selected() { return scan ? scan.data.filter((g) => state.ticked.has(g.key) && state.picks.get(g.key)) : []; }
  function updateButton() {
    const sel = selected();
    const n = sel.reduce((s, g) => s + g.rows - g.kept, 0);
    linkBtn.textContent = sel.length ? `Link selected (${formatNumber(sel.length)} names · ${formatNumber(n)} entries)` : 'Link selected';
    linkBtn.disabled = !sel.length;
  }

  function draw() {
    if (!scan) return;
    const list = scan.data.filter((g) => g.kind === state.kind)
      .filter((g) => state.show === 'all' || (state.show === 'sure' ? g.suggestion && g.suggestion.sure : g.suggestion && !g.suggestion.sure));
    const masters = state.kind === 'driver' ? scan.drivers : scan.vehicles;
    const what = state.kind === 'driver' ? 'driver' : 'vehicle';
    const rows = list.map((g) => {
      const status = !g.suggestion ? ['No match', 'bad'] : g.suggestion.sure ? ['Sure', 'good'] : ['Check', 'warn'];
      const onlyKept = g.rows === g.kept;
      const pick = h('select', { 'aria-label': `Master ${what} for ${g.name}`, disabled: !canLink || onlyKept,
        onchange: (e) => { if (e.target.value) { state.picks.set(g.key, e.target.value); state.ticked.add(g.key); tick.checked = true; } else { state.picks.delete(g.key); state.ticked.delete(g.key); tick.checked = false; } updateButton(); } },
      h('option', { value: '' }, `— pick a ${what} —`),
      masters.map((m) => h('option', { value: m.id, selected: state.picks.get(g.key) === m.id }, `${m.name} (${m.id})`)));
      const tick = h('input', { type: 'checkbox', 'aria-label': `Link ${g.name}`, checked: state.ticked.has(g.key), disabled: !canLink || onlyKept || !state.picks.get(g.key),
        onchange: (e) => { if (e.target.checked) state.ticked.add(g.key); else state.ticked.delete(g.key); updateButton(); } });
      return h('tr', {},
        h('td', { class: 'center' }, tick),
        h('td', {}, h('b', {}, g.name), g.names.length > 1 ? h('div', { class: 's' }, `also typed: ${g.names.filter((n) => n !== g.name).join(', ')}`) : null),
        h('td', {}, Object.entries(g.tabs).map(([t, n]) => `${t} ${formatNumber(n)}`).join(' · '),
          g.kept ? h('div', { class: 's' }, `${formatNumber(g.kept)} fuel entries kept as is`) : null),
        h('td', { class: 'num' }, formatNumber(g.rows)),
        h('td', {}, h('span', { class: `pill ${status[1]}` }, status[0])),
        h('td', { class: 'pick' }, pick));
    });
    mount(box, list.length
      ? h('div', { class: 'table-wrap' }, h('table', { class: 'list-cards cleanup-table' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Link'), h('th', {}, `Typed ${what}`), h('th', {}, 'Where'), h('th', { class: 'num' }, 'Entries'), h('th', {}, 'Match'), h('th', {}, `Master ${what}`))),
        h('tbody', {}, rows)))
      : h('p', { class: 'note' }, `Every ${what} name is linked to the master. Nothing to clean up.`));
    updateButton();
  }

  function confirmLink() {
    const sel = selected();
    if (!sel.length) return;
    const n = sel.reduce((s, g) => s + g.rows - g.kept, 0);
    const name = (g) => { const m = (g.kind === 'driver' ? scan.drivers : scan.vehicles).find((x) => x.id === state.picks.get(g.key)); return m ? m.name : state.picks.get(g.key); };
    dialog('Link names to the master', h('div', {},
      h('p', {}, `${formatNumber(n)} entries will get the master ID. The typed name, amounts and dates are not changed.`),
      h('ul', { class: 'cleanup-confirm' }, sel.slice(0, 12).map((g) => h('li', {}, `${g.name} → ${name(g)}`)), sel.length > 12 ? h('li', {}, `… and ${sel.length - 12} more`) : null),
      h('p', { class: 'note' }, 'Fuel, FASTag, locked months and months whose bill is in approval are skipped.')),
    async (fail) => {
      try {
        const res = await api.post('/api/v1/cleanup/link', { links: sel.map((g) => ({ key: g.key, id: state.picks.get(g.key) })) });
        toast(`Linked ${formatNumber(res.linked)} entries${res.kept ? ` · ${formatNumber(res.kept)} kept as is (locked or in approval)` : ''}`);
        await load();
        return true;
      } catch (err) { fail(err.message || 'Could not link.'); return false; }
    }, 'Link');
  }

  mount(outlet,
    h('header', { class: 'filter-bar' }, h('div', { class: 'filters' },
      h('label', {}, h('b', {}, 'Names of '), kindSel), h('label', {}, h('b', {}, 'Show '), showSel),
      canLink ? linkBtn : null)),
    h('p', { class: 'note' }, 'Entries where the driver or vehicle was typed but is not linked to the master. Sure matches come ticked; tick the others after checking. Only the master ID is added – nothing else changes.'),
    tileBox, busy, box);
  await load();
}
