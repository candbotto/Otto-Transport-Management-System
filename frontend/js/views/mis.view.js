import { h, mount, formatNumber, formatDate } from '../core/dom.js';
import { api } from '../core/api.js';
import { dialog } from '../core/dialog.js';
import { tiles, downloadCsv, toast } from './expense.parts.js';
import { insights } from '../core/mis.insights.js';
import { auth } from '../core/auth.js';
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

// 29 Dec 2026: where the driver salary in these figures comes from (salary registers, an estimate, or the driver master).
function salaryNote(r) {
  const b = r.salaryBasis;
  if (!b || r.filtered || !(b.earned.length || b.estimated.length || b.master.length)) return null;
  const name = (ym) => new Date(`${ym}-01T00:00:00Z`).toLocaleDateString('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' });
  const list = (a) => (a.length > 3 ? `${name(a[0])} – ${name(a[a.length - 1])} (${a.length} months)` : a.map(name).join(', '));
  const parts = [];
  if (b.earned.length) parts.push(`earned gross from the salary registers for ${list(b.earned)}`);
  if (b.estimated.length) parts.push(`${list(b.estimated)} estimated from each driver's latest fixed gross (register not uploaded yet)`);
  if (b.master.length) parts.push(`${list(b.master)} from the monthly salary in Masters › Drivers`);
  const total = r.kpis.driverSalary ? ` · ${inrShort(r.kpis.driverSalary.value)} in this period` : '';
  return h('p', { class: 'note salary-note' }, h('b', {}, 'Driver salary: '), `${parts.join('; ')}${total}. OT and food are counted separately.`);
}

// ---------------------------------------------------------------- Fleet MIS
export async function renderMis(outlet) {
  await periodScreen(outlet, {
    name: 'Fleet MIS',
    extraFilters: filterSelects(),
    note: 'Operating cost = fuel (incl. AdBlue) + maintenance + tyres fitted + tolls + food allowance + approved overtime (after the daily cap) + accidents (net of settled claims) + other variable expenses. Fixed cost = EMI + insurance, road tax and permit (yearly ÷ 12, or spread over the months entered) + driver salary and benefits; part months by days. Overall = fixed + operating. Employee cost = salary + benefits + overtime + food + driver allowances – part of the overall cost, not added again. Per KM = cost ÷ trip KM; fleet figures are totals ÷ totals. KM per litre = KM between fuel fills by the odometer on the bills ÷ their litres (trip KM only when a vehicle has no odometer readings); full-tank KM per litre = KM between two full fills ÷ litres added. Targets come from Reports › Budgets and the vehicle master (target KM, benchmark KM per litre). Click a vehicle to see its entries. N/A = the base is zero or the input is not filled yet.',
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
        gauge({ label: 'KM per litre vs benchmark', value: kmplPct === null ? null : Math.round(kmplPct * 10) / 10, max: 120, target: 100, sub: k.kmpl.value === null ? 'No odometer readings on fuel bills yet' : `${k.kmpl.value} vs ${k.benchmarkKmpl.value ?? '—'} KM/L` }),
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

      if (state.openVehicle) { // a link for one vehicle (Ask OTMS): show its entries once
        const want = state.openVehicle; delete state.openVehicle;
        const v = r.vehicles.find((x) => x.Vehicle_ID === want);
        if (v) setTimeout(() => openVehicle(v, state), 300);
      }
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
          'costPerKm', 'operatingPerKm', 'costPerTrip', 'kmpl', 'fullTankKmpl', 'benchmark', 'expectedLitres', 'excessLitres', 'excessCost', 'dayUtilization', 'kmUtilization', 'deadKmPct', 'repairDays', 'availability'], r.vehicles) }, 'Export');
      const bar = (part, whole) => h('span', { class: 'bar', 'aria-hidden': 'true' }, h('i', { style: { width: `${whole > 0 ? Math.max(0, Math.min(100, (part / whole) * 100)) : 0}%` } }));
      const inputs = table([['Input'], ['Where to fill'], ['Filled', 1], [''], ['Completes']],
        r.inputs.map((i) => h('tr', {}, td(h('b', {}, i.field)), td(i.where), td(i.of === null ? formatNumber(i.filled) : `${formatNumber(i.filled)} of ${formatNumber(i.of)}`, true), h('td', { class: 'bar-cell' }, i.of === null ? null : bar(i.filled, i.of)), td(h('span', { class: 's' }, i.needed)))));

      // 28 Dec 2026: fills whose odometer cannot be used (no reading, lower than before, a jump over 1,500 KM).
      const odo = r.odometerChecks || [];
      const kmTxt = (n) => (n === null || n === undefined ? '—' : formatNumber(n));
      const odoTable = table([['Vehicle'], ['Date'], ['Fuel ID'], ['Bill'], ['Litres', 1], ['Fill before', 1], ['This fill', 1], ['What to check']],
        odo.map((c) => h('tr', {}, td(h('b', {}, c.Vehicle_No)), td(formatDate(c.date)), td(c.id), td(c.bill || '—'), td(plain(c.litres), true),
          td(c.previous === null ? '—' : [kmTxt(c.previous), h('div', { class: 's' }, formatDate(c.previousDate))], true), td(kmTxt(c.reading), true), td(c.finding))));
      const odoCsv = h('button', { class: 'btn', onclick: () => downloadCsv(`otms-odometer-to-check-${r.from}-to-${r.to}.csv`, ['Vehicle_No', 'date', 'id', 'bill', 'litres', 'previousDate', 'previous', 'reading', 'finding'], odo) }, 'Export');

      const packBtn = h('button', { class: 'btn primary', type: 'button', title: '3 slides for the MD: cost, fleet performance, leakages with C&B recommendations – for the period chosen above' }, 'MIS presentation – 3 slides (PPT)');
      packBtn.addEventListener('click', async () => {
        packBtn.disabled = true; const label = packBtn.textContent; packBtn.textContent = 'Making the slides…';
        try {
          const p = await api.get(`/api/v1/reports/mis-pack?from=${r.from}&to=${r.to}`);
          const { downloadDeck } = await import('./mis.deck.js');
          await downloadDeck(r, p, (auth.user || {}).displayName || '');
          toast('Presentation saved – open it from your downloads');
        } catch (err) { toast(err.message, 'bad'); } finally { packBtn.disabled = false; packBtn.textContent = label; }
      });
      return [
        h('div', { class: 'tbl-tools' }, h('p', { class: 's grow' }, `Compared with ${formatDate(r.previous.from)} – ${formatDate(r.previous.to)}.`, r.scope ? h('span', { class: 'scope-note' }, ` Counted: ${r.scope.label} of ${r.scope.of}.`) : null), packBtn),
        r.filtered ? h('p', { class: 'status filtered-note' }, 'Filtered: costs not linked to a vehicle (driver salaries, food / overtime / expenses without a vehicle) are left out.') : null,
        hero, salaryNote(r), changes(k), gauges, small, monthTable(r.trend, r.to),
        h('div', { class: 'chart-grid' }, trendChart, catChart, budgetChart, topChart, kmplChart, dailyChart),
        h('div', { class: 'tbl-tools' }, h('h2', { class: 'sec-title grow' }, 'Vehicle-wise cost, mileage and utilization', h('small', {}, ' highest overall cost first · click a vehicle for its entries')), csv),
        vehicles,
        odo.length ? h('div', { class: 'tbl-tools' }, h('h2', { class: 'sec-title grow' }, 'Odometer to check', h('small', {}, ` ${formatNumber(odo.length)} fuel fill${odo.length === 1 ? '' : 's'} left out of KM per litre · correct them in Daily Entry › Fuel`)), odoCsv) : null,
        odo.length ? odoTable : null,
        h('h2', { class: 'sec-title' }, 'Figures waiting for data', h('small', {}, ' fill these and the N/A figures appear')),
        h('div', { class: 'mis-inputs' }, inputs),
      ];
    },
  });
}

// ---------------------------------------------------------------- What changed / month by month (26 Dec 2026)
/** What moved against the last period, worst first, each with where to improve. */
function changes(k) {
  const list = insights(k, { money: inrShort, perKm, num: (v) => formatNumber(Math.round(v)) });
  return h('div', { class: 'card mis-changes' }, h('h2', {}, 'What changed vs last period', h('small', {}, ' and where to improve')),
    list.length ? h('ul', { class: 'chg-list' }, list.map((x) => h('li', { class: x.tone },
      h('span', { class: `chg-ico ${x.tone}` }, x.tone === 'bad' ? '▲' : '✓'), h('b', {}, x.text), h('div', { class: 's' }, x.hint))))
      : h('p', { class: 's' }, 'No big change against the last period (or no figures for it yet).'));
}
/** Last 6 months with ▲ / ▼ against the month before. */
function monthTable(trend, to = '') {
  const m6 = (trend || []).slice(-6);
  if (m6.length < 2) return null;
  const last = m6[m6.length - 1].month;
  const end = new Date(Date.UTC(Number(last.slice(0, 4)), Number(last.slice(5, 7)), 0)).toISOString().slice(0, 10);
  const part = to.startsWith(last) && to < end ? ` · ${monthName(last)} only up to ${formatDate(to)}` : '';
  const arrow = (now, before, lower) => {
    if (now === null || now === undefined || !before) return h('span', { class: 's' }, '—');
    const c = Math.round(((now - before) / Math.abs(before)) * 1000) / 10;
    const worse = lower ? c > 0 : c < 0;
    return h('span', { class: `delta ${c === 0 ? '' : worse ? 'bad' : 'good'}` }, `${c > 0 ? '▲' : c < 0 ? '▼' : '='} ${formatNumber(Math.abs(c))}%`);
  };
  const rows = [['Overall cost', (m) => m.overall, rs, true], ['Operating cost', (m) => m.operating, rs, true], ['Fixed cost', (m) => m.fixed, rs, true],
    ['Cost per KM', (m) => m.costPerKm, (v) => or(v, perKm), true], ['Total KM', (m) => m.km, plain, false], ['KM per litre', (m) => m.kmpl, (v) => or(v, plain), false]];
  return h('div', { class: 'card' }, h('h2', {}, 'Month by month', h('small', {}, ` last 6 months · ▲ / ▼ against the month before (red = worse, green = better)${part}`)),
    h('div', { class: 'tbl-wrap' }, table([['Measure'], ...m6.map((m) => [monthName(m.month), 1])],
      rows.map(([label, f, fmt, lower]) => h('tr', {}, td(h('b', {}, label)), ...m6.map((m, i) => td(h('div', {}, fmt(f(m)), i ? h('div', {}, arrow(f(m), f(m6[i - 1]), lower)) : null), true)))))));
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
      const csv = h('button', { class: 'btn', onclick: () => downloadCsv(`otms-alerts-${r.from}-to-${r.to}.csv`, ['severity', 'type', 'vehicle', 'problem', 'action', 'impact', 'due'], r.alerts) }, 'Export');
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
      const csv = h('button', { class: 'btn', onclick: () => downloadCsv(`otms-driver-scorecard-${r.from}-to-${r.to}.csv`, ['Driver_Name', 'Employee_ID', 'joiningDate', 'experience', 'score', 'daysDriven', 'utilization', 'trips', 'km', 'passengers', 'onTime', 'late', 'onTimePct', 'checks', 'cleanPct', 'alcoholFail', 'uniformPct', 'accidents', 'accidentCost', 'overtime', 'food'], r.rows) }, 'Export');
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
        h('div', { class: 'tbl-tools' }, h('h2', { class: 'sec-title grow' }, 'By month and category'), h('button', { class: 'btn', onclick: () => downloadCsv(`otms-budget-vs-actual-${r.from}-to-${r.to}.csv`, ['month', 'category', 'budget', 'actual', 'variance', 'variancePct'], bud) }, 'Export')),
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
      h('button', { class: 'btn', onclick: () => downloadCsv('otms-tyres.csv', ['Serial_No', 'Brand', 'Vehicle_No', 'Position', 'Status', 'fitted', 'fittedKm', 'endKm', 'km', 'retreads', 'cost', 'costPerKm'], r.rows) }, 'Export')),
    table([['Serial no'], ['Brand'], ['Vehicle'], ['Position'], ['Status'], ['Fitted'], ['Fitted KM', 1], ['KM now / removed', 1], ['KM run', 1], ['Retreads', 1], ['Cost', 1], ['₹ / KM', 1]], rows),
    h('p', { class: 'note' }, 'Tyres are entered in Monthly Bills › Tyres. Tyre cost per KM = (tyre cost + retread cost) ÷ KM run by the tyre.'));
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
