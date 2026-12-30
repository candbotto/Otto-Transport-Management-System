import { h, mount, formatNumber, formatDate } from '../core/dom.js';
import { api } from '../core/api.js';
import { auth } from '../core/auth.js';
import { dialog } from '../core/dialog.js';
import { toast, tiles } from './expense.parts.js';

/**
 * Admin › Data clean-up (27 Dec 2026, extended 28 Dec 2026): map entries to the Driver / Vehicle / Route / Vendor
 * masters. The Admin approves here: sure matches come ticked; likely and close-spelling matches are ticked only after
 * checking; drivers who left can be added to the master as Inactive. "Fill from the masters" fills empty cells.
 * By default the master spelling of the name is written too. Amounts, litres, KM and dates never change.
 * Fuel (2024–2026) only with "Include Fuel" ticked, and then only names and IDs. Locked months are skipped.
 */
const HOW = { sure: ['Sure', 'good'], likely: ['Likely', 'warn'], check: ['Check spelling', 'warn'] };

export async function render(outlet) {
  const canLink = auth.can('cleanup:manage');
  const state = { kind: 'driver', show: 'all', picks: new Map(), ticked: new Set(), fuel: false, masterName: true };
  const tileBox = h('div', { class: 'tiles' });
  const box = h('div');
  const fillBox = h('div');
  const fuelBox = h('div');
  const kmBox = h('div');
  const fuelState = { picks: new Map(), ticked: new Set() };
  const busy = h('div', { class: 'progress', hidden: true }, h('i'));
  let scan = null;

  const kindSel = h('select', { 'aria-label': 'Names of', onchange: (e) => { state.kind = e.target.value; draw(); } },
    h('option', { value: 'driver' }, 'Drivers'), h('option', { value: 'vehicle' }, 'Vehicles'));
  const showSel = h('select', { 'aria-label': 'Show', onchange: (e) => { state.show = e.target.value; draw(); } },
    h('option', { value: 'all' }, 'All'), h('option', { value: 'sure' }, 'Sure'), h('option', { value: 'likely' }, 'Likely'),
    h('option', { value: 'check' }, 'Check spelling'), h('option', { value: 'none' }, 'Not in the master'));
  const fuelTick = h('input', { type: 'checkbox', onchange: (e) => { state.fuel = e.target.checked; load(true); } });
  const nameTick = h('input', { type: 'checkbox', checked: true, onchange: (e) => { state.masterName = e.target.checked; } });
  const linkBtn = h('button', { class: 'btn primary', type: 'button', onclick: () => confirmLink() }, 'Link selected');

  async function load(keepPicks = false) {
    busy.hidden = false;
    try {
      const prev = keepPicks ? { picks: new Map(state.picks), ticked: new Set(state.ticked) } : null;
      scan = await api.get(`/api/v1/cleanup${state.fuel ? '?fuel=1' : ''}`, { full: true });
      state.picks.clear(); state.ticked.clear();
      for (const g of scan.data) {
        if (g.suggestion) state.picks.set(g.key, g.suggestion.id);
        if (g.suggestion && g.suggestion.how === 'sure' && g.rows > g.kept) state.ticked.add(g.key);
      }
      if (prev) { for (const [k, v] of prev.picks) state.picks.set(k, v); for (const k of prev.ticked) state.ticked.add(k); }
      const s = scan.summary;
      tiles(tileBox, [
        ['Sure', formatNumber(s.sure), 'entries – same name; ticked for you'],
        ['Likely', formatNumber(s.likely), 'entries – short form of one master name'],
        ['Check spelling', formatNumber(s.check), 'entries – close spelling, please confirm'],
        ['Not in the master', formatNumber(s.none), 'entries – a driver who left? add or pick one'],
      ]);
      draw();
      drawFills();
      fuelState.ticked.clear();
      for (const g of scan.fuelNoDriver || []) if (g.suggestion && !fuelState.picks.has(g.key)) fuelState.picks.set(g.key, g.suggestion.id);
      drawFuel();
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

  function addLeft(g, btn) {
    const name = h('input', { type: 'text', value: g.name.toUpperCase(), maxlength: 100, 'aria-label': 'Driver name' });
    const type = h('select', { 'aria-label': 'Driver type' }, ['Bus', 'Gv', 'Car', 'Tanker'].map((t) => h('option', { value: t }, t)));
    dialog('Add a driver who left', h('div', { class: 'form-grid' },
      h('div', { class: 'field wide' }, h('label', {}, 'Name in the Driver Master'), name, h('div', { class: 's' }, `Typed as: ${g.names.join(', ')} · ${formatNumber(g.rows)} entries${g.first ? ` · ${formatDate(g.first)} – ${formatDate(g.last)}` : ''}`)),
      h('div', { class: 'field' }, h('label', {}, 'Driver type'), type),
      h('p', { class: 'note wide' }, 'Added as Inactive: old entries link to this driver, but the name does not appear in new-entry lists.')),
    async (fail) => {
      try {
        btn.disabled = true;
        const d = await api.post('/api/v1/cleanup/add-driver', { name: name.value, type: type.value });
        toast(`${d.name} added as ${d.id} (Inactive) – tick the line and press Link selected`);
        state.picks.set(g.key, d.id); state.ticked.add(g.key);
        await load(true);
        return true;
      } catch (err) { btn.disabled = false; fail(err.message); return false; }
    }, 'Add to master');
  }

  function draw() {
    if (!scan) return;
    const how = (g) => (g.suggestion ? g.suggestion.how : 'none');
    const list = scan.data.filter((g) => g.kind === state.kind).filter((g) => state.show === 'all' || how(g) === state.show);
    const masters = state.kind === 'driver' ? scan.drivers : scan.vehicles;
    const what = state.kind === 'driver' ? 'driver' : 'vehicle';
    const rows = list.map((g) => {
      const status = HOW[how(g)] || ['Not in the master', 'bad'];
      const onlyKept = g.rows === g.kept;
      const pick = h('select', { 'aria-label': `Master ${what} for ${g.name}`, disabled: !canLink || onlyKept,
        onchange: (e) => { if (e.target.value) { state.picks.set(g.key, e.target.value); state.ticked.add(g.key); tick.checked = true; tick.disabled = false; } else { state.picks.delete(g.key); state.ticked.delete(g.key); tick.checked = false; } updateButton(); } },
      h('option', { value: '' }, `— pick a ${what} —`),
      masters.map((m) => h('option', { value: m.id, selected: state.picks.get(g.key) === m.id }, `${m.name} (${m.id})${m.status === 'Inactive' ? ' – left' : ''}`)));
      const tick = h('input', { type: 'checkbox', 'aria-label': `Link ${g.name}`, checked: state.ticked.has(g.key), disabled: !canLink || onlyKept || !state.picks.get(g.key),
        onchange: (e) => { if (e.target.checked) state.ticked.add(g.key); else state.ticked.delete(g.key); updateButton(); } });
      const addBtn = canLink && state.kind === 'driver' && !g.suggestion && !state.picks.get(g.key)
        ? h('button', { class: 'btn small', type: 'button', onclick: (e) => addLeft(g, e.currentTarget) }, '+ Add as left driver') : null;
      return h('tr', {},
        h('td', { class: 'center' }, tick),
        h('td', {}, h('b', {}, g.name), g.names.length > 1 ? h('div', { class: 's' }, `also typed: ${g.names.filter((n) => n !== g.name).join(', ')}`) : null,
          g.first ? h('div', { class: 's' }, `${formatDate(g.first)} – ${formatDate(g.last)}`) : null),
        h('td', {}, Object.entries(g.tabs).map(([t, n]) => `${t} ${formatNumber(n)}`).join(' · '),
          g.kept ? h('div', { class: 's' }, `${formatNumber(g.kept)} fuel entries kept as is`) : null),
        h('td', { class: 'num' }, formatNumber(g.rows)),
        h('td', {}, h('span', { class: `pill ${status[1]}` }, status[0])),
        h('td', { class: 'pick' }, pick, addBtn));
    });
    mount(box, list.length
      ? h('div', { class: 'tbl-wrap' }, h('table', { class: 'list-cards cleanup-table' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Link'), h('th', {}, `Typed ${what}`), h('th', {}, 'Where'), h('th', { class: 'num' }, 'Entries'), h('th', {}, 'Match'), h('th', {}, `Master ${what}`))),
        h('tbody', {}, rows)))
      : h('p', { class: 'note' }, `Nothing here – every ${what} name in this view is linked to the master.`));
    updateButton();
  }

  function drawFills() {
    const fills = (scan && scan.fills) || [];
    mount(fillBox,
      h('h2', { class: 'sec-title' }, 'Fill from the masters', h('small', {}, 'Empty cells the masters can fill')),
      fills.length
        ? h('div', { class: 'tbl-wrap' }, h('table', { class: 'list-cards' },
          h('thead', {}, h('tr', {}, h('th', {}, 'What'), h('th', { class: 'num' }, 'Entries'), h('th', {}, ''))),
          h('tbody', {}, fills.map((f) => h('tr', {},
            h('td', {}, f.label, f.kept ? h('div', { class: 's' }, `${formatNumber(f.kept)} fuel entries kept as is`) : null),
            h('td', { class: 'num' }, formatNumber(f.rows)),
            h('td', { class: 'lc-actions' }, canLink && f.rows ? h('button', { class: 'btn small', type: 'button', onclick: () => confirmFill(f) }, 'Fill') : null))))))
        : h('p', { class: 'note' }, 'Nothing to fill from the masters.'));
  }

  // Fuel entries with no driver (28 Dec 2026): one line per vehicle and month; nothing ticked until the Admin checks.
  function drawFuel() {
    const list = (scan && scan.fuelNoDriver) || [];
    const fuelBtn = h('button', { class: 'btn primary', type: 'button', onclick: () => confirmFuel() }, 'Fill ticked');
    const update = () => {
      const sel = list.filter((g) => fuelState.ticked.has(g.key) && fuelState.picks.get(g.key));
      fuelBtn.disabled = !sel.length;
      fuelBtn.textContent = sel.length ? `Fill ticked (${formatNumber(sel.length)} lines · ${formatNumber(sel.reduce((a, g) => a + g.rows, 0))} entries)` : 'Fill ticked';
    };
    const rows = list.map((g) => {
      const tick = h('input', { type: 'checkbox', 'aria-label': `Fill ${g.vehicle} ${g.month}`, disabled: !canLink || !fuelState.picks.get(g.key), checked: fuelState.ticked.has(g.key),
        onchange: (e) => { if (e.target.checked) fuelState.ticked.add(g.key); else fuelState.ticked.delete(g.key); update(); } });
      const pick = h('select', { 'aria-label': `Driver for ${g.vehicle} ${g.month}`, disabled: !canLink,
        onchange: (e) => { if (e.target.value) { fuelState.picks.set(g.key, e.target.value); tick.disabled = false; } else { fuelState.picks.delete(g.key); fuelState.ticked.delete(g.key); tick.checked = false; tick.disabled = true; } update(); } },
      h('option', { value: '' }, '— pick a driver —'),
      scan.drivers.map((d) => h('option', { value: d.id, selected: fuelState.picks.get(g.key) === d.id }, `${d.name} (${d.id})${d.status === 'Inactive' ? ' – left' : ''}`)));
      const [y, m] = g.month.split('-');
      return h('tr', {},
        h('td', { class: 'center' }, tick),
        h('td', {}, new Date(Date.UTC(Number(y), Number(m) - 1, 1)).toLocaleString('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' })),
        h('td', {}, h('b', {}, g.vehicle), g.vehicleType ? h('div', { class: 's' }, g.vehicleType) : null),
        h('td', { class: 'num' }, formatNumber(g.rows)),
        h('td', {}, g.suggestion ? [h('span', { class: 'pill warn' }, 'Likely'), h('div', { class: 's' }, `${g.suggestion.name} – ${g.suggestion.share}`)] : h('span', { class: 's' }, 'No driver known for this vehicle – pick one')),
        h('td', { class: 'pick' }, pick));
    });
    mount(fuelBox,
      h('h2', { class: 'sec-title' }, 'Fuel entries without a driver', h('small', {}, 'Names and IDs only – amounts, litres and KM do not change')),
      list.length ? [
        h('p', { class: 'note' }, 'One line per vehicle and month. The suggestion is the driver with most of that vehicle\'s named entries (the same month, else any tab and month). Nothing is ticked: check, pick if needed, tick and press Fill ticked.'),
        canLink ? h('div', { class: 'filters' }, fuelBtn) : null,
        h('div', { class: 'tbl-wrap' }, h('table', { class: 'list-cards cleanup-table' },
          h('thead', {}, h('tr', {}, h('th', {}, 'Fill'), h('th', {}, 'Month'), h('th', {}, 'Vehicle'), h('th', { class: 'num' }, 'Entries'), h('th', {}, 'Suggestion'), h('th', {}, 'Driver'))),
          h('tbody', {}, rows)))]
        : h('p', { class: 'note' }, 'Every fuel entry has a driver.'));
    update();
  }

  function confirmFuel() {
    const list = (scan && scan.fuelNoDriver) || [];
    const sel = list.filter((g) => fuelState.ticked.has(g.key) && fuelState.picks.get(g.key));
    if (!sel.length) return;
    const nm = (id) => (scan.drivers.find((d) => d.id === id) || {}).name || id;
    dialog('Fill the driver on fuel entries', h('div', {},
      h('p', {}, `${formatNumber(sel.reduce((a, g) => a + g.rows, 0))} fuel entries get a driver (name and ID only).`),
      h('ul', { class: 'cleanup-confirm' }, sel.slice(0, 15).map((g) => h('li', {}, `${g.vehicle} · ${g.month} (${g.rows}) → ${nm(fuelState.picks.get(g.key))}`)), sel.length > 15 ? h('li', {}, `… and ${sel.length - 15} more`) : null),
      h('p', { class: 'note' }, 'Only entries with no driver are changed. Locked months are skipped.')),
    async (fail) => {
      try {
        const r = await api.post('/api/v1/cleanup/fuel-drivers', { items: sel.map((g) => ({ key: g.key, id: fuelState.picks.get(g.key) })) });
        toast(`Filled the driver on ${formatNumber(r.linked)} fuel entries${r.kept ? ` · ${formatNumber(r.kept)} kept as is (locked)` : ''}`);
        for (const g of sel) fuelState.picks.delete(g.key);
        await load(true);
        return true;
      } catch (err) { fail(err.message); return false; }
    }, 'Fill');
  }

  function confirmFill(f) {
    dialog('Fill from the masters', h('div', {}, h('p', {}, `${f.label}: ${formatNumber(f.rows)} entries.`),
      h('p', { class: 'note' }, 'Only empty cells are filled (driver names: the master spelling). Amounts, litres, KM and dates do not change. Locked months are skipped.')),
    async (fail) => {
      try {
        const r = await api.post('/api/v1/cleanup/fill', { key: f.key, includeFuel: state.fuel });
        toast(`Filled ${formatNumber(r.linked)} entries${r.kept ? ` · ${formatNumber(r.kept)} kept as is (locked or in approval)` : ''}`);
        await load(true);
        return true;
      } catch (err) { fail(err.message); return false; }
    }, 'Fill');
  }

  function confirmLink() {
    const sel = selected();
    if (!sel.length) return;
    const n = sel.reduce((s, g) => s + g.rows - g.kept, 0);
    const name = (g) => { const m = (g.kind === 'driver' ? scan.drivers : scan.vehicles).find((x) => x.id === state.picks.get(g.key)); return m ? m.name : state.picks.get(g.key); };
    dialog('Link names to the master', h('div', {},
      h('p', {}, `${formatNumber(n)} entries will get the master ID${state.masterName ? ' and the master spelling of the name' : ''}. Amounts, litres, KM and dates are not changed.`),
      h('ul', { class: 'cleanup-confirm' }, sel.slice(0, 15).map((g) => h('li', {}, `${g.names.join(' / ')} → ${name(g)}`)), sel.length > 15 ? h('li', {}, `… and ${sel.length - 15} more`) : null),
      h('p', { class: 'note' }, `${state.fuel ? 'Fuel included (names and IDs only). ' : 'Fuel is not changed. '}FASTag, locked months and months whose bill is in approval are skipped.`)),
    async (fail) => {
      try {
        const res = await api.post('/api/v1/cleanup/link', { links: sel.map((g) => ({ key: g.key, id: state.picks.get(g.key) })), useMasterName: state.masterName, includeFuel: state.fuel });
        toast(`Linked ${formatNumber(res.linked)} entries${res.kept ? ` · ${formatNumber(res.kept)} kept as is (locked or in approval)` : ''}`);
        await load();
        return true;
      } catch (err) { fail(err.message || 'Could not link.'); return false; }
    }, 'Link');
  }

  // ---------- Trip KM overlaps (30 Dec 2026, audit: data reliability) ----------
  // Read-only list: trips of one vehicle whose Start → Closing KM starts inside an earlier trip's KM. New entries are
  // already refused; these are older or sheet-typed rows. Each trip ID opens that trip on the Trips screen to correct it.
  const kmState = { show: 'all', limit: 50, list: [] };
  const LONG_KM = 500;
  const KINDS = { repeat: 'Entered twice', 'same-km': 'Same KM, another day or shift', partly: 'KM partly overlap' };
  async function loadKm() {
    mount(kmBox, h('h2', { class: 'sec-title' }, 'Trip KM overlaps'), h('p', { class: 'note' }, 'Loading…'));
    try {
      kmState.list = await api.get('/api/v1/cleanup/km-overlaps');
      drawKm();
    } catch (err) {
      mount(kmBox, h('h2', { class: 'sec-title' }, 'Trip KM overlaps'), h('div', { class: 'status error', role: 'alert' }, err.message || 'Could not load.'));
    }
  }
  function drawKm() {
    const all = kmState.list;
    const long = (p) => p.a.km > LONG_KM || p.b.km > LONG_KM;
    const list = all.filter((p) => kmState.show === 'all' || (kmState.show === 'long' ? long(p) : !long(p) && p.kind === kmState.show));
    const longCount = all.filter(long).length;
    const longTrips = new Set(all.flatMap((p) => [p.a, p.b]).filter((t) => t.km > LONG_KM).map((t) => t.id)).size;
    const tripLink = (t) => h('a', { href: `#/daily/trips?from=${t.date}&to=${t.date}&q=${encodeURIComponent(t.id)}` }, t.id);
    const trip = (t) => h('td', {}, tripLink(t), h('div', { class: 's' }, `${formatDate(t.date)} · ${formatNumber(t.start)} → ${formatNumber(t.close)} (${formatNumber(t.km)} km)`),
      t.km > LONG_KM ? h('span', { class: 'pill bad' }, 'Very long trip') : null, h('div', { class: 's' }, [t.driver, t.route].filter(Boolean).join(' · ')));
    const show = h('select', { 'aria-label': 'Show overlaps', onchange: (e) => { kmState.show = e.target.value; kmState.limit = 50; drawKm(); } },
      [['all', 'All'], ['long', `With a very long trip (over ${LONG_KM} km)`], ['same-km', 'Same KM'], ['partly', 'KM partly overlap'], ['repeat', 'Entered twice']]
        .map(([v, t]) => h('option', { value: v, selected: kmState.show === v }, t)));
    mount(kmBox,
      h('h2', { class: 'sec-title' }, 'Trip KM overlaps', h('small', {}, 'Read only – open a trip to correct its KM')),
      all.length ? [
        h('p', { class: 'note' }, `${formatNumber(all.length)} trips start inside the KM of an earlier trip of the same vehicle, so those KM may be counted twice in KM, cost per KM and KM per litre. `
          + `${formatNumber(longCount)} of them come from ${formatNumber(longTrips)} very long trips (over ${LONG_KM} km) – correcting those first clears most of the list. `
          + 'Correct the wrong trip (usually its Start or Closing KM); if a trip was entered twice, delete the copy. New entries with overlapping KM are already refused.'),
        h('div', { class: 'filters' }, h('label', {}, h('b', {}, 'Show '), show), h('span', { class: 's' }, `${formatNumber(list.length)} shown`)),
        h('div', { class: 'tbl-wrap' }, h('table', { class: 'list-cards cleanup-table' },
          h('thead', {}, h('tr', {}, h('th', {}, 'Vehicle'), h('th', {}, 'Trip'), h('th', {}, 'Overlaps with'), h('th', { class: 'num' }, 'KM overlap'), h('th', {}, 'Kind'))),
          h('tbody', {}, list.slice(0, kmState.limit).map((p) => h('tr', {},
            h('td', {}, h('b', {}, p.vehicle)), trip(p.b), trip(p.a), h('td', { class: 'num' }, formatNumber(p.overlapKm)), h('td', {}, KINDS[p.kind] || p.kind)))))),
        list.length > kmState.limit ? h('button', { class: 'btn', type: 'button', onclick: () => { kmState.limit += 100; drawKm(); } }, `Show more (${formatNumber(list.length - kmState.limit)} left)`) : null]
        : h('p', { class: 'note' }, 'No trip KM overlaps – every vehicle\'s trips follow one another.'));
  }

  mount(outlet,
    h('header', { class: 'filter-bar' }, h('div', { class: 'filters' },
      h('label', {}, h('b', {}, 'Names of '), kindSel), h('label', {}, h('b', {}, 'Show '), showSel),
      h('label', { class: 'tick-label', title: 'Fuel 2024–2026: only names and IDs; needed for KM per litre' }, fuelTick, ' Include Fuel (names & IDs only)'),
      h('label', { class: 'tick-label' }, nameTick, ' Use the master spelling'),
      canLink ? linkBtn : null)),
    h('p', { class: 'note' }, 'Entries where the driver or vehicle was typed but is not linked to the master. Sure matches come ticked; tick Likely and Check spelling lines only after checking, or pick the right master. A driver who left can be added to the master as Inactive. Amounts, litres, KM and dates never change.'),
    tileBox, busy, box, fillBox, fuelBox, kmBox);
  await load();
  loadKm();
}
