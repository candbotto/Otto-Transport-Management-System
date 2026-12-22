import { h, mount, formatNumber, todayIst } from '../core/dom.js';
import { api } from '../core/api.js';
import {
  money, monthStart, monthRange, tiles, vehicleTable, downloadCsv, toast, filterBar,
} from './expense.parts.js';

/**
 * Reports – every cost figure, for Super Admin and Admin only (the server refuses everyone else).
 * Tabs: Cost summary · Fuel · Maintenance · FASTag · Food allowance (Cleaning amount is in cleaning.report.js).
 */
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthName = (ym) => { const [y, m] = ym.split('-').map(Number); return `${MONTHS[m - 1]} ${y}`; };
const L = (n) => `${formatNumber(n)} L`;
const dash = h.bind(null, 'span', { class: 's' }, '—');
const num = (v, f = formatNumber) => (v === null || v === undefined || v === 0 ? dash() : f(v));
const r2 = (n) => Math.round(n * 100) / 100;
const share = (part, whole) => (whole ? `${((part / whole) * 100).toFixed(1)}%` : '—');
const table = (head, rows, foot) => h('div', { class: 'tbl-wrap scroll' }, h('table', {},
  h('thead', {}, h('tr', {}, head.map(([t, isNum]) => h('th', { class: isNum ? 'num' : null }, t)))),
  h('tbody', {}, rows.length ? rows : h('tr', {}, h('td', { colspan: head.length, class: 'empty' }, 'Nothing in this period.')), foot || null)));
const td = (v, isNum) => h('td', { class: isNum ? 'num' : null }, v);

/** Period filter (This month / Last month / … / Custom) shared by the report tabs. */
function periodScreen(outlet, { title, note, draw, extraFilters = [] }) {
  const state = { from: monthStart(), to: todayIst() };
  const body = h('div');
  const busy = h('div', { class: 'progress', hidden: true }, h('i'));
  // Keep the date boxes themselves: the filter bar moves them, so looking them up inside `filters` later fails.
  const fromIn = h('input', { type: 'date', id: 'f-from', value: state.from, max: todayIst(), onchange: (e) => { state.from = e.target.value; load(); } });
  const toIn = h('input', { type: 'date', id: 'f-to', value: state.to, max: todayIst(), onchange: (e) => { state.to = e.target.value; load(); } });
  const filters = h('div', {},
    h('label', {}, h('b', {}, 'From '), fromIn),
    h('label', {}, h('b', {}, 'To '), toIn),
    ...extraFilters.map((f) => f(state, () => load())));
  const setRange = (from, to) => {
    state.from = from; state.to = to;
    fromIn.value = from; toIn.value = to;
    load();
  };
  let seq = 0;
  let first = true;
  // On first open: when this month has nothing yet, show the latest month that has data.
  const latest = (latestDate) => {
    if (!first || !latestDate || latestDate >= state.from) return false;
    first = false;
    setRange(...monthRange(latestDate));
    return true;
  };
  async function load() {
    const mine = ++seq;
    busy.hidden = false;
    try {
      const out = await draw(state, { latest });
      first = false;
      if (out === null) return;
      if (mine === seq) mount(body, out);
    } catch (err) { if (mine === seq) { mount(body, h('div', { class: 'status error' }, err.message)); toast(err.message, 'bad'); } } finally { if (mine === seq) busy.hidden = true; }
  }
  mount(outlet, h('header', { class: 'filter-bar' }, filterBar(filters, setRange)), busy,
    title ? h('h2', { class: 'sec-title' }, title) : null, body, note ? h('p', { class: 'note' }, note) : null);
  return load();
}
const qs = (state, extra = {}) => new URLSearchParams(Object.entries({ ...state, ...extra }).filter(([, v]) => v !== '' && v !== undefined)).toString();

// ---------------------------------------------------------------- Cost summary
export async function renderCosts(outlet) {
  await periodScreen(outlet, {
    note: 'Total = fuel + maintenance + FASTag (tolls, corrections, tag fees) + food linked to the vehicle. KM from trips (Closing − Start). Cost per employee = total ÷ passengers carried. KM per litre = trip KM ÷ diesel/petrol/LPG litres. Low mileage = below 70% of the average for the same vehicle type. Toll without trip = days with a toll but no trip entered. Over-fill = a fill above the tank size set in the vehicle master.',
    draw: async (state, ctx) => {
      const r = await api.get(`/api/v1/reports/vehicle-costs?${qs(state)}`);
      if (ctx.latest(r.latestDate)) return null;
      const t = r.totals;
      const tileBox = h('div', { class: 'tiles' });
      tiles(tileBox, [
        ['Total transport cost', money(t.total), `${formatNumber(t.vehicles)} vehicles`],
        ['Cost per KM', t.costPerKm === null ? '—' : money(t.costPerKm), `${formatNumber(t.km)} KM`],
        ['Cost per employee carried', t.costPerEmployee === null ? '—' : money(t.costPerEmployee), `${formatNumber(t.passengers)} passengers`],
        ['KM per litre', t.kmPerLitre === null ? '—' : String(t.kmPerLitre), `${L(t.fuelLitres)} fuel`],
      ]);
      const flags = (v) => [
        v.lowMileage ? h('span', { class: 'status-red', title: `Type average ${v.typeKmPerLitre} KM/L` }, 'Low mileage') : null,
        v.tollNoTrip ? h('span', { class: 'pill warn', title: 'Days with a toll but no trip entered' }, `${v.tollNoTrip} toll day${v.tollNoTrip > 1 ? 's' : ''} w/o trip`) : null,
        v.overFill ? h('span', { class: 'status-red', title: 'Fills above the tank size' }, `${v.overFill} over-fill`) : null,
      ];
      const rows = r.rows.map((v) => h('tr', {},
        td(h('b', {}, v.Vehicle_No)), td(v.Vehicle_Type || dash()), td(num(v.trips), true), td(num(v.km), true), td(num(v.passengers), true),
        td(num(v.fuel, money), true), td(num(v.maintenance, money), true), td(num(v.fastag, money), true), td(num(v.food, money), true),
        td(h('b', {}, money(v.total)), true), td(v.costPerKm === null ? dash() : money(v.costPerKm), true),
        td(v.costPerEmployee === null ? dash() : money(v.costPerEmployee), true), td(v.kmPerLitre === null ? dash() : v.kmPerLitre, true),
        h('td', {}, flags(v))));
      const foot = r.rows.length ? h('tr', { class: 'total' }, td('Total'), td(''), td(formatNumber(t.trips), true), td(formatNumber(t.km), true), td(formatNumber(t.passengers), true),
        td(money(t.fuel), true), td(money(t.maintenance), true), td(money(t.fastag), true), td(money(t.food), true), td(money(t.total), true),
        td(t.costPerKm === null ? '—' : money(t.costPerKm), true), td(t.costPerEmployee === null ? '—' : money(t.costPerEmployee), true), td(t.kmPerLitre ?? '—', true),
        td(`${t.lowMileage} low · ${t.tollNoTrip} toll days · ${t.overFill} over-fill`)) : null;
      const exportBtn = h('button', { class: 'btn', onclick: () => downloadCsv(`otms-vehicle-costs-${r.from || 'all'}-to-${r.to}.csv`,
        ['Vehicle_No', 'Vehicle_Type', 'trips', 'km', 'passengers', 'fuel', 'fuelLitres', 'maintenance', 'fastag', 'food', 'total', 'costPerKm', 'costPerEmployee', 'kmPerLitre', 'lowMileage', 'tollNoTrip', 'overFill'], r.rows) }, 'Export CSV');
      return [tileBox,
        h('div', { class: 'tbl-tools' }, h('h2', { class: 'sec-title grow' }, 'Cost by vehicle', h('small', {}, ' vehicle master vehicles, highest cost first')), exportBtn),
        table([['Vehicle'], ['Type'], ['Trips', 1], ['KM', 1], ['Passengers', 1], ['Fuel', 1], ['Maintenance', 1], ['FASTag', 1], ['Food', 1], ['Total', 1], ['Cost / KM', 1], ['Cost / employee', 1], ['KM / L', 1], ['Checks']], rows, foot)];
    },
  });
}

// ---------------------------------------------------------------- Fuel
export async function renderFuel(outlet) {
  const pretty = (p) => ({ DIESEL: 'Diesel', PETROL: 'Petrol', ADBLUE: 'AdBlue', COOLANT: 'Coolant', OIL: 'Oil', LPG: 'LPG', 'DISTILLED WATER': 'Distilled water' }[p] || p);
  await periodScreen(outlet, {
    note: 'Vehicle master vehicles only, except "Every month" (all dates). Fuel = diesel / petrol / LPG; AdBlue and the other products are shown separately.',
    extraFilters: [(state, reload) => h('select', { 'aria-label': 'Vehicle type', onchange: (e) => { state.vtype = e.target.value; reload(); } }, h('option', { value: '' }, 'All vehicle types'))],
    draw: async (state, ctx) => {
      const r = await api.get(`/api/v1/reports/fuel?${qs(state)}`);
      if (ctx.latest(r.latestDate)) return null;
      const typeSel = outlet.querySelector('select[aria-label="Vehicle type"]');
      if (typeSel && typeSel.options.length === 1) (r.summary.vehicleTypes || []).forEach((t) => typeSel.appendChild(h('option', { value: t }, t)));
      const P = r.byProduct;
      const prod = h('div', { class: 'product-cards' }, [['Diesel', P.DIESEL, 'diesel'], ['Petrol', P.PETROL, 'petrol'], ['AdBlue', P.ADBLUE, 'adblue'], ['Coolant', P.COOLANT, 'coolant'], ['Other products', P.OTHER, 'other']]
        .map(([name, g, cls]) => h('div', { class: `tile product ${cls}` }, h('div', { class: 'k' }, name), h('div', { class: 'v' }, money(g.amount)),
          h('div', { class: 'pq' }, h('span', {}, L(g.litres)), h('span', { class: 's' }, `${formatNumber(g.fills)} fills`)),
          cls === 'other' && g.products && g.products.length ? h('div', { class: 's' }, g.products.join(', ')) : null)));
      const list = r.fuelByVehicle || [];
      const sum = (f) => r2(list.reduce((a, v) => a + f(v), 0));
      const extras = [['coolant', 'Coolant (L)'], ['oil', 'Oil (L)'], ['water', 'Distilled water (L)']];
      const veh = table([['Vehicle no'], ['Vehicle type'], ['Fuel type'], ['Fuel (L)', 1], ['Fuel expense', 1], ['AdBlue (L)', 1], ['AdBlue amount', 1], ...extras.map(([, l]) => [l, 1]), ['Overall expense', 1], ['Share %', 1]],
        list.map((v) => h('tr', {}, td(h('b', {}, v.Vehicle_No)), td(v.Vehicle_Type || dash()), td(v.Fuel_Type ? h('span', { class: `prod-chip ${v.Fuel_Type.toLowerCase()}` }, pretty(v.Fuel_Type)) : dash()),
          td(v.fuelLitres ? [formatNumber(v.fuelLitres), h('div', { class: 's' }, `${formatNumber(v.fuelFills)} fills`)] : dash(), true), td(num(v.fuelAmount, money), true),
          td(num(v.adblue.litres), true), td(num(v.adblue.amount, money), true), ...extras.map(([k]) => td(num(v[k].litres), true)),
          td(h('b', {}, money(v.amount)), true), td(`${v.share.toFixed(1)}%`, true))),
        list.length ? h('tr', { class: 'total' }, td(`Total – ${formatNumber(list.length)} vehicles`), td(''), td(''), td(formatNumber(sum((v) => v.fuelLitres)), true), td(money(sum((v) => v.fuelAmount)), true),
          td(formatNumber(sum((v) => v.adblue.litres)), true), td(money(sum((v) => v.adblue.amount)), true), ...extras.map(([k]) => td(formatNumber(sum((v) => v[k].litres)), true)),
          td(money(sum((v) => v.amount)), true), td('100%', true)) : null);
      const mTot = r.byMonth.reduce((a, m) => a + m.amount, 0);
      const months = table([['Month'], ['Vehicles', 1], ['Fills', 1], ['Diesel (L)', 1], ['All litres', 1], ['Amount', 1]],
        r.byMonth.map((m) => h('tr', {}, td(monthName(m.month)), td(formatNumber(m.vehicles), true), td(formatNumber(m.fills), true), td(formatNumber(m.dieselLitres), true), td(formatNumber(m.litres), true), td(money(m.amount), true))),
        r.byMonth.length ? h('tr', { class: 'total' }, td('Overall'), td(''), td(''), td(''), td(''), td(money(r2(mTot)), true)) : null);
      const bTot = r.byBunk.reduce((a, b) => a + b.amount, 0);
      const bunks = table([['Bunk'], ['Fills', 1], ['Litres', 1], ['Amount', 1], ['Share', 1]],
        r.byBunk.map((b) => h('tr', {}, td(h('b', {}, b.bunk)), td(formatNumber(b.fills), true), td(formatNumber(b.litres), true), td(money(b.amount), true), td(share(b.amount, bTot), true))));
      return [h('h2', { class: 'sec-title' }, 'By product'), prod,
        h('div', { class: 'tbl-tools' }, h('h2', { class: 'sec-title grow' }, 'Fuel by vehicle'),
          h('button', { class: 'btn', onclick: () => downloadCsv('otms-fuel-by-vehicle.csv', ['Vehicle_No', 'Vehicle_Type', 'Fuel_Type', 'fuelFills', 'fuelLitres', 'fuelAmount', 'amount', 'share'], list) }, 'Export CSV')),
        veh,
        h('div', { class: 'two-cards' }, h('div', { class: 'card' }, h('h2', {}, 'Every month', h('small', {}, ' all dates')), months), h('div', { class: 'card' }, h('h2', {}, 'Bunk-wise expense'), bunks))];
    },
  });
}

// ---------------------------------------------------------------- Maintenance
export async function renderMaintenance(outlet) {
  await periodScreen(outlet, {
    note: 'Vehicle master vehicles; by entry date. Bills not linked to a master vehicle are shown in one line.',
    draw: async (state, ctx) => {
      const r = await api.get(`/api/v1/reports/maintenance?${qs(state)}`);
      if (ctx.latest(r.latestDate)) return null;
      const s = r.summary;
      const tileBox = h('div', { class: 'tiles' });
      tiles(tileBox, [['Maintenance expense', money(s.total), `${formatNumber(s.entries)} bills`], ['Spares', money(s.spares)], ['Labour', money(s.labour)], ['Vehicles', formatNumber(s.vehicles)]]);
      const vTot = r.byVehicle.reduce((a, v) => ({ jobs: a.jobs + v.jobs, spares: a.spares + v.spares, labour: a.labour + v.labour, total: a.total + v.total }), { jobs: 0, spares: 0, labour: 0, total: 0 });
      const veh = table([['Vehicle no'], ['Vehicle type'], ['Bills', 1], ['Spares', 1], ['Labour', 1], ['Total', 1], ['Share', 1]],
        r.byVehicle.map((v) => h('tr', {}, td(h('b', {}, v.Vehicle_No)), td(v.Vehicle_Type || dash()), td(formatNumber(v.jobs), true), td(money(v.spares), true), td(money(v.labour), true), td(h('b', {}, money(v.total)), true), td(`${v.share.toFixed(1)}%`, true))),
        r.byVehicle.length ? [h('tr', { class: 'total' }, td('Total'), td(''), td(formatNumber(vTot.jobs), true), td(money(r2(vTot.spares)), true), td(money(r2(vTot.labour)), true), td(money(r2(vTot.total)), true), td('100%', true)),
          r.outside && r.outside.rows ? h('tr', { class: 'sub' }, td('No vehicle / not in master'), td(''), td(formatNumber(r.outside.rows), true), td(''), td(''), td(money(r.outside.amount), true), td('')) : null] : null);
      const vendors = table([['Vendor'], ['Bills', 1], ['Amount', 1], ['Share', 1]],
        r.byVendor.map((v) => h('tr', {}, td([h('b', {}, v.vendor), v.Vendor_ID ? null : h('span', { class: 'pill muted' }, 'not in master')]), td(formatNumber(v.jobs), true), td(money(v.total), true), td(`${v.share.toFixed(1)}%`, true))));
      const months = table([['Month'], ['Vehicles', 1], ['Bills', 1], ['Spares', 1], ['Labour', 1], ['Total', 1]],
        r.byMonth.map((m) => h('tr', {}, td(monthName(m.month)), td(formatNumber(m.vehicles), true), td(formatNumber(m.jobs), true), td(money(m.spares), true), td(money(m.labour), true), td(money(m.total), true))));
      return [tileBox,
        h('div', { class: 'tbl-tools' }, h('h2', { class: 'sec-title grow' }, 'Maintenance by vehicle'),
          h('button', { class: 'btn', onclick: () => downloadCsv('otms-maintenance-by-vehicle.csv', ['Vehicle_No', 'Vehicle_Type', 'jobs', 'spares', 'labour', 'total', 'share'], r.byVehicle) }, 'Export CSV')),
        veh,
        h('div', { class: 'two-cards' }, h('div', { class: 'card' }, h('h2', {}, 'Vendor-wise'), vendors), h('div', { class: 'card' }, h('h2', {}, 'Every month', h('small', {}, ' all dates')), months))];
    },
  });
}

// ---------------------------------------------------------------- FASTag
export async function renderFastag(outlet) {
  await periodScreen(outlet, {
    note: 'FASTag expense = tolls + toll corrections + tag fees; recharges and transfers between tags are not costs.',
    draw: async (state, ctx) => {
      const r = await api.get(`/api/v1/reports/fastag?${qs(state)}`);
      if (ctx.latest(r.latestDate)) return null;
      const s = r.summary;
      const tileBox = h('div', { class: 'tiles' });
      tiles(tileBox, [['FASTag expense', money(s.expense), 'Tolls + corrections + tag fees'], ['Toll crossings', formatNumber(s.crossings), `Tolls ${money(s.tolls)}`], ['Vehicles', formatNumber(s.vehicles)], ['Recharged', money(s.recharged), 'Not an expense']]);
      const box = h('div');
      vehicleTable(box, { list: r.byVehicle, outside: r.outside, countLabel: 'Crossings', showOutside: true, onPick: () => {} });
      return [tileBox, h('div', { class: 'tbl-tools' }, h('h2', { class: 'sec-title grow' }, 'FASTag expense by vehicle'),
        h('button', { class: 'btn', onclick: () => downloadCsv('otms-fastag-by-vehicle.csv', ['Vehicle_No', 'count', 'amount'], r.byVehicle) }, 'Export CSV')), box];
    },
  });
}

// ---------------------------------------------------------------- Food
export async function renderFood(outlet) {
  await periodScreen(outlet, {
    note: 'Vehicle-wise: entries linked to a vehicle in the vehicle master. Driver-wise: names that differ only in spaces, dots or capitals are one driver.',
    draw: async (state, ctx) => {
      const r = await api.get(`/api/v1/reports/food?${qs(state)}`);
      if (ctx.latest(r.latestDate)) return null;
      const s = r.summary;
      const tileBox = h('div', { class: 'tiles' });
      tiles(tileBox, [['Food expense', money(s.amount), `${formatNumber(s.entries)} entries`], ['Linked to vehicles', money(s.vehicleAmount), `${formatNumber(s.vehicles)} vehicles`], ['Not linked to a vehicle', money(r2(s.amount - s.vehicleAmount))], ['Drivers', formatNumber(s.drivers)]]);
      const veh = h('div');
      vehicleTable(veh, { list: r.byVehicle, outside: r.outside, countLabel: 'Entries', onPick: () => {} });
      const dTot = r.byDriver.reduce((a, d) => a + d.amount, 0);
      const drivers = table([['Driver'], ['Emp no'], ['Vehicles'], ['Entries', 1], ['Amount', 1], ['Share', 1]],
        r.byDriver.map((d) => h('tr', {}, td(h('b', {}, d.Driver_Name)), td(d.empNos.join(', ') || dash()), td(h('span', { class: 's' }, d.vehicles.slice(0, 3).join(', ') + (d.vehicles.length > 3 ? ` +${d.vehicles.length - 3}` : ''))),
          td(formatNumber(d.entries), true), td(money(d.amount), true), td(`${d.share.toFixed(1)}%`, true))),
        r.byDriver.length ? h('tr', { class: 'total' }, td(`Total – ${formatNumber(r.byDriver.length)} drivers`), td(''), td(''), td(formatNumber(r.byDriver.reduce((a, d) => a + d.entries, 0)), true), td(money(r2(dTot)), true), td('')) : null);
      const months = table([['Month'], ['Drivers', 1], ['Vehicles', 1], ['Entries', 1], ['Amount', 1], ['Linked to vehicles', 1]],
        r.byMonth.map((m) => h('tr', {}, td(monthName(m.month)), td(formatNumber(m.drivers), true), td(formatNumber(m.vehicles), true), td(formatNumber(m.entries), true), td(money(m.amount), true), td(money(m.vehicleAmount), true))));
      return [tileBox, h('h2', { class: 'sec-title' }, 'Food expense by vehicle'), veh,
        h('div', { class: 'tbl-tools' }, h('h2', { class: 'sec-title grow' }, 'Driver-wise food expense'),
          h('button', { class: 'btn', onclick: () => downloadCsv('otms-food-by-driver.csv', ['Driver_Name', 'entries', 'amount', 'share'], r.byDriver) }, 'Export CSV')),
        drivers, h('div', { class: 'card' }, h('h2', {}, 'Every month', h('small', {}, ' all dates')), months)];
    },
  });
}
