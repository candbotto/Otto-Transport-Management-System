/**
 * Excel downloads (27 Dec 2026) – real .xlsx files made in the browser, no library and no server.
 *
 *   downloadXlsx('OTMS Fuel report.xlsx', [{ name, title, meta, head, rows, total, notes, types }])
 *
 * Each sheet: report title and period on top, then an orange bold header row (frozen, with filters), the rows, a bold
 * total row and notes. Numbers are real numbers in Indian format (₹1,23,456.00), dates are real dates (28-Dec-2026),
 * and IDs, account and phone numbers stay text exactly as typed (no "5.0E+14"). Column widths follow the content.
 *
 * Cell types per column: 'auto' (default – worked out from the value), 'text', 'int', 'num', 'money', 'date', 'pct'.
 */

// ---------------------------------------------------------------- zip (stored, no compression)
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n += 1) { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (b) => { let c = 0xffffffff; for (let i = 0; i < b.length; i += 1) c = CRC[(c ^ b[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function zip(files) {
  const enc = new TextEncoder();
  const parts = []; const central = []; let offset = 0;
  const d = new Date(); const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  for (const [name, text] of files) {
    const data = enc.encode(text); const nm = enc.encode(name); const crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint16(6, 0x0800, true); local.setUint16(8, 0, true);
    local.setUint16(10, time, true); local.setUint16(12, date, true); local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true); local.setUint32(22, data.length, true); local.setUint16(26, nm.length, true); local.setUint16(28, 0, true);
    parts.push(new Uint8Array(local.buffer), nm, data);
    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true); cen.setUint16(4, 20, true); cen.setUint16(6, 20, true); cen.setUint16(8, 0x0800, true); cen.setUint16(10, 0, true);
    cen.setUint16(12, time, true); cen.setUint16(14, date, true); cen.setUint32(16, crc, true); cen.setUint32(20, data.length, true); cen.setUint32(24, data.length, true);
    cen.setUint16(28, nm.length, true); cen.setUint32(42, offset, true);
    central.push(new Uint8Array(cen.buffer), nm);
    offset += 30 + nm.length + data.length;
  }
  const size = central.reduce((n, p) => n + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, size, true); end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

// ---------------------------------------------------------------- values
const esc = (s) => String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const serial = (y, m, d) => (Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86400000;
function asDate(v) {
  const s = String(v).trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})(?:$|T)/.exec(s);
  if (m) return serial(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[ -]([A-Za-z]{3})[a-z]*[ -](\d{4})$/.exec(s);
  if (m && MON[m[2].toLowerCase()]) return serial(+m[3], MON[m[2].toLowerCase()], +m[1]);
  m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(s);
  if (m) return serial(+m[3], +m[2], +m[1]);
  return null;
}
/** Columns whose values must stay text (IDs, account / phone / bill numbers). */
const TEXT_HEAD = /(acc(ount)?\b|acc ?no|emp(loyee)?[ _]?(id|no)|_id$|^id$|\bid$|phone|mobile|bill[ _]?no|invoice|reference|ifsc|card|pin ?code|vehicle[ _]?no|registration)/i;
/** Columns of money (numbers there get the ₹ format) – by header. */
const MONEY_HEAD = /(amount|cost|expense|payable|gross|spares?|labour|price|\brate\b|budget|actual|variance(?!.*(pct|%))|saving|fuel ?amount|toll|cap ?cut|₹)/i;
const moneyHead = (h) => MONEY_HEAD.test(String(h || '')) && !/(pct|%|count|entries|days|litres|km\b|no ?trip|fills?\b|jobs?\b)/i.test(String(h || ''));
const textHead = (h) => TEXT_HEAD.test(String(h || '')) || (/(_no|\bno\.?)$/i.test(String(h || '')) && !/^s\.?\s?no/i.test(String(h || '')));
/** → { t: 'n'|'s', v, kind } */
function cell(v, type) {
  if (v === null || v === undefined || v === '') return null;
  if (type === 'text') return { t: 's', v: String(v) };
  if (typeof v === 'number' && Number.isFinite(v)) return { t: 'n', v, kind: type && type !== 'auto' && type !== 'date' ? type : Number.isInteger(v) ? 'int' : 'num' };
  if (typeof v === 'boolean') return { t: 's', v: v ? 'Yes' : 'No' };
  const s = String(v).trim();
  if (s === '—' || s === '-') return { t: 's', v: s };
  if (type === 'date' || type === 'auto' || type === 'money' || !type) {
    const dt = asDate(s);
    if (dt !== null) return { t: 'n', v: dt, kind: 'date' };
    if (type === 'date') return { t: 's', v: s };
  }
  const money = /^(-?)₹\s?(-?[\d,]+(?:\.\d+)?)$/.exec(s);
  if (money) return { t: 'n', v: Number(`${money[1]}${money[2].replace(/,/g, '')}`), kind: 'money' };
  const pct = /^(-?[\d,]+(?:\.\d+)?)\s?%$/.exec(s);
  if (pct) return { t: 'n', v: Number(pct[1].replace(/,/g, '')) / 100, kind: 'pct' };
  // Plain numbers – but not long digit strings or ones with a leading zero (those are IDs / account numbers).
  if (/^-?[\d,]+(\.\d+)?$/.test(s) && /\d/.test(s) && !/^0\d/.test(s) && s.replace(/\D/g, '').length <= 12) {
    const n = Number(s.replace(/,/g, ''));
    if (Number.isFinite(n)) return { t: 'n', v: n, kind: type === 'money' ? 'money' : type === 'int' ? 'int' : /\./.test(s) ? 'num' : 'int' };
  }
  return { t: 's', v: s };
}

// ---------------------------------------------------------------- styles
// Indian digit grouping (1,23,45,678) for whole numbers and two-decimal numbers.
const IN_INT = '[>=10000000]##\\,##\\,##\\,##0;[>=100000]##\\,##\\,##0;##,##0';
const IN_DEC = '[>=10000000]##\\,##\\,##\\,##0.00;[>=100000]##\\,##\\,##0.00;##,##0.00';
const IN_MONEY = '[>=10000000]"₹"##\\,##\\,##\\,##0.00;[>=100000]"₹"##\\,##\\,##0.00;"₹"##,##0.00';
const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="5"><numFmt numFmtId="164" formatCode="${esc(IN_INT)}"/><numFmt numFmtId="165" formatCode="${esc(IN_DEC)}"/><numFmt numFmtId="166" formatCode="${esc(IN_MONEY)}"/><numFmt numFmtId="167" formatCode="dd\\-mmm\\-yyyy"/><numFmt numFmtId="168" formatCode="0.0%"/></numFmts>
<fonts count="6"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="14"/><color rgb="FF0B2014"/><name val="Cambria"/></font><font><sz val="10"/><color rgb="FF5F6B7A"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FF0B2014"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font><font><i/><sz val="9"/><color rgb="FF5F6B7A"/><name val="Calibri"/></font></fonts>
<fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFF8A51A"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFF3DC"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left style="thin"><color rgb="FFDCE2EA"/></left><right style="thin"><color rgb="FFDCE2EA"/></right><top style="thin"><color rgb="FFDCE2EA"/></top><bottom style="thin"><color rgb="FFDCE2EA"/></bottom><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="16">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="0" fontId="3" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
<xf numFmtId="49" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>
<xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>
<xf numFmtId="165" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>
<xf numFmtId="166" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>
<xf numFmtId="167" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left"/></xf>
<xf numFmtId="168" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>
<xf numFmtId="49" fontId="4" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"/>
<xf numFmtId="164" fontId="4" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"/>
<xf numFmtId="165" fontId="4" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"/>
<xf numFmtId="166" fontId="4" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"/>
<xf numFmtId="168" fontId="4" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"/>
<xf numFmtId="0" fontId="5" fillId="0" borderId="0" xfId="0" applyFont="1"/>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;
const S = { title: 1, meta: 2, head: 3, note: 15 };
const BODY = { s: 4, int: 5, num: 6, money: 7, date: 8, pct: 9 };
const TOTAL = { s: 10, int: 11, num: 12, money: 13, date: 10, pct: 14 };

// ---------------------------------------------------------------- sheets
const colName = (i) => { let s = ''; let n = i + 1; while (n) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); } return s; };
function sheetName(name, used) {
  let base = String(name || 'Sheet').replace(/[[\]:*?/\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 31) || 'Sheet';
  let n = base; let i = 2;
  while (used.has(n.toLowerCase())) { const suf = ` (${i})`; n = `${base.slice(0, 31 - suf.length)}${suf}`; i += 1; }
  used.add(n.toLowerCase());
  return n;
}
const shown = (c) => (!c ? '' : c.kind === 'money' ? `₹${c.v.toFixed(2)}` : c.kind === 'date' ? '28-Dec-2026' : c.kind === 'pct' ? `${(c.v * 100).toFixed(1)}%` : String(c.v));

function sheetXml({ title = '', meta = [], head = [], rows = [], total = null, notes = [], types = [] }) {
  const cols = Math.max(head.length, ...rows.map((r) => r.length), 1);
  const typeOf = (i) => types[i] || (textHead(head[i]) ? 'text' : moneyHead(head[i]) ? 'money' : 'auto');
  const widths = Array.from({ length: cols }, (_, i) => Math.min(60, Math.max(8, String(head[i] || '').length + 2)));
  const out = []; let r = 0;
  const put = (cells, style) => {
    r += 1;
    const xs = cells.map((c, i) => {
      if (!c) return '';
      const ref = `${colName(i)}${r}`;
      const s = typeof style === 'function' ? style(c, i) : style;
      if (c.t === 'n') return `<c r="${ref}" s="${s}"><v>${c.v}</v></c>`;
      return `<c r="${ref}" s="${s}" t="inlineStr"><is><t xml:space="preserve">${esc(c.v)}</t></is></c>`;
    }).join('');
    out.push(`<row r="${r}">${xs}</row>`);
  };
  if (title) put([{ t: 's', v: title }], S.title);
  for (const m of meta.filter(Boolean)) put([{ t: 's', v: m }], S.meta);
  if (title || meta.length) put([], 0);
  const headRow = r + 1;
  put(head.map((h) => ({ t: 's', v: String(h ?? '') })), S.head);
  for (const row of rows) {
    const cs = Array.from({ length: cols }, (_, i) => cell(row[i], typeOf(i)));
    cs.forEach((c, i) => { if (c) widths[i] = Math.min(60, Math.max(widths[i], shown(c).length + 2)); });
    put(cs, (c) => (c.t === 'n' ? BODY[c.kind] || BODY.num : BODY.s));
  }
  const lastData = r;
  if (total) {
    const cs = Array.from({ length: cols }, (_, i) => cell(total[i], typeOf(i)) || { t: 's', v: '' });
    put(cs, (c) => (c.t === 'n' ? TOTAL[c.kind] || TOTAL.num : TOTAL.s));
  }
  if (notes.length) { put([], 0); for (const n of notes) put([{ t: 's', v: n }], S.note); }
  const colsXml = `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>`;
  const pane = `<sheetViews><sheetView workbookViewId="0"><pane ySplit="${headRow}" topLeftCell="A${headRow + 1}" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A${headRow + 1}" sqref="A${headRow + 1}"/></sheetView></sheetViews>`;
  const filter = rows.length ? `<autoFilter ref="A${headRow}:${colName(cols - 1)}${lastData}"/>` : '';
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>${pane}<sheetFormatPr defaultRowHeight="15"/>${colsXml}<sheetData>${out.join('')}</sheetData>${filter}<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/><printOptions horizontalCentered="1"/><pageSetup paperSize="9" orientation="${cols > 6 ? 'landscape' : 'portrait'}" fitToWidth="1" fitToHeight="0"/></worksheet>`;
}

/** The .xlsx file as a Blob. sheets: [{ name, title, meta, head, rows, total, notes, types }] */
export function buildXlsx(sheets, { title = 'OTMS' } = {}) {
  const used = new Set();
  const list = (sheets.length ? sheets : [{ name: 'Sheet1', head: [], rows: [] }]).map((s) => ({ ...s, name: sheetName(s.name || s.title, used) }));
  const files = [];
  files.push(['[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${list.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>`]);
  files.push(['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>']);
  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  files.push(['docProps/core.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${esc(title)}</dc:title><dc:creator>OTMS – Otto Clothing Pvt Ltd</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created></cp:coreProperties>`]);
  files.push(['docProps/app.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>OTMS</Application><Company>Otto Clothing Pvt Ltd</Company></Properties>']);
  files.push(['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView/></bookViews><sheets>${list.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`]);
  files.push(['xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${list.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`]);
  files.push(['xl/styles.xml', STYLES]);
  list.forEach((s, i) => files.push([`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s)]));
  return zip(files);
}

/** Saves the workbook as `fileName` (".xlsx" is added when missing). */
export function downloadXlsx(fileName, sheets, opts = {}) {
  const name = /\.xlsx$/i.test(fileName) ? fileName : `${String(fileName).replace(/\.(csv|xls)$/i, '')}.xlsx`;
  const blob = buildXlsx(sheets, { title: opts.title || name.replace(/\.xlsx$/i, '') });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
}

/** "Bank_Acc_No" → "Bank Acc No", "fuelLitres" → "Fuel Litres" (headers for API field names). */
export const label = (k) => String(k).replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase()).replace(/\bPct\b/, '%').replace(/\bKm\b/, 'KM');

export const _test = { cell, asDate, textHead, sheetXml };
