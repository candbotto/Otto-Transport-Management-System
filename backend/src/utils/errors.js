'use strict';

/**
 * Application errors. Each carries an HTTP status and a stable `code` the
 * frontend can rely on. Messages must never include secrets or raw stack traces.
 */
class AppError extends Error {
  constructor(message, { status = 500, code = 'INTERNAL_ERROR', details } = {}) {
    super(message);
    this.name = this.constructor.name;
    this.status = status;
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

class ValidationError extends AppError {
  constructor(message, details) { super(message, { status: 400, code: 'VALIDATION_ERROR', details }); }
}
class UnauthorizedError extends AppError {
  constructor(message = 'Authentication required') { super(message, { status: 401, code: 'UNAUTHORIZED' }); }
}
class ForbiddenError extends AppError {
  constructor(message = 'You do not have permission to do this') { super(message, { status: 403, code: 'FORBIDDEN' }); }
}
class NotFoundError extends AppError {
  constructor(message = 'Record not found') { super(message, { status: 404, code: 'NOT_FOUND' }); }
}
class ConflictError extends AppError {
  constructor(message = 'This record was changed by someone else. Reload and try again.') {
    super(message, { status: 409, code: 'CONFLICT' });
  }
}
class ConfigError extends AppError {
  constructor(message) { super(message, { status: 500, code: 'CONFIG_ERROR' }); }
}
class UpstreamError extends AppError {
  constructor(message = 'The database is temporarily unavailable. Please try again.') {
    super(message, { status: 503, code: 'UPSTREAM_UNAVAILABLE' });
  }
}

module.exports = {
  AppError, ValidationError, UnauthorizedError, ForbiddenError, NotFoundError,
  ConflictError, ConfigError, UpstreamError,
};
