/**
 * Two-slide PowerPoint for any report tab (27 Dec 2026), made from what the tab shows:
 *   Slide 1  title, period, the headline tiles (up to 8) and a bar chart of the main table's key figure (top 10)
 *   Slide 2  the main table (first 14 rows, up to 7 columns) with its total row
 * buildReportDeck(PptxGenJS, data) has no screen code (tested in Node); readReport(root) turns the tab into data.
 */
const INK = '0B2014'; const MUTED = '5F6B7A'; const LINE = 'DCE2EA'; const CARD = 'F6F8F7'; const BRAND = 'F8A51A'; const ORANGE = 'E08A00'; const SOFT = 'FFF3DC';
const HEAD = 'Cambria'; const BODY = 'Calibri';
const W = 13.333;

const clean = (t) => String(t || '').replace(/\s+/g, ' ').trim();
/** "₹1,23,456.50" / "12.5%" / "1,234" → number, else null. */
export function toNumber(t) {
  const s = clean(t).replace(/[₹,%\s]/g, '').replace(/^\((.*)\)$/, '-$1');
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  return Number(s);
}
const short = (v, money) => {
  const a = Math.abs(v); const p = money ? '₹' : '';
  const t = (x) => String(x).replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1');
  if (money && a >= 1e7) return `${p}${t((v / 1e7).toFixed(2))} Cr`;
  if (money && a >= 1e5) return `${p}${t((v / 1e5).toFixed(2))} L`;
  return `${p}${Math.round(v).toLocaleString('en-IN')}`;
};

/** Reads the tab on screen: tiles, the biggest table, and the figure to chart. */
export function readReport(root) {
  const tiles = [...root.querySelectorAll('.tile')]
    .map((t) => [clean((t.querySelector('.k') || {}).textContent), clean((t.querySelector('.v') || {}).textContent), clean((t.querySelector('.s') || {}).textContent)])
    .filter((x) => x[0] && x[1])
    // Leave out tiles that are zero when others have figures (e.g. fuel types not bought this period).
    .filter((x, _, all) => toNumber(x[1].replace(/[a-z/ ]+$/i, '')) !== 0 || all.every((y) => toNumber(y[1].replace(/[a-z/ ]+$/i, '')) === 0)).slice(0, 8);
  const tables = [...root.querySelectorAll('table')].filter((t) => t.tHead && t.tBodies.length);
  const main = tables.sort((a, b) => b.tBodies[0].rows.length - a.tBodies[0].rows.length)[0];
  let table = null; let chart = null;
  if (main) {
    const head = [...main.tHead.rows[main.tHead.rows.length - 1].cells].map((c) => clean(c.textContent));
    const all = [...main.querySelectorAll('tbody tr, tfoot tr')].filter((tr) => tr.cells.length === head.length);
    const isTotal = (tr) => tr.classList.contains('total') || tr.parentElement.tagName === 'TFOOT' || /^(grand )?total/i.test(clean(tr.cells[0].textContent));
    const body = all.filter((tr) => !isTotal(tr));
    const total = all.find(isTotal);
    // At most 7 columns: the first, then the ones with figures.
    let cols = head.map((_, i) => i);
    if (cols.length > 7) {
      const numeric = cols.filter((i) => i > 0 && body.slice(0, 20).some((tr) => toNumber(tr.cells[i].textContent) !== null));
      cols = [0, ...cols.filter((i) => i > 0 && !numeric.includes(i)).slice(0, 1), ...numeric].slice(0, 7).sort((a, b) => a - b);
    }
    const cell = (tr, i) => clean(tr.cells[i].textContent).replace(/\s*\(\d+(\.\d+)?%\)$/, '');
    table = {
      head: cols.map((i) => head[i]),
      rows: body.slice(0, 14).map((tr) => cols.map((i) => cell(tr, i))),
      more: Math.max(0, body.length - 14),
      total: total ? cols.map((i) => cell(total, i)) : null,
      numeric: cols.map((i) => body.slice(0, 20).some((tr) => toNumber(tr.cells[i].textContent) !== null)),
    };
    // The figure to chart: an amount / cost column if there is one, else the first column with figures.
    const figCols = head.map((h, i) => i).filter((i) => i > 0 && body.length && body.filter((tr) => toNumber(tr.cells[i].textContent) !== null).length >= body.length * 0.6);
    const pick = figCols.find((i) => /amount|expense|cost|total|₹|payable|spend/i.test(head[i])) ?? figCols.find((i) => !/%|share|no\.?$|s\.?no/i.test(head[i]));
    if (pick !== undefined) {
      const pts = body.map((tr) => [clean(tr.cells[0].textContent), toNumber(tr.cells[pick].textContent)]).filter((x) => x[0] && x[1] !== null)
        .sort((a, b) => b[1] - a[1]).slice(0, 10);
      if (pts.length >= 2) chart = { name: head[pick], labels: pts.map((x) => x[0].slice(0, 28)), values: pts.map((x) => x[1]), money: /amount|expense|cost|₹|payable|spend|total/i.test(head[pick]) || body.some((tr) => /₹/.test(tr.cells[pick].textContent)) };
    }
  }
  return { tiles, table, chart };
}

export function buildReportDeck(PptxGenJS, { title, period = '', tiles = [], table = null, chart = null, logos = {}, preparedBy = '' }) {
  const pres = new PptxGenJS();
  pres.layout = 'LAYOUT_WIDE';
  pres.title = `${title}${period ? ` – ${period}` : ''}`;
  pres.subject = 'OTMS report – Otto Clothing Pvt Ltd';
  pres.author = 'C&amp;B Consulting &amp; Beyond';
  pres.company = 'Otto Clothing Pvt Ltd';
  pres.theme = { headFontFace: HEAD, bodyFontFace: BODY };
  const text = (s, t, o) => s.addText(t, { isTextBox: true, fontFace: BODY, color: INK, margin: 0, ...o });

  function frame(s, heading, n) {
    s.background = { color: 'FFFFFF' };
    if (logos.otto) s.addImage({ data: logos.otto, x: 0.45, y: 0.3, w: 0.62, h: 0.62, altText: 'Otto logo' });
    if (logos.cb) s.addImage({ data: logos.cb, x: W - 2.05, y: 0.38, w: 1.6, h: 0.51, altText: 'C&B logo' });
    text(s, 'Otto Clothing Pvt Ltd', { x: 2, y: 0.32, w: W - 4, h: 0.4, fontFace: HEAD, fontSize: 20, bold: true, align: 'center' });
    text(s, heading, { x: 2, y: 0.74, w: W - 4, h: 0.35, fontFace: HEAD, fontSize: 14, align: 'center', color: MUTED });
    s.addShape(pres.shapes.LINE, { x: 0.45, y: 1.2, w: W - 0.9, h: 0, line: { color: BRAND, width: 2 } });
    text(s, `${period ? `Period: ${period} · ` : ''}OTMS${preparedBy ? ` · prepared by ${preparedBy}` : ''}`, { x: 0.45, y: 7.05, w: 9, h: 0.3, fontSize: 9, color: MUTED });
    text(s, `${n} / 2`, { x: W - 1.45, y: 7.05, w: 1, h: 0.3, fontSize: 9, color: MUTED, align: 'right' });
  }

  // Slide 1 – headline figures and the chart
  const s1 = pres.addSlide();
  frame(s1, `${title} – summary`, 1);
  const show = tiles.slice(0, 8);
  const perRow = show.length > 4 ? 4 : Math.max(show.length, 1);
  const tileW = chart ? 3.0 : (W - 0.9 - (perRow - 1) * 0.3) / perRow;
  show.forEach(([k, v, sub], i) => {
    const col = chart ? i % 2 : i % perRow; const row = chart ? Math.floor(i / 2) : Math.floor(i / perRow);
    const x = 0.45 + col * (tileW + 0.25); const y = 1.45 + row * 1.35;
    s1.addShape(pres.shapes.ROUNDED_RECTANGLE, { x, y, w: tileW, h: 1.2, fill: { color: CARD }, line: { color: LINE, width: 0.75 }, rectRadius: 0.08 });
    text(s1, k, { x: x + 0.15, y: y + 0.1, w: tileW - 0.3, h: 0.3, fontSize: 11, bold: true, color: MUTED });
    text(s1, v, { x: x + 0.15, y: y + 0.4, w: tileW - 0.3, h: 0.45, fontFace: HEAD, fontSize: 22, bold: true, fit: 'shrink' });
    if (sub) text(s1, sub, { x: x + 0.15, y: y + 0.86, w: tileW - 0.3, h: 0.28, fontSize: 9.5, color: MUTED, fit: 'shrink' });
  });
  if (chart) {
    const x = show.length ? 6.9 : 0.45; const w = W - 0.45 - x;
    s1.addChart(pres.charts.BAR, [{ name: chart.name, labels: chart.labels, values: chart.values }], {
      x, y: 1.45, w, h: 5.4, barDir: 'bar', chartColors: [ORANGE], catAxisOrientation: 'maxMin',
      showTitle: true, title: `Top ${chart.labels.length} by ${chart.name}`, titleFontFace: '+mj-lt', titleFontSize: 13, titleColor: INK,
      showValue: true, dataLabelPosition: 'outEnd', dataLabelFontSize: 9, dataLabelColor: INK, dataLabelFormatCode: chart.money ? '₹#,##0' : '#,##0',
      catAxisLabelColor: MUTED, valAxisLabelColor: MUTED, catAxisLabelFontSize: 10, valAxisLabelFontSize: 9, catAxisLabelFontFace: '+mn-lt', valAxisLabelFontFace: '+mn-lt', dataLabelFontFace: '+mn-lt',
      valGridLine: { color: 'EDF0F4', size: 0.5 }, catGridLine: { style: 'none' }, showLegend: false, valAxisLabelFormatCode: chart.money ? '₹#,##0' : '#,##0',
    });
  }
  if (!show.length && !chart) text(s1, 'No figures on this tab for the period.', { x: 0.45, y: 2, w: 8, h: 0.5, fontSize: 14, color: MUTED });
  s1.addNotes(`${title}${period ? `, ${period}` : ''}. ${show.map(([k, v]) => `${k}: ${v}`).join('; ')}.${chart ? ` Highest ${chart.name}: ${chart.labels[0]} (${short(chart.values[0], chart.money)}).` : ''}`);

  // Slide 2 – the table
  const s2 = pres.addSlide();
  frame(s2, `${title} – detail`, 2);
  if (table && table.rows.length) {
    const n = table.head.length;
    const first = Math.min(3.4, (W - 0.9) * 0.34);
    const rest = (W - 0.9 - first) / Math.max(n - 1, 1);
    const colW = [first, ...Array(n - 1).fill(rest)];
    const al = (i) => (table.numeric[i] && i > 0 ? 'right' : 'left');
    const rows = [
      table.head.map((t, i) => ({ text: t, options: { bold: true, fill: { color: BRAND }, color: INK, align: al(i) } })),
      ...table.rows.map((r) => r.map((t, i) => ({ text: t, options: { align: al(i) } }))),
      ...(table.total ? [table.total.map((t, i) => ({ text: t, options: { bold: true, fill: { color: SOFT }, align: al(i) } }))] : []),
    ];
    s2.addTable(rows, { x: 0.45, y: 1.45, w: W - 0.9, colW, fontSize: n > 5 ? 10 : 11, fontFace: BODY, color: INK, border: { type: 'solid', pt: 0.5, color: LINE }, valign: 'middle', margin: 0.05, rowH: 0.3, autoPage: false });
    if (table.more) text(s2, `… and ${table.more} more rows – the full list is in OTMS (Download Excel).`, { x: 0.45, y: 6.7, w: 9, h: 0.3, fontSize: 10, color: MUTED, italic: true });
  } else {
    text(s2, 'No table on this tab for the period.', { x: 0.45, y: 2, w: 8, h: 0.5, fontSize: 14, color: MUTED });
  }
  s2.addNotes(table ? `${table.rows.length + table.more} rows; first ${table.rows.length} shown.` : 'No table.');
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

/** Saves "<file>.pptx" with the two slides for the tab in `root`. */
export async function downloadReportDeck(root, { title, period, file, preparedBy = '' }) {
  const [Lib, otto, cb] = await Promise.all([loadLib(), dataUrl('assets/img/otto-logo.png'), dataUrl('assets/img/cb-logo.jpg')]);
  const pres = buildReportDeck(Lib, { title, period, ...readReport(root), logos: { otto, cb }, preparedBy });
  const fileName = `${file}.pptx`.replace(/[\\/:*?"<>|]+/g, ' ');
  // Repack without empty folder entries, which OneDrive / Google Drive can fail to open (as the MIS deck does).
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
