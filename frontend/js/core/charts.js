import { h } from './dom.js';

/**
 * Small SVG charts for the Reports screens – no library (the page's security rules allow only its own scripts).
 * Colours from the C&B theme (validated for colour-blind readers): orange #e08a00, green #3a8a5c, navy #1f4f8f;
 * status: good #2e7d4f, critical #c8463b, none #ced2d0. Every chart has a hover tooltip and a table view.
 */
export const C = { s1: '#e08a00', s2: '#3a8a5c', s3: '#1f4f8f', good: '#2e7d4f', bad: '#c8463b', none: '#ced2d0', grid: '#edf0f4', axis: '#c6cad0', ink: '#0b2014', muted: '#5f6b7a' };
const NS = 'http://www.w3.org/2000/svg';
const s = (tag, attrs = {}, ...kids) => {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== undefined && v !== false) el.setAttribute(k, String(v));
  for (const k of kids.flat()) if (k !== null && k !== undefined) el.appendChild(typeof k === 'string' || typeof k === 'number' ? document.createTextNode(String(k)) : k);
  return el;
};

// ------------------------------------------------------------------ Indian number formats
const nf = (d) => new Intl.NumberFormat('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d });
const trim = (t) => (t.includes('.') ? t.replace(/0+$/, '').replace(/\.$/, '') : t);
/** ₹950 · ₹12.5K · ₹2.03 L · ₹2.03 Cr – for cards and chart labels. The exact amount goes in the tooltip. */
export function inrShort(n) {
  if (n === null || n === undefined || n === '' || !Number.isFinite(Number(n))) return '—';
  const v = Number(n); const a = Math.abs(v); const sign = v < 0 ? '−' : '';
  if (a >= 1e7) return `${sign}₹${trim(nf(2).format(a / 1e7))} Cr`;
  if (a >= 1e5) return `${sign}₹${trim(nf(2).format(a / 1e5))} L`;
  if (a >= 1e3) return `${sign}₹${trim(nf(1).format(a / 1e3))}K`;
  return `${sign}₹${trim(nf(a < 100 ? 2 : 0).format(a))}`;
}
/** ₹1,23,456.78 – exact, Indian grouping. */
export const inrFull = (n) => (n === null || n === undefined || n === '' ? '—' : `${Number(n) < 0 ? '−' : ''}₹${nf(2).format(Math.abs(Number(n)))}`);
/** 1,23,456 or 12.5K / 2.03 L for plain numbers on axes. */
export function numShort(n) {
  const a = Math.abs(Number(n) || 0); const sign = Number(n) < 0 ? '−' : '';
  if (a >= 1e7) return `${sign}${trim(nf(2).format(a / 1e7))} Cr`;
  if (a >= 1e5) return `${sign}${trim(nf(2).format(a / 1e5))} L`;
  if (a >= 1e4) return `${sign}${trim(nf(1).format(a / 1e3))}K`;
  return `${sign}${nf(a % 1 ? 1 : 0).format(a)}`;
}

// ------------------------------------------------------------------ tooltip (one, shared)
let tip = null;
function showTip(evt, html) {
  if (!tip) { tip = h('div', { class: 'chart-tip', role: 'status' }); document.body.appendChild(tip); }
  tip.replaceChildren(...(Array.isArray(html) ? html : [html]).map((x) => (typeof x === 'string' ? h('div', {}, x) : x)));
  tip.hidden = false;
  const x = Math.min(evt.clientX + 14, window.innerWidth - tip.offsetWidth - 8);
  const y = Math.max(8, evt.clientY - tip.offsetHeight - 10);
  tip.style.left = `${x}px`; tip.style.top = `${y}px`;
}
const hideTip = () => { if (tip) tip.hidden = true; };
const hover = (el, lines) => {
  el.addEventListener('mousemove', (e) => showTip(e, lines));
  el.addEventListener('mouseleave', hideTip);
  el.setAttribute('tabindex', '0');
  el.addEventListener('focus', () => { const r = el.getBoundingClientRect(); showTip({ clientX: r.right, clientY: r.top }, lines); });
  el.addEventListener('blur', hideTip);
  return el;
};

/** Chart card: title, optional subtitle, the chart, a legend and a "Table" view of the same numbers. */
export function chartCard(title, sub, chart, { legend = null, table = null, wide = false } = {}) {
  // 28 Dec 2026: the "Table" button sits at the right end of the title row; the table opens below the chart.
  const box = table ? h('div', { class: 'chart-table', hidden: true }, table) : null;
  const btn = table ? h('button', { class: 'btn small chart-table-btn', type: 'button', 'aria-expanded': 'false',
    onclick: () => { box.hidden = !box.hidden; btn.setAttribute('aria-expanded', String(!box.hidden)); btn.classList.toggle('open', !box.hidden); } }, 'Table') : null;
  return h('div', { class: `card chart-card${wide ? ' wide' : ''}` },
    h('div', { class: 'chart-head' }, h('h2', {}, title, sub ? h('small', {}, ` ${sub}`) : null), btn),
    legend ? h('div', { class: 'chart-legend' }, legend.map(([name, color, kind]) => h('span', {}, h('i', { class: kind === 'line' ? 'ln' : kind === 'tick' ? 'tk' : '', style: { background: color } }), name))) : null,
    chart,
    box);
}
const empty = (msg = 'No data in this period.') => h('p', { class: 'empty chart-empty' }, msg);

// ------------------------------------------------------------------ gauge (semi-circle)
/**
 * value 0…max on a half dial; `target` draws a dashed tick. `good` = 'high' (more is better) or 'low'.
 * Colour: green when on the good side of the target (or ≥ 75 % of max without one), orange in between, red far off.
 */
export function gauge({ label, value, max = 100, target = null, unit = '%', good = 'high', sub = '', format = null }) {
  const W = 180; const H = 112; const cx = W / 2; const cy = 96; const R = 74; const SW = 14;
  const fmt = format || ((v) => `${numShort(v)}${unit}`);
  const box = h('div', { class: 'gauge' });
  const pt = (f) => [cx - R * Math.cos(Math.PI * f), cy - R * Math.sin(Math.PI * f)];
  const arc = (f0, f1) => { const [x0, y0] = pt(f0); const [x1, y1] = pt(f1); return `M${x0},${y0} A${R},${R} 0 0 1 ${x1},${y1}`; }; // a half dial never passes 180°
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `${label}: ${value === null ? 'not available' : fmt(value)}` });
  svg.appendChild(s('path', { d: arc(0, 1), fill: 'none', stroke: C.grid, 'stroke-width': SW, 'stroke-linecap': 'round' }));
  if (value !== null && value !== undefined) {
    const f = Math.max(0.001, Math.min(1, value / max));
    const ref = target ?? max * 0.75;
    const ok = good === 'high' ? value >= ref : value <= ref;
    const near = good === 'high' ? value >= ref * 0.85 : value <= ref * 1.15;
    svg.appendChild(s('path', { d: arc(0, f), fill: 'none', stroke: ok ? C.good : near ? C.s1 : C.bad, 'stroke-width': SW, 'stroke-linecap': 'round' }));
    if (target !== null && target !== undefined) {
      const tf = Math.max(0, Math.min(1, target / max));
      const [x0, y0] = [cx - (R - SW) * Math.cos(Math.PI * tf), cy - (R - SW) * Math.sin(Math.PI * tf)];
      const [x1, y1] = [cx - (R + SW) * Math.cos(Math.PI * tf), cy - (R + SW) * Math.sin(Math.PI * tf)];
      svg.appendChild(s('line', { x1: x0, y1: y0, x2: x1, y2: y1, stroke: C.muted, 'stroke-width': 1.5, 'stroke-dasharray': '3 2' }));
    }
  }
  svg.appendChild(s('text', { x: cx, y: cy - 10, 'text-anchor': 'middle', class: 'g-val' }, value === null || value === undefined ? 'N/A' : fmt(value)));
  svg.appendChild(s('text', { x: cx - R, y: cy + 14, 'text-anchor': 'middle', class: 'g-ax' }, '0'));
  svg.appendChild(s('text', { x: cx + R, y: cy + 14, 'text-anchor': 'middle', class: 'g-ax' }, good === 'low' && unit === '%' ? `${max}%` : fmt(max)));
  hover(svg, [h('b', {}, label), value === null || value === undefined ? 'Not available yet' : `Value: ${fmt(value)}`, target !== null && target !== undefined ? `Target: ${fmt(target)}` : '', sub].filter(Boolean));
  box.append(h('div', { class: 'g-k' }, label), svg, sub ? h('div', { class: 's' }, sub) : null);
  return box;
}

// ------------------------------------------------------------------ axes helpers
function niceMax(v) {
  if (!(v > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(v)); const m = v / p;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10) * p;
}

/**
 * Line chart over categories (months). series: [{ name, color, values: [n|null] }], one y-axis (same unit).
 * Crosshair + tooltip with every series at that point; the last point of each line is labelled.
 */
export function lineChart({ labels, series, format = numShort, height = 220 }) {
  const vals = series.flatMap((x) => x.values).filter((v) => v !== null && v !== undefined);
  if (!labels.length || !vals.length) return empty();
  const W = 560; const H = height; const L = 54; const R = 64; const T = 14; const B = 28;
  const max = niceMax(Math.max(...vals) * 1.08);
  const x = (i) => L + (labels.length === 1 ? (W - L - R) / 2 : (i * (W - L - R)) / (labels.length - 1));
  const y = (v) => T + (1 - v / max) * (H - T - B);
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img', 'aria-label': series.map((x2) => x2.name).join(', ') });
  for (let k = 0; k <= 4; k += 1) {
    const v = (max * k) / 4;
    svg.appendChild(s('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), stroke: k ? C.grid : C.axis, 'stroke-width': 1 }));
    svg.appendChild(s('text', { x: L - 6, y: y(v) + 4, 'text-anchor': 'end', class: 'c-ax' }, format(v)));
  }
  const step = Math.ceil(labels.length / 8);
  labels.forEach((l, i) => { if (i % step === 0 || i === labels.length - 1) svg.appendChild(s('text', { x: x(i), y: H - 8, 'text-anchor': 'middle', class: 'c-ax' }, l)); });
  for (const sr of series) {
    let d = ''; let pen = false;
    sr.values.forEach((v, i) => { if (v === null || v === undefined) { pen = false; return; } d += `${pen ? 'L' : 'M'}${x(i)},${y(v)} `; pen = true; });
    svg.appendChild(s('path', { d, fill: 'none', stroke: sr.color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
    sr.values.forEach((v, i) => { if (v !== null && v !== undefined) svg.appendChild(s('circle', { cx: x(i), cy: y(v), r: 4, fill: sr.color, stroke: '#fff', 'stroke-width': 2 })); });
    const li = sr.values.map((v, i) => (v === null || v === undefined ? -1 : i)).filter((i) => i >= 0).pop();
    if (li !== undefined) svg.appendChild(s('text', { x: x(li) + 8, y: y(sr.values[li]) + 4, class: 'c-lab' }, format(sr.values[li])));
  }
  const cross = s('line', { y1: T, y2: H - B, stroke: C.axis, 'stroke-width': 1, visibility: 'hidden' });
  svg.appendChild(cross);
  labels.forEach((l, i) => {
    const w = (W - L - R) / Math.max(1, labels.length - 1);
    const hit = s('rect', { x: x(i) - w / 2, y: T, width: Math.max(w, 24), height: H - T - B, fill: 'transparent' });
    hover(hit, [h('b', {}, l), ...series.map((sr) => h('div', {}, h('i', { class: 'dot', style: { background: sr.color } }), `${sr.name}: ${sr.values[i] === null || sr.values[i] === undefined ? 'N/A' : format(sr.values[i])}`))]);
    hit.addEventListener('mouseenter', () => { cross.setAttribute('x1', x(i)); cross.setAttribute('x2', x(i)); cross.setAttribute('visibility', 'visible'); });
    hit.addEventListener('mouseleave', () => cross.setAttribute('visibility', 'hidden'));
    svg.appendChild(hit);
  });
  return svg;
}

/**
 * Horizontal bars, largest first as given. rows: [{ label, value, color?, ref?, tip? }]; `ref` draws a tick
 * (e.g. benchmark). The value sits at the bar's tip.
 */
export function hBars({ rows, format = numShort, color = C.s1, refName = 'Target' }) {
  const vals = rows.map((r) => Math.max(r.value || 0, r.ref || 0));
  if (!rows.length || !vals.some((v) => v > 0)) return empty();
  const W = 560; const BH = 18; const GAP = 10; const L = 150; const R = 78;
  const H = rows.length * (BH + GAP) + 8;
  const max = niceMax(Math.max(...vals));
  const x = (v) => L + (Math.max(0, v) / max) * (W - L - R);
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img' });
  svg.appendChild(s('line', { x1: L, x2: L, y1: 0, y2: H - 4, stroke: C.axis, 'stroke-width': 1 }));
  rows.forEach((r, i) => {
    const y0 = 4 + i * (BH + GAP);
    const label = r.label.length > 22 ? `${r.label.slice(0, 21)}…` : r.label;
    svg.appendChild(s('text', { x: L - 8, y: y0 + BH / 2 + 4, 'text-anchor': 'end', class: 'c-ax c-row' }, label));
    const w = Math.max(0, x(r.value || 0) - L);
    if (w > 0) svg.appendChild(s('path', { d: `M${L},${y0} h${Math.max(0, w - 4)} a4,4 0 0 1 4,4 v${BH - 8} a4,4 0 0 1 -4,4 h${-Math.max(0, w - 4)} z`, fill: r.color || color }));
    if (r.ref) svg.appendChild(s('line', { x1: x(r.ref), x2: x(r.ref), y1: y0 - 3, y2: y0 + BH + 3, stroke: C.ink, 'stroke-width': 2 }));
    svg.appendChild(s('text', { x: x(Math.max(r.value || 0, r.ref || 0)) + 6, y: y0 + BH / 2 + 4, class: 'c-lab' }, r.value === null || r.value === undefined ? 'N/A' : format(r.value)));
    const hit = s('rect', { x: 0, y: y0 - GAP / 2, width: W, height: BH + GAP, fill: 'transparent' });
    hover(hit, r.tip || [h('b', {}, r.label), `${format(r.value)}`, r.ref ? `${refName}: ${format(r.ref)}` : ''].filter(Boolean));
    svg.appendChild(hit);
  });
  return svg;
}

/** Grouped columns: categories × series (e.g. budget vs actual). */
export function groupedColumns({ labels, series, format = numShort, height = 230 }) {
  const vals = series.flatMap((x) => x.values).filter((v) => v);
  if (!labels.length || !vals.length) return empty();
  const W = 560; const H = height; const L = 54; const R = 8; const T = 14; const B = 46;
  const max = niceMax(Math.max(...vals) * 1.1);
  const band = (W - L - R) / labels.length;
  const bw = Math.min(22, (band - 10) / series.length);
  const y = (v) => T + (1 - v / max) * (H - T - B);
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img' });
  for (let k = 0; k <= 4; k += 1) {
    const v = (max * k) / 4;
    svg.appendChild(s('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), stroke: k ? C.grid : C.axis, 'stroke-width': 1 }));
    svg.appendChild(s('text', { x: L - 6, y: y(v) + 4, 'text-anchor': 'end', class: 'c-ax' }, format(v)));
  }
  labels.forEach((l, i) => {
    const gx = L + i * band + (band - bw * series.length - 2 * (series.length - 1)) / 2;
    series.forEach((sr, j) => {
      const v = sr.values[i]; if (!v) return;
      const x0 = gx + j * (bw + 2); const top = y(v); const hgt = y(0) - top;
      svg.appendChild(s('path', { d: `M${x0},${y(0)} v${-Math.max(0, hgt - 4)} a4,4 0 0 1 4,-4 h${bw - 8} a4,4 0 0 1 4,4 v${Math.max(0, hgt - 4)} z`, fill: sr.color }));
    });
    const words = l.length > 14 ? `${l.slice(0, 13)}…` : l;
    svg.appendChild(s('text', { x: L + i * band + band / 2, y: H - B + 16, 'text-anchor': 'end', transform: `rotate(-30 ${L + i * band + band / 2} ${H - B + 16})`, class: 'c-ax' }, words));
    const hit = s('rect', { x: L + i * band, y: T, width: band, height: H - T - B, fill: 'transparent' });
    hover(hit, [h('b', {}, l), ...series.map((sr) => h('div', {}, h('i', { class: 'dot', style: { background: sr.color } }), `${sr.name}: ${sr.values[i] ? format(sr.values[i]) : '—'}`))]);
    svg.appendChild(hit);
  });
  return svg;
}

/** Stacked columns per day (e.g. running / under repair / idle), with a 2 px gap between segments. */
export function stackedColumns({ labels, series, height = 200, tipLabel = (l) => l }) {
  const totals = labels.map((_, i) => series.reduce((t, sr) => t + (sr.values[i] || 0), 0));
  if (!labels.length || !totals.some((t) => t > 0)) return empty();
  const W = 560; const H = height; const L = 34; const R = 8; const T = 10; const B = 24;
  const max = niceMax(Math.max(...totals));
  const band = (W - L - R) / labels.length;
  const bw = Math.max(3, Math.min(18, band - 3));
  const y = (v) => T + (1 - v / max) * (H - T - B);
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img' });
  for (let k = 0; k <= 2; k += 1) {
    const v = (max * k) / 2;
    svg.appendChild(s('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), stroke: k ? C.grid : C.axis, 'stroke-width': 1 }));
    svg.appendChild(s('text', { x: L - 6, y: y(v) + 4, 'text-anchor': 'end', class: 'c-ax' }, numShort(v)));
  }
  const step = Math.ceil(labels.length / 10);
  labels.forEach((l, i) => {
    const x0 = L + i * band + (band - bw) / 2;
    let acc = 0;
    series.forEach((sr) => {
      const v = sr.values[i] || 0; if (!v) return;
      const top = y(acc + v); const bottom = y(acc);
      svg.appendChild(s('rect', { x: x0, y: top + 1, width: bw, height: Math.max(0, bottom - top - 2), fill: sr.color, rx: 1.5 }));
      acc += v;
    });
    if (i % step === 0 || i === labels.length - 1) svg.appendChild(s('text', { x: x0 + bw / 2, y: H - 8, 'text-anchor': 'middle', class: 'c-ax' }, l));
    const hit = s('rect', { x: L + i * band, y: T, width: band, height: H - T - B, fill: 'transparent' });
    hover(hit, [h('b', {}, tipLabel(l, i)), ...series.map((sr) => h('div', {}, h('i', { class: 'dot', style: { background: sr.color } }), `${sr.name}: ${sr.values[i] || 0}`))]);
    svg.appendChild(hit);
  });
  return svg;
}
