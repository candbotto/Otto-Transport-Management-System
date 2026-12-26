/**
 * "What changed vs the last period – and where to improve" (26 Dec 2026). Pure rules on the Fleet MIS figures, used by
 * the Fleet MIS screen and the MIS presentation alike. Each figure is { value, previous, change } (change in %).
 * Returns the lines that moved, worst first: { tone: 'bad' | 'good' | 'info', title, text, hint }.
 */
const pct = (x) => `${Math.abs(Math.round(x * 10) / 10)}%`;
const arrow = (x) => (x > 0 ? '▲' : x < 0 ? '▼' : '=');

export function insights(k, { money = (v) => `₹${Math.round(v).toLocaleString('en-IN')}`, perKm = (v) => `₹${v}`, num = (v) => Math.round(v).toLocaleString('en-IN') } = {}) {
  const out = [];
  const rule = (f, title, { lowerIsBetter = true, fmt = money, up, down, min = 2 }) => {
    if (!f || f.change === null || f.change === undefined || Math.abs(f.change) < min) return;
    const worse = lowerIsBetter ? f.change > 0 : f.change < 0;
    out.push({ tone: worse ? 'bad' : 'good', title, size: Math.abs(f.change),
      text: `${title} ${arrow(f.change)} ${pct(f.change)} (${fmt(f.previous)} → ${fmt(f.value)})`, hint: worse ? up : down });
  };
  rule(k.overallCost, 'Overall cost', { up: 'Find the category that grew in "Where the money went" – check fuel and maintenance bills first.', down: 'Good – keep the same bill checks and approvals.' });
  rule(k.overallCostPerKm, 'Cost per KM', { fmt: perKm, up: 'Cost is rising faster than KM run – look for idle vehicles, low mileage and repeat repairs.', down: 'Each KM is cheaper – fleet is used better.' });
  rule(k.operatingCost, 'Operating cost', { up: 'Fuel, repairs, tolls, food and OT went up – review the top 5 vehicles in "Costliest vehicles".', down: 'Running cost came down.' });
  rule(k.kmpl, 'KM per litre', { lowerIsBetter: false, fmt: (v) => `${v}`, up: 'Mileage fell – insist on full-tank fills, check tyre pressure and idling, match bunk bills with the odometer.', down: 'Mileage improved – fuel control is working.' });
  // excess fuel only when it is a real excess (a negative figure means under the benchmark)
  if (k.excessFuelCost && k.excessFuelCost.value > 0) rule(k.excessFuelCost, 'Excess fuel cost', { up: 'More fuel than the benchmark allows – audit fills of the low-mileage vehicles.', down: 'Less fuel lost against the benchmark.' });
  rule(k.dayUtilization, 'Vehicle utilization', { lowerIsBetter: false, fmt: (v) => `${v}%`, up: 'Fewer vehicles running each day – put idle buses on routes through Bus allocation.', down: 'More of the fleet is working.' });
  rule(k.employeeCostPerKm, 'Employee cost per KM', { fmt: perKm, up: 'Salary, OT and food per KM rose – check overtime against the daily cap.', down: 'Driver cost per KM came down.' });
  rule(k.totalKm, 'Total KM', { lowerIsBetter: false, fmt: num, min: 5, up: 'Fewer KM run – fixed cost now spreads over less work.', down: 'More KM run in this period.' });
  const order = { bad: 0, good: 1, info: 2 };
  return out.sort((a, b) => order[a.tone] - order[b.tone] || b.size - a.size);
}
