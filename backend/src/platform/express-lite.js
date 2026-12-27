'use strict';

/**
 * A small Express-compatible core for running OTMS on Cloudflare (no npm packages there). It covers exactly what
 * OTMS uses: app/Router with use/get/post/put/patch/delete, mount paths (also arrays), :params, async handlers
 * (a rejected promise goes to the error handler, like Express 5), error middleware, express.json(), and the
 * req/res methods the routes call. On Render the real Express is used; the same routes and modules run on both.
 */

class HttpError extends Error {
  constructor(status, type, message) { super(message); this.status = status; this.type = type; }
}

function compile(path, { end }) {
  if (path === '/' || path === '' || path === '*') return { re: end ? /^\/?$/ : /^/, keys: [] };
  const keys = [];
  const src = path.replace(/\/+$/, '').replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/:(\w+)/g, (m, k) => { keys.push(k); return '([^/]+)'; });
  return { re: new RegExp(`^${src}${end ? '\\/?$' : '(?=\\/|$)'}`, 'i'), keys };
}

function createRouter() {
  const stack = [];
  const add = (method, paths, handlers, end) => {
    const list = Array.isArray(paths) ? paths : [paths];
    for (const p of list) stack.push({ method, ...compile(p, { end }), handlers: handlers.flat(), mount: !end });
  };
  function router(req, res, done) { return router.handle(req, res, done); }
  router.stack = stack;
  router.use = (...args) => {
    const paths = typeof args[0] === 'string' || Array.isArray(args[0]) ? args.shift() : '/';
    add(null, paths, args, false);
    return router;
  };
  for (const m of ['get', 'post', 'put', 'patch', 'delete', 'all']) {
    router[m] = (path, ...handlers) => { add(m === 'all' ? null : m.toUpperCase(), path, handlers, true); return router; };
  }
  router.handle = (req, res, done) => new Promise((resolve) => {
    const base = req.baseUrl || '';
    const path = req.path;
    let i = 0;
    let layer = null;
    let h = 0;
    let match = null;
    const finish = (err) => { req.baseUrl = base; req.path = path; resolve(); if (done) done(err); };
    const next = (err) => {
      if (err === 'router') return finish();
      // continue inside the current layer's handler list first
      if (layer && h < layer.handlers.length) return run(layer.handlers[h++], err);
      layer = null;
      while (i < stack.length) {
        const l = stack[i++];
        if (l.method && l.method !== req.method && !(l.method === 'GET' && req.method === 'HEAD')) continue;
        const m = l.re.exec(path);
        if (!m) continue;
        layer = l; h = 0; match = m;
        req.params = { ...(req.params || {}) };
        l.keys.forEach((k, idx) => { try { req.params[k] = decodeURIComponent(m[idx + 1]); } catch { req.params[k] = m[idx + 1]; } });
        if (l.mount) {
          const consumed = m[0];
          req.baseUrl = base + consumed;
          req.path = path.slice(consumed.length) || '/';
          if (!req.path.startsWith('/')) req.path = `/${req.path}`;
        } else { req.baseUrl = base; req.path = path; }
        return run(layer.handlers[h++], err);
      }
      return finish(err);
    };
    const run = (fn, err) => {
      if (!fn) return next(err);
      const isErrorHandler = fn.length === 4;
      if (err ? !isErrorHandler : isErrorHandler) return next(err);
      try {
        const out = err ? fn(err, req, res, next) : (typeof fn.handle === 'function' && fn.stack ? fn.handle(req, res, next) : fn(req, res, next));
        if (out && typeof out.then === 'function' && !(typeof fn.handle === 'function' && fn.stack)) out.then(undefined, (e) => next(e || new Error('Rejected')));
      } catch (e) { next(e); }
      return undefined;
    };
    void match;
    next();
  });
  return router;
}

function express() {
  const app = createRouter();
  const settings = {};
  app.locals = {};
  app.set = (k, v) => { settings[k] = v; return app; };
  app.get = ((routeGet) => (path, ...h) => (h.length ? routeGet(path, ...h) : settings[path]))(app.get);
  app.disable = (k) => { settings[k] = false; return app; };
  app.enabled = (k) => Boolean(settings[k]);
  return app;
}

express.Router = () => createRouter();

/** JSON body parser (limit like '100kb' / '12mb'). The body text is read beforehand (req.rawBody). */
express.json = ({ limit = '100kb' } = {}) => {
  const units = { b: 1, kb: 1024, mb: 1024 * 1024 };
  const m = /^(\d+)\s*(b|kb|mb)$/i.exec(String(limit));
  const max = m ? Number(m[1]) * units[m[2].toLowerCase()] : 102400;
  return (req, res, next) => {
    if (req._bodyParsed) return next();
    const type = String(req.headers['content-type'] || '');
    if (!/application\/json/i.test(type) || !req.rawBody) { req.body = req.body || {}; return next(); }
    if (req.rawBodyBytes > max) return next(new HttpError(413, 'entity.too.large', 'request entity too large'));
    try { req.body = JSON.parse(req.rawBody); req._bodyParsed = true; } catch { return next(new HttpError(400, 'entity.parse.failed', 'invalid json')); }
    return next();
  };
};

// ---------------------------------------------------------------- req / res for one Fetch request

function cookieString(name, value, o = {}) {
  let s = `${name}=${encodeURIComponent(value)}`;
  if (o.maxAge !== undefined) { s += `; Max-Age=${Math.floor(o.maxAge / 1000)}`; s += `; Expires=${new Date(Date.now() + o.maxAge).toUTCString()}`; }
  if (o.expires) s += `; Expires=${new Date(o.expires).toUTCString()}`;
  s += `; Path=${o.path || '/'}`;
  if (o.domain) s += `; Domain=${o.domain}`;
  if (o.httpOnly) s += '; HttpOnly';
  if (o.secure) s += '; Secure';
  if (o.sameSite) s += `; SameSite=${o.sameSite === true ? 'Strict' : o.sameSite[0].toUpperCase() + o.sameSite.slice(1).toLowerCase()}`;
  return s;
}

async function toNodeLike(request, { ip = '' } = {}) {
  const url = new URL(request.url);
  const headers = {};
  request.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });
  const query = {};
  for (const [k, v] of url.searchParams) query[k] = v;
  let rawBody = '';
  if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) rawBody = await request.text();
  const req = {
    method: request.method, url: url.pathname + url.search, originalUrl: url.pathname + url.search, path: url.pathname,
    baseUrl: '', query, params: {}, headers, body: undefined, rawBody, rawBodyBytes: new TextEncoder().encode(rawBody).length,
    ip, protocol: url.protocol.replace(':', ''), hostname: url.hostname,
    get(name) { return headers[String(name).toLowerCase()]; },
  };
  req.header = req.get;
  const out = { status: 200, headers: new Headers(), cookies: [], body: null, done: false };
  let resolveDone;
  const finished = new Promise((r) => { resolveDone = r; });
  // res.on('finish', fn) as in Node (27 Dec 2026: the System health panel times each answer).
  const onFinish = [];
  finished.then(() => { for (const fn of onFinish) { try { fn(); } catch { /* a listener must not break the answer */ } } });
  const res = {
    locals: {},
    on(event, fn) { if (event === 'finish' || event === 'close') onFinish.push(fn); return res; },
    once(event, fn) { return res.on(event, fn); },
    get statusCode() { return out.status; },
    set statusCode(v) { out.status = v; },
    get headersSent() { return out.done; },
    status(code) { out.status = code; return res; },
    set(name, value) { if (typeof name === 'object') { for (const [k, v] of Object.entries(name)) out.headers.set(k, String(v)); } else out.headers.set(name, String(value)); return res; },
    header(name, value) { return res.set(name, value); },
    setHeader(name, value) { out.headers.set(name, String(value)); return res; },
    getHeader(name) { return out.headers.get(name) ?? undefined; },
    get(name) { return out.headers.get(name) ?? undefined; },
    removeHeader(name) { out.headers.delete(name); },
    type(t) { const map = { html: 'text/html; charset=utf-8', json: 'application/json; charset=utf-8', text: 'text/plain; charset=utf-8' }; out.headers.set('Content-Type', map[t] || t); return res; },
    vary(field) { const cur = out.headers.get('Vary'); if (!cur) out.headers.set('Vary', field); else if (!cur.split(/\s*,\s*/).includes(field)) out.headers.set('Vary', `${cur}, ${field}`); return res; },
    cookie(name, value, opts) { out.cookies.push(cookieString(name, value, opts)); return res; },
    clearCookie(name, opts = {}) { out.cookies.push(cookieString(name, '', { ...opts, maxAge: undefined, expires: 0 })); return res; },
    json(obj) { if (!out.headers.has('Content-Type')) out.headers.set('Content-Type', 'application/json; charset=utf-8'); return res.send(JSON.stringify(obj)); },
    send(body) {
      if (out.done) return res;
      if (body !== undefined && body !== null) {
        if (typeof body === 'object' && !(body instanceof Uint8Array) && !(typeof Buffer !== 'undefined' && Buffer.isBuffer(body))) return res.json(body);
        if (typeof body === 'string' && !out.headers.has('Content-Type')) out.headers.set('Content-Type', 'text/html; charset=utf-8');
        out.body = body;
      }
      out.done = true; resolveDone(); return res;
    },
    end(body) { if (body !== undefined) out.body = body; out.done = true; resolveDone(); return res; },
  };
  return { req, res, out, finished };
}

/** Runs one Fetch Request through an app and returns a Fetch Response. */
async function handleFetch(app, request, opts = {}) {
  const { req, res, out, finished } = await toNodeLike(request, opts);
  await Promise.race([app.handle(req, res, () => {}).then(() => finished), finished]);
  const headers = out.headers;
  for (const c of out.cookies) headers.append('Set-Cookie', c);
  const noBody = request.method === 'HEAD' || out.status === 204 || out.status === 304;
  return new Response(noBody ? null : out.body, { status: out.status, headers });
}

module.exports = express;
module.exports.handleFetch = handleFetch;
module.exports.toNodeLike = toNodeLike;
module.exports.HttpError = HttpError;
