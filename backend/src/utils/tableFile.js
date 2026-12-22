'use strict';

const zlib = require('node:zlib');

/**
 * Server-side twin of frontend/js/core/fileread.js: reads a table from a file
 * buffer (.xlsx, an "xls" that is really an HTML table, or .csv) and returns
 * rows as objects keyed by the header row. No external packages.
 */
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = (s) => String(s).replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e) => {
  if (e[0] === '#') return String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1)));
  return ENT[e.toLowerCase()] ?? m;
});
const clean = (s) => decode(String(s).replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

function readHtml(text) {
  const tables = text.split(/<table/i).slice(1);
  const best = tables.sort((a, b) => (b.match(/<tr/gi) || []).length - (a.match(/<tr/gi) || []).length)[0] || '';
  return (best.match(/<tr[\s\S]*?<\/tr>/gi) || []).map((tr) => (tr.match(/<t[dh][\s\S]*?<\/t[dh]>/gi) || []).map(clean));
}

function readCsv(text) {
  const rows = []; let row = []; let cell = ''; let q = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (q) { if (ch === '"' && text[i + 1] === '"') { cell += '"'; i += 1; } else if (ch === '"') q = false; else cell += ch; } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

function unzip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 70000); i -= 1) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('Not a valid .xlsx file');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const files = new Map();
  for (let n = 0; n < count; n += 1) {
    const method = buf.readUInt16LE(p + 10); const size = buf.readUInt32LE(p + 20);
    const nl = buf.readUInt16LE(p + 28); const ex = buf.readUInt16LE(p + 30); const cm = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    files.set(buf.toString('utf8', p + 46, p + 46 + nl), { method, size, local });
    p += 46 + nl + ex + cm;
  }
  return (name) => {
    const f = files.get(name);
    if (!f) return null;
    const start = f.local + 30 + buf.readUInt16LE(f.local + 26) + buf.readUInt16LE(f.local + 28);
    const data = buf.subarray(start, start + f.size);
    return (f.method === 0 ? data : zlib.inflateRawSync(data)).toString('utf8');
  };
}

const colIndex = (ref) => { let n = 0; for (const ch of ref.replace(/\d+/g, '')) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };
const attr = (tag, name) => { const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag); return m ? m[1] : null; };

function readXlsx(buf) {
  const get = unzip(buf);
  const wb = get('xl/workbook.xml') || '';
  const rels = get('xl/_rels/workbook.xml.rels') || '';
  const sheetTag = (wb.match(/<sheet\b[^>]*>/) || [''])[0];
  const rid = attr(sheetTag, 'r:id');
  const relTag = (rels.match(/<Relationship\b[^>]*>/g) || []).find((t) => attr(t, 'Id') === rid);
  let target = relTag ? attr(relTag, 'Target') : 'worksheets/sheet1.xml';
  target = target.startsWith('/') ? target.slice(1) : `xl/${target}`;
  const ss = get('xl/sharedStrings.xml');
  const shared = ss ? (ss.match(/<si>[\s\S]*?<\/si>/g) || []).map((si) => decode((si.match(/<t[^>]*>([\s\S]*?)<\/t>/g) || []).map((t) => t.replace(/<[^>]+>/g, '')).join(''))) : [];
  const sheet = get(target) || '';
  const grid = [];
  for (const row of sheet.match(/<row\b[\s\S]*?<\/row>/g) || []) {
    const r = [];
    for (const c of row.match(/<c\b[^>]*\/>|<c\b[^>]*>[\s\S]*?<\/c>/g) || []) {
      const open = c.match(/<c\b[^>]*>/)[0];
      const t = attr(open, 't');
      const v = (/<v>([\s\S]*?)<\/v>/.exec(c) || [])[1];
      let val = '';
      if (t === 's') val = shared[Number(v)] ?? '';
      else if (t === 'inlineStr') val = decode((c.match(/<t[^>]*>([\s\S]*?)<\/t>/g) || []).map((x) => x.replace(/<[^>]+>/g, '')).join(''));
      else if (t === 'b') val = v === '1';
      else if (v !== undefined) val = t === 'str' || t === 'e' ? decode(v) : Number(v);
      const ref = attr(open, 'r');
      r[ref ? colIndex(ref) : r.length] = val;
    }
    grid.push(Array.from(r, (x) => (x === undefined ? '' : x)));
  }
  return grid;
}

function toObjects(grid) {
  const start = grid.findIndex((r) => r.filter((c) => String(c ?? '').trim() !== '').length >= 2);
  if (start < 0) return [];
  const header = grid[start].map((h) => String(h ?? '').replace(/\s+/g, ' ').trim());
  return grid.slice(start + 1).filter((r) => r.some((c) => String(c ?? '').trim() !== '')).map((r) => {
    const o = {};
    header.forEach((h, i) => { if (h) o[h] = r[i] ?? ''; });
    return o;
  });
}

function readTable(buf) {
  if (buf[0] === 0x50 && buf[1] === 0x4b) return toObjects(readXlsx(buf));
  const text = buf.toString('utf8').replace(/^\ufeff/, '');
  if (/^\s*</.test(text)) return toObjects(readHtml(text));
  if (buf[0] === 0xd0 && buf[1] === 0xcf) throw new Error('old binary .xls is not supported; save it as .xlsx');
  return toObjects(readCsv(text));
}

module.exports = { readTable };
