import { h, mount, formatNumber, formatDate } from '../core/dom.js';
import { api } from '../core/api.js';
import { dialog } from '../core/dialog.js';
import { tiles, downloadCsv, toast } from './expense.parts.js';
import { printNow, masthead, printedLine } from './report.out.js';
import { periodScreen, table, td, qs } from './reports.view.js';
import { experience } from '../core/dates.js';
import { C, inrShort, inrFull, numShort, gauge, chartCard, lineChart, hBars, groupedColumns, stackedColumns } from '../core/charts.js';

/**
 * Reports › Fleet MIS, Alerts, Driver scorecard, Budget vs actual, Tyres, Compliance (Super Admin and Admin only –
 * the server refuses everyone else). Cards show short Indian amounts (₹50K, ₹2.03 L, ₹2.03 Cr) with the exact amount
 * on hover; tables show the exact amount with Indian commas. A ratio whose base is zero or still empty shows "N/A".
 */
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthName = (ym) => { const [y, m] = ym.split('-').map(Number); return `${MONTHS[m - 1]} ${y}`; };
const monthShort = (ym) => { const [y, m] = ym.split('-').map(Number); return `${MONTHS[m - 1]} ${String(y).slice(2)}`; };
const na = () => h('span', { class: 's', title: 'Not available – the base is zero or the input is not filled yet' }, 'N/A');
const or = (v, f) => (v === null || v === undefined ? na() : f(v));
const pct = (v) => `${formatNumber(v)}%`;
const rs = (v) => inrFull(v);
const plain = (v) => formatNumber(v);
const perKm = (v) => `₹${new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v)}`;
const dayLabel = (iso) => String(Number(iso.slice(8, 10)));
const short = (v) => h('span', { title: inrFull(v) }, inrShort(v));
const moneyCard = (v) => (v === null || v === undefined ? na() : short(v));

/** "▲ 12.5% vs last period", green when better. `lowerIsBetter` for costs. */
function delta(k, lowerIsBetter, fmt = (x) => formatNumber(x)) {
  if (k.change === null || k.change === undefined) return k.previous === null || k.previous === undefined || k.previous === 0 ? 'No figure for the last period' : `Last period ${fmt(k.previous)}`;
  const up = k.change > 0;
  const better = k.change === 0 ? null : (lowerIsBetter ? !up : up);
  return h('span', { title: `Last period ${fmt(k.previous)}` }, h('span', { class: `delta ${better === null ? '' : better ? 'good' : 'bad'}` }, `${up ? '▲' : k.change < 0 ? '▼' : '='} ${formatNumber(Math.abs(k.change))}%`), ' vs last period');
}
function kpi(label, value, { target = null, change = null, sub = null } = {}) {
  return h('div', { class: 'tile' }, h('div', { class: 'k' }, label), h('div', { class: 'v' }, value),
    target ? h('div', { class: 't' }, target) : null, change ? h('div', { class: 's' }, change) : null, sub ? h('div', { class: 's' }, sub) : null);
}
const targetLine = (name, v, fmt) => (v === null || v === undefined ? null : h('span', {}, `${name} `, h('b', {}, fmt(v))));

// ---------------------------------------------------------------- filters (branch, type, ownership, vehicle)
const FILTERS = [
  ['branch', 'Branch', 'All branches', (o) => o.branches.map((b) => [b, b])],
  ['vtype', 'Vehicle type', 'All vehicle types', (o) => o.types.map((t) => [t, t])],
  ['vehicle', 'Vehicle', 'All vehicles', (o) => o.vehicles.map((v) => [v.id, v.no])],
];
const filterSelects = (keys = FILTERS.map((f) => f[0])) => FILTERS.filter((f) => keys.includes(f[0])).map(([key, label, all]) => (state, reload) => h('select', { 'aria-label': label, 'data-filter': key, 'data-no-seg': '', onchange: (e) => { state[key] = e.target.value; reload(); } }, h('option', { value: '' }, all)));
function fillFilters(outlet, options) {
  for (const [key, , , list] of FILTERS) {
    const sel = outlet.querySelector(`select[data-filter="${key}"]`);
    if (!sel || sel.options.length > 1) continue;
    list(options).forEach(([v, t]) => sel.appendChild(h('option', { value: v }, t)));
  }
}

// ---------------------------------------------------------------- drill-down
async function openVehicle(vehicle, state) {
  const r = await api.get(`/api/v1/reports/vehicle-entries?${qs({ vehicle: vehicle.Vehicle_ID, from: state.from, to: state.to })}`);
  const sec = (title, head, rows) => (rows.length ? [h('h3', { class: 'sec-title' }, title, h('small', {}, ` ${formatNumber(rows.length)}`)), table(head, rows)] : null);
  const body = h('div', { class: 'drill' },
    h('p', { class: 's' }, `${formatDate(r.from)} – ${formatDate(r.to)} · every entry behind this vehicle's figures`),
    sec('Fuel fills', [['Date'], ['Product'], ['Litres', 1], ['Odometer', 1], ['Full tank'], ['Bill'], ['Amount', 1]],
      r.fuel.map((f) => h('tr', {}, td(formatDate(f.date)), td(f.product), td(plain(f.litres), true), td(f.odometer === null ? '—' : plain(f.odometer), true), td(f.full ? 'Yes' : '—'), td(f.bill || '—'), td(rs(f.amount), true)))),
    sec('Maintenance', [['Date'], ['Work'], ['Category'], ['Type'], ['Vendor'], ['Amount', 1]],
      r.maintenance.map((m) => h('tr', {}, td(formatDate(m.date)), td(m.work), td(m.category || '—'), td(m.type || '—'), td(m.vendor || '—'), td(rs(m.amount), true)))),
    sec('Other expenses', [['Date'], ['Category'], ['Amount', 1], ['Spread (months)', 1], ['In this period', 1]],
      r.other.map((x) => h('tr', {}, td(formatDate(x.date)), td(x.category), td(rs(x.amount), true), td(plain(x.months), true), td(rs(x.inPeriod), true)))),
    sec('Tyres fitted', [['Date'], ['Serial no'], ['Cost', 1]], r.tyres.map((t) => h('tr', {}, td(formatDate(t.date)), td(t.serial), td(rs(t.cost), true)))),
    sec('Accidents', [['Date'], ['What happened'], ['Claim'], ['Net cost', 1]], r.accidents.map((a) => h('tr', {}, td(formatDate(a.date)), td(a.description), td(a.claim || '—'), td(rs(a.cost), true)))),
    sec('Tolls', [['Date'], ['Plaza'], ['Amount', 1]], r.tolls.map((x) => h('tr', {}, td(formatDate(x.date)), td(x.plaza || '—'), td(rs(x.amount), true)))),
    sec('Food allowance', [['Date'], ['Driver'], ['Amount', 1]], r.food.map((f) => h('tr', {}, td(formatDate(f.date)), td(f.driver || '—'), td(rs(f.amount), true)))),
    sec('Trips', [['Date'], ['Driver'], ['KM', 1], ['Passengers', 1]], r.trips.map((t) => h('tr', {}, td(formatDate(t.date)), td(t.driver || '—'), td(plain(t.km), true), td(plain(t.passengers), true)))));
  dialog(`${vehicle.Vehicle_No} – entries`, body, async () => true, 'Close');
}

// ---------------------------------------------------------------- Fleet MIS
export async function renderMis(outlet) {
  await periodScreen(outlet, {
    name: 'Fleet MIS',
    extraFilters: filterSelects(),
    note: 'Operating cost = fuel (incl. AdBlue) + maintenance + tyres fitted + tolls + food allowance + approved overtime (after the daily cap) + accidents (net of settled claims) + other variable expenses. Fixed cost = EMI + insurance, road tax and permit (yearly ÷ 12, or spread over the months entered) + driver salary and benefits; part months by days. Overall = fixed + operating. Employee cost = salary + benefits + overtime + food + driver allowances – part of the overall cost, not added again. Per KM = cost ÷ trip KM; fleet figures are totals ÷ totals. KM per litre = trip KM ÷ diesel/petrol/LPG litres; full-tank KM per litre = KM between two full fills ÷ litres added. Targets come from Reports › Budgets and the vehicle master (target KM, benchmark KM per litre). Click a vehicle to see its entries. N/A = the base is zero or the input is not filled yet.',
    draw: async (state, ctx) => {
      const r = await api.get(`/api/v1/reports/mis?${qs(state)}`);
      if (ctx.latest(r.latestDate)) return null;
      fillFilters(outlet, r.options);
      const k = r.kpis; const t = r.targets;

      const hero = h('div', { class: 'tiles kpi-hero' },
        kpi('Overall cost', moneyCard(k.overallCost.value), { target: targetLine('Budget', t.overallCost, inrShort), change: delta(k.overallCost, true, inrShort) }),
        kpi('Operating cost', moneyCard(k.operatingCost.value), { target: targetLine('Budget', t.operatingCost, inrShort), change: delta(k.operatingCost, true, inrShort) }),
        kpi('Overall cost / KM', or(k.overallCostPerKm.value, perKm), { target: targetLine('Target', t.overallCostPerKm, perKm), change: delta(k.overallCostPerKm, true, perKm) }),
        kpi('Employee cost / KM', or(k.employeeCostPerKm.value, perKm), { change: delta(k.employeeCostPerKm, true, perKm), sub: `Employee cost ${inrShort(k.employeeCost.value)}` }));

      const kmplPct = k.kmpl.value !== null && k.benchmarkKmpl.value ? (k.kmpl.value / k.benchmarkKmpl.value) * 100 : null;
      const gauges = h('div', { class: 'gauges' },
        gauge({ label: 'Vehicle utilization', value: k.dayUtilization.value, target: 85, sub: 'Days run ÷ days available' }),
        gauge({ label: 'KM vs target', value: k.kmUtilization.value, max: Math.max(120, Math.ceil((k.kmUtilization.value || 0) / 10) * 10), target: 100, sub: t.totalKm ? `Target ${numShort(t.totalKm)} KM · vehicles with a target` : 'Set monthly target KM in Masters › Vehicles' }),
        gauge({ label: 'Availability', value: k.availability.value, target: 95, sub: k.downtimeDays.value === null ? 'Needs workshop in / out dates' : `${formatNumber(k.downtimeDays.value)} days in the workshop` }),
        gauge({ label: 'KM per litre vs benchmark', value: kmplPct === null ? null : Math.round(kmplPct * 10) / 10, max: 120, target: 100, sub: k.kmpl.value === null ? 'No fuel and trips yet' : `${k.kmpl.value} vs ${k.benchmarkKmpl.value ?? '—'} KM/L` }),
        gauge({ label: 'Dead KM', value: k.deadKmPct.value, max: 50, target: 20, good: 'low', sub: 'Empty KM ÷ total KM' }));

      const small = h('div', { class: 'tiles' });
      tiles(small, [
        ['Total KM', plain(k.totalKm.value), delta(k.totalKm, false)],
        ['KM per litre', or(k.kmpl.value, plain), delta(k.kmpl, false)],
        ['Fixed cost', moneyCard(k.fixedCost.value), delta(k.fixedCost, true, inrShort)],
        ['Excess fuel cost', k.excessFuelCost.value === null ? na() : h('span', { class: k.excessFuelCost.value > 0 ? 'delta bad' : 'delta good', title: inrFull(k.excessFuelCost.value) }, inrShort(k.excessFuelCost.value)), 'vs benchmark KM per litre'],
        ['Cost per trip', or(k.costPerTrip.value, short), `${formatNumber(k.trips.value)} trips`],
        ['Cost per employee carried', or(k.costPerEmployeeCarried.value, short), `${formatNumber(k.passengers.value)} passengers`],
      ]);

      const trendChart = chartCard('Cost per KM – month by month', 'up to 12 months with data',
        lineChart({ labels: r.trend.map((m) => monthShort(m.month)), series: [{ name: 'Overall ₹/KM', color: C.s1, values: r.trend.map((m) => m.costPerKm) }, { name: 'Operating ₹/KM', color: C.s3, values: r.trend.map((m) => m.operatingPerKm) }], format: (v) => `₹${formatNumber(Math.round(v * 100) / 100)}` }),
        { legend: [['Overall ₹/KM', C.s1, 'line'], ['Operating ₹/KM', C.s3, 'line']],
          table: table([['Month'], ['KM', 1], ['Operating', 1], ['Fixed', 1], ['Overall', 1], ['₹ / KM', 1], ['KM / L', 1]],
            r.trend.map((m) => h('tr', {}, td(monthName(m.month)), td(plain(m.km), true), td(rs(m.operating), true), td(rs(m.fixed), true), td(h('b', {}, rs(m.overall)), true), td(or(m.costPerKm, perKm), true), td(or(m.kmpl, plain), true)))) });
      const cats = r.categories.filter((c) => c.amount).sort((a, b) => b.amount - a.amount);
      const catChart = chartCard('Cost by category', 'operating and fixed',
        hBars({ rows: cats.map((c) => ({ label: c.name, value: c.amount, color: c.fixed ? C.s3 : C.s1, tip: [h('b', {}, c.name), inrFull(c.amount), `${formatNumber(c.share)}% of overall · ${c.fixed ? 'fixed' : 'operating'}`] })), format: inrShort }),
        { legend: [['Operating', C.s1], ['Fixed', C.s3]],
          table: table([['Category'], ['Kind'], ['Amount', 1], ['Share', 1]], r.categories.map((c) => h('tr', {}, td(c.name), td(c.fixed ? 'Fixed' : 'Operating'), td(c.amount ? rs(c.amount) : '—', true), td(c.share === null ? '—' : `${formatNumber(c.share)}%`, true)))) });
      const bud = r.budget.filter((b) => b.budget);
      const budCats = [...new Set(bud.map((b) => b.category))];
      const sumBy = (c, f) => bud.filter((b) => b.category === c).reduce((s, b) => s + (b[f] || 0), 0);
      const budgetChart = chartCard('Budget vs actual', bud.length ? 'categories with a budget' : 'add budgets in Reports › Budgets',
        bud.length ? groupedColumns({ labels: budCats, series: [{ name: 'Budget', color: C.s3, values: budCats.map((c) => sumBy(c, 'budget')) }, { name: 'Actual', color: C.s1, values: budCats.map((c) => sumBy(c, 'actual')) }], format: inrShort })
          : h('p', { class: 'empty chart-empty' }, 'No budgets for this period yet.'),
        { legend: bud.length ? [['Budget', C.s3], ['Actual', C.s1]] : null,
          table: bud.length ? table([['Month'], ['Category'], ['Budget', 1], ['Actual', 1], ['Variance', 1], ['Variance %', 1]], bud.map((b) => h('tr', {}, td(monthName(b.month)), td(b.category), td(rs(b.budget), true), td(rs(b.actual), true), td(h('span', { class: b.variance > 0 ? 'delta bad' : 'delta good' }, rs(b.variance)), true), td(or(b.variancePct, pct), true)))) : null });
      const topChart = chartCard('Top 10 costliest vehicles by cost per KM', `at least ${formatNumber(r.minKmForRank)} KM`,
        hBars({ rows: r.top10.map((v) => ({ label: v.Vehicle_No, value: v.costPerKm, tip: [h('b', {}, v.Vehicle_No), `${perKm(v.costPerKm)} per KM`, `${inrFull(v.overall)} over ${formatNumber(v.km)} KM`] })), format: perKm }),
        { table: table([['Vehicle'], ['KM', 1], ['Overall', 1], ['₹ / KM', 1]], r.top10.map((v) => h('tr', {}, td(v.Vehicle_No), td(plain(v.km), true), td(rs(v.overall), true), td(perKm(v.costPerKm), true)))) });
      const kmplChart = chartCard('KM per litre vs benchmark', 'lowest against benchmark first',
        hBars({ rows: r.kmplVsBenchmark.map((v) => ({ label: v.Vehicle_No, value: v.kmpl, ref: v.benchmark, color: v.benchmark && v.kmpl < v.benchmark * 0.9 ? C.bad : C.s2 })), format: (v) => formatNumber(v), refName: 'Benchmark' }),
        { legend: [['KM per litre', C.s2], ['10%+ below benchmark', C.bad], ['Benchmark', C.ink, 'tick']],
          table: table([['Vehicle'], ['KM / L', 1], ['Full-tank KM / L', 1], ['Benchmark', 1]], r.kmplVsBenchmark.map((v) => h('tr', {}, td(v.Vehicle_No), td(plain(v.kmpl), true), td(or(v.fullTankKmpl, plain), true), td(or(v.benchmark, plain), true)))) });
      const dailyChart = chartCard('Daily fleet status', 'active vehicles each day',
        r.daily.length ? stackedColumns({ labels: r.daily.map((d) => dayLabel(d.date)), series: [{ name: 'Running', color: C.good, values: r.daily.map((d) => d.running) }, { name: 'Under repair', color: C.bad, values: r.daily.map((d) => d.repair) }, { name: 'Idle', color: C.none, values: r.daily.map((d) => d.idle) }], tipLabel: (l, i) => formatDate(r.daily[i].date) })
          : h('p', { class: 'empty chart-empty' }, 'Choose a period of up to two months to see each day.'),
        { legend: [['Running', C.good], ['Under repair', C.bad], ['Idle', C.none]],
          table: r.daily.length ? table([['Date'], ['Running', 1], ['Under repair', 1], ['Idle', 1]], r.daily.map((d) => h('tr', {}, td(formatDate(d.date)), td(plain(d.running), true), td(plain(d.repair), true), td(plain(d.idle), true)))) : null });

      const vehRows = r.vehicles.map((v) => h('tr', { class: 'click', title: 'Click to see the entries', onclick: () => openVehicle(v, state) },
        td(h('b', {}, v.Vehicle_No)), td(v.Vehicle_Type || '—'),
        td(plain(v.trips), true), td(plain(v.km), true), td(rs(v.operating), true), td(v.fixed ? rs(v.fixed) : h('span', { class: 's' }, '—'), true), td(h('b', {}, rs(v.overall)), true),
        td(or(v.costPerKm, perKm), true), td(or(v.kmpl, plain), true), td(or(v.fullTankKmpl, plain), true), td(or(v.benchmark, plain), true),
        td(v.excessCost === null ? na() : h('span', { class: v.excessCost > 0 ? 'delta bad' : 'delta good' }, rs(v.excessCost)), true),
        td(or(v.dayUtilization, pct), true), td(or(v.kmUtilization, pct), true), td(or(v.deadKmPct, pct), true), td(or(v.availability, pct), true)));
      const vehicles = table([['Vehicle'], ['Type'], ['Trips', 1], ['KM', 1], ['Operating', 1], ['Fixed', 1], ['Overall', 1], ['₹ / KM', 1],
        ['KM / L', 1], ['Full-tank KM / L', 1], ['Benchmark', 1], ['Excess fuel', 1], ['Days used %', 1], ['KM vs target %', 1], ['Dead KM %', 1], ['Availability %', 1]], vehRows);
      const csv = h('button', { class: 'btn', onclick: () => downloadCsv(`otms-fleet-mis-${r.from}-to-${r.to}.csv`,
        ['Vehicle_No', 'Vehicle_Type', 'Branch', 'trips', 'km', 'passengers', 'fuel', 'adblue', 'fuelLitres', 'maintenance', 'tyres', 'tolls', 'food', 'overtime', 'accidents', 'otherVariable', 'emi', 'insuranceTaxPermit', 'salaryExpenses', 'operating', 'fixed', 'overall',
          'costPerKm', 'operatingPerKm', 'costPerTrip', 'kmpl', 'fullTankKmpl', 'benchmark', 'expectedLitres', 'excessLitres', 'excessCost', 'dayUtilization', 'kmUtilization', 'deadKmPct', 'repairDays', 'availability'], r.vehicles) }, 'Export CSV');
      const bar = (part, whole) => h('span', { class: 'bar', 'aria-hidden': 'true' }, h('i', { style: { width: `${whole > 0 ? Math.max(0, Math.min(100, (part / whole) * 100)) : 0}%` } }));
      const inputs = table([['Input'], ['Where to fill'], ['Filled', 1], [''], ['Completes']],
        r.inputs.map((i) => h('tr', {}, td(h('b', {}, i.field)), td(i.where), td(i.of === null ? formatNumber(i.filled) : `${formatNumber(i.filled)} of ${formatNumber(i.of)}`, true), h('td', { class: 'bar-cell' }, i.of === null ? null : bar(i.filled, i.of)), td(h('span', { class: 's' }, i.needed)))));

      const packBtn = h('button', { class: 'btn primary', type: 'button', title: 'Page 1–2: this month, 3-month and quarter comparison (cards, gauges, charts) · page 3: audit findings and recommendations', onclick: () => printPack(r.to.slice(0, 7), { hero, gauges, small, charts: [trendChart, catChart, budgetChart, topChart, kmplChart] }) }, `MIS report ${monthName(r.to.slice(0, 7))} – 3 pages (PDF)`);
      return [
        h('div', { class: 'tbl-tools' }, h('p', { class: 's grow' }, `Compared with ${formatDate(r.previous.from)} – ${formatDate(r.previous.to)}.`), packBtn),
        r.filtered ? h('p', { class: 'status filtered-note' }, 'Filtered: costs not linked to a vehicle (driver salaries, food / overtime / expenses without a vehicle) are left out.') : null,
        hero, gauges, small,
        h('div', { class: 'chart-grid' }, trendChart, catChart, budgetChart, topChart, kmplChart, dailyChart),
        h('div', { class: 'tbl-tools' }, h('h2', { class: 'sec-title grow' }, 'Vehicle-wise cost, mileage and utilization', h('small', {}, ' highest overall cost first · click a vehicle for its entries')), csv),
        vehicles,
        h('h2', { class: 'sec-title' }, 'Figures waiting for data', h('small', {}, ' fill these and the N/A figures appear')),
        h('div', { class: 'mis-inputs' }, inputs),
      ];
    },
  });
}

// ---------------------------------------------------------------- MIS report (3 pages)
/** "**word** rest" → [<b>word</b>, " rest"] */
const rich = (t) => String(t || '').split('**').map((x, i) => (i % 2 ? h('b', {}, x) : x));
async function printPack(month, screen) {
  let p;
  try { p = await api.get(`/api/v1/reports/mis-pack?month=${month}`); } catch (err) { toast(err.message, 'bad'); return; }
  const money0 = (v) => (v === null || v === undefined ? '—' : inrFull(v));
  const T = (head, rows, cls = '') => h('table', { class: `pay-table ${cls}` }, h('thead', {}, h('tr', {}, head.map(([l, n]) => h('th', { class: n ? 'num' : '' }, l)))),
    h('tbody', {}, rows.map((r) => h('tr', { class: r.total ? 'total' : '' }, (r.cells || r).map((c, i) => h('td', { class: head[i] && head[i][1] ? 'num' : '' }, c ?? ''))))));
  // A clean copy of what is on the screen (no buttons, no hidden tables).
  const copy = (node) => { const c = node.cloneNode(true); c.querySelectorAll('button, details.chart-table, .no-print').forEach((x) => x.remove()); return c; };
  // ▲ / ▼ change chip; cost going up is bad, KM / mileage going up is good.
  const chip = (now, before, { costly = true, vs = '' } = {}) => {
    if (now === null || before === null || now === undefined || before === undefined || !before) return h('span', { class: 's' }, before ? '' : `no ${vs || 'earlier'} figure`);
    const pctv = Math.round(((now - before) / Math.abs(before)) * 1000) / 10;
    const bad = costly ? pctv > 0 : pctv < 0;
    return h('span', { class: `delta ${pctv === 0 ? '' : bad ? 'bad' : 'good'}` }, `${pctv > 0 ? '▲' : pctv < 0 ? '▼' : '='} ${formatNumber(Math.abs(pctv))}% vs ${vs}`);
  };
  const orNa = (v, f) => (v === null || v === undefined ? na() : f(v));
  const m3 = p.months; const [, prev, cur] = m3;
  const qc = p.quarter.current; const qp = p.quarter.previous;
  const head = (title) => [masthead(), h('div', { class: 'report-title' }, title),
    h('div', { class: 'header' }, h('span', {}, h('b', {}, 'Period: '), `${formatDate(p.from)} – ${formatDate(p.to)}`), h('span', {}, h('b', {}, 'Quarter: '), `${qc.name} (${formatDate(qc.from)} – ${formatDate(qc.to)})`),
      h('span', {}, h('b', {}, 'Alerts: '), `${p.alertCounts.high} high · ${p.alertCounts.medium} medium · ${p.alertCounts.low} low`))];
  const [trendChart, catChart, budgetChart, topChart, kmplChart] = screen.charts;

  // Page 1 – this month: the same cards, gauges and charts as the Fleet MIS screen.
  const page1 = h('div', { class: 'pg vis' }, head(`Transport MIS – ${monthName(p.month)}`),
    h('h3', { class: 'sec-title' }, '1. Overall transport expenses – this month'),
    copy(screen.hero), copy(screen.gauges), copy(screen.small),
    h('div', { class: 'chart-grid pack-2' }, copy(catChart), copy(topChart)));

  // Page 2 – 3-month and quarter comparison as cards and charts.
  const cards = (a, b, vs) => h('div', { class: 'tiles kpi-hero' },
    kpi('Overall cost', orNa(a.overall, short), { change: chip(a.overall, b.overall, { vs }) }),
    kpi('Operating cost', orNa(a.operating, short), { change: chip(a.operating, b.operating, { vs }) }),
    kpi('Overall cost / KM', orNa(a.costPerKm, perKm), { change: chip(a.costPerKm, b.costPerKm, { vs }) }),
    kpi('Total KM', orNa(a.km, (v) => formatNumber(v)), { change: chip(a.km, b.km, { costly: false, vs }), sub: `KM per litre ${a.kmpl ?? 'N/A'}` }));
  const monthCols = chartCard('Last 3 months – cost', 'operating, fixed and overall',
    groupedColumns({ labels: m3.map((m) => monthName(m.month)), series: [{ name: 'Operating', color: C.s1, values: m3.map((m) => m.operating || 0) }, { name: 'Fixed', color: C.s3, values: m3.map((m) => m.fixed || 0) }, { name: 'Overall', color: C.s2, values: m3.map((m) => m.overall || 0) }], format: inrShort, height: 190 }),
    { legend: [['Operating', C.s1], ['Fixed', C.s3], ['Overall', C.s2]] });
  const qCats = p.categories.filter((k) => qc.cat[k] || qp.cat[k]);
  const quarterCols = chartCard(`Quarter by category – ${qp.name} vs ${qc.name}`, `${qc.name} runs to ${formatDate(qc.to)}`,
    groupedColumns({ labels: qCats.map((k) => k.replace('Driver salary + benefits', 'Salary').replace('Insurance, tax, permit', 'Ins/Tax').replace('EMI / lease / hire', 'EMI')), series: [{ name: qp.name, color: C.s3, values: qCats.map((k) => qp.cat[k] || 0) }, { name: qc.name, color: C.s1, values: qCats.map((k) => qc.cat[k] || 0) }], format: inrShort, height: 190 }),
    { legend: [[qp.name, C.s3], [qc.name, C.s1]] });
  const page2 = h('div', { class: 'pg vis' }, head('3-month and quarterly comparison'),
    h('h3', { class: 'sec-title' }, `2. ${monthName(cur.month)} vs ${monthName(prev.month)}`), cards(cur, prev, monthName(prev.month)),
    h('h3', { class: 'sec-title' }, `3. ${qc.name} vs ${qp.name}`), cards(qc, qp, qp.name),
    h('div', { class: 'chart-grid pack-3' }, monthCols, quarterCols, copy(trendChart)),
    h('div', { class: 'chart-grid pack-2' }, copy(budgetChart), copy(kmplChart)));
  const page3 = h('div', { class: 'pg audit' }, masthead(), h('div', { class: 'report-title' }, 'Audit findings and recommendations'),
    h('h3', { class: 'sec-title' }, '4. Gaps found in transport expenses'),
    p.gaps.length ? T([['Area'], ['Gap found'], ['Effect']], p.gaps.map((g) => [h('b', {}, g.area), rich(g.gap), rich(g.effect)])) : h('p', {}, 'No gaps found this month.'),
    h('h3', { class: 'sec-title' }, '5. Possible cost leakages from these gaps'),
    p.leaks.length ? T([['Area'], ['Possible leakage'], ['Cases', true], ['Estimated ₹', true]], [...p.leaks.map((l) => [h('b', {}, l.area), l.leak, formatNumber(l.cases), l.amount === null ? 'Check bills' : money0(l.amount)]),
      { total: true, cells: ['Total', 'Estimated leakage this month', '', money0(p.leakTotal)] }]) : h('p', {}, 'No leakage signals this month.'),
    h('h3', { class: 'sec-title' }, '6. Recommendations – process audit for cost control'),
    T([['Area'], ['Finding'], ['Recommendation'], ['Owner'], ['Expected saving', true]], p.recommendations.map((x) => [h('b', {}, x.area), rich(x.finding), rich(x.action), x.owner, x.saving ? money0(x.saving) : '—'])),
    h('h3', { class: 'sec-title' }, '7. Case list – date, vehicle and driver for each finding', h('small', {}, ` ${formatNumber(p.cases.length)} case${p.cases.length === 1 ? '' : 's'} · check each against the entry ID in the sheet`)),
    p.cases.length ? T([['S.no', true], ['Date'], ['Vehicle No'], ['Driver operated'], ['Entry ID'], ['Finding'], ['Detail'], ['₹', true]],
      p.cases.map((c, i) => [String(i + 1), String(c.date || '').split('|').filter(Boolean).map(formatDate).join(' – ') || '—', h('b', {}, c.vehicle || '—'), c.driver || '—', c.entry || '—', h('b', {}, c.finding), c.detail, c.amount ? money0(c.amount) : '—']), 'cases')
      : h('p', {}, 'No cases this month.'),
    h('p', { class: 'note' }, 'Estimates are worked out from this month\'s entries in OTMS (benchmarks, 3-month averages, budgets and fixed costs); they show where to look, not proven losses.'),
    printedLine());
  const sheet = h('div', { class: 'print-sheet mis-pack' }, page1, page2, page3);
  printNow(sheet, { title: `OTMS Transport MIS ${monthName(p.month)}`, landscape: true });
}

// ---------------------------------------------------------------- Alerts
const LIMITS = [
  ['kmplBelowPct', 'Mileage below benchmark by %'], ['costAbovePct', 'Cost / KM above 3-month average by %'], ['idleDays', 'Idle for more than (days)'],
  ['deadKmPct', 'Dead KM above %'], ['docDays', 'Documents expiring within (days)'], ['repeatRepairDays', 'Same repair again within (days)'],
  ['odometerGapKm', 'Odometer gap above (KM)'], ['serviceDueDays', 'Service due within (days)'],
];
export async function renderAlerts(outlet) {
  const limits = {};
  const limitInputs = (state, reload) => h('details', { class: 'wide' }, h('summary', {}, 'Alert limits'),
    h('div', { class: 'alert-limits' }, LIMITS.map(([key, label]) => h('label', {}, label,
      h('input', { type: 'number', min: 0, max: 100000, step: 1, 'data-limit': key, onchange: (e) => { limits[key] = e.target.value; Object.assign(state, limits); reload(); } }))),
    h('div', { class: 's' }, 'For this view only. To change them for everyone, use Admin › Alert settings.')));
  const sev = { high: ['bad', 'High'], medium: ['warn', 'Medium'], low: ['muted', 'Low'] };
  await periodScreen(outlet, {
    name: 'Fleet Alerts',
    note: 'Mileage is compared with the benchmark in Masters › Vehicles, or with the average of the same vehicle type when no benchmark is set. Idle = no trip for more than the limit (up to 60 days; longer = parked). Documents come from the expiry dates synced from the Otto Reminder Sheet (30, 15 and 7-day levels). Repeat repair = the same work category, or two breakdowns, within the limit. Service due needs a service interval in Masters › Vehicles and a Preventive maintenance bill. Over budget needs Reports › Budgets. Rupee impact is an estimate from this period\'s figures.',
    extraFilters: [limitInputs],
    draw: async (state) => {
      const r = await api.get(`/api/v1/reports/alerts?${qs(state)}`);
      outlet.querySelectorAll('input[data-limit]').forEach((i) => { if (!i.value) i.placeholder = String(r.limits[i.dataset.limit] ?? ''); });
      const tileBox = h('div', { class: 'tiles' });
      tiles(tileBox, [
        ['High', h('span', { class: r.counts.high ? 'delta bad' : '' }, formatNumber(r.counts.high)), 'act today'],
        ['Medium', formatNumber(r.counts.medium), 'this week'],
        ['Low', formatNumber(r.counts.low), 'keep an eye'],
        ['Estimated rupee impact', short(r.impact), 'excess fuel, cost rise, idle fixed cost, repairs, over budget'],
      ]);
      const types = [...new Set(r.alerts.map((a) => a.type))];
      const byType = types.map((ty) => ({ label: ty, value: r.alerts.filter((a) => a.type === ty).length })).sort((a, b) => b.value - a.value);
      const rows = r.alerts.map((a) => h('tr', {},
        td(h('span', { class: `pill ${sev[a.severity][0]}` }, sev[a.severity][1])), td(h('b', {}, a.type)), td(a.vehicle || '—'),
        td([h('div', {}, a.problem), h('div', { class: 's' }, `Action: ${a.action}`)]),
        td(a.impact === null ? h('span', { class: 's' }, '—') : short(a.impact), true)));
      const csv = h('button', { class: 'btn', onclick: () => downloadCsv(`otms-alerts-${r.from}-to-${r.to}.csv`, ['severity', 'type', 'vehicle', 'problem', 'action', 'impact', 'due'], r.alerts) }, 'Export CSV');
      return [tileBox,
        byType.length ? h('div', { class: 'chart-grid' }, chartCard('Alerts by type', `${formatNumber(r.alerts.length)} in all`, hBars({ rows: byType, format: (v) => formatNumber(v), color: C.s3 }))) : null,
        h('div', { class: 'tbl-tools' }, h('h2', { class: 'sec-title grow' }, 'Alerts', h('small', {}, ` ${formatNumber(r.alerts.length)} · highest first`)), csv),
        table([['Level'], ['Alert'], ['Vehicle / driver'], ['What is wrong and what to do'], ['Impact', 1]], rows)];
    },
  });
}

// ---------------------------------------------------------------- Driver scorecard
export async function renderDrivers(outlet) {
  await periodScreen(outlet, {
    name: 'Driver Scorecard',
    note: 'Score out of 100: on-time arrivals 35 · days driven ÷ rostered days 30 · cleaning OK 20 · no accident 10 · alcohol check passed 5 (a part with no data is left out and the rest scaled). Rostered days = the month\'s working days set in Reports › Cleaning amount, else every day except Sundays. Overtime is approved, after the daily cap.',
    draw: async (state) => {
      const r = await api.get(`/api/v1/reports/drivers?${qs(state)}`);
      const scoreTag = (s) => (s === null ? na() : h('span', { class: `score ${s >= 80 ? 'good' : s >= 60 ? 'warn' : 'bad'}` }, String(s)));
      const scored = r.rows.filter((d) => d.score !== null);
      const avg = scored.length ? Math.round(scored.reduce((s, d) => s + d.score, 0) / scored.length) : null;
      const on = r.rows.reduce((s, d) => s + d.onTime, 0); const late = r.rows.reduce((s, d) => s + d.late, 0);
      const tileBox = h('div', { class: 'tiles' });
      tiles(tileBox, [
        ['Drivers', formatNumber(r.rows.length), `${formatNumber(r.rosteredDays)} rostered days`],
        ['Average score', avg === null ? na() : scoreTag(avg), 'out of 100'],
        ['On-time arrivals', on + late ? `${formatNumber(Math.round((on / (on + late)) * 1000) / 10)}%` : na(), 'all drivers'],
        ['Accidents', formatNumber(r.rows.reduce((s, d) => s + d.accidents, 0)), 'in this period'],
      ]);
      const top = scored.slice(0, 12);
      const chart = top.length ? h('div', { class: 'chart-grid' }, chartCard('Scores', 'highest first',
        hBars({ rows: top.map((d) => ({ label: d.Driver_Name, value: d.score, color: d.score >= 80 ? C.good : d.score >= 60 ? C.s1 : C.bad })), format: (v) => formatNumber(v) }),
        { legend: [['80 and above', C.good], ['60–79', C.s1], ['Below 60', C.bad]] })) : null;
      const rows = r.rows.map((d) => h('tr', {},
        td([h('b', {}, d.Driver_Name), d.inMaster ? null : h('span', { class: 'pill muted' }, 'not in master')]), td(d.Employee_ID || '—'), td(d.joiningDate ? [formatDate(d.joiningDate), h('div', { class: 's' }, d.experience || experience(d.joiningDate))] : '—'), td(scoreTag(d.score)),
        td(plain(d.daysDriven), true), td(or(d.utilization, pct), true), td(plain(d.trips), true), td(plain(d.km), true),
        td(or(d.onTimePct, pct), true), td(or(d.cleanPct, pct), true), td(d.alcoholFail ? h('span', { class: 'status-red' }, String(d.alcoholFail)) : '0', true),
        td(plain(d.accidents), true), td(d.overtime ? rs(d.overtime) : '—', true), td(d.food ? rs(d.food) : '—', true)));
      const csv = h('button', { class: 'btn', onclick: () => downloadCsv(`otms-driver-scorecard-${r.from}-to-${r.to}.csv`, ['Driver_Name', 'Employee_ID', 'joiningDate', 'experience', 'score', 'daysDriven', 'utilization', 'trips', 'km', 'passengers', 'onTime', 'late', 'onTimePct', 'checks', 'cleanPct', 'alcoholFail', 'uniformPct', 'accidents', 'accidentCost', 'overtime', 'food'], r.rows) }, 'Export CSV');
      return [tileBox, chart,
        h('div', { class: 'tbl-tools' }, h('h2', { class: 'sec-title grow' }, 'Driver performance', h('small', {}, ' highest score first')), csv),
        table([['Driver'], ['Emp no'], ['Joined · experience at Otto'], ['Score'], ['Days driven', 1], ['Utilization', 1], ['Trips', 1], ['KM', 1], ['On time', 1], ['Cleaning OK', 1], ['Alcohol fails', 1], ['Accidents', 1], ['Overtime', 1], ['Food', 1]], rows)];
    },
  });
}

// ---------------------------------------------------------------- Budget vs actual
export async function renderBudget(outlet) {
  await periodScreen(outlet, {
    name: 'Budget vs Actual',
    extraFilters: filterSelects(['branch']),
    note: 'Budgets are entered in Reports › Budgets (month, branch, category). A part month gets the same part of its budget. Variance % = (actual − budget) ÷ budget × 100; red = over budget.',
    draw: async (state) => {
      const r = await api.get(`/api/v1/reports/mis?${qs(state)}`);
      fillFilters(outlet, r.options);
      const bud = r.budget;
      if (!bud.some((b) => b.budget)) return [h('div', { class: 'card' }, h('p', { class: 'empty' }, 'No budgets for this period yet. Add them in Reports › Budgets – one line per month and category (and branch, if you use branches).'))];
      const cats = [...new Set(bud.filter((b) => b.budget).map((b) => b.category))];
      const sumBy = (c, f) => bud.filter((b) => b.category === c).reduce((s, b) => s + (b[f] || 0), 0);
      const tb = sumBy('Overall', 'budget') || cats.filter((c) => c !== 'Overall').reduce((s, c) => s + sumBy(c, 'budget'), 0);
      const ta = sumBy('Overall', 'budget') ? r.kpis.overallCost.value : cats.filter((c) => c !== 'Overall').reduce((s, c) => s + sumBy(c, 'actual'), 0);
      const cls = ta > tb ? 'delta bad' : 'delta good';
      const tileBox = h('div', { class: 'tiles kpi-hero' },
        kpi('Budget', short(tb)), kpi('Actual', short(ta)),
        kpi('Variance', h('span', { class: cls, title: inrFull(ta - tb) }, inrShort(ta - tb))),
        kpi('Variance %', tb ? h('span', { class: cls }, `${formatNumber(Math.round(((ta - tb) / tb) * 1000) / 10)}%`) : na()));
      const chart = chartCard('Budget vs actual by category', '', groupedColumns({ labels: cats, series: [{ name: 'Budget', color: C.s3, values: cats.map((c) => sumBy(c, 'budget')) }, { name: 'Actual', color: C.s1, values: cats.map((c) => sumBy(c, 'actual')) }], format: inrShort }), { legend: [['Budget', C.s3], ['Actual', C.s1]], wide: true });
      const rows = bud.map((b) => h('tr', {}, td(monthName(b.month)), td(h('b', {}, b.category)), td(b.budget ? rs(b.budget) : '—', true), td(rs(b.actual), true),
        td(b.variance === null ? '—' : h('span', { class: b.variance > 0 ? 'delta bad' : 'delta good' }, rs(b.variance)), true), td(or(b.variancePct, pct), true)));
      return [tileBox, h('div', { class: 'chart-grid' }, chart),
        h('div', { class: 'tbl-tools' }, h('h2', { class: 'sec-title grow' }, 'By month and category'), h('button', { class: 'btn', onclick: () => downloadCsv(`otms-budget-vs-actual-${r.from}-to-${r.to}.csv`, ['month', 'category', 'budget', 'actual', 'variance', 'variancePct'], bud) }, 'Export CSV')),
        table([['Month'], ['Category'], ['Budget', 1], ['Actual', 1], ['Variance', 1], ['Variance %', 1]], rows)];
    },
  });
}

// ---------------------------------------------------------------- Tyres
export async function renderTyreReport(outlet) {
  const r = await api.get('/api/v1/reports/tyres');
  const tileBox = h('div', { class: 'tiles' });
  tiles(tileBox, [
    ['Tyres in the register', formatNumber(r.totals.tyres), `${formatNumber(r.totals.inUse)} in use`],
    ['Tyre cost', short(r.totals.cost), 'tyre + retread'],
    ['Tyre cost per KM', r.totals.costPerKm === null ? na() : `₹${r.totals.costPerKm}`, 'all tyres with KM'],
    ['Brands', formatNumber(r.brands.length), 'with KM run'],
  ]);
  const chart = r.brands.length ? h('div', { class: 'chart-grid' }, chartCard('Cost per KM by brand', 'lowest first', hBars({ rows: r.brands.map((b) => ({ label: b.brand, value: b.costPerKm, color: C.s3 })), format: (v) => `₹${v}` }))) : null;
  const rows = r.rows.map((t) => h('tr', {}, td(h('b', {}, t.Serial_No)), td(t.Brand || '—'), td(t.Vehicle_No || '—'), td(t.Position || '—'), td(t.Status || '—'),
    td(t.fitted ? formatDate(t.fitted) : '—'), td(t.fittedKm === null ? '—' : plain(t.fittedKm), true), td(t.endKm === null ? '—' : plain(t.endKm), true),
    td(t.km === null ? na() : plain(t.km), true), td(plain(t.retreads), true), td(rs(t.cost), true), td(t.costPerKm === null ? na() : `₹${t.costPerKm}`, true)));
  mount(outlet, tileBox, chart,
    h('div', { class: 'tbl-tools' }, h('h2', { class: 'sec-title grow' }, 'Tyre life and cost per KM', h('small', {}, ' KM run = removed KM, or the vehicle\'s latest KM, − fitted KM')),
      h('button', { class: 'btn', onclick: () => downloadCsv('otms-tyres.csv', ['Serial_No', 'Brand', 'Vehicle_No', 'Position', 'Status', 'fitted', 'fittedKm', 'endKm', 'km', 'retreads', 'cost', 'costPerKm'], r.rows) }, 'Export CSV')),
    table([['Serial no'], ['Brand'], ['Vehicle'], ['Position'], ['Status'], ['Fitted'], ['Fitted KM', 1], ['KM now / removed', 1], ['KM run', 1], ['Retreads', 1], ['Cost', 1], ['₹ / KM', 1]], rows),
    h('p', { class: 'note' }, 'Tyres are entered in Expenses › Tyres. Tyre cost per KM = (tyre cost + retread cost) ÷ KM run by the tyre.'));
}

// ---------------------------------------------------------------- Compliance
export async function renderCompliance(outlet) {
  const r = await api.get('/api/v1/reports/compliance?days=30');
  const pillFor = (x) => {
    if (x.state === 'na') return h('span', { class: 'pill muted' }, 'N/A');
    if (x.state === 'missing') return h('span', { class: 's' }, 'No date');
    const cls = x.state === 'expired' ? 'bad' : x.state === 'soon' ? 'warn' : 'good';
    return h('span', {}, formatDate(x.date), h('div', {}, h('span', { class: `pill ${cls}` }, x.state === 'expired' ? 'Expired' : x.state === 'soon' ? `${x.days} days left` : 'Valid')));
  };
  const tileBox = h('div', { class: 'tiles' });
  tiles(tileBox, [
    ['Expired', h('span', { class: r.counts.expired ? 'delta bad' : '' }, formatNumber(r.counts.expired)), 'renew now'],
    ['Expiring in 30 days', formatNumber(r.counts.soon), 'start renewal'],
    ['Valid', formatNumber(r.counts.valid), 'documents and licences'],
    ['No date', formatNumber(r.counts.missing), 'fill in the Otto Reminder Sheet'],
  ]);
  const order = { expired: 0, soon: 1, missing: 2, valid: 3, na: 4 };
  const worst = (v) => Math.min(...Object.values(v.docs).map((x) => order[x.state]));
  const vRows = r.vehicles.slice().sort((a, b) => worst(a) - worst(b)).map((v) => h('tr', {}, td(h('b', {}, v.Vehicle_No)), td(v.Vehicle_Type || '—'), ...r.documents.map((d) => td(pillFor(v.docs[d])))));
  const dRows = r.drivers.slice().sort((a, b) => order[a.state] - order[b.state]).map((d) => h('tr', {}, td(h('b', {}, d.Driver_Name)), td(d.License_No || '—'), td(pillFor(d))));
  mount(outlet, tileBox,
    h('h2', { class: 'sec-title' }, 'Vehicle documents', h('small', {}, ' most urgent first')),
    table([['Vehicle'], ['Type'], ...r.documents.map((d) => [d])], vRows),
    h('h2', { class: 'sec-title' }, 'Driving licences'),
    table([['Driver'], ['Licence no'], ['Expiry']], dRows),
    h('p', { class: 'note' }, 'Dates come from the Otto Reminder Sheet (synced every morning) and the vehicle / driver masters. "22-Jun-2099" there means not applicable.'));
}
