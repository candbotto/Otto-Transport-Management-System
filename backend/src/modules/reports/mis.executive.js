'use strict';

/**
 * Executive Fleet MIS (29 Dec 2026) – the MD / client MD / CFO view of Fleet MIS:
 *   KPI cards (current · previous · variance · variance % · favourable / unfavourable · formula hint),
 *   expense analysis (5 groups with contribution %), cost drivers (verified findings vs possible causes) and the
 *   cost leakage table with the C&B recommendation and a priority.
 * Pure: takes the two computed periods and the period's records; no sheet access.
 *
 * Basis: expenses are the amounts entered in OTMS (submitted); overtime counts approved entries only (after the
 * daily cap). Pending and rejected amounts are reported separately (`basis`).
 * Variance = current − previous; variance % = variance ÷ previous × 100 (N/A when previous is 0 or missing).
 */
const r2 = (v) => (v === null || v === undefined || !Number.isFinite(v) ? null : Math.round(v * 100) / 100);
const ratio = (a, b) => (a === null || a === undefined || !b ? null : a / b);
const sum = (list, f) => list.reduce((t, x) => t + (Number(f(x)) || 0), 0);

/** better: 'lower' (a cost), 'higher' (efficiency) or 'neutral' (a volume – more is not good or bad by itself). */
function compare(cur, prev, better) {
  // Zero or missing previous value (or current) → N/A: no fair comparison.
  const diff = cur === null || cur === undefined || prev === null || prev === undefined || prev === 0 ? null : r2(cur - prev);
  const pct = diff === null ? null : r2((diff / Math.abs(prev)) * 100);
  let tone = 'neutral';
  if (diff !== null && Math.abs(diff) > 1e-9 && better !== 'neutral') tone = (better === 'lower' ? diff < 0 : diff > 0) ? 'good' : 'bad';
  return { cur: r2(cur), prev: r2(prev), diff, pct, dir: diff === null ? '' : diff > 0 ? 'up' : diff < 0 ? 'down' : 'flat', tone };
}

/** Expense groups shown to management, from Fleet MIS categories (nothing counted twice). */
const GROUPS = [
  ['Fuel', ['Fuel', 'AdBlue'], 'Diesel / petrol / LPG + AdBlue fills'],
  ['Maintenance', ['Maintenance', 'Tyres'], 'Maintenance bills + tyres (cost + retread)'],
  ['FASTag', ['Tolls'], 'Tolls + corrections + tag fees'],
  ['Food / halt', ['Food allowance'], 'Driver food and halt allowance'],
  ['Other operating', ['Overtime', 'Accidents', 'Other variable'], 'Approved overtime + accidents (net of claims) + other variable'],
];

function buildExecutive({ cur, prev, curRange, prevRange, partial, records, alerts = [], basis = null }) {
  const k = cur.kpis; const p = prev.kpis;
  const groupAmt = (c, names) => names.reduce((t, n) => t + (c.cat[n] || 0), 0);
  const fuelC = groupAmt(cur, ['Fuel', 'AdBlue']); const fuelP = groupAmt(prev, ['Fuel', 'AdBlue']);
  const mntC = groupAmt(cur, ['Maintenance', 'Tyres']); const mntP = groupAmt(prev, ['Maintenance', 'Tyres']);
  const tagC = cur.cat.Tolls || 0; const tagP = prev.cat.Tolls || 0;

  const card = (key, label, group, unit, better, c, pv, hint, na = '') => ({ key, label, group, unit, better, hint, na: c === null ? na : '', ...compare(c, pv, better) });
  const kpis = [
    card('operatingCost', 'Total fleet operating cost', 'financial', 'inr', 'lower', k.operatingCost, p.operatingCost, 'Fuel + Maintenance + Tyres + FASTag + Food + Approved OT + Accidents + Other variable'),
    card('overallCost', 'Total fleet cost (incl. fixed)', 'financial', 'inr', 'lower', k.overallCost, p.overallCost, 'Operating cost + driver salary + EMI + insurance, tax, permit'),
    card('costPerKm', 'Operating cost per KM', 'financial', 'perkm', 'lower', r2(ratio(k.operatingCost, k.totalKm)), r2(ratio(p.operatingCost, p.totalKm)), 'Total fleet operating cost ÷ total KM travelled', 'No trip KM in the period'),
    // 29 Dec 2026 (owner): per employee = employees travelled on trips (Trip_Transactions › Employees_Travelled).
    card('costPerEmployee', 'Operating cost per employee travelled', 'financial', 'inr', 'lower', r2(ratio(k.operatingCost, k.passengers)), r2(ratio(p.operatingCost, p.passengers)),
      'Total fleet operating cost ÷ employees travelled (sum of Employees Travelled in trips)', 'Employees Travelled not entered on trips'),
    card('fuelPerKm', 'Fuel cost per KM', 'financial', 'perkm', 'lower', r2(ratio(fuelC, k.totalKm)), r2(ratio(fuelP, p.totalKm)), 'Total fuel expense ÷ total KM travelled', 'No trip KM in the period'),
    card('maintPerKm', 'Maintenance cost per KM', 'financial', 'perkm', 'lower', r2(ratio(mntC, k.totalKm)), r2(ratio(mntP, p.totalKm)), 'Maintenance + tyres ÷ total KM travelled', 'No trip KM in the period'),
    card('fastagPerKm', 'FASTag cost per KM', 'financial', 'perkm', 'lower', r2(ratio(tagC, k.totalKm)), r2(ratio(tagP, p.totalKm)), 'Total FASTag expense ÷ total KM travelled', 'No trip KM in the period'),
    card('totalKm', 'Total distance travelled', 'operational', 'km', 'neutral', k.totalKm, p.totalKm, 'Sum of trip KM (closing KM − opening KM)'),
    card('fuelLitres', 'Total fuel consumption', 'operational', 'litre', 'neutral', k.fuelLitres, p.fuelLitres, 'Sum of diesel / petrol / LPG litres'),
    // 29 Dec 2026: odometer KM between fills ÷ litres, whole fleet (weighted). Trip KM ÷ litres gave wrong figures
    // (e.g. 1.99) whenever trips or fills were not fully entered for the month.
    card('kmpl', 'Overall fleet KMPL', 'operational', 'kmpl', 'higher', k.kmpl, p.kmpl, 'Odometer KM between fills ÷ litres, whole fleet (weighted, not an average of vehicles)', 'No fills with odometer readings in the period'),
    card('utilization', 'Vehicle utilization %', 'operational', 'pct', 'higher', k.dayUtilization, p.dayUtilization, 'Days with a trip ÷ available vehicle days (days − workshop days) × 100', 'No active vehicle'),
    card('availability', 'Fleet availability %', 'operational', 'pct', 'higher', k.availability, p.availability, 'Available vehicle days ÷ total vehicle days × 100', 'Workshop in / out dates not entered'),
  ];

  // ---- Data completeness (29 Dec 2026): a module with nothing entered for the period (or entered only part of it)
  // is shown as "not entered yet" – never as ₹0 / −100% favourable.
  const addD = (d, n) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  const dates = {
    Fuel: (records.Fu || []).map((x) => x.d),
    Maintenance: [...(records.M || []).filter((x) => !x.shared).map((x) => x.d), ...(records.Ty || []).map((x) => x.fitted).filter(Boolean)],
    FASTag: (records.G || []).map((x) => x.d),
    'Food / halt': (records.Fo || []).map((x) => x.d),
    'Other operating': [...(records.O || []).map((x) => x.d), ...(records.A || []).map((x) => x.d)],
  };
  const fmtD = (d) => { const [y, m, dd] = d.split('-'); return `${Number(dd)} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m) - 1]} ${y}`; };
  function completeness(name) {
    const all = (dates[name] || []).filter(Boolean);
    if (!all.length) return null; // never used – nothing to say
    const inCur = all.filter((d) => d >= curRange.from && d <= curRange.to);
    const before = all.filter((d) => d < curRange.from);
    const lastCur = inCur.reduce((m, d) => (d > m ? d : m), '');
    const lastAll = all.filter((d) => d <= curRange.to).reduce((m, d) => (d > m ? d : m), '');
    if (!inCur.length && before.length) return { status: 'missing', note: `Not entered yet – last entry ${fmtD(lastAll)}` };
    if (inCur.length && lastCur < addD(curRange.to, -7)) return { status: 'partial', note: `Entered only up to ${fmtD(lastCur)}` };
    // Previous window misses entries dated just after it (e.g. bills dated on the last day of the month).
    const inPrev = all.filter((d) => d >= prevRange.from && d <= prevRange.to);
    const sameMonthAfter = all.filter((d) => d > prevRange.to && d.slice(0, 7) === prevRange.to.slice(0, 7));
    if (!inPrev.length && sameMonthAfter.length) return { status: 'prev', note: `Previous period has no entries – bills are dated ${fmtD(sameMonthAfter[0])}` };
    return null;
  }

  // ---- Expense analysis
  const totalC = k.operatingCost || 0;
  const NA = { diff: null, pct: null, dir: '', tone: 'neutral' };
  const expenses = GROUPS.map(([name, cats, hint]) => {
    const c = groupAmt(cur, cats); const pv = groupAmt(prev, cats);
    const gap = completeness(name);
    return { name, hint, share: totalC ? r2((c / totalC) * 100) : null, ...compare(c, pv, 'lower'), ...(gap ? { ...NA, gap: gap.status, gapNote: gap.note } : {}) };
  });
  const incomplete = expenses.filter((x) => x.gap).map((x) => ({ name: x.name, note: x.gapNote }));
  const expenseTotal = { name: 'Total operating cost', share: totalC ? 100 : null, ...compare(totalC, p.operatingCost || 0, 'lower'), ...(incomplete.length ? { ...NA, gap: 'incomplete', gapNote: 'Not comparable – some expenses not fully entered' } : {}) };
  // Cost KPIs that include an incomplete expense are not compared either.
  const fuelGap = expenses.find((x) => x.name === 'Fuel').gap;
  const touched = new Set(incomplete.length ? ['operatingCost', 'overallCost', 'costPerKm', 'costPerEmployee'] : []);
  if (fuelGap) { touched.add('fuelPerKm'); touched.add('fuelLitres'); }
  if (expenses.find((x) => x.name === 'Maintenance').gap) touched.add('maintPerKm');
  if (expenses.find((x) => x.name === 'FASTag').gap) touched.add('fastagPerKm');
  for (const c of kpis) if (touched.has(c.key)) Object.assign(c, NA, { gap: true, na: '' });

  // ---- Cost drivers
  const moved = expenses.filter((e) => e.diff);
  const up = moved.filter((e) => e.diff > 0).sort((a, b) => b.diff - a.diff);
  const down = moved.filter((e) => e.diff < 0).sort((a, b) => a.diff - b.diff);
  const largest = expenses.slice().sort((a, b) => (b.cur || 0) - (a.cur || 0))[0];
  const prevV = new Map(prev.vehicles.map((v) => [v.Vehicle_ID, v]));
  const parts = [['Fuel', (v) => v.fuel], ['Maintenance', (v) => v.maintenance + v.tyres], ['FASTag', (v) => v.tolls], ['Food', (v) => v.food], ['Other', (v) => v.overtime + v.accidents + v.otherVariable]];
  const vehicleMoves = cur.vehicles.map((v) => {
    const b = prevV.get(v.Vehicle_ID) || { operating: 0, fuel: 0, maintenance: 0, tyres: 0, tolls: 0, food: 0, overtime: 0, accidents: 0, otherVariable: 0 };
    const top = parts.map(([n, f]) => [n, f(v) - f(b)]).sort((x, y) => Math.abs(y[1]) - Math.abs(x[1]))[0];
    return { vehicle: v.Vehicle_No, cur: v.operating, prev: b.operating, diff: r2(v.operating - b.operating), mainPart: top && Math.abs(top[1]) > 0 ? top[0] : '', mainDiff: top ? r2(top[1]) : 0 };
  }).filter((x) => x.diff > 0).sort((a, b) => b.diff - a.diff).slice(0, 5);

  const { from, to } = curRange;
  const inP = (d) => d >= from && d <= to;
  const vNo = new Map(cur.vehicles.map((v) => [String(v.Vehicle_ID).toUpperCase(), v.Vehicle_No]));
  (records.vehicles || []).forEach((v) => { if (!vNo.has(String(v.Vehicle_ID).toUpperCase())) vNo.set(String(v.Vehicle_ID).toUpperCase(), v.Vehicle_No); });
  const no = (id) => vNo.get(String(id || '').toUpperCase()) || id;
  const pl = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const list3 = (a) => (a.length > 3 ? `${a.slice(0, 3).join(', ')} +${a.length - 3}` : a.join(', '));
  const byType = (t) => alerts.filter((a) => a.type === t);
  const impactOf = (t) => r2(sum(byType(t), (a) => (a.impact > 0 ? a.impact : 0)));

  // Facts from the period's records
  const bills = new Map(); for (const m of records.M.filter((x) => inP(x.d) && x.v && !x.shared)) bills.set(m.v, (bills.get(m.v) || 0) + 1);
  const frequent = [...bills].filter(([, n]) => n >= 3).map(([v, n]) => `${no(v)} (${n})`);
  const brk = new Map(); for (const b of (records.breakdowns || []).filter((x) => inP(x.d) && x.v)) brk.set(b.v, (brk.get(b.v) || 0) + 1);
  const repeatBrk = [...brk].filter(([, n]) => n >= 2).map(([v, n]) => `${no(v)} (${n})`);
  const tripDays = new Set(records.T.filter((t) => inP(t.d)).map((t) => `${t.v}|${t.d}`));
  const tolls = records.G.filter((g) => inP(g.d));
  const tollNoTrip = tolls.filter((g) => g.v && !tripDays.has(`${g.v}|${g.d}`));
  const fees = tolls.filter((g) => g.status && g.status !== 'Toll');
  const food = records.Fo.filter((f) => inP(f.d));
  const seenFood = new Map(); const dupFood = [];
  for (const f of food) { const key = `${f.driver || f.driverName.toUpperCase()}|${f.d}|${(f.purpose || '').toUpperCase()}`; if (f.driver || f.driverName) { if (seenFood.has(key)) dupFood.push(f); else seenFood.set(key, f); } }
  const foodNoTrip = food.filter((f) => f.v && !tripDays.has(`${f.v}|${f.d}`));
  const tyreNoKm = (records.Ty || []).filter((t) => t.fitted && t.fitted <= to && !(Number(t.Fitted_KM) > 0));
  const batteryTyre = records.M.filter((m) => inP(m.d) && !m.shared && /tyre|battery/i.test(m.cat));
  const btRepeat = new Map(); for (const m of batteryTyre) btRepeat.set(`${m.v}|${m.cat}`, (btRepeat.get(`${m.v}|${m.cat}`) || 0) + 1);
  const btRep = [...btRepeat].filter(([, n]) => n >= 2).map(([kk]) => `${no(kk.split('|')[0])} ${kk.split('|')[1].toLowerCase()}`);

  const verified = []; const investigate = [];
  if (k.excessFuelCost > 0) verified.push({ area: 'Fuel', text: `Excess fuel vs benchmark ₹${Math.round(k.excessFuelCost).toLocaleString('en-IN')}`, how: 'Litres used − KM ÷ benchmark KM/L, × rate' });
  if (byType('Low mileage').length) verified.push({ area: 'Fuel', text: `${byType('Low mileage').length} vehicles below mileage norm: ${list3(byType('Low mileage').map((a) => a.vehicle))}`, how: 'KM/L below benchmark, or 80% of the type average' });
  if (frequent.length) verified.push({ area: 'Maintenance', text: `3+ maintenance bills in the period: ${list3(frequent)}`, how: 'Count of bills per vehicle' });
  if (repeatBrk.length) verified.push({ area: 'Breakdowns', text: `Repeated breakdowns: ${list3(repeatBrk)}`, how: 'Breakdown events per vehicle (2 or more)' });
  if (k.dayUtilization !== null && k.dayUtilization < 85) verified.push({ area: 'Utilization', text: `Vehicles used ${k.dayUtilization}% of available days (target 85%)`, how: 'Days with a trip ÷ available days' });
  if (k.deadKmPct !== null && k.deadKmPct > 20) investigate.push({ area: 'Routes', text: `Dead KM ${k.deadKmPct}% – possible route inefficiency`, how: 'Empty KM ÷ total KM' });
  if (byType('Low mileage').length) investigate.push({ area: 'Fuel', text: 'Low KMPL may come from idling, route, load or pilferage – idling is not recorded in OTMS', how: 'Needs GPS / driver check' });
  if (up.length && up[0].name === 'Maintenance' && !frequent.length) investigate.push({ area: 'Maintenance', text: 'Maintenance rose without repeated bills – check bill rates and the work done', how: 'Bill-level review' });

  // ---- Leakage table (slide 3): area · gap · ₹ impact (null = to be validated) · evidence · recommendation · priority
  const leaks = [];
  const add = (area, gap, impact, evidence, rec) => leaks.push({ area, gap, impact: impact ? r2(impact) : null, evidence, rec });
  if (byType('Low mileage').length) add('Fuel efficiency', `${pl(byType('Low mileage').length, 'vehicle')} below KMPL norm (${list3(byType('Low mileage').map((a) => a.vehicle))})`, impactOf('Low mileage'), '(litres − KM ÷ norm KM/L) × rate', 'Full-tank fills only; weekly bunk bill vs odometer check per vehicle');
  if (byType('Over-fill').length) add('Fuel control', `${pl(byType('Over-fill').length, 'fill')} larger than the tank`, null, 'Fill litres > tank size in Vehicle Master', 'Verify bills with the bunk; credit / fuel-card fills only');
  if (byType('Idle vehicle').length) add('Vehicle utilization', `${pl(byType('Idle vehicle').length, 'vehicle')} idle beyond the limit (${list3(byType('Idle vehicle').map((a) => a.vehicle))})`, impactOf('Idle vehicle'), 'Fixed cost per day × idle days', 'Re-deploy through Bus allocation or release surplus vehicles');
  if (k.deadKmPct !== null && k.deadKmPct > 20) add('Route utilization', `Dead KM ${k.deadKmPct}% of KM`, impactOf('High dead KM'), 'Empty KM ÷ total KM', 'Re-plan routes and night parking near the first pick-up');
  if (byType('Repeat repair').length) add('Maintenance', `${pl(byType('Repeat repair').length, 'repeat repair')} within the limit`, impactOf('Repeat repair'), 'Same work twice on a vehicle', 'Root cause + warranty on the first job; 2 quotations above ₹10,000');
  if (frequent.length) add('Maintenance frequency', `3+ bills in the period: ${list3(frequent)}`, null, 'Bills per vehicle', 'Repair-or-replace review for these vehicles');
  if (repeatBrk.length) add('Breakdowns', `Repeated breakdowns: ${list3(repeatBrk)}`, null, 'Breakdown events (2+)', 'Preventive service on schedule; check the last repair');
  if (tollNoTrip.length) add('FASTag', `${pl(tollNoTrip.length, 'toll')} on days with no trip entered`, sum(tollNoTrip, (g) => g.amount), 'Toll date vs trip date per vehicle', 'Get the trip entered or recover the toll from the user');
  if (fees.length) add('FASTag', `${pl(fees.length, 'tag fee / correction', 'tag fees / corrections')}`, sum(fees, (g) => g.amount), 'Transactions other than Toll', 'Ask the bank to reverse wrong deductions');
  if (dupFood.length) add('Food / halt', `${pl(dupFood.length, 'repeat claim')} – same driver, date and purpose`, sum(dupFood, (f) => f.amount), 'Driver + date + purpose', 'Reject duplicates before the monthly bill');
  if (foodNoTrip.length) add('Food / halt', `${pl(foodNoTrip.length, 'food claim')} on days the vehicle had no trip`, null, 'Claim date vs trip date', 'Check the duty for those days before paying');
  if (btRep.length) add('Battery & tyre', `Repeated battery / tyre bills: ${list3(btRep)}`, null, 'Same category twice on a vehicle', 'Track serial numbers and warranty in the Tyre register');
  if (tyreNoKm.length) add('Battery & tyre', `${pl(tyreNoKm.length, 'tyre')} without fitted KM`, null, 'Tyre register', 'Enter fitted / removed KM – tyre life cannot be judged');
  const base = k.operatingCost || 0;
  for (const l of leaks) l.priority = l.impact && base && l.impact >= base * 0.01 ? 'High' : l.impact ? 'Medium' : /Fuel control|Breakdowns|FASTag/.test(l.area) ? 'Medium' : 'Low';
  const rank = { High: 0, Medium: 1, Low: 2 };
  leaks.sort((a, b) => rank[a.priority] - rank[b.priority] || (b.impact || 0) - (a.impact || 0));
  const leakTotal = r2(sum(leaks, (l) => l.impact || 0));

  // ---- One-line summaries (numbers only)
  const tc = expenseTotal;
  const money = (v) => `₹${Math.round(Math.abs(v)).toLocaleString('en-IN')}`;
  const summary = incomplete.length ? `Operating cost so far ${money(tc.cur)} – not comparable yet: ${incomplete.map((x) => `${x.name} (${x.note.replace(/^Not entered yet – /, '').replace(/^Entered only /, '')})`).join(', ')}.`
    : tc.diff === null ? 'No previous period to compare.'
    : `Operating cost ${money(tc.cur)} – ${tc.diff >= 0 ? 'up' : 'down'} ${money(tc.diff)} (${tc.pct === null ? 'N/A' : `${Math.abs(tc.pct)}%`}) vs ${money(tc.prev)}.`
      + (up[0] ? ` Biggest rise: ${up[0].name} +${money(up[0].diff)}.` : '') + (down[0] ? ` Biggest fall: ${down[0].name} −${money(down[0].diff)}.` : '');
  const insight = largest && largest.cur ? `${largest.name} is ${largest.share}% of operating cost${up[0] ? `; ${up[0].name} added ${money(up[0].diff)}` : ''}${vehicleMoves[0] ? `; top vehicle rise ${vehicleMoves[0].vehicle} +${money(vehicleMoves[0].diff)}${vehicleMoves[0].mainPart ? ` (${vehicleMoves[0].mainPart})` : ''}` : ''}.` : '';

  return {
    current: curRange, previous: prevRange, partial,
    comparable: partial ? `Month to date compared with the same ${partial} days of the previous month` : 'Full period compared with the previous period of the same length',
    basis, kpis, expenses, expenseTotal, incomplete,
    drivers: { up, down, largest: largest ? { name: largest.name, share: largest.share } : null, vehicles: vehicleMoves, verified, investigate },
    leaks, leakTotal, summary, insight,
  };
}

module.exports = { buildExecutive, compare, GROUPS };
