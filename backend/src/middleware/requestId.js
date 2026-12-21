'use strict';

const { randomUUID } = require('node:crypto');

const SAFE_ID = /^[A-Za-z0-9._-]{8,64}$/;

/** Gives every request an ID (echoed in the X-Request-Id header and in logs and errors). */
function requestId() {
  return (req, res, next) => {
    const incoming = req.get('X-Request-Id');
    req.id = incoming && SAFE_ID.test(incoming) ? incoming : randomUUID();
    res.set('X-Request-Id', req.id);
    next();
  };
}

module.exports = { requestId };
