'use strict';

const { TABS } = require('../../config/sheets.map');
const { toIstDate, toIstIso } = require('../../utils/dates');

/**
 * Daily backup (27 Dec 2026): every tab of the main sheet, exactly as stored (deleted rows too), compressed and kept
 * for 30 days in the server's own Cloudflare storage – apart from Google, so a wrong edit or a deleted tab in the sheet
 * can be got back. Password and session data (the locked auth sheet) are never copied.
 *
 * store: { get(key), put(key, value), delete(keys[]), list({ prefix }) → Map }   (Durable Object storage on Cloudflare)
 * Values are kept in pieces of 500 KB (the storage takes up to 2 MB a value).
 */
const KEEP_DAYS = 30;
const PIECE = 500 * 1024;
const quote = (t) => `'${String(t).replace(/'/g, "''")}'`;
const tabNames = () => [...new Set(Object.values(TABS).filter((t) => t.store !== 'auth' && t.kind !== 'report' && t.tab).map((t) => t.tab))];

async function gzip(text) {
  if (typeof CompressionStream === 'undefined') return { bytes: new TextEncoder().encode(text), packed: false };
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
  return { bytes: new Uint8Array(await new Response(stream).arrayBuffer()), packed: true };
}
async function gunzip(bytes, packed) {
  if (!packed) return new TextDecoder().decode(bytes);
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).text();
}

function createBackupService({ client, store, clock = () => new Date(), logger }) {
  const enabled = Boolean(store && client);

  async function list() {
    if (!enabled) return [];
    const metas = await store.list({ prefix: 'backup-meta:' });
    return [...metas.values()].sort((a, b) => String(b.date).localeCompare(String(a.date)));
  }

  async function prune() {
    const all = await list();
    const old = all.slice(KEEP_DAYS);
    for (const m of old) {
      const keys = [`backup-meta:${m.date}`, ...Array.from({ length: m.pieces }, (_, i) => `backup-data:${m.date}:${i}`)];
      await store.delete(keys);
    }
    return old.length;
  }

  return {
    enabled,
    KEEP_DAYS,

    /** Takes today's backup (or replaces it). Returns its summary. */
    async run({ trigger = 'schedule', userId = '' } = {}) {
      if (!enabled) throw new Error('Backups are available on the Cloudflare server only');
      const started = Date.now();
      const names = tabNames();
      // One read for all tabs (a missing tab is skipped, not an error).
      let values;
      try { values = await client.batchGetValues(names.map((n) => `${quote(n)}!A:ZZ`)); } catch (err) {
        // A tab that does not exist makes the whole batch fail: read one at a time then.
        values = [];
        for (const n of names) values.push(await client.getValues(`${quote(n)}!A:ZZ`).catch(() => null));
      }
      const tabs = {};
      let rows = 0;
      names.forEach((n, i) => { if (values[i]) { tabs[n] = values[i]; rows += Math.max(0, values[i].length - 1); } });
      const date = toIstDate(clock());
      const json = JSON.stringify({ date, at: toIstIso(clock()), tabs });
      const { bytes, packed } = await gzip(json);
      const pieces = Math.max(1, Math.ceil(bytes.length / PIECE));
      // Replace an earlier backup of the same day.
      const prev = await store.get(`backup-meta:${date}`);
      if (prev) await store.delete(Array.from({ length: prev.pieces }, (_, i) => `backup-data:${date}:${i}`));
      for (let i = 0; i < pieces; i += 1) await store.put(`backup-data:${date}:${i}`, bytes.slice(i * PIECE, (i + 1) * PIECE));
      const meta = { date, at: toIstIso(clock()), tabs: Object.keys(tabs).length, rows, bytes: bytes.length, rawBytes: json.length, pieces, packed, trigger, by: userId, ms: Date.now() - started };
      await store.put(`backup-meta:${date}`, meta);
      const removed = await prune();
      if (logger) logger.info('backup.done', { date, tabs: meta.tabs, rows, kb: Math.round(bytes.length / 1024), removed });
      return meta;
    },

    list,

    /** One day's backup: { date, at, tabs: { name: rows[][] } } or null. */
    async get(date) {
      if (!enabled || !/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) return null;
      const meta = await store.get(`backup-meta:${date}`);
      if (!meta) return null;
      const parts = [];
      for (let i = 0; i < meta.pieces; i += 1) {
        const p = await store.get(`backup-data:${date}:${i}`);
        if (!p) throw new Error(`Backup ${date} is incomplete (piece ${i + 1} of ${meta.pieces} missing)`);
        parts.push(p instanceof Uint8Array ? p : new Uint8Array(p));
      }
      const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
      let o = 0; for (const p of parts) { all.set(p, o); o += p.length; }
      return JSON.parse(await gunzip(all, meta.packed));
    },
  };
}

/** In-memory store with the Durable Object storage shape (tests, and the Node server where there is no storage). */
function memoryStore() {
  const m = new Map();
  return {
    async get(k) { return m.get(k); },
    async put(k, v) { m.set(k, v); },
    async delete(keys) { for (const k of [].concat(keys)) m.delete(k); },
    async list({ prefix = '' } = {}) { return new Map([...m].filter(([k]) => k.startsWith(prefix)).sort(([a], [b]) => a.localeCompare(b))); },
    _map: m,
  };
}

module.exports = { createBackupService, memoryStore, tabNames, KEEP_DAYS };
