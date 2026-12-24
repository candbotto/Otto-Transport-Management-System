'use strict';

/**
 * Test-only: run the HTTP tests on the built-in Express replacement (the one used on Cloudflare) instead of the npm
 * packages:   node --require ./tests/helpers/lite-preload.js --test tests/
 */
const Module = require('module');
const path = require('path');
const http = require('node:http');

const lite = require('../../src/platform/express-lite');

function expressNode() {
  const app = lite();
  app.listen = (port, cb) => {
    const server = http.createServer(async (nreq, nres) => {
      const chunks = [];
      for await (const c of nreq) chunks.push(c);
      const body = Buffer.concat(chunks);
      const headers = new Headers();
      for (const [k, v] of Object.entries(nreq.headers)) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
      const request = new Request(`http://localhost${nreq.url}`, { method: nreq.method, headers, body: ['GET', 'HEAD'].includes(nreq.method) ? undefined : body });
      const response = await lite.handleFetch(app, request, { ip: nreq.socket.remoteAddress });
      const out = {};
      response.headers.forEach((v, k) => { if (k !== 'set-cookie') out[k] = v; });
      const cookies = response.headers.getSetCookie();
      if (cookies.length) out['set-cookie'] = cookies;
      nres.writeHead(response.status, out);
      nres.end(Buffer.from(await response.arrayBuffer()));
    });
    return server.listen(port, cb);
  };
  return app;
}
expressNode.Router = lite.Router;
expressNode.json = lite.json;

const shims = {
  express: expressNode,
  helmet: require('../../src/platform/helmet-lite'),
  cors: require('../../src/platform/cors-lite'),
  'express-rate-limit': require('../../src/platform/rate-limit-lite'),
};
const origLoad = Module._load;
Module._load = function load(request, parent, isMain) {
  if (Object.prototype.hasOwnProperty.call(shims, request)) return shims[request];
  return origLoad.call(this, request, parent, isMain);
};
void path;
