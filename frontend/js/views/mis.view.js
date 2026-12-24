import { h, formatNumber, formatDate } from '../core/dom.js';
import { api } from '../core/api.js';
import { money, tiles, downloadCsv } from './expense.parts.js';
import { periodScreen, table, td, qs } from './reports.view.js';

/**
 * Reports › Fleet MIS and Reports › Alerts (Super Admin and Admin only – the server refuses everyone else).
 * Figures come from GET /api/v1/reports/mis and /alerts. A ratio whose base is zero or still empty shows "N/A".
 */
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthName = (ym) => { const [y, m] = ym.split('-').map(Number); return `${MONTHS[m - 1]} ${y}`; };
const na = () => h('span', { class: 's', title: 'Not available – the base is zero or the input is not filled yet' }, 'N/A');
const or = (v, f) => (v === null || v === undefined ? na() : f(v));
const pct = (v) => `${formatNumber(v)}%`;
const rs = (v) => money(v);
const plain = (v) => formatNumber(v);
const bar = (part, whole) => h('span', { class: 'bar', 'aria-hidden': 'true' }, h('i', { style: { width: `${whole > 0 ? Math.max(0, Math.min(100, (part / whole) * 100)) : 0}%` } }));

/** "▲ 12.5% vs last period", green when better. `lowerIsBetter` for costs. */
function delta(k, lowerIsBetter) {
  if (k.change === null || k.change === undefined) return k.previous === null || k.previous === undefined ? 'No figure for the last period' : `Last period ${typeof k.previous === 'number' ? formatNumber(k.previous) : k.previous}`;
  const up = k.change > 0;
  const better = k.change === 0 ? null : (lowerIsBetter ? !up : up);
  return h('span', {}, h('span', { class: `delta ${better === null ? '' : better ? 'good' : 'bad'}` }, `${up ? '▲' : k.change < 0 ? '▼' : '='} ${formatNumber(Math.abs(k.change))}%`), ' vs last period');
}

// ---------------------------------------------------------------- Fleet MIS
export async function renderMis(outlet) {
  await periodScreen(outlet, {
    name: 'Fleet MIS',
    note: 'Operating cost = fuel (incl. AdBlue) + maintenance + tolls + food allowance + approved overtime (after the daily cap). Fixed cost = EMI / lease / hire + insurance, road tax and permit ÷ 12 + driver salary and benefits (part months by days). Overall = fixed + operating. Employee cost = salary + benefits + overtime + food – part of the overall cost, not added again. Per KM = cost ÷ trip KM; fleet figures are totals ÷ totals. KM per litre = trip KM ÷ diesel/petrol/LPG litres; full-tank KM per litre = KM between two full fills ÷ litres added. N/A = the base is zero or the input is not filled yet.',
    draw: async (state, ctx) => {
      const r = await api.get(`/api/v1/reports/mis?${qs(state)}`);
      if (ctx.latest(r.latestDate)) return null;
      const k = r.kpis;
      const tileBox = h('div', { class: 'tiles' });
      tiles(tileBox, [
        ['Overall cost', rs(k.overallCost.value), delta(k.overallCost, true)],
        ['Operating cost', rs(k.operatingCost.value), delta(k.operatingCost, true)],
        ['Overall cost / KM', or(k.overallCostPerKm.value, rs), delta(k.overallCostPerKm, true)],
        ['Employee cost / KM', or(k.employeeCostPerKm.value, rs), delta(k.employeeCostPerKm, true)],
        ['Total KM', plain(k.totalKm.value), delta(k.totalKm, false)],
        ['KM per litre', or(k.kmpl.value, plain), delta(k.kmpl, false)],
        ['Vehicle utilization', or(k.dayUtilization.value, pct), [`Days run ÷ days available · `, delta(k.dayUtilization, false)]],
        ['KM utilization', or(k.kmUtilization.value, pct), 'Actual KM ÷ monthly target KM'],
        ['Dead KM', or(k.deadKmPct.value, pct), 'Empty KM ÷ total KM'],
        ['Downtime', k.downtimeDays.value === null ? na() : `${formatNumber(k.downtimeDays.value)} days`, k.availability.value === null ? 'Needs workshop in / out dates' : `Availability ${formatNumber(k.availability.value)}%`],
        ['Cost per trip', or(k.costPerTrip.value, rs), `${formatNumber(k.trips.value)} trips`],
        ['Cost per employee carried', or(k.costPerEmployeeCarried.value, rs), `${formatNumber(k.passengers.value)} passengers`],
      ]);

      const totalCost = k.overallCost.value;
      const cats = table([['Category'], ['Kind'], ['Amount', 1], ['Share', 1], ['']],
        r.categories.map((c) => h('tr', {}, td(h('b', {}, c.name)), td(h('span', { class: `pill ${c.fixed ? 'muted' : 'warn'}` }, c.fixed ? 'Fixed' : 'Operating')),
          td(c.amount ? money(c.amount) : h('span', { class: 's' }, '—'), true), td(c.share === null ? '—' : `${formatNumber(c.share)}%`, true), h('td', { class: 'bar-cell' }, bar(c.amount, totalCost)))),
        h('tr', { class: 'total' }, td('Overall cost'), td(''), td(money(totalCost), true), td(totalCost ? '100%' : '—', true), td('')));

      const maxCpk = Math.max(0, ...r.trend.map((m) => m.costPerKm || 0));
      const trend = table([['Month'], ['KM', 1], ['Operating', 1], ['Fixed', 1], ['Overall', 1], ['Cost / KM', 1], [''], ['KM / L', 1]],
        r.trend.map((m) => h('tr', {}, td(monthName(m.month)), td(plain(m.km), true), td(money(m.operating), true), td(money(m.fixed), true), td(h('b', {}, money(m.overall)), true),
          td(or(m.costPerKm, rs), true), h('td', { class: 'bar-cell' }, bar(m.costPerKm || 0, maxCpk)), td(or(m.kmpl, plain), true))));

      const maxTop = Math.max(0, ...r.top10.map((v) => v.costPerKm));
      const top = table([['#', 1], ['Vehicle'], ['Type'], ['KM', 1], ['Overall cost', 1], ['Cost / KM', 1], ['']],
        r.top10.map((v, i) => h('tr', {}, td(String(i + 1), true), td(h('b', {}, v.Vehicle_No)), td(v.Vehicle_Type || '—'), td(plain(v.km), true), td(money(v.overall), true),
          td(h('b', {}, money(v.costPerKm)), true), h('td', { class: 'bar-cell' }, bar(v.costPerKm, maxTop)))));

      const vehRows = r.vehicles.map((v) => h('tr', {},
        td(h('b', {}, v.Vehicle_No)), td(v.Vehicle_Type || '—'), td(v.Ownership || h('span', { class: 's' }, 'Not set')),
        td(plain(v.trips), true), td(plain(v.km), true), td(money(v.operating), true), td(v.fixed ? money(v.fixed) : h('span', { class: 's' }, '—'), true), td(h('b', {}, money(v.overall)), true),
        td(or(v.costPerKm, rs), true), td(or(v.kmpl, plain), true), td(or(v.fullTankKmpl, plain), true), td(or(v.benchmark, plain), true),
        td(v.excessCost === null ? na() : h('span', { class: v.excessCost > 0 ? 'delta bad' : 'delta good' }, money(v.excessCost)), true),
        td(or(v.dayUtilization, pct), true), td(or(v.kmUtilization, pct), true), td(or(v.deadKmPct, pct), true), td(or(v.availability, pct), true)));
      const vehicles = table([['Vehicle'], ['Type'], ['Ownership'], ['Trips', 1], ['KM', 1], ['Operating', 1], ['Fixed', 1], ['Overall', 1], ['Cost / KM', 1],
        ['KM / L', 1], ['Full-tank KM / L', 1], ['Benchmark', 1], ['Excess fuel ₹', 1], ['Days used %', 1], ['KM vs target %', 1], ['Dead KM %', 1], ['Availability %', 1]], vehRows);
      const csv = h('button', { class: 'btn', onclick: () => downloadCsv(`otms-fleet-mis-${r.from}-to-${r.to}.csv`,
        ['Vehicle_No', 'Vehicle_Type', 'Ownership', 'Branch', 'trips', 'km', 'passengers', 'fuel', 'adblue', 'fuelLitres', 'maintenance', 'tolls', 'food', 'overtime', 'operating', 'fixed', 'overall',
          'costPerKm', 'operatingPerKm', 'costPerTrip', 'kmpl', 'fullTankKmpl', 'benchmark', 'expectedLitres', 'excessLitres', 'excessCost', 'dayUtilization', 'kmUtilization', 'deadKmPct', 'repairDays', 'availability'], r.vehicles) }, 'Export CSV');

      const own = table([['Ownership'], ['Vehicles', 1], ['KM', 1], ['Overall cost', 1], ['Cost / KM', 1]],
        r.ownership.map((o) => h('tr', {}, td(h('b', {}, o.ownership)), td(plain(o.vehicles), true), td(plain(o.km), true), td(money(o.cost), true), td(or(o.costPerKm, rs), true))));

      const inputs = table([['Input'], ['Where to fill'], ['Filled', 1], [''], ['Completes']],
        r.inputs.map((i) => h('tr', {}, td(h('b', {}, i.field)), td(i.where), td(`${formatNumber(i.filled)} of ${formatNumber(i.of)}`, true), h('td', { class: 'bar-cell' }, bar(i.filled, i.of)), td(h('span', { class: 's' }, i.needed)))));

      return [
        h('p', { class: 's' }, `Compared with ${formatDate(r.previous.from)} – ${formatDate(r.previous.to)}.`),
        tileBox,
        h('div', { class: 'two-cards' },
          h('div', { class: 'card' }, h('h2', {}, 'Cost by category'), cats),
          h('div', { class: 'card' }, h('h2', {}, 'Own vs hired', h('small', {}, ' set Ownership in Masters › Vehicles')), own)),
        h('h2', { class: 'sec-title' }, 'Cost per KM – month by month', h('small', {}, ' up to 12 months with data')), trend,
        h('h2', { class: 'sec-title' }, 'Top 10 costliest vehicles by cost per KM', h('small', {}, ` vehicles with at least ${formatNumber(r.minKmForRank)} KM`)), top,
        h('div', { class: 'tbl-tools' }, h('h2', { class: 'sec-title grow' }, 'Vehicle-wise cost, mileage and utilization', h('small', {}, ' highest overall cost first')), csv),
        vehicles,
        h('h2', { class: 'sec-title' }, 'Figures waiting for data', h('small', {}, ' fill these and the N/A figures appear')),
        h('div', { class: 'mis-inputs' }, inputs),
      ];
    },
  });
}

// ---------------------------------------------------------------- Alerts
const LIMITS = [
  ['kmplBelowPct', 'Mileage below benchmark by %', 10],
  ['costAbovePct', 'Cost / KM above 3-month average by %', 10],
  ['idleDays', 'Idle for more than (days)', 3],
  ['deadKmPct', 'Dead KM above %', 20],
  ['docDays', 'Documents expiring within (days)', 30],
  ['repeatRepairDays', 'Same repair again within (days)', 30],
];

export async function renderAlerts(outlet) {
  const limits = {};
  const limitInputs = (state, reload) => h('details', { class: 'wide' }, h('summary', {}, 'Alert limits'),
    h('div', { class: 'alert-limits' }, LIMITS.map(([key, label, def]) => h('label', {}, label,
      h('input', { type: 'number', min: 0, max: 365, step: 1, value: String(def), onchange: (e) => { limits[key] = e.target.value; Object.assign(state, limits); reload(); } })))));
  const sev = { high: ['bad', 'High'], medium: ['warn', 'Medium'], low: ['muted', 'Low'] };
  await periodScreen(outlet, {
    name: 'Fleet Alerts',
    note: 'Mileage is compared with the benchmark in Masters › Vehicles, or with the average of the same vehicle type when no benchmark is set. Idle = no trip for more than the limit (up to 60 days; longer = parked). Documents come from the expiry dates synced from the Otto Reminder Sheet. Repeat repair = the same work category, or two breakdowns, within the limit. Rupee impact is an estimate from this period\'s figures.',
    extraFilters: [limitInputs],
    draw: async (state) => {
      const r = await api.get(`/api/v1/reports/alerts?${qs(state)}`);
      const tileBox = h('div', { class: 'tiles' });
      tiles(tileBox, [
        ['High', h('span', { class: r.counts.high ? 'delta bad' : '' }, formatNumber(r.counts.high)), 'act today'],
        ['Medium', formatNumber(r.counts.medium), 'this week'],
        ['Low', formatNumber(r.counts.low), 'keep an eye'],
        ['Estimated rupee impact', money(r.impact), 'excess fuel, cost rise, idle fixed cost, repeat repairs'],
      ]);
      const rows = r.alerts.map((a) => h('tr', {},
        td(h('span', { class: `pill ${sev[a.severity][0]}` }, sev[a.severity][1])), td(h('b', {}, a.type)), td(a.vehicle || '—'),
        td([h('div', {}, a.problem), h('div', { class: 's' }, `Action: ${a.action}`)]),
        td(a.impact === null ? h('span', { class: 's' }, '—') : money(a.impact), true)));
      const csv = h('button', { class: 'btn', onclick: () => downloadCsv(`otms-alerts-${r.from}-to-${r.to}.csv`, ['severity', 'type', 'vehicle', 'problem', 'action', 'impact', 'due'], r.alerts) }, 'Export CSV');
      return [tileBox,
        h('div', { class: 'tbl-tools' }, h('h2', { class: 'sec-title grow' }, 'Alerts', h('small', {}, ` ${formatNumber(r.alerts.length)} · highest first`)), csv),
        table([['Level'], ['Alert'], ['Vehicle / driver'], ['What is wrong and what to do'], ['Impact', 1]], rows)];
    },
  });
}
