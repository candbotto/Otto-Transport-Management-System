'use strict';

const { ENTRY_DOCS, DOCS_REQUIRED_FROM } = require('../../config/documents');
const { ValidationError, NotFoundError, AppError, ForbiddenError } = require('../../utils/errors');
const { hasPermission, normalizeRole } = require('../../config/roles');

/**
 * Documents attached to entries (28 Dec 2026): Maintenance bill copy, Overtime entry pass + gate register,
 * Cleaning gate register + alcohol report, Food gate register (GPS optional).
 *   upload()   – the form sends each file as soon as it is chosen; it is kept in OTMS storage and a token comes back
 *   check()    – before an entry is saved: every required type has a file
 *   link()     – after the entry is saved: one Entry_Documents row per entry and file
 *   forMonth() – for the monthly bill: the files of the month's entries, and new entries still missing one
 */
const MAX_BYTES = 10 * 1024 * 1024;
const DOC_MIME = /^(image\/(jpeg|png|webp|heic|heif)|application\/pdf)$/i;
/**
 * 30 Dec 2026 (audit priority 2): the file's first bytes must match the type the browser declared, so a renamed file
 * (for example a web page saved as .jpg) is refused.
 */
const startsWith = (b, sig, at = 0) => sig.every((x, i) => b[at + i] === x);
const ascii = (b, at, n) => String.fromCharCode(...b.slice(at, at + n));
function contentMatches(mime, b) {
  if (mime === 'application/pdf') return ascii(b, 0, Math.min(b.length, 1024)).includes('%PDF-');
  if (mime === 'image/jpeg') return startsWith(b, [0xff, 0xd8, 0xff]);
  if (mime === 'image/png') return startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (mime === 'image/webp') return ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP';
  if (mime === 'image/heic' || mime === 'image/heif') return ascii(b, 4, 4) === 'ftyp' && /^(heic|heix|hevc|hevx|mif1|msf1|heim|heis)$/.test(ascii(b, 8, 4));
  if (mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') return startsWith(b, [0x50, 0x4b, 0x03, 0x04]);
  if (mime === 'application/vnd.ms-excel') return startsWith(b, [0xd0, 0xcf, 0x11, 0xe0]) || !b.slice(0, 4096).includes(0);
  // CSV, KML, GPX, XML: plain text (no zero bytes) and not a web page.
  const head = b.slice(0, 4096);
  if (head.includes(0)) return false;
  return !/<\s*(html|script)\b/i.test(ascii(head, 0, head.length));
}

const GPS_MIME = /^(text\/csv|application\/vnd\.(ms-excel|openxmlformats-officedocument\.spreadsheetml\.sheet)|application\/(vnd\.google-earth\.kml\+xml|gpx\+xml|xml)|text\/xml)$/i;
const ADMINS = new Set(['SUPER_ADMIN', 'ADMIN', 'CB_ADMIN']);
const isDeleted = (r) => ['TRUE', 'YES', '1'].includes(String(r.Is_Deleted || '').trim().toUpperCase());
const clean = (v) => String(v || '').replace(/\s+/g, ' ').trim();
const anyDate = (v) => {
  const s = clean(v);
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/); if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/); if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return '';
};

function createEntryDocsService({ db, files, clock = () => new Date() }) {
  const spec = (module) => {
    const s = ENTRY_DOCS[module];
    if (!s) throw new ValidationError(`Documents are not used for ${module}`, { fields: { module: 'unknown' } });
    return s;
  };
  const repo = () => db.repo('entryDocs');
  let noTabUntil = 0;
  async function rows() {
    if (Date.now() < noTabUntil) return [];
    try { return (await repo().findAll()).filter((r) => !isDeleted(r)); } catch (err) {
      if (/missing from the spreadsheet/i.test(err.message || '')) { noTabUntil = Date.now() + 600000; return []; }
      throw err;
    }
  }
  const view = (r) => ({ id: r.Doc_ID, type: r.Doc_Type, name: r.File_Name, mimeType: r.Mime_Type, sizeKb: Number(r.Size_KB) || 0, fileId: r.File_ID, at: r.Created_At, by: r.Created_By });

  return {
    ENTRY_DOCS,

    /** The document types of a module (for the form). */
    types(module) { return spec(module).types; },

    /** body = { module, type, fileName, mimeType, data (base64) } → token for the entry's `documents` list. */
    async upload(body = {}, ctx = {}) {
      const s = spec(body.module);
      if (!hasPermission(ctx.role, `${body.module}:create`) && !hasPermission(ctx.role, `${body.module}:update`)) throw new ValidationError('Your role cannot attach documents here');
      const t = s.types.find((x) => x.type === body.type);
      if (!t) throw new ValidationError(`${s.label} takes: ${s.types.map((x) => x.label).join(', ')}`, { fields: { type: 'unknown document type' } });
      const mime = String(body.mimeType || '').toLowerCase();
      if (!(DOC_MIME.test(mime) || (t.type === 'gps' && GPS_MIME.test(mime)))) throw new ValidationError(`Attach a photo or PDF${t.type === 'gps' ? ', or a GPS file (CSV, Excel, KML, GPX)' : ''}`, { fields: { file: 'type not allowed' } });
      const data = String(body.data || '').replace(/^data:[^,]*,/, '');
      if (!data) throw new ValidationError('Choose a file', { fields: { file: 'required' } });
      const bin = atob(data);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
      if (bytes.length > MAX_BYTES) throw new ValidationError('The file is larger than 10 MB – take the photo again at a lower size or save the PDF smaller', { fields: { file: 'too large' } });
      if (!contentMatches(mime, bytes)) throw new ValidationError('This file is not a real photo, PDF or GPS file (its content does not match its type). Attach the original file.', { fields: { file: 'content does not match the type' } });
      if (!files || !files.enabled) throw new AppError('Document storage is not available on this server', { status: 424, code: 'NOT_SET_UP' });
      const name = clean(body.fileName).slice(0, 150) || `${t.label}${mime === 'application/pdf' ? '.pdf' : ''}`;
      const f = await files.upload({ path: [body.module, t.type], name, mimeType: mime, bytes });
      return { fileId: f.id, type: t.type, label: t.label, name, mimeType: mime, sizeKb: Math.max(1, Math.round(bytes.length / 1024)) };
    },

    /** Before saving a new entry: every required type must have at least one uploaded file. */
    check(module, documents) {
      const s = spec(module);
      const list = Array.isArray(documents) ? documents : [];
      const missing = s.types.filter((t) => t.required && !list.some((d) => d && d.type === t.type && d.fileId));
      if (missing.length) throw new ValidationError(`Attach first: ${missing.map((t) => t.label).join(', ')}`, { fields: { documents: 'required documents missing' } });
      return list;
    },

    /** After saving: entries = [{ id, date }], documents = tokens from upload(). */
    async link(module, entries, documents, ctx = {}) {
      const s = spec(module);
      const list = (Array.isArray(documents) ? documents : []).filter((d) => d && d.fileId && s.types.some((t) => t.type === d.type));
      if (!list.length || !entries.length) return 0;
      const records = [];
      for (const e of entries) for (const d of list) {
        records.push({ Module: module, Entry_ID: e.id, Entry_Date: anyDate(e.date), Doc_Type: d.type, File_Name: clean(d.name).slice(0, 150) || d.type,
          File_ID: clean(d.fileId), Mime_Type: clean(d.mimeType), Size_KB: Number(d.sizeKb) || '', Notes: '' });
      }
      const r = await repo().bulkInsert(async () => ({ records }), { ...ctx, auditNote: { source: `${s.label} documents` } });
      return r.inserted.length;
    },

    /** The saved entry (to add documents to it). */
    async entry(module, entryId) {
      const s = spec(module);
      const id = clean(entryId).toUpperCase();
      const row = (await db.repo(s.repo).findAll()).find((r) => clean(r[s.id]).toUpperCase() === id && !isDeleted(r));
      if (!row) throw new NotFoundError(`${s.label} entry ${entryId} not found`);
      return row;
    },

    /** Documents of one entry (for the form when editing, and the View screen). */
    async ofEntry(module, entryId) {
      spec(module);
      const id = clean(entryId).toUpperCase();
      return (await rows()).filter((r) => r.Module === module && clean(r.Entry_ID).toUpperCase() === id).map(view);
    },

    /**
     * For the monthly bill: each document type with the distinct files of the month's entries, and the entries
     * created since DOCS_REQUIRED_FROM that still miss a required type.
     */
    async forMonth(module, month, entries) {
      const s = ENTRY_DOCS[module];
      if (!s) return null;
      const all = (await rows()).filter((r) => r.Module === module && String(r.Entry_Date).slice(0, 7) === month);
      const types = s.types.map((t) => {
        const byFile = new Map();
        for (const r of all.filter((x) => x.Doc_Type === t.type)) {
          if (!byFile.has(r.File_ID)) byFile.set(r.File_ID, { ...view(r), entries: 0, from: r.Entry_Date, to: r.Entry_Date });
          const f = byFile.get(r.File_ID);
          f.entries += 1;
          if (r.Entry_Date < f.from) f.from = r.Entry_Date;
          if (r.Entry_Date > f.to) f.to = r.Entry_Date;
        }
        return { ...t, files: [...byFile.values()].sort((a, b) => String(a.from).localeCompare(String(b.from))) };
      });
      const have = new Map();
      for (const r of all) { const k = clean(r.Entry_ID).toUpperCase(); if (!have.has(k)) have.set(k, new Set()); have.get(k).add(r.Doc_Type); }
      const required = s.types.filter((t) => t.required).map((t) => t.type);
      const missing = (entries || []).filter((e) => String(e.Created_At || '').slice(0, 10) >= DOCS_REQUIRED_FROM)
        .filter((e) => { const got = have.get(clean(e[s.id]).toUpperCase()) || new Set(); return required.some((t) => !got.has(t)); })
        .map((e) => ({ id: e[s.id], date: anyDate(e[s.date]) }));
      return { types, missing, requiredFrom: DOCS_REQUIRED_FROM };
    },

    /** The file of a document row (anyone signed in who can see the module or bills). */
    async file(docId) {
      const r = (await rows()).find((x) => x.Doc_ID === docId);
      if (!r) throw new NotFoundError('Document not found');
      if (!files || !files.enabled) throw new AppError('Document storage is not available on this server', { status: 424, code: 'NOT_SET_UP' });
      const f = await files.download(r.File_ID);
      return { bytes: f.bytes, mimeType: r.Mime_Type || f.mimeType, name: r.File_Name, module: r.Module };
    },

    /** Admins only: take a wrong document off an entry (the file stays in storage). */
    async remove(docId, ctx = {}) {
      if (!ADMINS.has(normalizeRole(ctx.role))) throw new ForbiddenError('Only an Admin can remove a document'); // 403, not 400 (security test, 30 Dec 2026)
      const r = (await repo().findAll()).find((x) => x.Doc_ID === docId);
      if (!r) throw new NotFoundError('Document not found');
      await repo().softDelete(docId, { ...ctx, expectedVersion: Number(r.Version) });
      return { removed: docId };
    },
  };
}

module.exports = { createEntryDocsService, contentMatches };
