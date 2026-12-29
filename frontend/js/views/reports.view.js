import { h, mount, formatNumber, formatDate, todayIst } from '../core/dom.js';
import { reportButtons, printTable, wholeMonth } from './report.out.js';
import { api } from '../core/api.js';
import {
  money, monthStart, monthRange, tiles, vehicleTable, downloadCsv, toast, filterBar, linkParams } from './expense.parts.js';
import { cbPanel, howBox, pruneTables } from '../core/insight.js';
import * as CB from '../core/report.insights.js';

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
export const table = (head, rows, foot) => h('div', { class: 'tbl-wrap scroll' }, h('table', {},
  h('thead', {}, h('tr', {}, head.map(([t, isNum]) => h('th', { class: isNum ? 'num' : null }, t)))),
  h('tbody', {}, rows.length ? rows : h('tr', {}, h('td', { colspan: head.length, class: 'empty' }, 'Nothing in this period.')), foot || null)));
export const td = (v, isNum) => h('td', { class: isNum ? 'num' : null }, v);

/** Period filter (This month / Last month / … / Custom) shared by the report tabs. */
export function periodScreen(outlet, opts) {
  const { name = 'Report', title, note, how, draw, extraFilters = [] } = opts;
  const state = { from: monthStart(), to: todayIst() };
  // 29 Dec 2026: Fleet MIS opens on the last full month – the current month is usually not fully entered yet.
  if (opts.startLastMonth) { const [y, m] = todayIst().split('-').map(Number); [state.from, state.to] = monthRange(new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 10)); }
  const link = linkParams(); // Ask OTMS: open on the dates (and vehicle) in the link
  if (link.from) { state.from = link.from; state.to = link.to > todayIst() ? todayIst() : link.to; }
  if (link.vehicle) state.openVehicle = link.vehicle;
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
  let first = !link.from;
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
      const ctx = { latest, scope: null };
      const out = await draw(state, ctx);
      first = false;
      if (out === null) return;
      // 30 Dec 2026 (audit priority 3): warn when a module this report uses is not fully entered for the period.
      const gaps = opts.entryCheck ? await entryGaps(state, opts.entryCheck) : null;
      // 28 Dec 2026: which vehicles the report counts (Masters › Vehicles › Count in Reports).
      if (mine === seq) { mount(body, [gaps, ctx.scope ? scopeNote(ctx.scope) : null, ...[].concat(out)]); pruneTables(body); }
    } catch (err) { if (mine === seq) { mount(body, h('div', { class: 'status error' }, err.message)); toast(err.message, 'bad'); } } finally { if (mine === seq) busy.hidden = true; }
  }
  // PDF and one-file download of every table, on every report tab.
  const period = () => `${formatDate(state.from)} – ${formatDate(state.to)}`;
  const buttons = reportButtons(() => body, () => ({ title: name, period: period(), file: `${name}-${state.from}-to-${state.to}`, ack: !!opts.ack, bill: opts.bill ? opts.bill(state) : null }));
  // A tab can put its own print in place of the plain PDF (Food allowance: the payment sheet, 27 Dec 2026).
  if (opts.print) {
    buttons[1] = h('button', { class: 'btn primary', type: 'button', title: opts.print.title || '', onclick: async (e) => {
      e.currentTarget.disabled = true;
      const btn = e.currentTarget;
      try { await opts.print.run(state); } catch (err) { toast(err.message, 'bad'); } finally { btn.disabled = false; }
    } }, opts.print.label);
  }
  const out = h('div', { class: 'tbl-tools report-out' }, h('span', { class: 'grow' }), ...buttons.filter((b) => !(opts.noPpt && /^PPT/.test(b.textContent))));
  mount(outlet, h('header', { class: 'filter-bar' }, filterBar(filters, setRange, { years: true })), out, busy,
    title ? h('h2', { class: 'sec-title' }, title) : null, body, how ? howBox(how) : note ? h('p', { class: 'note' }, note) : null);
  return load();
}
/** Yellow note above a report: modules not fully entered for the period (same rule as the Fleet MIS). */
async function entryGaps(state, modules) {
  const r = await api.get(`/api/v1/reports/entry-status?${new URLSearchParams({ from: state.from, to: state.to, modules: modules.join(',') })}`).catch(() => null);
  if (!r || !r.gaps || !r.gaps.length) return null;
  return h('div', { class: 'xm-gap', role: 'note' }, h('b', {}, 'Not fully entered for this period: '),
    r.gaps.map((g, i) => [i ? ' · ' : '', h('b', {}, g.label), g.status === 'missing' ? ` – nothing entered (last entry ${formatDate(g.last)})` : ` – entered only up to ${formatDate(g.last)}`]),
    '. These figures will change when the rest is entered.');
}
export const qs = (state, extra = {}) => new URLSearchParams(Object.entries({ ...state, ...extra }).filter(([, v]) => v !== '' && v !== undefined)).toString();

// ---------------------------------------------------------------- Cost summary
/** "Counted: Bus, Gv & Tanker – 69 vehicles" line above a report (28 Dec 2026). */
const scopeNote = (sc) => h('p', { class: 'note scope-note', title: 'Change a vehicle in Masters › Vehicles › Count in Reports' }, h('b', {}, 'Counted: '), `${sc.label} of ${sc.of}.`);

export async function renderCosts(outlet) {
  await periodScreen(outlet, {
    name: 'Vehicle Cost Summary',
    entryCheck: ['fuel', 'maintenance', 'fastag', 'food', 'trips'],
    how: [['Total', 'fuel + maintenance + FASTag + food of the vehicle'], ['Cost / KM', 'total ÷ trip KM'], ['Cost / employee', 'total ÷ passengers'], ['KM / L', 'trip KM ÷ fuel litres'],
      ['Low mileage', 'KM / L below 70% of the same type'], ['Fuel lost', 'fuel ₹ × (1 − KM/L ÷ type KM/L)'], ['Over-fill', 'fill above tank size']],
    draw: async (state, ctx) => {
      const r = await api.get(`/api/v1/reports/vehicle-costs?${qs(state)}`);
      if (ctx.latest(r.latestDate)) return null;
      ctx.scope = r.scope;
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
        ['Vehicle_No', 'Vehicle_Type', 'trips', 'km', 'passengers', 'fuel', 'fuelLitres', 'maintenance', 'fastag', 'food', 'total', 'costPerKm', 'costPerEmployee', 'kmPerLitre', 'lowMileage', 'tollNoTrip', 'overFill'], r.rows) }, 'Export');
      return [cbPanel(CB.costs(r)), tileBox,
        h('div', { class: 'tbl-tools' }, h('h2', { class: 'sec-title grow' }, 'Cost by vehicle', h('small', {}, ' highest first')), exportBtn),
        table([['Vehicle'], ['Type'], ['Trips', 1], ['KM', 1], ['Passengers', 1], ['Fuel', 1], ['Maintenance', 1], ['FASTag', 1], ['Food', 1], ['Total', 1], ['Cost / KM', 1], ['Cost / employee', 1], ['KM / L', 1], ['Checks']], rows, foot)];
    },
  });
}

// ---------------------------------------------------------------- Fuel
export async function renderFuel(outlet) {
  const pretty = (p) => ({ DIESEL: 'Diesel', PETROL: 'Petrol', ADBLUE: 'AdBlue', COOLANT: 'Coolant', OIL: 'Oil', LPG: 'LPG', 'DISTILLED WATER': 'Distilled water' }[p] || p);
  await periodScreen(outlet, {
    name: 'Fuel Report',
    entryCheck: ['fuel', 'trips'],
    how: [['Fuel', 'diesel + petrol + LPG; AdBlue and others shown apart'], ['Bunk rate', 'amount ÷ litres'], ['Paid above cheapest', '(bunk rate − cheapest rate) × litres'],
      ['Heavy user', 'more than 2× a fair share (100% ÷ vehicles)'], '"Every month" covers all dates; the rest only the period.'],
    extraFilters: [(state, reload) => h('select', { 'aria-label': 'Vehicle type', onchange: (e) => { state.vtype = e.target.value; reload(); } }, h('option', { value: '' }, 'All vehicle types'))],
    draw: async (state, ctx) => {
      const r = await api.get(`/api/v1/reports/fuel?${qs(state)}`);
      if (ctx.latest(r.latestDate)) return null;
      ctx.scope = r.scope;
      const typeSel = outlet.querySelector('select[aria-label="Vehicle type"]');
      if (typeSel && typeSel.options.length === 1) (r.summary.vehicleTypes || []).forEach((t) => typeSel.appendChild(h('option', { value: t }, t)));
      const P = r.byProduct;
      const prod = h('div', { class: 'product-cards' }, [['Diesel', P.DIESEL, 'diesel'], ['Petrol', P.PETROL, 'petrol'], ['AdBlue', P.ADBLUE, 'adblue'], ['Coolant', P.COOLANT, 'coolant'], ['Other products', P.OTHER, 'other']]
        .filter(([, g]) => g && g.amount) // products with nothing bought are left out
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
      return [cbPanel(CB.fuel(r)), h('h2', { class: 'sec-title' }, 'By product'), prod,
        h('div', { class: 'tbl-tools' }, h('h2', { class: 'sec-title grow' }, 'Fuel by vehicle'),
          h('button', { class: 'btn', onclick: () => downloadCsv('otms-fuel-by-vehicle.csv', ['Vehicle_No', 'Vehicle_Type', 'Fuel_Type', 'fuelFills', 'fuelLitres', 'fuelAmount', 'amount', 'share'], list) }, 'Export')),
        veh,
        h('div', { class: 'two-cards' }, h('div', { class: 'card' }, h('h2', {}, 'Every month', h('small', {}, ' all dates')), months), h('div', { class: 'card' }, h('h2', {}, 'Bunk-wise expense'), bunks)),
        (r.byCard || []).length ? h('h2', { class: 'sec-title' }, 'Fuel card fills', h('small', {}, ' GV outstation trips – pool cards')) : null,
        !(r.byCard || []).length ? null : table([['Card'], ['Fills', 1], ['Litres', 1], ['Amount', 1], ['GVs that used it']],
          (r.byCard || []).map((c) => h('tr', {}, td(h('b', {}, c.card)), td(formatNumber(c.fills), true), td(formatNumber(c.litres), true), td(money(c.amount), true), td(c.vehicles.join(', ')))),
          (r.byCard || []).length ? h('tr', { class: 'total' }, td('Total'), td(formatNumber(r.byCard.reduce((a, c) => a + c.fills, 0)), true), td(formatNumber(r2(r.byCard.reduce((a, c) => a + c.litres, 0))), true), td(money(r2(r.byCard.reduce((a, c) => a + c.amount, 0))), true), td('')) : null)];
    },
  });
}

// ---------------------------------------------------------------- Maintenance
export async function renderMaintenance(outlet) {
  await periodScreen(outlet, {
    name: 'Maintenance Report',
    entryCheck: ['maintenance'],
    how: [['Labour share', 'labour ÷ bill (norm ≤ 30%)'], ['Heavy vehicle', 'cost above 2× the fleet average'], ['Leakage', 'labour above norm + cost above 2× average'], 'By entry date; bills with no master vehicle are one line.'],
    draw: async (state, ctx) => {
      const r = await api.get(`/api/v1/reports/maintenance?${qs(state)}`);
      if (ctx.latest(r.latestDate)) return null;
      ctx.scope = r.scope;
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
      return [cbPanel(CB.maintenance(r)), tileBox,
        h('div', { class: 'tbl-tools' }, h('h2', { class: 'sec-title grow' }, 'Maintenance by vehicle'),
          h('button', { class: 'btn', onclick: () => downloadCsv('otms-maintenance-by-vehicle.csv', ['Vehicle_No', 'Vehicle_Type', 'jobs', 'spares', 'labour', 'total', 'share'], r.byVehicle) }, 'Export')),
        veh,
        h('div', { class: 'two-cards' }, h('div', { class: 'card' }, h('h2', {}, 'Vendor-wise'), vendors), h('div', { class: 'card' }, h('h2', {}, 'Every month', h('small', {}, ' all dates')), months))];
    },
  });
}

// ---------------------------------------------------------------- FASTag
export async function renderFastag(outlet) {
  await periodScreen(outlet, {
    name: 'FASTag Report',
    entryCheck: ['fastag'],
    how: [['FASTag expense', 'tolls + corrections + tag fees'], ['Fees and corrections', 'expense − tolls'], ['Parked in tags', 'recharged − spent'], 'Recharges and tag-to-tag transfers are not costs.'],
    draw: async (state, ctx) => {
      const r = await api.get(`/api/v1/reports/fastag?${qs(state)}`);
      if (ctx.latest(r.latestDate)) return null;
      ctx.scope = r.scope;
      const s = r.summary;
      const tileBox = h('div', { class: 'tiles' });
      tiles(tileBox, [['FASTag expense', money(s.expense), 'Tolls + corrections + tag fees'], ['Toll crossings', formatNumber(s.crossings), `Tolls ${money(s.tolls)}`], ['Vehicles', formatNumber(s.vehicles)], ['Recharged', money(s.recharged), 'Not an expense']]);
      const box = h('div');
      vehicleTable(box, { list: r.byVehicle, outside: r.outside, countLabel: 'Crossings', showOutside: true, onPick: () => {} });
      return [cbPanel(CB.fastag(r)), tileBox, h('div', { class: 'tbl-tools' }, h('h2', { class: 'sec-title grow' }, 'FASTag expense by vehicle'),
        h('button', { class: 'btn', onclick: () => downloadCsv('otms-fastag-by-vehicle.csv', ['Vehicle_No', 'count', 'amount'], r.byVehicle) }, 'Export')), box];
    },
  });
}

// ---------------------------------------------------------------- Food
/**
 * Food allowance payment sheet (27 Dec 2026, same layout as the cleaning amount sheet, A4 landscape):
 * S.No | Emp Id | Date | Driver Name | Acc No | No Of Days | Description | Total Amount – one line per driver per allowance
 * type (Description = allowance type entered by data entry), then the sign-off (with the month's bill approvals).
 */
const MON3 = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function datesText(dates) {
  if (!dates.length) return '';
  const months = [...new Set(dates.map((d) => d.slice(0, 7)))];
  const mon = (ym) => `${MON3[Number(ym.slice(5, 7)) - 1]} ${ym.slice(2, 4)}`;
  // Days in a row are shown as a range: "2–5, 17, 23–26 Nov 26"; several months: "28–30 Nov 26; 1–2 Dec 26".
  const runs = (days) => {
    const out = [];
    for (let i = 0; i < days.length; i += 1) {
      let j = i;
      while (j + 1 < days.length && days[j + 1] === days[j] + 1) j += 1;
      out.push(j > i ? `${days[i]}–${days[j]}` : String(days[i]));
      i = j;
    }
    return out.join(', ');
  };
  return months.map((m) => `${runs(dates.filter((d) => d.startsWith(m)).map((d) => Number(d.slice(8, 10))))} ${mon(m)}`).join('; ');
}
async function printFoodSheet(state) {
  const r = await api.get(`/api/v1/payments/food?${qs(state)}`);
  const lines = r.lines || [];
  if (!lines.length) { toast('No food allowance in this period', 'warn'); return; }
  const period = `${formatDate(r.from)} – ${formatDate(r.to)}`;
  const drivers = new Set(lines.map((l) => `${l.Employee_ID}|${l.Driver_Name}`)).size;
  await printTable({
    title: 'Driver Food Allowance', landscape: true, file: `OTMS Food Allowance ${r.from} to ${r.to}`, bill: wholeMonth(r.from, r.to, 'food'),
    info: [['Period', period], ['Drivers', formatNumber(drivers)], ['Lines', formatNumber(lines.length)]],
    head: [['S.No', true], ['Emp Id'], ['Date'], ['Driver Name'], ['Acc No'], ['No Of Days', true], ['Description'], ['Total Amount', true]],
    rows: lines.map((l, i) => [String(i + 1), l.Employee_ID || '—', datesText(l.dates), l.Driver_Name, l.In_Master ? (l.Bank_Acc_No || 'Not in master') : 'Not in Driver Master',
      formatNumber(l.days), l.type, money(l.amount)]),
    total: ['', '', '', `Total – ${formatNumber(drivers)} drivers`, '', formatNumber(lines.reduce((a, l) => a + l.days, 0)), '', money(r.total)],
  });
}

export async function renderFood(outlet) {
  await periodScreen(outlet, {
    name: 'Food Allowance Report',
    ack: true, // Expenses module: printed with the sign-off
    // The payment sheet replaces the plain PDF at the top (27 Dec 2026).
    bill: (state) => wholeMonth(state.from, state.to, 'food'), // the month's Food bill approvals go into the Excel file
    print: { label: 'Payment sheet (Print / Save as PDF)', title: 'S.No · Emp Id · Date · Driver Name · Acc No · No Of Days · Description · Total Amount, with the sign-off', run: (state) => printFoodSheet(state) },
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
          h('button', { class: 'btn', onclick: () => downloadCsv('otms-food-by-driver.csv', ['Driver_Name', 'entries', 'amount', 'share'], r.byDriver) }, 'Export')),
        drivers, h('div', { class: 'card' }, h('h2', {}, 'Every month', h('small', {}, ' all dates')), months)];
    },
  });
}

// ---------------------------------------------------------------- Overtime
export async function renderOvertime(outlet) {
  await periodScreen(outlet, {
    name: 'Overtime Report',
    entryCheck: ['overtime'],
    how: [['Payable', 'approved OT after the daily cap'], ['Daily cap', 'rules 1–7 per driver-day ≤ the higher of OT_Slab_Master cap or day salary'], ['Top 3 share', 'OT of the 3 highest drivers ÷ all OT (target ≤ 40%)'],
      'Outstation night OT, tea and food are paid in full; pending entries are not in the payable.'],
    draw: async (state, ctx) => {
      const r = await api.get(`/api/v1/overtime/report?${qs(state)}&misOnly=1`);
      ctx.scope = r.scope;
      if (ctx.latest(r.latestDate)) return null;
      const t = r.totals;
      const tileBox = h('div', { class: 'tiles' });
      tiles(tileBox, [
        ['OT payable', money(t.payable), `${formatNumber(t.drivers)} drivers`],
        ['Before the daily cap', money(t.gross), 'approved entries'],
        ['Cut by the daily cap', money(t.capCut), `cap ${money(r.cap)} or one day salary`],
        ['Waiting for approval', money(t.pendingAmount), `${formatNumber(t.pendingCount)} entries – not in the payable`],
      ]);
      const drivers = table([['Driver'], ['Emp no'], ['Days', 1], ['Entries', 1], ['Before cap', 1], ['Cap cut', 1], ['Payable', 1], ['Pending', 1], ['Rejected', 1]],
        r.drivers.map((d) => h('tr', {}, td(h('b', {}, d.Driver_Name)), td(d.Employee_ID || dash()), td(num(d.days), true), td(num(d.entries), true),
          td(money(d.gross), true), td(d.capCut ? money(d.capCut) : dash(), true), td(h('b', {}, money(d.payable)), true),
          td(d.pendingCount ? `${formatNumber(d.pendingCount)} · ${money(d.pendingAmount)}` : dash(), true), td(num(d.rejectedCount), true))),
        r.drivers.length ? h('tr', { class: 'total' }, td(`Total – ${formatNumber(r.drivers.length)} drivers`), td(''), td(''), td(''), td(money(t.gross), true), td(money(t.capCut), true),
          td(money(t.payable), true), td(t.pendingCount ? `${formatNumber(t.pendingCount)} · ${money(t.pendingAmount)}` : '', true), td('')) : null);
      const rules = table([['OT rule'], ['Entries', 1], ['Trips / loads / meals', 1], ['Amount', 1]],
        r.byRule.map((g) => h('tr', {}, td(h('span', {}, h('b', {}, g.Slab_ID), ' ', h('span', { class: 's' }, g.OT_Category))), td(formatNumber(g.entries), true), td(formatNumber(g.quantity), true), td(money(g.amount), true))));
      const capped = r.days.filter((d) => d.capCut > 0);
      const days = table([['Date'], ['Driver'], ['Entries', 1], ['Capped rules', 1], ['Cap', 1], ['Cut', 1], ['Other OT', 1], ['Payable', 1]],
        capped.map((d) => h('tr', {}, td(formatDate(d.OT_Date)), td(d.Driver_Name), td(formatNumber(d.entries), true), td(money(d.capped), true), td(money(d.cap), true),
          td(money(d.capCut), true), td(d.other ? money(d.other) : dash(), true), td(money(d.payable), true))));
      const csvRows = r.drivers.map((d) => ({ ...d, from: r.from, to: r.to }));
      return [cbPanel(CB.overtime(r)), tileBox,
        h('div', { class: 'tbl-tools' }, h('h2', { class: 'sec-title grow' }, 'Overtime payable by driver', h('small', {}, ` ${formatDate(r.from)} – ${formatDate(r.to)}`)),
          h('button', { class: 'btn', onclick: () => downloadCsv(`otms-overtime-${r.from}-to-${r.to}.csv`, ['from', 'to', 'Driver_ID', 'Employee_ID', 'Driver_Name', 'days', 'entries', 'gross', 'capCut', 'payable', 'pendingCount', 'pendingAmount', 'rejectedCount'], csvRows) }, 'Export')),
        drivers,
        h('h2', { class: 'sec-title' }, 'By OT rule', h('small', {}, ' approved, before the cap')), rules,
        capped.length ? h('h2', { class: 'sec-title' }, 'Days cut by the cap', h('small', {}, ` ${formatNumber(capped.length)} driver-days`)) : null, capped.length ? days : null];
    },
  });
}
