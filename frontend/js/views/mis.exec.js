import { h, formatNumber, formatDate } from '../core/dom.js';
import { C, inrShort, chartCard, groupedColumns, hBars } from '../core/charts.js';

/**
 * Executive Fleet MIS (29 Dec 2026): KPI cards with current · previous · variance · variance % · favourable /
 * unfavourable · formula hint; expense analysis; cost drivers; leakage table with C&B recommendations.
 * Figures come from r.executive (backend mis.executive.js).
 */
const n2 = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const n0 = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });
const n1 = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 1 });
export function fmt(v, unit) {
  if (v === null || v === undefined) return 'N/A';
  const s = v < 0 ? '−' : ''; const a = Math.abs(v);
  switch (unit) {
    case 'inr': return `${s}₹${n0.format(Math.round(a))}`;
    case 'perkm': return `${s}₹${n2.format(a)}`;
    case 'km': return `${s}${n0.format(Math.round(a))} KM`;
    case 'litre': return `${s}${n0.format(Math.round(a))} L`;
    case 'kmpl': return `${s}${n2.format(a)}`;
    case 'pct': return `${s}${n1.format(a)}%`;
    default: return `${s}${n1.format(a)}`;
  }
}
const diffTxt = (x, unit) => (x.diff === null ? 'N/A' : `${x.diff > 0 ? '+' : x.diff < 0 ? '−' : ''}${fmt(Math.abs(x.diff), unit === 'pct' ? 'pts' : unit)}${unit === 'pct' ? ' pts' : ''}`);
const pctTxt = (x) => (x.pct === null ? 'N/A' : `${x.pct > 0 ? '+' : x.pct < 0 ? '−' : ''}${n2.format(Math.abs(x.pct))}%`);
const arrow = (x) => (x.dir === 'up' ? '▲' : x.dir === 'down' ? '▼' : '');
const toneWord = { good: 'Favourable', bad: 'Unfavourable', neutral: '' };

// 30 Dec 2026 (owner): a colour picture on each KPI card (assets/img/kpi/<key>.png, 96 px shown at 40 px).
const KPI_ICONS = new Set(['operatingCost', 'overallCost', 'costPerKm', 'costPerEmployee', 'fuelPerKm', 'maintPerKm', 'fastagPerKm', 'totalKm', 'fuelLitres', 'kmpl', 'utilization', 'availability']);
function kpiCard(x) {
  return h('div', { class: `xk ${x.tone}${KPI_ICONS.has(x.key) ? ' has-ico' : ''}` },
    KPI_ICONS.has(x.key) ? h('img', { class: 'xk-ico', src: `assets/img/kpi/${x.key}.png`, width: 40, height: 40, alt: '', loading: 'lazy', decoding: 'async' }) : null,
    h('div', { class: 'xk-k' }, x.label),
    h('div', { class: 'xk-v' }, fmt(x.cur, x.unit)),
    x.gap ? h('div', { class: 'xk-na' }, 'Not comparable – some expenses not fully entered for this period') : x.cur === null && x.na ? h('div', { class: 'xk-na' }, x.na) : h('div', { class: 'xk-cmp' },
      h('span', {}, `Prev ${fmt(x.prev, x.unit)}`),
      h('span', { class: 'xk-chg' }, `${arrow(x)} ${diffTxt(x, x.unit)} (${pctTxt(x)})`),
      x.tone !== 'neutral' && x.diff !== null ? h('span', { class: 'xk-tone' }, toneWord[x.tone]) : null),
    h('div', { class: 'xk-hint' }, x.hint));
}

const tbl = (head, rows, foot) => h('div', { class: 'tbl-wrap scroll' }, h('table', { 'data-keep': '' }, // every column always shown
  h('thead', {}, h('tr', {}, head.map(([t, num]) => h('th', { class: num ? 'num' : null }, t)))), h('tbody', {}, rows, foot || null)));
const td = (v, num, cls) => h('td', { class: [num ? 'num' : '', cls || ''].join(' ').trim() || null }, v);
const toneCell = (x) => td(x.tone === 'neutral' || x.diff === null ? '—' : h('span', { class: `pill ${x.tone === 'good' ? 'good' : 'bad'}` }, toneWord[x.tone]));

export function execSection(r) {
  const e = r.executive;
  if (!e) return [];
  const per = (a) => `${formatDate(a.from)} – ${formatDate(a.to)}`;
  const fin = e.kpis.filter((x) => x.group === 'financial');
  const ops = e.kpis.filter((x) => x.group === 'operational');
  const head = h('div', { class: 'xm-head' },
    h('div', {}, h('b', {}, 'Current '), per(e.current), h('span', { class: 's' }, '  vs  '), h('b', {}, 'Previous '), per(e.previous)),
    h('div', { class: 's' }, e.comparable),
    h('div', { class: 's' }, h('b', {}, 'Basis: '), e.basis ? e.basis.text : '',
      e.basis && (e.basis.pending || e.basis.rejected) ? ` Separately: pending ${fmt(e.basis.pending, 'inr')} · rejected ${fmt(e.basis.rejected, 'inr')} (maintenance, food, overtime).` : ''),
    e.summary ? h('div', { class: 'xm-sum' }, e.summary) : null,
    (e.incomplete || []).length ? h('div', { class: 'xm-gap' }, h('b', {}, 'Not fully entered for this period: '),
      e.incomplete.map((x) => `${x.name} – ${x.note}`).join(' · '), '. Choose Last month for a complete comparison.') : null);

  // Expense analysis
  const ex = e.expenses; const tot = e.expenseTotal;
  const exTable = tbl([['Expense'], ['Current', 1], ['Previous', 1], ['Variance', 1], ['Variance %', 1], ['Share of cost', 1], ['']],
    ex.map((x) => h('tr', {}, td([h('b', {}, x.name), h('div', { class: 's' }, x.hint)]),
      td(x.gap === 'missing' ? h('span', { class: 'warn-text' }, 'Not entered') : fmt(x.cur, 'inr'), 1), td(fmt(x.prev, 'inr'), 1),
      x.gap ? td(h('span', { class: 'warn-text' }, x.gapNote), 1) : td(`${arrow(x)} ${diffTxt(x, 'inr')}`, 1, `t-${x.tone}`),
      x.gap ? td('N/A', 1) : td(pctTxt(x), 1, `t-${x.tone}`), td(x.share === null ? '—' : `${n1.format(x.share)}%`, 1), toneCell(x))),
    h('tr', { class: 'total' }, td(tot.name), td(fmt(tot.cur, 'inr'), 1), td(fmt(tot.prev, 'inr'), 1),
      tot.gap ? td(h('span', { class: 'warn-text' }, tot.gapNote), 1) : td(`${arrow(tot)} ${diffTxt(tot, 'inr')}`, 1, `t-${tot.tone}`),
      tot.gap ? td('N/A', 1) : td(pctTxt(tot), 1, `t-${tot.tone}`), td(tot.share === null ? '—' : '100%', 1), toneCell(tot)));
  const cmpChart = chartCard('Expense comparison', 'current vs previous',
    groupedColumns({ labels: ex.map((x) => x.name), series: [{ name: 'Previous', color: C.s3, values: ex.map((x) => x.prev || 0) }, { name: 'Current', color: C.s1, values: ex.map((x) => x.cur || 0) }], format: inrShort }),
    { legend: [['Previous', C.s3], ['Current', C.s1]] });
  const shareChart = chartCard('Cost contribution', '% of operating cost',
    hBars({ rows: ex.filter((x) => x.cur).sort((a, b) => b.cur - a.cur).map((x) => ({ label: x.name, value: x.share, tip: [h('b', {}, x.name), fmt(x.cur, 'inr'), `${n1.format(x.share)}% of operating cost`] })), format: (v) => `${n1.format(v)}%`, color: C.s1 }));

  // Cost drivers
  const d = e.drivers;
  const line = (t, cls) => h('li', { class: cls || '' }, t);
  const drivers = h('div', { class: 'card xm-drivers' },
    h('h2', {}, 'Cost drivers'),
    h('div', { class: 'xm-dgrid' },
      h('div', {}, h('h3', {}, 'What moved the cost'), h('ul', {},
        d.largest ? line(`Largest: ${d.largest.name} – ${n1.format(d.largest.share || 0)}% of cost`) : null,
        d.up.slice(0, 3).map((x) => line(`▲ ${x.name} +${fmt(x.diff, 'inr')} (${pctTxt(x)})`, 't-bad')),
        d.down.slice(0, 3).map((x) => line(`▼ ${x.name} −${fmt(Math.abs(x.diff), 'inr')} (${pctTxt(x)})`, 't-good')),
        !d.up.length && !d.down.length ? line('No comparable previous period.') : null)),
      h('div', {}, h('h3', {}, 'Vehicles adding the most'), d.vehicles.length ? h('ul', {}, d.vehicles.map((v) => line(`${v.vehicle} +${fmt(v.diff, 'inr')}${v.mainPart ? ` · mainly ${v.mainPart} ${v.mainDiff > 0 ? '+' : '−'}${fmt(Math.abs(v.mainDiff), 'inr')}` : ''}`))) : h('p', { class: 's' }, 'No vehicle cost rose.')),
      h('div', {}, h('h3', {}, 'Verified from records'), d.verified.length ? h('ul', {}, d.verified.map((x) => line([h('b', {}, `${x.area}: `), x.text, h('div', { class: 's' }, x.how)]))) : h('p', { class: 's' }, 'Nothing found.'),
        d.investigate.length ? [h('h3', {}, 'To investigate (not proven)'), h('ul', {}, d.investigate.map((x) => line([h('b', {}, `${x.area}: `), x.text, h('div', { class: 's' }, x.how)])))] : null)));

  // Leakage table
  const leaks = tbl([['Operational area'], ['Identified gap'], ['Financial impact', 1], ['Evidence / calculation'], ['C&B recommendation'], ['Priority']],
    e.leaks.length ? e.leaks.map((l) => h('tr', {}, td(h('b', {}, l.area)), td(l.gap), td(l.impact ? fmt(l.impact, 'inr') : h('span', { class: 's' }, 'To be validated'), 1), td(h('span', { class: 's' }, l.evidence)), td(l.rec),
      td(h('span', { class: `pill ${l.priority === 'High' ? 'bad' : l.priority === 'Medium' ? 'warn' : 'muted'}` }, l.priority)))) : h('tr', {}, h('td', { colspan: 6, class: 'empty' }, 'No leakage found in this period.')),
    e.leaks.length && e.leakTotal ? h('tr', { class: 'total' }, td('Total measured'), td(''), td(fmt(e.leakTotal, 'inr'), 1), td(`${tot.cur ? n1.format((e.leakTotal / tot.cur) * 100) : '—'}% of operating cost`), td(''), td('')) : null);

  return [
    head,
    h('h2', { class: 'sec-title' }, 'Financial KPIs'), h('div', { class: 'xk-grid' }, fin.map(kpiCard)),
    h('h2', { class: 'sec-title' }, 'Operational KPIs'), h('div', { class: 'xk-grid' }, ops.map(kpiCard)),
    h('h2', { class: 'sec-title' }, 'Expense analysis', h('small', {}, ' contribution = expense ÷ operating cost')), exTable,
    e.insight ? h('p', { class: 'xm-sum xm-insight' }, `Insight: ${e.insight}`) : null,
    h('div', { class: 'chart-grid' }, cmpChart, shareChart),
    drivers,
    h('h2', { class: 'sec-title' }, 'Cost leakage, gaps & C&B recommendations', h('small', {}, ' ₹ only where the records prove it')), leaks,
  ];
}

export { formatNumber };
