/**
 * C&B view for every report (29 Dec 2026): Objective · Gap · Leakage · C&B recommendation.
 * Pure functions – no page code – so the figures can be checked in tests. Each one takes the report's own data
 * (the same answer the screen already gets) and returns:
 *   { objective, gaps: [{ label, value, target, tone }], leaks: [{ label, amount, how, tone }], actions: [text], base }
 * `base` = the cost the leakage is measured against (for "x% of cost"). Leakage figures are estimates from the period's
 * own numbers – where to look, not proven loss.
 */
const nf = (d) => new Intl.NumberFormat('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: d });
const trim = (t) => (t.includes('.') ? t.replace(/0+$/, '').replace(/\.$/, '') : t);
export function inr(n) {
  if (n === null || n === undefined || !Number.isFinite(Number(n))) return '—';
  const v = Number(n); const a = Math.abs(v); const s = v < 0 ? '−' : '';
  if (a >= 1e7) return `${s}₹${trim(nf(2).format(a / 1e7))} Cr`;
  if (a >= 1e5) return `${s}₹${trim(nf(2).format(a / 1e5))} L`;
  if (a >= 1e3) return `${s}₹${trim(nf(1).format(a / 1e3))}K`;
  return `${s}₹${nf(a < 100 ? 2 : 0).format(a)}`;
}
const pc = (v, d = 1) => `${nf(d).format(Math.round(v * 10 ** d) / 10 ** d)}%`;
const num = (v) => nf(0).format(Math.round(v));
const r2 = (v) => Math.round(v * 100) / 100;
const sum = (list, f) => list.reduce((a, x) => a + (Number(f(x)) || 0), 0);
const names = (list, n = 3) => (list.length > n ? `${list.slice(0, n).join(', ')} +${list.length - n}` : list.join(', '));
const val = (k) => (k && k.value !== undefined ? k.value : null);
/** Leakage items with an amount, biggest first, plus the total. */
const EMPTY = 'No entries in this period – nothing to judge yet.';
/** Nothing entered: say so instead of "on track". */
const blank = (objective) => ({ objective, gaps: [], leaks: [], actions: [EMPTY], leakTotal: 0, base: null, empty: true });
function done(out) {
  out.leaks = (out.leaks || []).filter((l) => l.amount === null || l.amount > 0.5).sort((a, b) => (b.amount || 0) - (a.amount || 0));
  out.leakTotal = r2(sum(out.leaks.filter((l) => l.tone !== 'info' && l.tone !== 'good'), (l) => l.amount));
  out.gaps = (out.gaps || []).filter(Boolean);
  out.actions = (out.actions || []).filter(Boolean).slice(0, 4);
  if (!out.actions.length) out.actions = ['On track – no gap found. Keep the monthly review.'];
  return out;
}

// ---------------------------------------------------------------- Fleet MIS
export const UTIL_TARGET = 85; // % of days a vehicle should run
export const DEAD_KM_MAX = 20; // % empty running
export function mis(r) {
  const k = r.kpis; const t = r.targets || {};
  const util = val(k.dayUtilization); const kmpl = val(k.kmpl); const bench = val(k.benchmarkKmpl);
  const fixed = val(k.fixedCost) || 0; const overall = val(k.overallCost) || 0;
  const vehicles = r.vehicles || [];
  const gaps = []; const leaks = []; const actions = [];
  if (util !== null) {
    gaps.push({ label: 'Days used', value: pc(util), target: `target ${UTIL_TARGET}%`, tone: util < UTIL_TARGET ? 'bad' : 'good' });
    if (util < UTIL_TARGET && fixed) {
      const idle = r2(fixed * ((UTIL_TARGET - util) / 100));
      leaks.push({ label: 'Fixed cost on idle days', amount: idle, how: `fixed ${inr(fixed)} × (${UTIL_TARGET}% − ${pc(util)})` });
      const spare = Math.floor(vehicles.length * (1 - util / UTIL_TARGET));
      actions.push(spare >= 1
        ? `Merge routes: ${num(spare)} of ${num(vehicles.length)} vehicles are spare at ${pc(util)} use – redeploy or release them.`
        : `Raise use to ${UTIL_TARGET}%: plan more trips on the vehicles that stand idle.`);
    }
  }
  if (kmpl !== null && bench) {
    const gap = ((kmpl - bench) / bench) * 100;
    gaps.push({ label: 'KM per litre', value: `${kmpl} vs ${bench}`, target: gap < 0 ? `${pc(-gap)} below benchmark` : 'at benchmark', tone: gap < -5 ? 'bad' : 'good' });
  }
  const excess = val(k.excessFuelCost);
  if (excess > 0) {
    leaks.push({ label: 'Excess fuel', amount: excess, how: 'litres used − KM ÷ benchmark KM/L, × rate' });
    const worst = vehicles.filter((v) => v.excessCost > 0).sort((a, b) => b.excessCost - a.excessCost).map((v) => v.Vehicle_No);
    actions.push(`Fuel audit on ${names(worst)}: check tank seal, idling and driving habit.`);
  }
  const cpk = val(k.overallCostPerKm);
  if (cpk !== null && t.overallCostPerKm) gaps.push({ label: 'Cost per KM', value: `₹${r2(cpk)}`, target: `target ₹${t.overallCostPerKm}`, tone: cpk > t.overallCostPerKm ? 'bad' : 'good' });
  else if (cpk !== null) {
    const ranked = vehicles.filter((v) => v.costPerKm !== null && v.km > 0);
    const avg = sum(ranked, (v) => v.overall) / (sum(ranked, (v) => v.km) || 1);
    const high = ranked.filter((v) => v.costPerKm > avg * 1.25);
    gaps.push({ label: 'Cost per KM', value: `₹${r2(cpk)}`, target: high.length ? `${num(high.length)} vehicles 25%+ above fleet` : 'no vehicle 25% above fleet', tone: high.length ? 'warn' : 'good' });
    if (high.length) actions.push(`Review ${names(high.map((v) => v.Vehicle_No))}: cost per KM 25%+ above the fleet average.`);
  }
  const dead = val(k.deadKmPct);
  if (dead !== null) {
    gaps.push({ label: 'Dead KM', value: pc(dead), target: `max ${DEAD_KM_MAX}%`, tone: dead > DEAD_KM_MAX ? 'bad' : 'good' });
    if (dead > DEAD_KM_MAX) actions.push(`Cut empty running from ${pc(dead)} to ${DEAD_KM_MAX}%: park buses near the first pick-up point.`);
  }
  const over = (r.budget || []).filter((b) => b.budget && b.variance > 0 && b.category !== 'Overall');
  if (over.length) {
    leaks.push({ label: 'Over budget', amount: r2(sum(over, (b) => b.variance)), how: `${names([...new Set(over.map((b) => b.category))])}` });
    actions.push(`Hold ${over.sort((a, b) => b.variance - a.variance)[0].category} spend – it is the biggest overrun.`);
  }
  const missing = (r.inputs || []).filter((i) => i.of !== null && i.of > 0 && i.filled < i.of && /benchmark|target km/i.test(i.field));
  if (missing.length) actions.push(`Fill ${missing.map((i) => i.field).join(' and ')} in Masters › Vehicles – without them the fuel and KM gap cannot be measured.`);
  return done({ objective: `Lowest cost per KM – every vehicle used ${UTIL_TARGET}%+ of days, at benchmark mileage, within budget.`, gaps, leaks, actions, base: overall });
}

// ---------------------------------------------------------------- Alerts
export function alerts(r) {
  const list = r.alerts || [];
  const types = [...new Set(list.map((a) => a.type))];
  const byType = types.map((ty) => {
    const items = list.filter((a) => a.type === ty);
    return { type: ty, n: items.length, high: items.filter((a) => a.severity === 'high').length, impact: r2(sum(items, (a) => a.impact)), action: items[0].action, vehicles: [...new Set(items.map((a) => a.vehicle).filter(Boolean))] };
  }).sort((a, b) => b.high - a.high || b.impact - a.impact || b.n - a.n);
  return done({
    objective: 'Zero High alerts; every alert closed within 7 days.',
    gaps: [
      { label: 'High alerts', value: num(r.counts.high), target: 'target 0', tone: r.counts.high ? 'bad' : 'good' },
      { label: 'All alerts', value: num(list.length), target: `${num(types.length)} types`, tone: list.length ? 'warn' : 'good' },
    ],
    leaks: byType.filter((g) => g.impact > 0).map((g) => ({ label: g.type, amount: g.impact, how: `${num(g.n)} alert${g.n > 1 ? 's' : ''}` })),
    actions: byType.map((g) => `${g.type} ×${num(g.n)} (${names(g.vehicles, 2)}): ${g.action.replace(/\.$/, '')}.`),
    base: null,
  });
}

// ---------------------------------------------------------------- Budget vs actual
export function budget(r, { budgetTotal, actualTotal }) {
  const bud = (r.budget || []).filter((b) => b.budget);
  if (!bud.length) {
    const last3 = (r.trend || []).slice(-3).filter((m) => m.overall);
    const avg = last3.length ? sum(last3, (m) => m.overall) / last3.length : null;
    return done({
      objective: 'Every cost category within its monthly budget.',
      gaps: [{ label: 'Budget set', value: 'None', target: 'gap cannot be measured', tone: 'bad' }],
      leaks: [],
      actions: [avg ? `Set a monthly budget of ${inr(r2(avg * 0.95))} (${last3.length === 1 ? 'last month' : `last ${last3.length}-month average`} ${inr(r2(avg))} − 5%) in Reports › Budgets, split by category.` : 'Set monthly budgets per category in Reports › Budgets.'],
      base: null,
    });
  }
  const cats = [...new Set(bud.map((b) => b.category))].filter((c) => c !== 'Overall').map((c) => {
    const rows = bud.filter((b) => b.category === c);
    const b = sum(rows, (x) => x.budget); const a = sum(rows, (x) => x.actual);
    return { c, b, a, v: a - b, p: b ? ((a - b) / b) * 100 : null };
  });
  const over = cats.filter((x) => x.v > 0).sort((a, b) => b.v - a.v);
  const varPct = budgetTotal ? ((actualTotal - budgetTotal) / budgetTotal) * 100 : null;
  return done({
    objective: 'Every cost category within its monthly budget.',
    gaps: [
      varPct === null ? null : { label: 'Spend vs budget', value: `${varPct > 0 ? '+' : ''}${pc(varPct)}`, target: varPct > 0 ? 'over budget' : 'within budget', tone: varPct > 0 ? 'bad' : 'good' },
      { label: 'Categories over', value: `${num(over.length)} of ${num(cats.length)}`, target: 'target 0', tone: over.length ? 'bad' : 'good' },
    ],
    leaks: over.map((x) => ({ label: x.c, amount: r2(x.v), how: x.p === null ? '' : `${pc(x.p)} over` })),
    actions: [
      ...over.slice(0, 2).map((x) => `${x.c}: ${inr(r2(x.v))} over (${pc(x.p)}) – extra spend only with MD sign-off; find the vehicles behind it in Fleet MIS.`),
      cats.some((x) => x.p !== null && x.p < -20) ? `Re-set budgets that are 20%+ unused (${names(cats.filter((x) => x.p !== null && x.p < -20).map((x) => x.c))}) so the next targets are real.` : null,
    ],
    base: budgetTotal,
  });
}

// ---------------------------------------------------------------- Cost summary (vehicle costs)
export function costs(r) {
  const t = r.totals; const rows = r.rows || [];
  const low = rows.filter((v) => v.lowMileage && v.kmPerLitre && v.typeKmPerLitre && v.fuel);
  const lowLeak = r2(sum(low, (v) => v.fuel * (1 - v.kmPerLitre / v.typeKmPerLitre)));
  const ranked = rows.filter((v) => v.costPerKm !== null && v.km > 0).sort((a, b) => b.costPerKm - a.costPerKm);
  const top = ranked[0];
  const gaps = [];
  if (top && t.costPerKm) gaps.push({ label: 'Costliest per KM', value: `${top.Vehicle_No} ₹${r2(top.costPerKm)}`, target: `${pc(((top.costPerKm - t.costPerKm) / t.costPerKm) * 100, 0)} above fleet ₹${r2(t.costPerKm)}`, tone: top.costPerKm > t.costPerKm * 1.25 ? 'bad' : top.costPerKm > t.costPerKm * 1.05 ? 'warn' : 'good' });
  gaps.push({ label: 'Low mileage', value: `${num(t.lowMileage)} of ${num(t.vehicles)}`, target: 'below 70% of type average', tone: t.lowMileage ? 'bad' : 'good' });
  if (t.tollNoTrip || t.overFill) gaps.push({ label: 'Entry checks', value: `${num(t.tollNoTrip)} · ${num(t.overFill)}`, target: 'toll days without trip · over-fills', tone: 'bad' });
  const actions = [];
  if (low.length) actions.push(`Mileage check on ${names(low.map((v) => v.Vehicle_No))}: injector / tyre pressure, then driver habit.`);
  if (t.overFill) actions.push(`${num(t.overFill)} fills above tank size – verify the bills with the bunk before paying.`);
  if (t.tollNoTrip) actions.push(`${num(t.tollNoTrip)} toll days with no trip – get the trip entered or recover the toll.`);
  if (top && t.costPerKm && top.costPerKm > t.costPerKm * 1.25) actions.push(`${top.Vehicle_No}: cost per KM ${pc(((top.costPerKm - t.costPerKm) / t.costPerKm) * 100, 0)} above fleet – check repairs and route.`);
  return done({
    objective: 'Lowest cost per KM and per employee carried, mileage at least the type average.',
    gaps,
    leaks: [
      { label: 'Fuel lost to low mileage', amount: lowLeak, how: 'fuel ₹ × (1 − KM/L ÷ type KM/L)' },
      t.overFill ? { label: `${num(t.overFill)} over-fills`, amount: null, how: 'fill above tank size' } : null,
      t.tollNoTrip ? { label: `${num(t.tollNoTrip)} toll days without trip`, amount: null, how: 'toll paid, no trip entered' } : null,
    ].filter(Boolean),
    actions,
    base: t.total,
  });
}

// ---------------------------------------------------------------- Fuel
export function fuel(r) {
  const bunks = (r.byBunk || []).filter((b) => b.litres > 0);
  const named = bunks.filter((b) => !/^\(no bunk/i.test(b.bunk));
  const untraced = bunks.filter((b) => /^\(no bunk/i.test(b.bunk));
  const total = sum(r.fuelByVehicle || [], (v) => v.amount) || sum(bunks, (b) => b.amount);
  const rate = (b) => b.amount / b.litres;
  const gaps = []; const leaks = []; const actions = [];
  if (named.length >= 2) {
    const best = named.reduce((a, b) => (rate(b) < rate(a) ? b : a));
    const worst = named.reduce((a, b) => (rate(b) > rate(a) ? b : a));
    const spread = ((rate(worst) - rate(best)) / rate(best)) * 100;
    gaps.push({ label: 'Rate spread', value: pc(spread), target: `₹${r2(rate(best))} – ₹${r2(rate(worst))} per litre`, tone: spread > 2 ? 'bad' : 'good' });
    const leak = r2(sum(named, (b) => (rate(b) - rate(best)) * b.litres));
    leaks.push({ label: 'Paid above the cheapest bunk', amount: leak, how: `(bunk rate − ₹${r2(rate(best))}) × litres` });
    if (spread > 2) actions.push(`Move fills to ${best.bunk} (₹${r2(rate(best))}/L) or get a rate contract – ${worst.bunk} is ${pc(spread)} dearer.`);
  }
  const unAmt = sum(untraced, (b) => b.amount);
  if (unAmt) {
    gaps.push({ label: 'No bunk name', value: pc(total ? (unAmt / total) * 100 : 0), target: 'of fuel spend – target 0%', tone: 'bad' });
    leaks.push({ label: 'Spend with no bunk', amount: r2(unAmt), how: 'cannot be matched to a bunk bill', tone: 'info' });
    actions.push(`Make the bunk name compulsory: ${inr(r2(unAmt))} of fuel cannot be checked against a bunk bill.`);
  }
  const veh = (r.fuelByVehicle || []).filter((v) => v.amount > 0);
  if (veh.length >= 3) {
    const fair = 100 / veh.length;
    const heavy = veh.filter((v) => v.share > fair * 2);
    gaps.push({ label: 'Heavy users', value: num(heavy.length), target: `vehicles above ${pc(fair * 2, 0)} share`, tone: heavy.length ? 'warn' : 'good' });
    if (heavy.length) actions.push(`Check ${names(heavy.map((v) => v.Vehicle_No))}: more than twice a fair share of fuel – match with trip KM.`);
  }
  return done({ objective: 'Every litre bought at the best rate, from a named bunk, matched to a vehicle.', gaps, leaks, actions, base: total });
}

// ---------------------------------------------------------------- Maintenance
export const LABOUR_NORM = 30; // % of the bill
export function maintenance(r) {
  const s = r.summary; const veh = r.byVehicle || [];
  if (!s.total && !(r.outside && r.outside.amount)) return blank('Planned repairs at agreed rates – no vehicle eating the budget.');
  const gaps = []; const leaks = []; const actions = [];
  if (s.total) {
    const lab = (s.labour / s.total) * 100;
    gaps.push({ label: 'Labour share', value: pc(lab), target: `norm ≤ ${LABOUR_NORM}%`, tone: lab > LABOUR_NORM ? 'bad' : 'good' });
    if (lab > LABOUR_NORM) {
      leaks.push({ label: 'Labour above norm', amount: r2(s.total * ((lab - LABOUR_NORM) / 100)), how: `bill × (${pc(lab)} − ${LABOUR_NORM}%)` });
      actions.push(`Fix labour rates per job with the vendors – labour is ${pc(lab)} of the bill against ${LABOUR_NORM}%.`);
    }
  }
  if (veh.length >= 3) {
    const fair = s.total / veh.length;
    const heavy = veh.filter((v) => v.total > fair * 2);
    gaps.push({ label: 'Heavy vehicles', value: num(heavy.length), target: `above 2× average ${inr(r2(fair))}`, tone: heavy.length ? 'bad' : 'good' });
    if (heavy.length) {
      leaks.push({ label: 'Above 2× vehicle average', amount: r2(sum(heavy, (v) => v.total - fair)), how: 'vehicle cost − fleet average' });
      actions.push(`Repair-or-replace review for ${names(heavy.map((v) => v.Vehicle_No))}: more than twice the average repair cost.`);
    }
  }
  const unlisted = (r.byVendor || []).filter((v) => !v.Vendor_ID);
  const unAmt = sum(unlisted, (v) => v.total);
  if (unAmt) {
    leaks.push({ label: 'Vendors not in master', amount: r2(unAmt), how: `${num(unlisted.length)} vendor${unlisted.length > 1 ? 's' : ''} – no agreed rates`, tone: 'info' });
    actions.push(`Add ${names(unlisted.map((v) => v.vendor), 2)} to Masters › Vendors with agreed rates, or stop using them.`);
  }
  if (r.outside && r.outside.amount) {
    leaks.push({ label: 'Bills with no vehicle', amount: r.outside.amount, how: 'cannot be charged to a vehicle', tone: 'info' });
    actions.push(`Link ${num(r.outside.rows)} bills to a vehicle – unlinked spend hides the costliest vehicles.`);
  }
  return done({ objective: 'Planned repairs at agreed rates – no vehicle eating the budget.', gaps, leaks, actions, base: s.total });
}

// ---------------------------------------------------------------- FASTag
export function fastag(r) {
  const s = r.summary;
  if (!s.expense && !s.recharged && !(r.outside && r.outside.amount)) return blank('Every toll paid for a real trip; no fees, no money idle in tags.');
  const fees = r2(s.expense - s.tolls);
  const idle = r2(s.recharged - s.expense);
  const gaps = [{ label: 'Tolls', value: pc(s.expense ? (s.tolls / s.expense) * 100 : 100, 0), target: 'of FASTag expense – rest is fees / corrections', tone: fees > 0 ? 'warn' : 'good' }];
  if (s.crossings) gaps.push({ label: 'Per crossing', value: `₹${r2(s.tolls / s.crossings)}`, target: `${num(s.crossings)} crossings`, tone: 'good' });
  const leaks = [
    { label: 'Tag fees and corrections', amount: fees, how: 'expense − tolls' },
    r.outside && r.outside.amount ? { label: 'Tolls on vehicles not counted', amount: r.outside.amount, how: 'not in the vehicle master / not counted in reports', tone: 'info' } : null,
    idle > 0 ? { label: 'Money parked in tags', amount: idle, how: 'recharged − spent', tone: 'info' } : null,
  ].filter(Boolean);
  const actions = [
    fees > 0 ? `Ask the bank to reverse wrong deductions: ${inr(fees)} of fees and corrections.` : null,
    idle > 0 ? `Recharge only to the monthly need: ${inr(idle)} more was loaded than spent.` : null,
    'Match tolls with trips in Cost summary (toll days without a trip).',
  ];
  return done({ objective: 'Every toll paid for a real trip; no fees, no money idle in tags.', gaps, leaks, actions, base: s.expense });
}

// ---------------------------------------------------------------- Overtime
export function overtime(r) {
  const t = r.totals; const ds = (r.drivers || []).slice().sort((a, b) => b.payable - a.payable);
  if (!ds.length && !t.pendingCount) return blank('Overtime only where the roster cannot cover, inside the daily cap.');
  const top3 = ds.slice(0, 3); const share3 = t.payable ? (sum(top3, (d) => d.payable) / t.payable) * 100 : 0;
  const capped = (r.days || []).filter((d) => d.capCut > 0).length;
  return done({
    objective: 'Overtime only where the roster cannot cover, inside the daily cap.',
    gaps: [
      ds.length >= 4 ? { label: 'Top 3 drivers', value: pc(share3, 0), target: 'of OT – target ≤ 40%', tone: share3 > 40 ? 'bad' : 'good' } : null,
      { label: 'Capped days', value: num(capped), target: 'driver-days above the cap', tone: capped ? 'warn' : 'good' },
      { label: 'Pending', value: num(t.pendingCount), target: inr(t.pendingAmount), tone: t.pendingCount ? 'warn' : 'good' },
    ],
    leaks: [
      { label: 'Claimed above the cap (stopped)', amount: t.capCut, how: 'before cap − payable', tone: 'good' },
      ds.length >= 4 && share3 > 40 ? { label: 'OT held by 3 drivers', amount: r2(sum(top3, (d) => d.payable) - t.payable * 0.4), how: 'above a 40% share' } : null,
    ].filter(Boolean),
    actions: [
      ds.length >= 4 && share3 > 40 ? `Rotate duties: ${names(top3.map((d) => d.Driver_Name))} take ${pc(share3, 0)} of OT – add a relief driver on their routes.` : null,
      capped ? `${num(capped)} driver-days claimed above the cap – check those entries for padding.` : null,
      t.pendingCount ? `Clear ${num(t.pendingCount)} pending entries (${inr(t.pendingAmount)}) before month close.` : null,
    ],
    base: t.payable,
  });
}

// ---------------------------------------------------------------- Tyres
export function tyres(r) {
  const rows = r.rows || [];
  if (!rows.length) return blank('Lowest tyre cost per KM; retread before replacing.');
  const withKm = rows.filter((t) => t.km > 0);
  const brands = [...new Set(withKm.map((t) => t.Brand || '—'))].map((b) => {
    const list = withKm.filter((t) => (t.Brand || '—') === b);
    const km = sum(list, (t) => t.km); const cost = sum(list, (t) => t.cost);
    return { b, km, cost, cpk: km ? cost / km : null };
  }).filter((x) => x.cpk !== null);
  const gaps = []; const leaks = []; const actions = [];
  if (brands.length >= 2) {
    const best = brands.reduce((a, b) => (b.cpk < a.cpk ? b : a));
    const worst = brands.reduce((a, b) => (b.cpk > a.cpk ? b : a));
    gaps.push({ label: 'Brand gap', value: pc(((worst.cpk - best.cpk) / best.cpk) * 100, 0), target: `${worst.b} vs ${best.b} per KM`, tone: worst.cpk > best.cpk * 1.1 ? 'bad' : 'good' });
    leaks.push({ label: 'Paid above the best brand', amount: r2(sum(brands, (x) => (x.cpk - best.cpk) * x.km)), how: `(brand ₹/KM − ₹${r2(best.cpk)}) × KM` });
    if (worst.cpk > best.cpk * 1.1) actions.push(`Buy ${best.b} (₹${r2(best.cpk)}/KM) – ${worst.b} costs ${pc(((worst.cpk - best.cpk) / best.cpk) * 100, 0)} more per KM.`);
  }
  const noKm = rows.length - withKm.length;
  gaps.push({ label: 'Tyres without KM', value: `${num(noKm)} of ${num(rows.length)}`, target: 'fitted / removed KM missing', tone: noKm ? 'warn' : 'good' });
  if (noKm) actions.push(`Enter fitted and removed KM for ${num(noKm)} tyres – tyre life cannot be judged without it.`);
  const noRetread = withKm.filter((t) => !t.retreads && /removed|scrap/i.test(t.Status || ''));
  if (noRetread.length) actions.push(`${num(noRetread.length)} tyres removed without a retread – retread good casings (about 1/3 of new cost).`);
  return done({ objective: 'Lowest tyre cost per KM; retread before replacing.', gaps, leaks, actions, base: r.totals.cost });
}

// ---------------------------------------------------------------- Driver scorecard
export function drivers(r) {
  const rows = r.rows || [];
  if (!rows.length) return blank('Every driver scores 80+; 95%+ on time; zero accidents.');
  const scored = rows.filter((d) => d.score !== null);
  const low = scored.filter((d) => d.score < 60).sort((a, b) => a.score - b.score);
  const on = sum(rows, (d) => d.onTime); const late = sum(rows, (d) => d.late);
  const onPct = on + late ? (on / (on + late)) * 100 : null;
  const acc = sum(rows, (d) => d.accidents); const accCost = r2(sum(rows, (d) => d.accidentCost));
  const fails = rows.filter((d) => d.alcoholFail > 0);
  return done({
    objective: 'Every driver scores 80+; 95%+ on time; zero accidents.',
    gaps: [
      { label: 'Below 60', value: `${num(low.length)} of ${num(scored.length)}`, target: 'drivers – target 0', tone: low.length ? 'bad' : 'good' },
      onPct === null ? null : { label: 'On time', value: pc(onPct), target: 'target 95%', tone: onPct < 95 ? 'bad' : 'good' },
      { label: 'Accidents', value: num(acc), target: 'target 0', tone: acc ? 'bad' : 'good' },
    ],
    leaks: [{ label: 'Accident cost', amount: accCost, how: 'repairs + third party − settled claims' }],
    actions: [
      low.length ? `Coach ${names(low.map((d) => d.Driver_Name))} this month – re-score after 30 days.` : null,
      onPct !== null && onPct < 95 ? `Late arrivals ${pc(100 - onPct)}: check start times on the worst routes.` : null,
      fails.length ? `Alcohol check failed: ${names(fails.map((d) => d.Driver_Name))} – take off duty per policy.` : null,
      acc ? 'Defensive-driving refresher for drivers with an accident.' : null,
    ],
    base: null,
  });
}

// ---------------------------------------------------------------- Compliance
export function compliance(r) {
  const c = r.counts;
  const expired = [];
  for (const v of r.vehicles || []) for (const [d, x] of Object.entries(v.docs)) if (x.state === 'expired') expired.push(`${v.Vehicle_No} ${d}`);
  for (const d of r.drivers || []) if (d.state === 'expired') expired.push(`${d.Driver_Name} licence`);
  const soon = [];
  for (const v of r.vehicles || []) for (const [d, x] of Object.entries(v.docs)) if (x.state === 'soon') soon.push(`${v.Vehicle_No} ${d}`);
  return done({
    objective: 'No vehicle or driver on the road with an expired document.',
    gaps: [
      { label: 'Expired', value: num(c.expired), target: 'target 0', tone: c.expired ? 'bad' : 'good' },
      { label: 'Due in 30 days', value: num(c.soon), target: 'renew now', tone: c.soon ? 'warn' : 'good' },
      { label: 'No date', value: num(c.missing), target: 'cannot be tracked', tone: c.missing ? 'warn' : 'good' },
    ],
    leaks: c.expired ? [{ label: 'Risk', amount: null, how: 'expired insurance = claim rejected; expired FC / permit = seizure and fine' }] : [],
    actions: [
      c.expired ? `Renew today: ${names(expired, 3)}. Keep these vehicles off the road until renewed.` : null,
      c.soon ? `Start renewal for ${names(soon, 3)}.` : null,
      c.missing ? `Fill ${num(c.missing)} missing expiry dates in the Otto Reminder Sheet.` : null,
    ],
    base: null,
  });
}

// ---------------------------------------------------------------- Registers: Accidents, Budgets, Savings
export function accidentsRegister(rows, today) {
  if (!rows.length) return { ...blank('Zero accidents; every repair cost recovered from insurance.'), actions: ['No accidents recorded – keep it that way.'] };
  const cost = (a) => (Number(a.Repair_Cost) || 0) + (Number(a.Third_Party_Cost) || 0);
  const settled = (a) => (a.Claim_Status === 'Settled' ? Number(a.Claim_Amount) || 0 : 0);
  const total = sum(rows, cost);
  const notClaimed = rows.filter((a) => (!a.Claim_Status || a.Claim_Status === 'Not claimed') && cost(a) > 0);
  const open = rows.filter((a) => a.Claim_Status === 'Claimed');
  const byVeh = {};
  rows.forEach((a) => { byVeh[a.Vehicle_No] = (byVeh[a.Vehicle_No] || 0) + 1; });
  const repeat = Object.entries(byVeh).filter(([, n]) => n > 1).map(([v]) => v);
  const year = String(today || '').slice(0, 4);
  return done({
    objective: 'Zero accidents; every repair cost recovered from insurance.',
    gaps: [
      { label: `Accidents ${year}`, value: num(rows.filter((a) => String(a.Accident_Date || '').startsWith(year)).length), target: 'target 0', tone: rows.length ? 'bad' : 'good' },
      { label: 'Recovered', value: pc(total ? (sum(rows, settled) / total) * 100 : 100, 0), target: 'of repair cost from claims', tone: total && sum(rows, settled) < total * 0.5 ? 'bad' : 'good' },
    ],
    leaks: [
      { label: 'Cost not recovered', amount: r2(total - sum(rows, settled)), how: 'repair + third party − settled claims' },
      notClaimed.length ? { label: 'Never claimed', amount: r2(sum(notClaimed, cost)), how: `${num(notClaimed.length)} accidents`, tone: 'info' } : null,
    ].filter(Boolean),
    actions: [
      notClaimed.length ? `File insurance claims for ${num(notClaimed.length)} accidents (${inr(r2(sum(notClaimed, cost)))}) not yet claimed.` : null,
      open.length ? `Follow up ${num(open.length)} open claims with the insurer every week.` : null,
      repeat.length ? `Repeat accidents on ${names(repeat)} – check driver and route.` : null,
    ],
    base: total,
  });
}
export function budgetsRegister(rows, today) {
  const month = String(today || '').slice(0, 7);
  const next = (() => { const [y, m] = month.split('-').map(Number); return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`; })();
  const has = (ym) => rows.some((b) => b.Month === ym);
  const cats = new Set(rows.filter((b) => b.Month === month).map((b) => b.Category));
  return done({
    objective: 'A budget for every month and cost category, set before the month starts.',
    gaps: [
      { label: 'This month', value: has(month) ? `${num(cats.size)} categories` : 'Not set', target: month, tone: has(month) ? 'good' : 'bad' },
      { label: 'Next month', value: has(next) ? 'Set' : 'Not set', target: next, tone: has(next) ? 'good' : 'warn' },
    ],
    leaks: [],
    actions: [
      has(month) ? null : `Set ${month} budgets now – Budget vs actual and the MIS targets stay empty without them.`,
      has(next) ? null : `Set ${next} budgets: last 3-month average − 5% per category.`,
    ],
    base: null,
  });
}
export function savingsRegister(rows, today) {
  if (!rows.length) return { ...blank('Every leakage found becomes a saving with an owner and a date.'), actions: ['Add each leakage from Fleet MIS and Alerts here with an owner, a deadline and the expected saving.'] };
  const exp = sum(rows, (s) => s.Expected_Saving); const act = sum(rows, (s) => s.Actual_Saving);
  const overdue = rows.filter((s) => s.Status !== 'Done' && s.Deadline && String(s.Deadline) < String(today));
  return done({
    objective: 'Every leakage found becomes a saving with an owner and a date.',
    gaps: [
      { label: 'Realised', value: pc(exp ? (act / exp) * 100 : 0, 0), target: `${inr(act)} of ${inr(exp)}`, tone: exp && act < exp * 0.7 ? 'bad' : 'good' },
      { label: 'Overdue', value: num(overdue.length), target: 'open past deadline', tone: overdue.length ? 'bad' : 'good' },
    ],
    leaks: exp > act ? [{ label: 'Saving not yet realised', amount: r2(exp - act), how: 'expected − actual' }] : [],
    actions: [
      overdue.length ? `Chase owners of ${num(overdue.length)} overdue items: ${names(overdue.map((s) => s.Issue), 2)}.` : null,
      rows.length ? null : 'Add each leakage from Fleet MIS and Alerts here with an owner, a deadline and the expected saving.',
    ],
    base: exp,
  });
}
