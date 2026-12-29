import { h, mount, clear, formatDate, formatNumber, todayIst } from '../core/dom.js';
import { api } from '../core/api.js';
import { wireVehicleDriver } from '../core/vehicle-driver.js';
import { viewButton } from './entry.view.js';
import { searchable } from '../core/searchselect.js';
import { auth } from '../core/auth.js';
import { confirmDialog } from '../core/dialog.js';
import {
  money, monthStart, pager, downloadCsv, toast, autoLatestMonth, entryForm, filterBar, linkParams } from './expense.parts.js';

/** Fuel: fills list with add / edit. Cost totals are in Reports (Super Admin / Admin). */
export async function render(outlet) {
  const can = { create: auth.can('fuel:create'), update: auth.can('fuel:update'), delete: auth.can('fuel:delete') };
  const [vehicles, drivers, vendors, cards] = await Promise.all([
    api.get('/api/v1/vehicles').catch(() => []), api.get('/api/v1/drivers?active=1').catch(() => []),
    api.get('/api/v1/vendors').catch(() => []), api.get('/api/v1/fuel-cards').catch(() => []),
  ]);
  const state = { from: monthStart(), to: todayIst(), vehicle: '', vtype: '', product: '', scope: 'all', q: '', page: 1 };
  const link = linkParams(); // Ask OTMS: open on the vehicle and dates in the link
  if (link.from) { state.from = link.from; state.to = link.to; }
  if (link.vehicle) state.vehicle = link.vehicle;
  const fromLink = Boolean(link.from || link.vehicle);
  const cardRef = (id) => (cards.find((c) => c.Card_ID === id) || {}).Card_Reference || id;
  const isGv = (type) => /^g\.?\s*v$|goods/i.test(String(type || '').trim());

  const change = (key) => (e) => { state[key] = e.target.value.trim(); state.page = 1; load(); };
  let t;
  const productSel = h('select', { 'aria-label': 'Product', onchange: change('product') }, h('option', { value: '' }, 'All products'));
  const typeSel = h('select', { 'aria-label': 'Vehicle type', onchange: change('vtype') }, h('option', { value: '' }, 'All vehicle types'));
  const filters = h('div', { class: 'filters trip-filters' },
    h('label', {}, h('b', {}, 'From '), h('input', { type: 'date', id: 'f-from', value: state.from, 'aria-label': 'From date', onchange: change('from') })),
    h('label', {}, h('b', {}, 'To '), h('input', { type: 'date', id: 'f-to', value: state.to, 'aria-label': 'To date', onchange: change('to') })),
    h('select', { 'aria-label': 'Vehicles', onchange: change('scope') },
      h('option', { value: 'all' }, 'All vehicles and generator'), h('option', { value: 'master' }, 'Vehicle master only'), h('option', { value: 'outside' }, 'Only not in the master')),
    h('select', { 'aria-label': 'Vehicle', onchange: change('vehicle'), id: 'f-vehicle' }, h('option', { value: '' }, 'Every vehicle'),
      vehicles.map((v) => h('option', { value: v.Vehicle_ID, selected: state.vehicle === v.Vehicle_ID }, v.Vehicle_No))),
    typeSel,
    productSel,
    h('input', { type: 'search', placeholder: 'Search bill no, bunk, remarks…', 'aria-label': 'Search', oninput: (e) => { clearTimeout(t); t = setTimeout(() => change('q')(e), 400); } }));

  const tbody = h('tbody');
  const pagerBox = h('div', { class: 'pager' });
  const busy = h('div', { class: 'progress', hidden: true }, h('i'));
  const qs = (extra = {}) => new URLSearchParams(Object.entries({ ...state, ...extra }).filter(([, v]) => v !== '' && v !== undefined)).toString();

  // Kept before filterBar() moves the date boxes; the screen may not be on the page yet when the first load jumps to the latest month.
  const fromBox = filters.querySelector('#f-from'); const toBox = filters.querySelector('#f-to');
  function setRange(from, to) {
    state.from = from; state.to = to; state.page = 1;
    fromBox.value = from; toBox.value = to;
    load();
  }
  let first = !fromLink;
  let seq = 0;
  async function load() {
    const mine = ++seq;
    busy.hidden = false;
    try {
      const res = await api.get(`/api/v1/fuel?${qs({ pageSize: 15, sort: 'entered' })}`, { full: true });
      if (mine !== seq) return;
      if (first) { first = false; if (autoLatestMonth(res, state, setRange)) return; }
      state.page = res.page;
      draw(res);
    } catch (err) { if (mine === seq) toast(err.message, 'bad'); } finally { if (mine === seq) busy.hidden = true; }
  }

  function draw(res) {
    const s = res.summary;
    if (productSel.options.length === 1) s.products.forEach((p) => productSel.appendChild(h('option', { value: p }, p)));
    if (typeSel.options.length === 1) (s.vehicleTypes || []).forEach((t) => typeSel.appendChild(h('option', { value: t }, t)));
    clear(tbody);
    if (!res.data.length) tbody.appendChild(h('tr', {}, h('td', { colspan: 12, class: 'empty' }, 'No fuel fills match these filters.')));
    for (const r of res.data) {
      tbody.appendChild(h('tr', {},
        h('td', {}, r.Fuel_ID),
        h('td', { class: 'nowrap' }, formatDate(r.Transaction_Date)),
        h('td', { class: 'nowrap' }, r.Fuel_Card_ID ? cardRef(r.Fuel_Card_ID) : h('span', { class: 's' }, '—')),
        h('td', { class: 'nowrap' }, h('b', {}, r.Vehicle_No)),
        h('td', {}, r.Vehicle_Type || h('span', { class: 's' }, '—')),
        h('td', {}, r.Bunk_Vendor_Name),
        h('td', {}, r.Product_Type),
        h('td', { class: 'num' }, r.Quantity === '' ? '' : formatNumber(r.Quantity)),
        h('td', { class: 'num' }, r.Rate_Per_Unit === '' ? '' : formatNumber(r.Rate_Per_Unit)),
        h('td', { class: 'num' }, money(r.Total_Amount)),
        h('td', { class: 'num' }, r.Odometer_KM === '' ? '—' : formatNumber(r.Odometer_KM)),
        h('td', {}, r.Invoice_Receipt_No, r.Remarks ? h('div', { class: 's' }, r.Remarks) : null),
        h('td', { class: 'actions' }, viewButton('fuel', { ...r, Card_Ref: r.Fuel_Card_ID ? cardRef(r.Fuel_Card_ID) : '' }),
          can.update ? h('button', { class: 'btn small', onclick: () => openForm(r) }, 'Edit') : null,
          can.delete ? h('button', { class: 'btn small', onclick: () => remove(r) }, 'Delete') : null)));
    }
    pager(pagerBox, { page: res.page, pages: res.pages, total: res.total, noun: 'fills', go: (p) => { state.page = p; load(); } });
  }

  const PRODUCTS = [['DIESEL', 'Diesel'], ['PETROL', 'Petrol'], ['ADBLUE', 'AdBlue'], ['COOLANT', 'Coolant'], ['OIL', 'Oil'], ['DISTILLED WATER', 'Distilled water'], ['LPG', 'LPG']];
  function openForm(record, prefill) {
    const rec = record ? { ...record, Driver_Name: record.Driver_ID ? '' : record.Driver_Name } : null;
    entryForm({
      title: record ? record.Fuel_ID : 'fuel fill',
      record: rec,
      prefill,
      sticky: ['Transaction_Date', 'Vendor_ID', 'Product_Type', 'Rate_Per_Unit'],
      fields: [
        { key: 'Transaction_Date', label: 'Date', type: 'date', required: true, value: todayIst() },
        // Pool cards, GVs only (outstation trips). The vehicle printed on a card does not matter.
        { key: 'Fuel_Card_ID', label: 'Card number', type: 'select', options: cards.filter((c) => c.Status !== 'Inactive').map((c) => [c.Card_ID, c.Card_Reference || c.Card_ID]), emptyLabel: '— No card (cash / credit) —', missingLabel: (r) => cardRef(r.Fuel_Card_ID), hint: 'GV outstation trips only' },
        { key: 'Vehicle_ID', label: 'Vehicle no', type: 'select', required: true, options: vehicles.filter((v) => v.Status !== 'Inactive').map((v) => [v.Vehicle_ID, `${v.Vehicle_No}${v.Vehicle_Type ? ` · ${v.Vehicle_Type}` : ''}`]), missingLabel: (r) => r.Vehicle_No },
        { key: 'Product_Type', label: 'Product', type: 'select', required: true, options: PRODUCTS, value: 'DIESEL' },
        { key: 'Quantity', label: 'Litres', type: 'number', step: '0.01', required: true },
        { key: 'Rate_Per_Unit', label: 'Rate per litre (₹)', type: 'number', step: '0.01', required: true },
        { key: 'Total_Amount', label: 'Amount (₹)', type: 'number', step: '0.01', hint: 'Filled in as litres × rate – change it to match the bill if needed' },
        // Only vendors whose category is Fuel in the Vendor master.
        { key: 'Vendor_ID', label: 'Bunk', type: 'select', options: vendors.filter((v) => /fuel/i.test(v.Vendor_Category || '') && v.Status !== 'Inactive').map((v) => [v.Vendor_ID, v.Vendor_Name]), emptyLabel: '— Pick or type a bunk —', missingLabel: (r) => r.Bunk_Vendor_Name, hint: 'Fuel vendors from the Vendor master – type a new name to add it' },
        { key: 'Driver_ID', label: 'Driver', type: 'select', options: drivers.map((d) => [d.Driver_ID, d.Driver_Name]), missingLabel: (r) => r.Driver_Name },
        { key: 'Odometer_KM', label: 'Odometer KM', type: 'number', step: '1', required: !record, hint: '' },
        { key: 'Full_Tank', label: 'Full tank?', type: 'select', options: [['Yes', 'Yes'], ['No', 'No']], emptyLabel: 'Not set', hint: 'Full-tank fills give the exact KM per litre' },
        { key: 'Invoice_Receipt_No', label: 'Bill no', max: 40 },
        { key: 'Remarks', label: 'Remarks', type: 'textarea', wide: true },
      ],
      extra: (els) => {
        const out = h('div', { class: 's' });
        const kmHint = h('div', { class: 's' });
        els.Odometer_KM.after(kmHint);
        // The amount box shows litres × rate as they are typed and stays editable: once someone types in it,
        // their amount is kept (the server accepts it when it is within ₹2 or 1% of litres × rate).
        let amountTouched = Boolean(record);
        els.Total_Amount.addEventListener('input', () => { amountTouched = els.Total_Amount.value !== ''; calc(); });
        const calc = () => {
          const q = Number(els.Quantity.value); const r = Number(els.Rate_Per_Unit.value);
          const worked = q > 0 && r > 0 ? Math.round(q * r * 100) / 100 : null;
          if (worked !== null && !amountTouched) els.Total_Amount.value = worked.toFixed(2);
          const typed = Number(els.Total_Amount.value);
          out.textContent = worked === null ? ''
            : amountTouched && typed && Math.abs(typed - worked) > 0.005 ? `Litres × rate = ${money(worked)} · amount typed ${money(typed)}` : `Litres × rate = ${money(worked)}`;
        };
        const recalc = () => { if (record) amountTouched = false; calc(); };
        els.Quantity.addEventListener('input', recalc); els.Rate_Per_Unit.addEventListener('input', recalc); calc();
        // The card field shows only for GVs; buses and other vehicles fill without a card.
        // Card number box: always shown next to the date. A bus or other non-GV vehicle greys it out
        // (they fill without a card); picking a card when a non-GV vehicle is chosen clears that vehicle.
        const cardHint = els.Fuel_Card_ID.closest('.field').querySelector(':scope > .s') || h('div', { class: 's' });
        if (!cardHint.parentNode) els.Fuel_Card_ID.closest('.field').appendChild(cardHint);
        const typeOf = (id) => (vehicles.find((v) => v.Vehicle_ID === id) || {}).Vehicle_Type;
        const syncCard = () => {
          const chosen = els.Vehicle_ID.value;
          const blocked = Boolean(chosen) && !isGv(typeOf(chosen));
          if (blocked && els.Fuel_Card_ID.value) { els.Fuel_Card_ID.value = ''; els.Fuel_Card_ID.dispatchEvent(new Event('change')); }
          els.Fuel_Card_ID.disabled = blocked;
          cardHint.textContent = blocked ? `No card for a ${typeOf(chosen) || 'vehicle without a type'} – cards are for GV outstation trips only` : 'GV outstation trips only';
        };
        els.Vehicle_ID.addEventListener('change', syncCard);
        els.Fuel_Card_ID.addEventListener('change', () => {
          if (els.Fuel_Card_ID.value && els.Vehicle_ID.value && !isGv(typeOf(els.Vehicle_ID.value))) {
            els.Vehicle_ID.value = ''; els.Vehicle_ID.dispatchEvent(new Event('change'));
          }
        });
        setTimeout(syncCard, 0);
        // A bunk not in the list: typing its name offers "+ Add …"; the server adds it to Vendor_Master (category Fuel).
        els.Vendor_ID.dataset.createLabel = 'as a new bunk';
        searchable(els.Vendor_ID); // always typeable, even with only a few vendors in the list
        els.Vendor_ID.onCreate = async (name) => {
          try {
            const v = await api.post('/api/v1/fuel/vendors', { name });
            toast(v.existed ? `${v.Vendor_Name} is already in the vendor master – picked it` : `Added ${v.Vendor_Name} to the vendor master as a Fuel vendor (${v.Vendor_ID})`);
            return { value: v.Vendor_ID, label: v.Vendor_Name };
          } catch (err) { toast((err.details && err.details.fields && err.details.fields.Vendor_Name) || err.message, 'bad'); return null; }
        };
        if (record) return out;
        // Fill from past fills: vehicle → usual bunk, driver, last KM; bunk + product → latest rate.
        let rateTouched = Boolean(els.Rate_Per_Unit.value);
        els.Rate_Per_Unit.addEventListener('input', () => { rateTouched = true; });
        const hint = async (fromVehicle) => {
          const q = new URLSearchParams({ vehicle: els.Vehicle_ID.value, vendor: els.Vendor_ID.value, product: els.Product_Type.value });
          const x = await api.get(`/api/v1/fuel/hints?${q}`).catch(() => null);
          if (!x) return;
          if (fromVehicle) {
            if (!els.Vendor_ID.value && x.Vendor_ID) els.Vendor_ID.value = x.Vendor_ID;
            kmHint.textContent = x.lastKm ? `Last odometer ${formatNumber(x.lastKm)} KM on ${formatDate(x.lastKmDate)}` : 'No earlier odometer for this vehicle.';
            if (!els.Vendor_ID.value || x.Vendor_ID === els.Vendor_ID.value) return hint(false);
          }
          if (!rateTouched && x.rate) { els.Rate_Per_Unit.value = String(x.rate); calc(); out.textContent += `  ·  rate from ${x.rateFrom === 'bunk' ? 'this bunk' : 'the latest fill'} on ${formatDate(x.rateDate)}`; }
          return null;
        };
        // Driver and emp no from the trips: who drove the vehicle on the fill date, else who drives it most.
        const vdHint = h('div', { class: 'vd-box' });
        els.Driver_ID.closest('.field').appendChild(vdHint);
        wireVehicleDriver({ vehicle: els.Vehicle_ID, date: els.Transaction_Date, driver: els.Driver_ID, hint: vdHint });
        els.Vehicle_ID.addEventListener('change', () => hint(true));
        els.Vendor_ID.addEventListener('change', () => hint(false));
        els.Product_Type.addEventListener('change', () => { rateTouched = false; hint(false); });
        if (els.Vehicle_ID.value) hint(true); else hint(false);
        return out;
      },
      note: 'The same vehicle, date, bill no, litres and amount cannot be entered twice.',
      save: async (payload) => {
        const saved = record
          ? await api.patch(`/api/v1/fuel/${encodeURIComponent(record.Fuel_ID)}`, { expectedVersion: record.Version, ...payload })
          : await api.post('/api/v1/fuel', payload);
        toast(record ? `${saved.Fuel_ID} updated` : `Added ${saved.Fuel_ID} · ${money(saved.Total_Amount)}`);
        load();
      },
    });
  }

  async function remove(r) {
    if (!await confirmDialog('Delete fuel fill?', `${r.Fuel_ID} – ${r.Vehicle_No}, ${formatDate(r.Transaction_Date)}, ${money(r.Total_Amount)}. It stays in the sheet marked as deleted.`, 'Delete')) return;
    try { await api.del(`/api/v1/fuel/${encodeURIComponent(r.Fuel_ID)}?expectedVersion=${r.Version}`); toast(`Deleted ${r.Fuel_ID}`); } catch (err) { toast(err.message, 'bad'); }
    load();
  }

  async function exportCsv(btn) {
    btn.disabled = true;
    try {
      const res = await api.get(`/api/v1/fuel?${qs({ export: '1', pageSize: 50000, page: 1 })}`, { full: true });
      downloadCsv(`otms-fuel-${state.from || 'all'}-to-${state.to || todayIst()}.csv`, ['Fuel_ID', 'Transaction_Date', 'Fuel_Card', 'Vehicle_ID', 'Vehicle_No', 'Vehicle_Type', 'Vendor_ID', 'Bunk_Vendor_Name',
        'Product_Type', 'Quantity', 'Rate_Per_Unit', 'Total_Amount', 'Odometer_KM', 'Invoice_Receipt_No', 'Remarks'], res.data.map((r) => ({ ...r, Fuel_Card: r.Fuel_Card_ID ? cardRef(r.Fuel_Card_ID) : '' })));
    } catch (err) { toast(err.message, 'bad'); } finally { btn.disabled = false; }
  }

  const exportBtn = h('button', { class: 'btn' }, 'Export');
  exportBtn.addEventListener('click', () => exportCsv(exportBtn));
  mount(outlet,
    h('header', { class: 'filter-bar' }, filterBar(filters, setRange)),
    h('div', { class: 'tbl-tools' }, h('h2', { class: 'sec-title grow' }, 'Fills', h('small', {}, ' latest entered first')),
      exportBtn,
      can.create ? h('button', { class: 'btn', title: 'Add many fuel bills from an Excel or CSV file, with the same checks as Add entry', onclick: () => import('./import-file.view.js').then((m) => m.openFileImport('fuel', load)) }, 'Import from Excel') : null,
      can.create ? h('button', { class: 'btn primary', onclick: () => openForm(null) }, 'Add entry') : null),
    busy,
    h('div', { class: 'tbl-wrap' }, h('table', { class: 'list-cards' },
      h('thead', {}, h('tr', {}, ['ID', 'Date', 'Card No', 'Vehicle', 'Vehicle type', 'Bunk', 'Product'].map((x) => h('th', {}, x)),
        ['Litres', 'Rate', 'Amount', 'KM'].map((x) => h('th', { class: 'num' }, x)), h('th', {}, 'Bill no'), h('th', {}, ''))),
      tbody)),
    pagerBox,
    h('p', { class: 'note' }, 'Saved in the Fuel_Transactions sheet. Fuel totals by vehicle, product, bunk and month are in Reports.'));
  await load();
}
