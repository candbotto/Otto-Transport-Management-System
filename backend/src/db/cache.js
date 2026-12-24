'use strict';

/**
 * In-memory copy of sheet tabs with a time-to-live, so lists do not re-read whole tabs on every request
 * (Google limits read calls, and a big tab takes seconds to read). Saves made by this server update the copy
 * in place (see Repository._keep); the Refresh button clears it for edits typed straight into the sheet.
 *
 * Memory guard: the server has 512 MB and the big tabs are large, so when the heap passes `maxHeapBytes`
 * the copies used least recently are dropped first (they are simply read again when next needed).
 */
/** Heap in use; 0 where the runtime does not report it (then nothing is dropped for memory). */
function defaultHeapUsed() {
  try { return typeof process !== 'undefined' && process.memoryUsage ? process.memoryUsage().heapUsed : 0; } catch { return 0; }
}

class TtlCache {
  constructor({ ttlMs = 30000, now = () => Date.now(), maxHeapBytes = 300 * 1024 * 1024, heapUsed = defaultHeapUsed } = {}) {
    this.ttlMs = ttlMs;
    this.now = now;
    this.maxHeapBytes = maxHeapBytes;
    this.heapUsed = heapUsed;
    this.store = new Map(); // insertion order = least recently used first
    // Change counters for kept calculated results (see db/remember.js): `version` moves whenever any kept
    // tab is read again or changed, `writes` only when data is changed or dropped (saves, Refresh).
    this.version = 0;
    this.writes = 0;
  }

  /** Marks that kept data changed (write = a save or drop, not just a fresh read). */
  bump(write = false) {
    this.version += 1;
    if (write) this.writes += 1;
  }

  get(key) {
    const hit = this.store.get(key);
    if (!hit) return undefined;
    if (hit.expires <= this.now()) {
      this.store.delete(key);
      return undefined;
    }
    this.store.delete(key); // mark as most recently used
    this.store.set(key, hit);
    return hit.value;
  }

  set(key, value) {
    if (this.ttlMs <= 0) return value;
    this.store.delete(key);
    this.store.set(key, { value, expires: this.now() + this.ttlMs });
    this.trim(key);
    return value;
  }

  /** Drops the least recently used copies while memory is above the limit (never the one just stored). */
  trim(keep) {
    if (!this.maxHeapBytes) return;
    for (const key of [...this.store.keys()]) {
      if (this.heapUsed() <= this.maxHeapBytes || this.store.size <= 1) break;
      if (key !== keep) this.store.delete(key);
    }
  }

  invalidate(key) {
    this.store.delete(key);
    this.bump(true);
  }

  clear() {
    this.store.clear();
    this.bump(true);
  }
}

module.exports = { TtlCache };
