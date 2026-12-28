'use strict';

const { AppError } = require('../utils/errors');

/**
 * Bill documents kept inside OTMS (28 Dec 2026, owner's choice – the Google admin permission is not available).
 * Files are stored in the OTMS server's own storage on Cloudflare (Durable Object, SQLite), in pieces of 500 KB
 * (a value can be up to 2 MB). Same interface as the Drive version: upload() → { id }, download(id) → bytes.
 *   docfile-meta:<id>      { name, mimeType, size, pieces, path, at }
 *   docfile-data:<id>:<i>  Uint8Array piece
 */
const PIECE = 500 * 1024;

function createDocStore({ store, clock = () => new Date() }) {
  const enabled = Boolean(store);
  const notSetUp = () => new AppError('Document storage is not available on this server', { status: 424, code: 'NOT_SET_UP' });
  return {
    enabled,
    async upload({ path = [], name, mimeType, bytes }) {
      if (!enabled) throw notSetUp();
      const id = `D${clock().getTime().toString(36)}${Math.random().toString(36).slice(2, 8)}`.toUpperCase();
      const pieces = Math.max(1, Math.ceil(bytes.length / PIECE));
      for (let i = 0; i < pieces; i += 1) await store.put(`docfile-data:${id}:${i}`, bytes.slice(i * PIECE, (i + 1) * PIECE));
      // The meta goes last: a file without meta (upload cut off) is never shown.
      await store.put(`docfile-meta:${id}`, { name, mimeType, size: bytes.length, pieces, path, at: clock().toISOString() });
      return { id };
    },
    async download(id) {
      if (!enabled) throw notSetUp();
      const meta = await store.get(`docfile-meta:${id}`);
      if (!meta) throw new AppError('The file is not in OTMS storage', { status: 404, code: 'NOT_FOUND' });
      const parts = [];
      for (let i = 0; i < meta.pieces; i += 1) {
        const p = await store.get(`docfile-data:${id}:${i}`);
        if (!p) throw new AppError('Part of the file is missing in OTMS storage', { status: 500, code: 'FILE_BROKEN' });
        parts.push(p instanceof Uint8Array ? p : new Uint8Array(p));
      }
      const bytes = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
      let at = 0;
      for (const p of parts) { bytes.set(p, at); at += p.length; }
      return { bytes, mimeType: meta.mimeType };
    },
    /** For the Storage page: how many files and how much space. */
    async usage() {
      if (!enabled) return { files: 0, bytes: 0 };
      const metas = await store.list({ prefix: 'docfile-meta:' });
      let n = 0; let size = 0;
      for (const m of metas.values()) { n += 1; size += Number(m.size) || 0; }
      return { files: n, bytes: size };
    },
  };
}

module.exports = { createDocStore };
