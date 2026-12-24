'use strict';

/** CORS as configured in app.js (origin check callback, credentials, preflight). */
module.exports = function cors(opts = {}) {
  const list = (v) => (Array.isArray(v) ? v.join(',') : v);
  return (req, res, next) => {
    const origin = req.get('origin');
    const apply = (allowed) => {
      if (allowed && origin) {
        res.set('Access-Control-Allow-Origin', origin);
        res.vary('Origin');
        if (opts.credentials) res.set('Access-Control-Allow-Credentials', 'true');
        if (opts.exposedHeaders) res.set('Access-Control-Expose-Headers', list(opts.exposedHeaders));
      }
      if (req.method === 'OPTIONS') {
        if (opts.methods) res.set('Access-Control-Allow-Methods', list(opts.methods));
        res.set('Access-Control-Allow-Headers', list(opts.allowedHeaders) || req.get('access-control-request-headers') || '');
        if (opts.maxAge) res.set('Access-Control-Max-Age', String(opts.maxAge));
        res.status(204).end();
        return;
      }
      next();
    };
    if (typeof opts.origin === 'function') {
      opts.origin(origin, (err, ok) => (err ? next(err) : apply(ok)));
    } else apply(opts.origin === undefined || opts.origin === true || opts.origin === origin);
  };
};
