'use strict';

const { AppError, NotFoundError } = require('../utils/errors');

function notFound() {
  return (req, res, next) => next(new NotFoundError('Endpoint not found'));
}

/**
 * Turns any error into the standard response shape:
 *   { error: { code, message, details?, requestId } }
 * Stack traces and internal messages never reach the client.
 */
function errorHandler({ logger }) {
  // eslint-disable-next-line no-unused-vars
  return (err, req, res, next) => {
    let status = 500;
    let body = { code: 'INTERNAL_ERROR', message: 'Something went wrong. Please try again.' };

    if (err instanceof AppError) {
      status = err.status;
      body = { code: err.code, message: err.message };
      if (err.details !== undefined) body.details = err.details;
      // Configuration problems are for administrators, not end users.
      if (err.code === 'CONFIG_ERROR') body.message = 'The server is not configured correctly.';
    } else if (err && err.type === 'entity.parse.failed') {
      status = 400; body = { code: 'INVALID_JSON', message: 'Request body is not valid JSON' };
    } else if (err && err.type === 'entity.too.large') {
      status = 413; body = { code: 'PAYLOAD_TOO_LARGE', message: 'Request body is too large' };
    } else if (err && err.code === 'CORS_REJECTED') {
      status = 403; body = { code: 'FORBIDDEN_ORIGIN', message: 'Origin not allowed' };
    }

    const meta = { requestId: req.id, method: req.method, path: req.path, status, error: err };
    if (status >= 500) logger.error('request.failed', meta);
    else logger.warn('request.rejected', meta);

    res.status(status).json({ error: { ...body, requestId: req.id } });
  };
}

module.exports = { notFound, errorHandler };
