/**
 * Reads a table from a file chosen in the browser — nothing is uploaded until
 * the rows are sent to the API. Understands:
 *   - .xlsx (Excel), first sheet
 *   - "xls" downloads that are really HTML tables (bank / FASTag statements), and .html
 *   - .csv
 * Returns rows as objects keyed by the header row: [{ "Date": 45291, "Amt": 100, ... }].
 * Excel dates come through as day numbers; the server converts them.
 */
export async function readTableFile(file) {
  const buf = new Uint8Array(await file.arrayBuffer());
  let grid;
  if (buf[0] === 0x50 && buf[1] === 0x4b) grid = await readXlsx(buf);
  else {
    const text = new TextDecoder('utf-8').decode(buf);
    if (/^\s*</.test(text)) grid = readHtml(text);
    else if (buf[0] === 0xd0 && buf[1] === 0xcf) throw new Error(`${file.name} is an old binary Excel file. Open it in Excel and save as .xlsx, then try again.`);
    else grid = readCsv(text);
  }
  return toObjects(grid);
}

function toObjects(grid) {
  const start = grid.findIndex((r) => r.filter((c) => String(c ?? '').trim() !== '').length >= 2);
  if (start < 0) return [];
  const header = grid[start].map((h) => String(h ?? '').replace(/\s+/g, ' ').trim());
  const out = [];
  for (const r of grid.slice(start + 1)) {
    if (!r.some((c) => String(c ?? '').trim() !== '')) continue;
    const o = {};
    header.forEach((h, i) => { if (h) o[h] = r[i] ?? ''; });
    out.push(o);
  }
  return out;
}

function readHtml(text) {
  const doc = new DOMParser().parseFromString(text, 'text/html');
  const table = [...doc.querySelectorAll('table')].sort((a, b) => b.rows.length - a.rows.length)[0];
  if (!table) return [];
  return [...table.rows].map((tr) => [...tr.cells].map((td) => td.textContent.replace(/\s+/g, ' ').trim()));
}

function readCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i += 1; } else if (ch === '"') q = false; else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  if (rows[0] && rows[0][0]) rows[0][0] = rows[0][0].replace(/^\ufeff/, '');
  return rows;
}

// ---------- minimal .xlsx reader (zip + XML) ----------
async function unzip(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 70000); i -= 1) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('Not a valid .xlsx file');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const files = new Map();
  for (let n = 0; n < count; n += 1) {
    const method = dv.getUint16(p + 10, true);
    const size = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extra = dv.getUint16(p + 30, true);
    const comment = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(buf.subarray(p + 46, p + 46 + nameLen));
    files.set(name, { method, size, local });
    p += 46 + nameLen + extra + comment;
  }
  return async (name) => {
    const f = files.get(name);
    if (!f) return null;
    const start = f.local + 30 + dv.getUint16(f.local + 26, true) + dv.getUint16(f.local + 28, true);
    const data = buf.subarray(start, start + f.size);
    if (f.method === 0) return new TextDecoder().decode(data);
    const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Response(stream).text();
  };
}

const xml = (s) => new DOMParser().parseFromString(s, 'application/xml');
const colIndex = (ref) => { let n = 0; for (const ch of ref.replace(/\d+/g, '')) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };

async function readXlsx(buf) {
  const get = await unzip(buf);
  const wb = xml(await get('xl/workbook.xml'));
  const rels = xml(await get('xl/_rels/workbook.xml.rels'));
  const sheet = wb.getElementsByTagName('sheet')[0];
  const rid = sheet.getAttribute('r:id') || sheet.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
  const rel = [...rels.getElementsByTagName('Relationship')].find((r) => r.getAttribute('Id') === rid);
  let target = rel ? rel.getAttribute('Target') : 'worksheets/sheet1.xml';
  target = target.startsWith('/') ? target.slice(1) : `xl/${target}`;
  const ssText = await get('xl/sharedStrings.xml');
  const shared = ssText ? [...xml(ssText).getElementsByTagName('si')].map((si) => [...si.getElementsByTagName('t')].map((t) => t.textContent).join('')) : [];
  const doc = xml(await get(target));
  const grid = [];
  for (const row of doc.getElementsByTagName('row')) {
    const r = [];
    for (const c of row.getElementsByTagName('c')) {
      const t = c.getAttribute('t');
      const v = c.getElementsByTagName('v')[0];
      let val = '';
      if (t === 's') val = shared[Number(v && v.textContent)] ?? '';
      else if (t === 'inlineStr') val = [...c.getElementsByTagName('t')].map((x) => x.textContent).join('');
      else if (t === 'b') val = v && v.textContent === '1';
      else if (v) val = t === 'str' || t === 'e' ? v.textContent : Number(v.textContent);
      const ref = c.getAttribute('r');
      r[ref ? colIndex(ref) : r.length] = val;
    }
    grid.push(Array.from(r, (x) => (x === undefined ? '' : x)));
  }
  return grid;
}
