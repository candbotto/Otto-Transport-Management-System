/**
 * Fleet MIS presentation – exactly 3 slides (16:9) for the MD, client MD and CFO. 29 Dec 2026: rebuilt from r.executive
 *   Slide 1  Executive fleet performance summary – 8 KPI cards (current · previous · variance · % · favourable) + summary
 *   Slide 2  Expense analysis – table with contribution %, current vs previous chart, contribution chart, insight
 *   Slide 3  Cost leakage table – area · gap · ₹ impact (or "To be validated") · evidence · C&B recommendation · priority
 * (Earlier layout, 26 Dec 2026, kept below for reference only:)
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
    text(s, [{ text: 'OTMS Fleet MIS', options: { bold: true } }, { text: `  ·  ${period}  ·  Prepared by C&B Consulting & Beyond${preparedBy ? ` (${preparedBy})` : ''}  ·  Generated ${dmy(new Date().toISOString().slice(0, 10))}` }],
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

  // ======================================================== Executive deck (29 Dec 2026) – exactly 3 slides
  const e = r.executive || { kpis: [], expenses: [], expenseTotal: {}, drivers: { up: [], down: [], vehicles: [] }, leaks: [] };
  const prevLabel = e.previous ? `${dmy(e.previous.from)} – ${dmy(e.previous.to)}` : prevPeriod;
  const U = (v, unit) => {
    if (v === null || v === undefined) return 'N/A';
    const sg = v < 0 ? '-' : ''; const a = Math.abs(v);
    if (unit === 'inr') return `${sg}₹${fmtIn(Math.round(a))}`;
    if (unit === 'perkm') return `${sg}₹${fmtIn(a, 2)}`;
    if (unit === 'km') return `${sg}${fmtIn(Math.round(a))} KM`;
    if (unit === 'litre') return `${sg}${fmtIn(Math.round(a))} L`;
    if (unit === 'kmpl') return `${sg}${fmtIn(a, 2)}`;
    if (unit === 'pct') return `${sg}${trim(a.toFixed(1))}%`;
    return `${sg}${fmtIn(a, 1)}`;
  };
  const toneColor = (t) => (t === 'good' ? GOOD : t === 'bad' ? RED : MUTED);
  const arrowOf = (x) => (x.dir === 'up' ? '▲' : x.dir === 'down' ? '▼' : '');
  const diffOf = (x, unit) => (x.diff === null || x.diff === undefined ? 'N/A' : `${x.diff > 0 ? '+' : x.diff < 0 ? '-' : ''}${unit === 'pct' ? `${trim(Math.abs(x.diff).toFixed(1))} pts` : U(Math.abs(x.diff), unit)}`);
  const pctOf = (x) => (x.pct === null || x.pct === undefined ? 'N/A' : `${x.pct > 0 ? '+' : x.pct < 0 ? '-' : ''}${trim(Math.abs(x.pct).toFixed(1))}%`);

  // ---- Slide 1: executive fleet performance summary
  const s1 = pres.addSlide();
  frame(s1, 1, 'Executive fleet performance summary', `${period}  vs  ${prevLabel}  ·  ${e.comparable || ''}`);
  const pick = ['operatingCost', 'totalKm', 'fuelLitres', 'kmpl', 'costPerKm', 'costPerEmployee', 'utilization', 'availability'];
  const cards1 = pick.map((key) => e.kpis.find((x) => x.key === key)).filter(Boolean);
  cards1.forEach((x, i) => {
    const cx = 0.5 + (i % 4) * 3.11; const cy = 1.15 + Math.floor(i / 4) * 2.2; const cw = 2.97; const ch = 2.05;
    box(s1, cx, cy, cw, ch);
    s1.addShape(pres.shapes.RECTANGLE, { x: cx + 0.02, y: cy + 0.02, w: cw - 0.04, h: 0.06, fill: { color: x.tone === 'good' ? GOOD : x.tone === 'bad' ? RED : LINE }, line: { color: x.tone === 'good' ? GOOD : x.tone === 'bad' ? RED : LINE, width: 0 } });
    text(s1, x.label, { x: cx + 0.16, y: cy + 0.14, w: cw - 0.32, h: 0.26, fontSize: 11, bold: true, color: MUTED, fit: 'shrink' });
    text(s1, U(x.cur, x.unit), { x: cx + 0.16, y: cy + 0.42, w: cw - 0.32, h: 0.5, fontSize: 22, bold: true, fontFace: HEAD, fit: 'shrink' });
    if (x.cur === null && x.na) text(s1, x.na, { x: cx + 0.16, y: cy + 0.95, w: cw - 0.32, h: 0.5, fontSize: 10, color: MUTED });
    else {
      text(s1, `Prev ${U(x.prev, x.unit)}`, { x: cx + 0.16, y: cy + 0.93, w: cw - 0.32, h: 0.24, fontSize: 10.5, color: MUTED });
      text(s1, [{ text: `${arrowOf(x)} ${diffOf(x, x.unit)}  (${pctOf(x)})`, options: { bold: true, color: toneColor(x.tone) } },
        ...(x.tone !== 'neutral' && x.diff !== null ? [{ text: `  ${x.tone === 'good' ? 'Favourable' : 'Unfavourable'}`, options: { color: toneColor(x.tone), fontSize: 9 } }] : [])],
      { x: cx + 0.16, y: cy + 1.18, w: cw - 0.32, h: 0.26, fontSize: 11, fit: 'shrink' });
    }
    hint(s1, x.hint, cx + 0.16, cy + 1.5, cw - 0.32, 0.48);
  });
  box(s1, 0.5, 5.65, 12.33, 1.35, BAND);
  text(s1, [{ text: 'Executive summary  ', options: { bold: true, fontFace: HEAD, fontSize: 13 } }, { text: e.summary || '', options: { fontSize: 12 } }], { x: 0.7, y: 5.75, w: 11.9, h: 0.6, fit: 'shrink' });
  text(s1, [{ text: 'Basis: ', options: { bold: true } }, { text: `${e.basis ? e.basis.text : ''}${e.basis && (e.basis.pending || e.basis.rejected) ? `  Pending ${U(e.basis.pending, 'inr')} · rejected ${U(e.basis.rejected, 'inr')} shown separately.` : ''}  Variance = current − previous; % = variance ÷ previous (N/A when previous is 0).` }],
    { x: 0.7, y: 6.38, w: 11.9, h: 0.5, fontSize: 9.5, color: MUTED, fit: 'shrink' });

  // ---- Slide 2: financial expense analysis & cost comparison
  const s2 = pres.addSlide();
  frame(s2, 2, 'Expense analysis & cost comparison', `${period}  vs  ${prevLabel}  ·  contribution = expense ÷ operating cost`);
  const ex = e.expenses || []; const tot = e.expenseTotal || {};
  const hc = (t, align = 'left') => ({ text: t, options: { bold: true, color: INK, fill: { color: BRAND }, align } });
  const rowsT = [[hc('Expense'), hc('Current', 'right'), hc('Previous', 'right'), hc('Difference', 'right'), hc('Change %', 'right'), hc('Share %', 'right')]];
  const maxUp = (e.drivers.up || [])[0]; const maxDown = (e.drivers.down || [])[0]; const largest = e.drivers.largest;
  for (const x of [...ex, { ...tot, name: 'Total operating cost', total: true }]) {
    const hl = !x.total && largest && x.name === largest.name;
    const base = { fill: { color: x.total ? 'FFF3DC' : hl ? 'F6F8F7' : 'FFFFFF' }, bold: !!x.total };
    rowsT.push([
      { text: `${x.name}${hl ? '  (largest)' : ''}`, options: { ...base } },
      { text: U(x.cur, 'inr'), options: { ...base, align: 'right' } },
      { text: U(x.prev, 'inr'), options: { ...base, align: 'right' } },
      { text: `${arrowOf(x)} ${diffOf(x, 'inr')}`, options: { ...base, align: 'right', color: toneColor(x.tone), bold: true } },
      { text: pctOf(x), options: { ...base, align: 'right', color: toneColor(x.tone), bold: true } },
      { text: x.share === null || x.share === undefined ? '—' : `${trim(Number(x.share).toFixed(1))}%`, options: { ...base, align: 'right' } },
    ]);
  }
  s2.addTable(rowsT, { x: 0.5, y: 1.2, w: 7.5, colW: [2.05, 1.15, 1.15, 1.2, 0.95, 1.0], fontSize: 11, fontFace: BODY, color: INK, rowH: 0.42, border: { type: 'solid', pt: 0.5, color: LINE }, valign: 'middle', margin: 0.06, autoPage: false });
  box(s2, 8.2, 1.2, 4.63, 2.75, 'FFFFFF');
  panelTitle(s2, 'Current vs previous (₹)', 8.35, 1.27, 4.3);
  s2.addChart(pres.charts.BAR, [
    { name: 'Previous', labels: ex.map((x) => x.name), values: ex.map((x) => Math.round(x.prev || 0)) },
    { name: 'Current', labels: ex.map((x) => x.name), values: ex.map((x) => Math.round(x.cur || 0)) },
  ], { x: 8.25, y: 1.58, w: 4.5, h: 2.3, barDir: 'col', barGrouping: 'clustered', chartColors: [NAVY, ORANGE], showLegend: true, legendPos: 't', legendFontSize: 9, legendFontFace: '+mn-lt',
    catAxisLabelFontSize: 9, catAxisLabelFontFace: '+mn-lt', catAxisLabelColor: MUTED, valAxisLabelFontSize: 8, valAxisLabelColor: MUTED, valAxisLabelFormatCode: '#,##0', valGridLine: { color: TRACK, size: 0.5 }, catGridLine: { style: 'none' }, altText: 'Expense current vs previous' });
  box(s2, 8.2, 4.1, 4.63, 2.0, 'FFFFFF');
  panelTitle(s2, 'Cost contribution (%)', 8.35, 4.17, 4.3);
  const shares = ex.filter((x) => x.cur > 0).sort((a, b) => b.cur - a.cur);
  if (shares.length) {
    s2.addChart(pres.charts.BAR, [{ name: 'Share %', labels: shares.map((x) => x.name), values: shares.map((x) => Math.round((x.share || 0) * 10) / 10) }], {
      x: 8.25, y: 4.45, w: 4.5, h: 1.6, barDir: 'bar', chartColors: [ORANGE], showValue: true, dataLabelPosition: 'outEnd', dataLabelFontSize: 9, dataLabelFormatCode: '0.0"%"', dataLabelColor: INK,
      catAxisLabelFontSize: 9, catAxisLabelColor: INK, catAxisOrientation: 'maxMin', valAxisHidden: true, valGridLine: { style: 'none' }, catGridLine: { style: 'none' }, showLegend: false, altText: 'Share of operating cost' });
  }
  const insightRuns = [
    { text: 'Management insight  ', options: { bold: true, fontFace: HEAD, fontSize: 12 } },
    { text: largest ? `Largest: ${largest.name} ${trim(Number(largest.share || 0).toFixed(1))}% of cost. ` : '', options: {} },
    { text: maxUp ? `Biggest increase: ${maxUp.name} +${U(maxUp.diff, 'inr')} (${pctOf(maxUp)}). ` : '', options: { color: RED } },
    { text: maxDown ? `Biggest decrease: ${maxDown.name} -${U(Math.abs(maxDown.diff), 'inr')} (${pctOf(maxDown)}). ` : '', options: { color: GOOD } },
    { text: (e.drivers.vehicles || [])[0] ? `Top vehicle rise: ${e.drivers.vehicles[0].vehicle} +${U(e.drivers.vehicles[0].diff, 'inr')}${e.drivers.vehicles[0].mainPart ? ` (${e.drivers.vehicles[0].mainPart})` : ''}.` : '', options: {} },
  ].filter((x) => x.text);
  box(s2, 0.5, 4.55, 7.5, 1.55, BAND);
  text(s2, insightRuns, { x: 0.68, y: 4.65, w: 7.15, h: 1.35, fontSize: 11, fit: 'shrink' });
  hint(s2, 'Fuel = fills + AdBlue · Maintenance = bills + tyres · FASTag = tolls, corrections, fees · Other = approved OT + accidents + other variable', 0.5, 6.25, 12.33, 0.4);

  // ---- Slide 3: cost leakage, operational gaps & C&B recommendations
  const s3 = pres.addSlide();
  frame(s3, 3, 'Cost leakage, operational gaps & C&B recommendations', `${period}  ·  ₹ only where OTMS records prove it`);
  const leaks = e.leaks || []; const show = leaks.slice(0, 8);
  const lt = [[hc('Operational area'), hc('Identified gap'), hc('Financial impact', 'right'), hc('Evidence / calculation'), hc('C&B team recommendation'), hc('Priority', 'center')]];
  for (const l of show) {
    const pc = l.priority === 'High' ? RED : l.priority === 'Medium' ? ORANGE : MUTED;
    lt.push([
      { text: l.area, options: { bold: true } }, { text: l.gap },
      { text: l.impact ? U(l.impact, 'inr') : 'To be validated', options: { align: 'right', bold: !!l.impact, color: l.impact ? INK : MUTED, italic: !l.impact } },
      { text: l.evidence, options: { color: MUTED } }, { text: l.rec },
      { text: l.priority, options: { align: 'center', bold: true, color: pc } },
    ]);
  }
  if (!show.length) lt.push([{ text: 'No leakage found in this period from the records available.', options: { colspan: 6, color: MUTED } }]);
  const fontSz = show.length > 6 ? 10 : 10.5;
  s3.addTable(lt, { x: 0.5, y: 1.2, w: 12.33, colW: [1.6, 2.9, 1.35, 2.15, 3.43, 0.9], fontSize: fontSz, fontFace: BODY, color: INK, border: { type: 'solid', pt: 0.5, color: LINE }, valign: 'middle', margin: 0.05, autoPage: false });
  const more = leaks.length - show.length;
  text(s3, [{ text: `Measured leakage ${U(e.leakTotal || 0, 'inr')}`, options: { bold: true } },
    { text: `${tot.cur ? ` (${trim(((e.leakTotal || 0) / tot.cur * 100).toFixed(1))}% of operating cost)` : ''}.  "To be validated" = gap seen in records, ₹ not provable yet.${more > 0 ? `  +${more} more in OTMS › Fleet MIS.` : ''}  Priority: High = 1%+ of operating cost.`, options: { color: MUTED } }],
  { x: 0.5, y: 6.55, w: 12.33, h: 0.45, fontSize: 10, valign: 'bottom' });
  s3.addNotes(`Leakage ${U(e.leakTotal || 0, 'inr')}. ${show.slice(0, 3).map((l, i) => `${i + 1}. ${l.area}: ${l.gap} – ${l.rec}.`).join(' ')}`);

  void p; void kpiCard; void changeRun; void runs; void SERIES; void inrShort; void perKm; void num; void pctTxt; void val; void chg; void monName; void GREEN; void inr; void k;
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
