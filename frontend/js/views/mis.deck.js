/**
 * Fleet MIS presentation – 3 slides for the MD (26 Dec 2026), built from the Fleet MIS figures of the chosen period.
 *   Slide 1  Transport cost – what we spent, where it went, the last 6 months and what changed vs the last period
 *   Slide 2  Fleet performance – gauges (utilization, availability, mileage, KM vs target), costliest vehicles,
 *            month-by-month table with ▲ / ▼, quarter vs last quarter, fuel / maintenance / compliance
 *   Slide 3  Leakages – where, how much (period and a year) and the C&B recommendation with an owner
 * Every card, chart and table carries a one-line note on how the figure is worked out.
 *
 * buildDeck(PptxGenJS, data) has no screen code, so the same slides are made in the browser (downloadDeck) and in tests.
 *   data = { r: Fleet MIS summary, p: MIS pack for the same dates, logos: { otto, cb } (data URLs), preparedBy }
 */
import { insights } from '../core/mis.insights.js';

// C&B theme
const INK = '0B2014'; const MUTED = '5F6B7A'; const LINE = 'DCE2EA'; const CARD = 'F6F8F7'; const BAND = 'E6F0E9';
const ORANGE = 'E08A00'; const BRAND = 'F8A51A'; const GREEN = '3A8A5C'; const NAVY = '1F4F8F'; const RED = 'C8463B'; const GOOD = '2E7D4F'; const TRACK = 'E6EAEE';
const SERIES = [ORANGE, NAVY, GREEN, 'B07D18', '6E8FBF', '9CC3A9', '8A94A3', 'D9A441', '4F7A65', 'A8B4C2'];
const HEAD = 'Cambria'; const BODY = 'Calibri';
const W = 13.333;

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dmy = (iso) => { if (!iso) return ''; const [y, m, d] = iso.split('-').map(Number); return `${d} ${MON[m - 1]} ${y}`; };
const monName = (ym) => { const [y, m] = ym.split('-').map(Number); return `${MON[m - 1]} ${String(y).slice(2)}`; };
const fmtIn = (n, d = 0) => Number(n).toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d });
const trim = (x) => String(x).replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1');
const inrShort = (v) => {
  if (v === null || v === undefined || Number.isNaN(v)) return 'N/A';
  const a = Math.abs(v); const s = v < 0 ? '-' : '';
  if (a >= 1e7) return `${s}₹${trim((a / 1e7).toFixed(2))} Cr`;
  if (a >= 1e5) return `${s}₹${trim((a / 1e5).toFixed(2))} L`;
  if (a >= 1e3) return `${s}₹${trim((a / 1e3).toFixed(1))}K`;
  return `${s}₹${fmtIn(a)}`;
};
const inr = (v) => (v === null || v === undefined ? 'N/A' : `₹${fmtIn(Math.round(v))}`);
const perKm = (v) => (v === null || v === undefined ? 'N/A' : `₹${fmtIn(v, 2)}`);
const num = (v) => (v === null || v === undefined ? 'N/A' : fmtIn(Math.round(v)));
const pctTxt = (v) => (v === null || v === undefined ? 'N/A' : `${trim(Number(v).toFixed(1))}%`);
const val = (k) => (k && typeof k === 'object' ? k.value : k);
const chg = (now, before) => (now === null || now === undefined || !before ? null : ((now - before) / Math.abs(before)) * 100);

/** "**bold** rest" → text runs. */
const runs = (t, base = {}) => String(t || '').split('**').map((x, i) => ({ text: x, options: { ...base, bold: i % 2 === 1 || base.bold } })).filter((r) => r.text);
/** ▲ 6.6% (red when worse) for a change in %. */
function changeRun(c, { lowerIsBetter = true, vs = 'vs last period', size = 11 } = {}) {
  if (c === null || c === undefined || !Number.isFinite(c)) return [{ text: 'No figure for the last period', options: { color: MUTED, fontSize: size } }];
  const worse = lowerIsBetter ? c > 0 : c < 0;
  const color = Math.abs(c) < 0.05 ? MUTED : worse ? RED : GOOD;
  return [{ text: `${c > 0 ? '▲' : c < 0 ? '▼' : '='} ${trim(Math.abs(c).toFixed(1))}%`, options: { color, bold: true, fontSize: size } }, { text: ` ${vs}`, options: { color: MUTED, fontSize: size } }];
}

export function buildDeck(PptxGenJS, { r, p, logos = {}, preparedBy = '' }) {
  const pres = new PptxGenJS();
  pres.layout = 'LAYOUT_WIDE';
  pres.title = `Transport MIS ${dmy(r.from)} – ${dmy(r.to)}`;
  pres.subject = 'Fleet MIS – Otto Clothing Pvt Ltd';
  pres.author = 'C&amp;B Consulting &amp; Beyond';
  pres.company = 'Otto Clothing Pvt Ltd';
  pres.theme = { headFontFace: HEAD, bodyFontFace: BODY };
  const k = r.kpis;
  const period = `${dmy(r.from)} – ${dmy(r.to)}`;
  const prevPeriod = r.previous ? `${dmy(r.previous.from)} – ${dmy(r.previous.to)}` : 'the period before';

  const text = (s, t, o) => s.addText(t, { fontFace: BODY, color: INK, margin: 0, isTextBox: true, valign: 'top', ...o });
  const box = (s, x, y, w, h, fill = CARD) => s.addShape(pres.shapes.ROUNDED_RECTANGLE, { x, y, w, h, rectRadius: 0.08, fill: { color: fill }, line: { color: LINE, width: 0.75 } });
  const hint = (s, t, x, y, w, h = 0.3) => text(s, t, { x, y, w, h, fontSize: 10, italic: true, color: MUTED });
  const panelTitle = (s, t, x, y, w) => text(s, t, { x, y, w, h: 0.32, fontSize: 13, bold: true, fontFace: HEAD });

  function frame(s, n, title, sub) {
    s.background = { color: 'FFFFFF' };
    if (logos.otto) s.addImage({ data: logos.otto, x: 0.45, y: 0.22, w: 0.62, h: 0.62, altText: 'OTTO logo' });
    if (logos.cb) s.addImage({ data: logos.cb, x: W - 0.45 - 1.6, y: 0.33, w: 1.6, h: 0.51, altText: 'C&B Consulting & Beyond logo' });
    text(s, title, { x: 1.25, y: 0.2, w: W - 3.6, h: 0.5, fontSize: 26, bold: true, fontFace: HEAD });
    text(s, sub, { x: 1.25, y: 0.7, w: W - 3.6, h: 0.3, fontSize: 12, color: MUTED });
    text(s, [{ text: 'OTMS Fleet MIS', options: { bold: true } }, { text: `  ·  ${period}  ·  Prepared by C&B Consulting & Beyond${preparedBy ? ` (${preparedBy})` : ''}` }],
      { x: 0.5, y: 7.12, w: 10, h: 0.25, fontSize: 9, color: MUTED });
    text(s, `${n} / 3`, { x: W - 1.5, y: 7.12, w: 1, h: 0.25, fontSize: 9, color: MUTED, align: 'right' });
  }

  function kpiCard(s, x, y, w, h, { label, value, change, note, valueColor = INK }) {
    box(s, x, y, w, h);
    text(s, label, { x: x + 0.18, y: y + 0.12, w: w - 0.36, h: 0.25, fontSize: 11, bold: true, color: MUTED });
    text(s, value, { x: x + 0.18, y: y + 0.38, w: w - 0.36, h: 0.5, fontSize: 26, bold: true, fontFace: HEAD, color: valueColor });
    if (change) text(s, change, { x: x + 0.18, y: y + 0.9, w: w - 0.36, h: 0.25 });
    if (note) hint(s, note, x + 0.18, y + h - 0.36, w - 0.36, 0.3);
  }

  // ======================================================== Slide 1 – cost
  const s1 = pres.addSlide();
  frame(s1, 1, 'Transport cost – what we spent', `${period}  ·  compared with ${prevPeriod}`);
  const cards = [
    { label: 'Overall cost', value: inrShort(val(k.overallCost)), change: changeRun(k.overallCost.change), note: 'Fixed + operating cost, all vehicles' },
    { label: 'Operating cost', value: inrShort(val(k.operatingCost)), change: changeRun(k.operatingCost.change), note: 'Fuel, repairs, tyres, tolls, food, OT, accidents' },
    { label: 'Fixed cost', value: inrShort(val(k.fixedCost)), change: changeRun(k.fixedCost.change), note: 'EMI + insurance/tax/permit + driver salary' },
    { label: 'Cost per KM', value: perKm(val(k.overallCostPerKm)), change: changeRun(k.overallCostPerKm.change), note: 'Overall cost ÷ trip KM', valueColor: ORANGE },
  ];
  cards.forEach((c, i) => kpiCard(s1, 0.5 + i * 3.11, 1.2, 2.97, 1.6, c));

  // Doughnut: where the money went
  const cats = (r.categories || []).filter((c) => c.amount > 0).sort((a, b) => b.amount - a.amount);
  const top = cats.slice(0, 6); const rest = cats.slice(6).reduce((t, c) => t + c.amount, 0);
  const pie = [...top.map((c) => [c.name.replace('Driver salary + benefits', 'Driver salary').replace('Insurance, tax, permit', 'Insurance / tax / permit').replace('EMI / lease / hire', 'EMI / lease'), c.amount]), ...(rest > 0 ? [['Others', rest]] : [])];
  box(s1, 0.5, 3.0, 4.15, 3.25, 'FFFFFF');
  panelTitle(s1, 'Where the money went', 0.68, 3.1, 3.8);
  if (pie.length) {
    s1.addChart(pres.charts.DOUGHNUT, [{ name: 'Cost', labels: pie.map((x) => x[0]), values: pie.map((x) => Math.round(x[1])) }], {
      x: 0.6, y: 3.42, w: 3.95, h: 2.45, holeSize: 55, showPercent: true, showValue: false, showLegend: true, legendPos: 'r', legendFontSize: 10, legendFontFace: '+mn-lt', legendColor: INK,
      dataLabelColor: 'FFFFFF', dataLabelFontSize: 9, dataLabelFontFace: '+mn-lt', chartColors: SERIES.slice(0, pie.length), dataBorder: { pt: 1, color: 'FFFFFF' }, altText: 'Share of overall cost by category',
    });
  } else text(s1, 'No cost entered for this period.', { x: 0.7, y: 4.4, w: 3.7, h: 0.4, fontSize: 12, color: MUTED });
  hint(s1, `Share of overall cost; biggest: ${cats[0] ? `${cats[0].name} (${pctTxt(cats[0].share)})` : '—'}`, 0.68, 5.9, 3.85);

  // Last 6 months – operating vs fixed (₹ lakh)
  const m6 = (p.months || []).slice(-6);
  box(s1, 4.8, 3.0, 4.75, 3.25, 'FFFFFF');
  panelTitle(s1, 'Last 6 months – cost (₹ lakh)', 4.98, 3.1, 4.4);
  s1.addChart(pres.charts.BAR, [
    { name: 'Operating', labels: m6.map((m) => monName(m.month)), values: m6.map((m) => Math.round(((m.operating || 0) / 1e5) * 100) / 100) },
    { name: 'Fixed', labels: m6.map((m) => monName(m.month)), values: m6.map((m) => Math.round(((m.fixed || 0) / 1e5) * 100) / 100) },
  ], {
    x: 4.9, y: 3.42, w: 4.55, h: 2.4, barDir: 'col', barGrouping: 'stacked', chartColors: [ORANGE, NAVY], showLegend: true, legendPos: 't', legendFontSize: 10, legendFontFace: '+mn-lt',
    showValue: true, dataLabelPosition: 'ctr', dataLabelFormatCode: '0.0', dataLabelColor: 'FFFFFF', dataLabelFontSize: 8, dataLabelFontFace: '+mn-lt',
    catAxisLabelColor: MUTED, catAxisLabelFontSize: 10, catAxisLabelFontFace: '+mn-lt', valAxisHidden: true, valGridLine: { style: 'none' }, catGridLine: { style: 'none' }, altText: 'Operating and fixed cost by month, last 6 months',
  });
  const mm = m6.length >= 2 ? chg(m6[m6.length - 1].overall, m6[m6.length - 2].overall) : null;
  const lastYm = m6.length ? m6[m6.length - 1].month : '';
  const monthEnd = lastYm ? new Date(Date.UTC(Number(lastYm.slice(0, 4)), Number(lastYm.slice(5, 7)), 0)).toISOString().slice(0, 10) : '';
  const partial = lastYm && p.to && p.to.startsWith(lastYm) && p.to < monthEnd ? ` (${monName(lastYm)} only up to ${dmy(p.to)})` : '';
  text(s1, [{ text: `${m6.length ? monName(m6[m6.length - 1].month) : ''} vs ${m6.length >= 2 ? monName(m6[m6.length - 2].month) : ''}: `, options: { fontSize: 10, color: MUTED } }, ...changeRun(mm, { vs: `overall cost${partial}`, size: 10 })],
    { x: 4.98, y: 5.9, w: 4.4, h: 0.3 });

  // Work done: 4 small tiles
  const tiles = [
    ['Total KM', num(val(k.totalKm)), changeRun(k.totalKm.change, { lowerIsBetter: false, size: 10 }), 'From trip entries'],
    ['Trips', num(val(k.trips)), changeRun(k.trips && k.trips.change, { lowerIsBetter: false, size: 10 }), 'Morning + evening'],
    ['Employees carried', num(val(k.passengers)), changeRun(k.passengers && k.passengers.change, { lowerIsBetter: false, size: 10 }), 'Passengers on trips'],
    ['Cost per employee', inr(val(k.costPerEmployeeCarried)), changeRun(k.costPerEmployeeCarried && k.costPerEmployeeCarried.change, { size: 10 }), 'Overall cost ÷ passengers'],
  ];
  tiles.forEach(([label, v, c, note], i) => {
    const x = 9.7 + (i % 2) * 1.6; const y = 3.0 + Math.floor(i / 2) * 1.65;
    box(s1, x, y, 1.53, 1.6);
    text(s1, label, { x: x + 0.12, y: y + 0.1, w: 1.32, h: 0.25, fontSize: 10, bold: true, color: MUTED });
    text(s1, v, { x: x + 0.12, y: y + 0.36, w: 1.32, h: 0.4, fontSize: 18, bold: true, fontFace: HEAD });
    text(s1, c, { x: x + 0.12, y: y + 0.8, w: 1.35, h: 0.4 });
    hint(s1, note, x + 0.12, y + 1.25, 1.35, 0.3);
  });

  // What changed – where to improve
  const ins = insights(k, { money: inrShort, perKm, num });
  box(s1, 0.5, 6.38, W - 1.0, 0.68, BAND);
  const top3 = ins.slice(0, 3);
  text(s1, top3.length ? top3.flatMap((x, i) => [
    { text: `${x.tone === 'bad' ? '▲' : '✓'} `, options: { color: x.tone === 'bad' ? RED : GOOD, bold: true } },
    { text: x.text, options: { bold: true } }, { text: ` – ${x.hint}`, options: { color: MUTED, breakLine: i < top3.length - 1 } },
  ]) : [{ text: 'No big change against the last period.', options: { color: MUTED } }], { x: 0.68, y: 6.42, w: W - 1.36, h: 0.62, fontSize: 10, valign: 'middle' });
  s1.addNotes(`Overall cost ${inr(val(k.overallCost))} for ${period}. ${ins.map((x) => `${x.text}: ${x.hint}`).join(' ')}`);

  // ======================================================== Slide 2 – performance
  const s2 = pres.addSlide();
  frame(s2, 2, 'Fleet performance – how the vehicles were used', `${period}  ·  month by month and this quarter`);
  const kmplPct = val(k.kmpl) !== null && val(k.benchmarkKmpl) ? Math.round((val(k.kmpl) / val(k.benchmarkKmpl)) * 1000) / 10 : null;
  const gauges = [
    { label: 'Vehicle utilization', v: val(k.dayUtilization), target: 85, note: 'Days run ÷ days available · target 85%', missing: 'Needs trips' },
    { label: 'Availability', v: val(k.availability), target: 95, note: 'Days not in workshop · target 95%', missing: 'Fill workshop in / out dates' },
    { label: 'KM per litre vs benchmark', v: kmplPct, target: 100, max: 120, note: `${val(k.kmpl) ?? 'N/A'} vs ${val(k.benchmarkKmpl) ?? '—'} KM/L benchmark`, missing: 'Fill benchmark KM/L' },
    { label: 'KM vs target', v: val(k.kmUtilization), target: 100, max: 120, note: 'Trip KM ÷ monthly target KM', missing: 'Fill monthly target KM' },
  ];
  gauges.forEach((g, i) => {
    const x = 0.5 + i * 3.11; const y = 1.2; const w = 2.97; const h = 2.1;
    box(s2, x, y, w, h, 'FFFFFF');
    text(s2, g.label, { x: x + 0.15, y: y + 0.1, w: w - 0.3, h: 0.25, fontSize: 11, bold: true, color: MUTED });
    const max = g.max || 100;
    const has = g.v !== null && g.v !== undefined;
    const v = has ? Math.max(0, Math.min(max, g.v)) : 0;
    const color = !has ? TRACK : g.v >= g.target ? GOOD : g.v >= g.target * 0.85 ? ORANGE : RED;
    s2.addChart(pres.charts.DOUGHNUT, [{ name: g.label, labels: ['Value', 'Rest', 'Hidden'], values: has ? [v, max - v, max] : [0, max, max] }], {
      x: x + (w - 1.75) / 2, y: y + 0.35, w: 1.75, h: 1.75, holeSize: 64, firstSliceAng: 270, chartColors: [color, TRACK, 'FFFFFF'], dataBorder: { pt: 0.5, color: 'FFFFFF' },
      showLegend: false, showValue: false, showPercent: false, showLabel: false, showTitle: false, altText: `${g.label} gauge`,
    });
    text(s2, has ? pctTxt(g.v) : 'N/A', { x, y: y + 0.98, w, h: 0.3, fontSize: 18, bold: true, fontFace: HEAD, align: 'center', color: has ? INK : MUTED });
    text(s2, has ? `Target ${g.target}%` : g.missing, { x, y: y + 1.3, w, h: 0.22, fontSize: 10, color: has ? MUTED : RED, align: 'center' });
    hint(s2, g.note, x + 0.15, y + h - 0.3, w - 0.3, 0.26);
  });

  // Costliest vehicles – cost per KM
  const top8 = (r.top10 || []).slice(0, 8);
  box(s2, 0.5, 3.4, 4.6, 3.0, 'FFFFFF');
  panelTitle(s2, 'Costliest vehicles – cost per KM', 0.68, 3.5, 4.25);
  if (top8.length) {
    s2.addChart(pres.charts.BAR, [{ name: '₹ per KM', labels: top8.map((v) => v.Vehicle_No), values: top8.map((v) => v.costPerKm) }], {
      x: 0.6, y: 3.82, w: 4.4, h: 2.2, barDir: 'bar', chartColors: [ORANGE], showLegend: false, showValue: true, dataLabelPosition: 'outEnd', dataLabelFormatCode: '₹0.00',
      dataLabelColor: INK, dataLabelFontSize: 9, dataLabelFontFace: '+mn-lt', catAxisOrientation: 'maxMin', catAxisLabelColor: INK, catAxisLabelFontSize: 9, catAxisLabelFontFace: '+mn-lt',
      valAxisHidden: true, valGridLine: { style: 'none' }, catGridLine: { style: 'none' }, barGapWidthPct: 60, altText: 'Vehicles with the highest cost per KM',
    });
  } else text(s2, 'Not enough KM yet to rank vehicles.', { x: 0.7, y: 4.6, w: 4.2, h: 0.4, fontSize: 12, color: MUTED });
  hint(s2, `Overall cost ÷ KM, vehicles with ${r.minKmForRank || 100}+ KM – check these bills first`, 0.68, 6.05, 4.3);

  // Month by month (last 6 months) with ▲ / ▼ vs the month before
  box(s2, 5.25, 3.4, 7.58, 3.0, 'FFFFFF');
  panelTitle(s2, 'Month by month – last 6 months', 5.43, 3.5, 7.2);
  const H = (t, al = 'center') => ({ text: t, options: { bold: true, color: INK, fill: { color: BRAND }, align: al, fontSize: 10, fontFace: BODY } });
  const lastTwo = m6.slice(-2);
  const rowsDef = [
    ['Overall cost', (m) => m.overall, inrShort, true],
    ['Operating cost', (m) => m.operating, inrShort, true],
    ['Cost per KM', (m) => m.costPerKm, perKm, true],
    ['Total KM', (m) => m.km, num, false],
    ['KM per litre', (m) => m.kmpl, (x) => (x === null || x === undefined ? 'N/A' : String(x)), false],
    ['Utilization', (m) => m.utilization, pctTxt, false],
  ];
  const tbl = [[H('Measure', 'left'), ...m6.map((m) => H(monName(m.month))), H(lastTwo.length === 2 ? `${monName(lastTwo[1].month)} vs ${monName(lastTwo[0].month)}` : 'Change')]];
  for (const [label, f, fmt, lower] of rowsDef) {
    const c = lastTwo.length === 2 ? chg(f(lastTwo[1]), f(lastTwo[0])) : null;
    tbl.push([{ text: label, options: { bold: true, align: 'left' } }, ...m6.map((m) => ({ text: fmt(f(m)), options: { align: 'right' } })),
      { text: changeRun(c, { lowerIsBetter: lower, vs: '', size: 10 }), options: { align: 'right' } }]);
  }
  s2.addTable(tbl, { x: 5.4, y: 3.85, w: 7.28, colW: [1.38, ...m6.map(() => 0.82), 0.98], fontSize: 10, fontFace: BODY, color: INK, border: { type: 'solid', pt: 0.5, color: LINE }, rowH: 0.29, valign: 'middle', margin: 0.04 });
  hint(s2, `▲ / ▼ = this month against the month before; red = worse, green = better${partial}`, 5.43, 6.05, 7.2);

  // Strip: quarter, fuel, maintenance, compliance
  const qc = p.quarter.current; const qp = p.quarter.previous;
  const cat = (name) => ((r.categories || []).find((c) => c.name === name) || {}).amount || 0;
  const strip = [
    [`${qc.name} vs ${qp.name}`, inrShort(qc.overall), changeRun(chg(qc.overall, qp.overall), { vs: 'overall cost', size: 10 })],
    ['Fuel', inrShort(cat('Fuel')), [{ text: val(k.excessFuelCost) > 0 ? `Excess vs benchmark ${inrShort(val(k.excessFuelCost))}` : val(k.excessFuelCost) === null || val(k.excessFuelCost) === undefined ? 'Set benchmark KM/L to see excess fuel' : 'Within the mileage benchmark', options: { fontSize: 10, color: val(k.excessFuelCost) > 0 ? RED : MUTED } }]],
    ['Maintenance', inrShort(cat('Maintenance')), [{ text: `${(p.leaks || []).find((x) => /Repeat/.test(x.leak))?.cases || 0} repeat repairs`, options: { fontSize: 10, color: MUTED } }]],
    ['Alerts open', `${p.alertCounts.high} high`, [{ text: `${p.alertCounts.medium} medium · ${p.alertCounts.low} low – see Reports › Alerts`, options: { fontSize: 10, color: MUTED } }]],
  ];
  strip.forEach(([label, v, c], i) => {
    const x = 0.5 + i * 3.11;
    box(s2, x, 6.5, 2.97, 0.58, BAND);
    text(s2, [{ text: `${label}  `, options: { fontSize: 10, bold: true, color: MUTED } }, { text: v, options: { fontSize: 13, bold: true, fontFace: HEAD } }], { x: x + 0.12, y: 6.53, w: 2.75, h: 0.27 });
    text(s2, c, { x: x + 0.12, y: 6.8, w: 2.78, h: 0.25 });
  });
  s2.addNotes(`Utilization ${pctTxt(val(k.dayUtilization))}, availability ${pctTxt(val(k.availability))}, KM per litre ${val(k.kmpl) ?? 'N/A'} against benchmark ${val(k.benchmarkKmpl) ?? 'not set'}. Costliest vehicle per KM: ${top8[0] ? `${top8[0].Vehicle_No} at ${perKm(top8[0].costPerKm)}` : 'none'}.`);

  // ======================================================== Slide 3 – leakages
  const s3 = pres.addSlide();
  frame(s3, 3, 'Leakages, cost impact & C&B recommendations', `${period}  ·  where money is lost, how much, and what to do`);
  const leaks = [...(p.deckLeaks || [])].sort((a, b) => (b.amount || 0) - (a.amount || 0));
  const total = p.deckLeakTotal || 0;
  box(s3, 0.5, 1.2, 3.55, 5.85);
  text(s3, 'Estimated leakage', { x: 0.7, y: 1.35, w: 3.2, h: 0.28, fontSize: 12, bold: true, color: MUTED });
  text(s3, inrShort(total), { x: 0.7, y: 1.65, w: 3.2, h: 0.75, fontSize: 40, bold: true, fontFace: HEAD, color: total > 0 ? RED : GOOD });
  text(s3, [{ text: 'in this period  ·  ', options: { color: MUTED } }, { text: `≈ ${inrShort(p.deckLeakAnnual)} a year`, options: { bold: true } }, { text: ' if not fixed', options: { color: MUTED } }], { x: 0.7, y: 2.42, w: 3.25, h: 0.3, fontSize: 11 });
  const byArea = [...leaks.reduce((m, x) => m.set(x.area, (m.get(x.area) || 0) + (x.amount || 0)), new Map())].filter(([, a]) => a > 0).sort((a, b) => b[1] - a[1]);
  if (byArea.length) {
    s3.addChart(pres.charts.BAR, [{ name: '₹ leakage', labels: byArea.map((x) => x[0]), values: byArea.map((x) => Math.round(x[1])) }], {
      x: 0.6, y: 2.85, w: 3.35, h: 2.7, barDir: 'bar', chartColors: [RED], showLegend: false, showValue: true, dataLabelPosition: 'outEnd', dataLabelFormatCode: '₹#,##0',
      dataLabelColor: INK, dataLabelFontSize: 9, dataLabelFontFace: '+mn-lt', catAxisOrientation: 'maxMin', catAxisLabelColor: INK, catAxisLabelFontSize: 10, catAxisLabelFontFace: '+mn-lt',
      valAxisHidden: true, valGridLine: { style: 'none' }, catGridLine: { style: 'none' }, barGapWidthPct: 50, altText: 'Estimated leakage by area',
    });
  } else text(s3, 'No leakage with a ₹ value found in this period.', { x: 0.7, y: 3.6, w: 3.2, h: 0.5, fontSize: 12, color: MUTED });
  hint(s3, 'Estimated from benchmarks, 3-month averages, budgets and fixed cost – where to look, not proven loss. Year = period × 365 ÷ days.', 0.7, 5.75, 3.2, 1.2);

  const L = (t) => ({ text: t, options: { bold: true, color: INK, fill: { color: BRAND }, fontSize: 10.5, fontFace: BODY } });
  const show = leaks.slice(0, 8);
  const lt = [[L('#'), L('Leakage found'), L('Vehicles'), { text: '₹ period', options: { bold: true, fill: { color: BRAND }, align: 'right', fontSize: 10.5 } }, { text: '₹ a year', options: { bold: true, fill: { color: BRAND }, align: 'right', fontSize: 10.5 } }, L('C&B recommendation  ·  owner')]];
  show.forEach((x, i) => lt.push([
    { text: String(i + 1), options: { align: 'center', color: MUTED } },
    { text: [{ text: `${x.area}: `, options: { bold: true, color: ORANGE } }, ...runs(x.leak)] },
    { text: x.found || '—', options: { fontSize: 9.5, color: MUTED } },
    { text: x.amount ? inrShort(x.amount) : 'Check bills', options: { align: 'right', bold: Boolean(x.amount), color: x.amount ? RED : MUTED } },
    { text: x.annual ? inrShort(x.annual) : '—', options: { align: 'right', color: MUTED } },
    { text: [...runs(x.recommendation), { text: `  ·  ${x.owner}`, options: { color: MUTED, italic: true } }] },
  ]));
  if (!show.length) lt.push([{ text: '', options: {} }, { text: 'No leakage signals in this period.', options: { colspan: 5, color: MUTED } }]);
  else lt.push([{ text: '', options: { fill: { color: 'FFF3DC' } } }, { text: 'Total estimated leakage', options: { bold: true, fill: { color: 'FFF3DC' } } }, { text: `${leaks.length} findings`, options: { fill: { color: 'FFF3DC' }, color: MUTED } },
    { text: inrShort(total), options: { bold: true, align: 'right', color: RED, fill: { color: 'FFF3DC' } } }, { text: inrShort(p.deckLeakAnnual), options: { bold: true, align: 'right', fill: { color: 'FFF3DC' } } },
    { text: 'Fix the top 3 first – they carry most of the money', options: { bold: true, fill: { color: 'FFF3DC' } } }]);
  s3.addTable(lt, { x: 4.2, y: 1.2, w: 8.63, colW: [0.35, 2.55, 1.35, 0.9, 0.9, 2.58], fontSize: 10.5, fontFace: BODY, color: INK, border: { type: 'solid', pt: 0.5, color: LINE }, valign: 'middle', margin: 0.05, autoPage: false });
  const gaps = (p.gaps || []).filter((g) => g.area === 'Data').map((g) => String(g.gap).replace(/\*\*/g, '').replace(/ filled for only.*/, ''));
  text(s3, [{ text: 'Data gaps hiding cost: ', options: { bold: true, color: INK } }, { text: gaps.length ? `${gaps.slice(0, 5).join(', ')} – fill these in OTMS and the N/A figures and their leakages appear.` : 'none – every key input is filled.', options: { color: MUTED } }],
    { x: 4.2, y: 6.6, w: 8.63, h: 0.45, fontSize: 10, valign: 'bottom' });
  s3.addNotes(`Estimated leakage ${inr(total)} in ${period}, about ${inr(p.deckLeakAnnual)} a year. ${show.slice(0, 3).map((x, i) => `${i + 1}. ${String(x.leak).replace(/\*\*/g, '')}: ${String(x.recommendation).replace(/\*\*/g, '')} (owner ${x.owner}).`).join(' ')}`);

  return pres;
}

// ---------------------------------------------------------------- browser download
function loadLib() {
  if (window.PptxGenJS) return Promise.resolve(window.PptxGenJS);
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'assets/vendor/pptxgen.bundle.js';
    s.onload = () => (window.PptxGenJS ? resolve(window.PptxGenJS) : reject(new Error('PowerPoint maker did not load')));
    s.onerror = () => reject(new Error('Could not load the PowerPoint maker – check the connection and try again'));
    document.head.appendChild(s);
  });
}
async function dataUrl(src) {
  try {
    const b = await (await fetch(src)).blob();
    return await new Promise((res) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).replace(/^data:/, '')); fr.readAsDataURL(b); });
  } catch { return null; }
}
/** r = Fleet MIS summary on screen, p = pack for the same dates. Saves "OTMS Transport MIS <from> to <to>.pptx". */
export async function downloadDeck(r, p, preparedBy = '') {
  const [Lib, otto, cb] = await Promise.all([loadLib(), dataUrl('assets/img/otto-logo.png'), dataUrl('assets/img/cb-logo.jpg')]);
  const pres = buildDeck(Lib, { r, p, logos: { otto, cb }, preparedBy });
  const fileName = `OTMS Transport MIS ${r.from} to ${r.to}.pptx`;
  // Repack without empty folder entries, which OneDrive / Google Drive can fail to open.
  const Zip = window.JSZip;
  if (!Zip) { await pres.writeFile({ fileName }); return; }
  const src = await Zip.loadAsync(await pres.write({ outputType: 'arraybuffer' }));
  const out = new Zip();
  for (const name of Object.keys(src.files)) if (!src.files[name].dir) out.file(name, await src.files[name].async('uint8array'), { createFolders: false });
  const blob = await out.generateAsync({ type: 'blob', compression: 'DEFLATE', mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = fileName;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
