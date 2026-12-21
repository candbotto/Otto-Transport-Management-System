'use strict';

const { verifyAccessToken } = require('../auth/tokens');
const { hasPermission } = require('../config/roles');
const {
  UnauthorizedError, ForbiddenError, PasswordChangeRequiredError,
} = require('../utils/errors');

/**
 * Checks the "Authorization: Bearer <access token>" header, then confirms
 * the session is still open and the user is still Active with a valid role.
 * The role is read from User_Master (cached briefly), not from the token,
 * so role changes and deactivations take effect within ~30 seconds.
 */
function authenticate({ authService, secret }) {
  return async (req, res, next) => {
    const header = req.get('Authorization') || '';
    const match = /^Bearer ([A-Za-z0-9._-]+)$/.exec(header);
    if (!match) return next(new UnauthorizedError());
    const claims = verifyAccessToken(match[1], { secret });
    if (!claims) return next(new UnauthorizedError('Session expired. Please sign in again.'));
    const user = await authService.resolveSession(claims);
    if (!user) return next(new UnauthorizedError('Session expired. Please sign in again.'));
    req.user = user;
    return next();
  };
}

/**
 * Requires every listed permission. Also blocks users who must change a
 * temporary password from doing anything else until they do.
 */
function authorize(...permissions) {
  return (req, res, next) => {
    if (!req.user) return next(new UnauthorizedError());
    if (req.user.mustChangePassword) return next(new PasswordChangeRequiredError());
    const missing = permissions.filter((p) => !hasPermission(req.user.role, p));
    if (missing.length) return next(new ForbiddenError());
    return next();
  };
}

module.exports = { authenticate, authorize };
