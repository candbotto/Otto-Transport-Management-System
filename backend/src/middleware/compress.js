'use strict';

const zlib = require('zlib');

/**
 * Sends replies of 1 KB or more gzip-compressed when the browser accepts it (every browser does), so lists and
 * downloads travel 5–8× smaller. Uses Node's built-in zlib – no extra package. The reply itself is unchanged:
 * the browser unpacks it before the app sees it.
 */
const MIN_BYTES = 1024;

// On Cloudflare the network compresses replies itself (and zlib is not needed there).
const ON_CLOUDFLARE = typeof navigator !== 'undefined' && navigator.userAgent === 'Cloudflare-Workers';

function compressReplies() {
  if (ON_CLOUDFLARE) return (req, res, next) => next();
  return (req, res, next) => {
    if (!/\bgzip\b/.test(String(req.headers['accept-encoding'] || '')) || req.method === 'HEAD') return next();
    const send = res.send.bind(res);
    res.send = (body) => {
      res.send = send; // one reply, one compression
      if (res.getHeader('Content-Encoding') || res.statusCode === 204 || res.statusCode === 304) return send(body);
      let buf;
      if (typeof body === 'string') {
        if (!res.getHeader('Content-Type')) res.type('html');
        buf = Buffer.from(body, 'utf8');
      } else if (Buffer.isBuffer(body)) buf = body;
      else return send(body); // objects go through res.json, which comes back here as a string
      if (buf.length < MIN_BYTES) return send(body);
      zlib.gzip(buf, { level: 6 }, (err, packed) => {
        if (err) return send(body);
        res.setHeader('Content-Encoding', 'gzip');
        res.vary('Accept-Encoding');
        return send(packed);
      });
      return res;
    };
    return next();
  };
}

module.exports = { compressReplies, MIN_BYTES };
