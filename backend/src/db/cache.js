'use strict';

/**
 * Small in-memory cache with a time-to-live. Used to avoid re-reading whole
 * tabs on every request (Google limits read calls per minute). Any write to a
 * tab clears that tab's entry, so readers never see stale data after a save
 * made by this server.
 */
class TtlCache {
  constructor({ ttlMs = 30000, now = () => Date.now() } = {}) {
    this.ttlMs = ttlMs;
    this.now = now;
    this.store = new Map();
  }

  get(key) {
    const hit = this.store.get(key);
    if (!hit) return undefined;
    if (hit.expires <= this.now()) {
      this.store.delete(key);
      return undefined;
    }
    return hit.value;
  }

  set(key, value) {
    if (this.ttlMs > 0) this.store.set(key, { value, expires: this.now() + this.ttlMs });
    return value;
  }

  invalidate(key) {
    this.store.delete(key);
  }

  clear() {
    this.store.clear();
  }
}

module.exports = { TtlCache };
