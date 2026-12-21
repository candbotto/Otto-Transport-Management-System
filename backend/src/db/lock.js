'use strict';

/**
 * Per-key write queue. Writes to the same tab run one after another, so two
 * requests can never read the same "next row" or the same ID counter at once.
 *
 * This works inside ONE server process. Run a single Render instance; if you
 * scale out, replace this with a shared lock (e.g. Redis).
 */
class KeyedLock {
  constructor() {
    this.tails = new Map();
  }

  async run(key, fn) {
    const previous = this.tails.get(key) || Promise.resolve();
    let release;
    const current = new Promise((resolve) => { release = resolve; });
    const tail = previous.then(() => current);
    this.tails.set(key, tail);

    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (this.tails.get(key) === tail) this.tails.delete(key);
    }
  }
}

module.exports = { KeyedLock };
