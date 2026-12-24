'use strict';

/** Fixed-window request limit per client address (the server runs as one instance, so memory is enough). */
function rateLimit({ windowMs = 60000, limit = 100, handler } = {}) {
  const hits = new Map();
  let resetAt = Date.now() + windowMs;
  return (req, res, next) => {
    const now = Date.now();
    if (now >= resetAt) { hits.clear(); resetAt = now + windowMs; }
    const key = req.ip || 'unknown';
    const n = (hits.get(key) || 0) + 1;
    hits.set(key, n);
    res.set('RateLimit', `limit=${limit}, remaining=${Math.max(0, limit - n)}, reset=${Math.ceil((resetAt - now) / 1000)}`);
    if (n > limit) return handler ? handler(req, res, next) : res.status(429).json({ error: { code: 'RATE_LIMITED' } });
    return next();
  };
}
module.exports = { rateLimit };
module.exports.rateLimit = rateLimit;
