'use strict';

const { timingSafeEqual } = require('node:crypto');

const {
  hashPassword, verifyPassword, needsRehash, burnTime, checkPasswordPolicy, DEFAULT_PARAMS,
} = require('../auth/password');
const {
  signAccessToken, verifyAccessToken, newRefreshToken, hashRefreshToken, safeEqual,
} = require('../auth/tokens');
const { normalizeRole, permissionsFor, ROLES } = require('../config/roles');
const {
  UnauthorizedError, ForbiddenError, ValidationError, ConflictError, NotFoundError,
  AccountLockedError, RefreshRaceError, AppError,
} = require('../utils/errors');
const { toIstIso } = require('../utils/dates');
const { logger: defaultLogger } = require('../utils/logger');

const MAX_FAILED = 5;
const LOCK_MINUTES = 15;
const REFRESH_RACE_GRACE_MS = 60 * 1000;
const isTrue = (v) => v === true || String(v).trim().toUpperCase() === 'TRUE';
const isActive = (u) => String(u.Status || '').trim().toLowerCase() === 'active';
const lower = (v) => String(v || '').trim().toLowerCase();
const timeOf = (v) => { const t = Date.parse(String(v || '')); return Number.isNaN(t) ? null : t; };

/**
 * Login, Google sign-in, sessions and passwords.
 *
 * Users (profile + role) live in User_Master in the main spreadsheet.
 * Password hashes and sessions live in the separate, locked auth spreadsheet.
 */
function createAuthService({
  db, config, googleVerify = null, clock = () => new Date(), logger = defaultLogger, passwordParams = DEFAULT_PARAMS,
}) {
  const users = db.repo('users');
  const credentials = db.repo('credentials');
  const sessions = db.repo('sessions');
  const accessTtl = config.auth.accessTtlSeconds;
  const refreshTtlMs = config.auth.refreshTtlDays * 24 * 60 * 60 * 1000;
  const now = () => clock();
  const nowIso = () => toIstIso(now());

  const audit = (action, recordId, details, meta = {}) => db.audit.record({
    action, entity: 'auth', recordId, before: null, after: details, userId: recordId, requestId: meta.requestId,
  });

  /** Update with optimistic concurrency, re-reading and retrying if someone else saved first. */
  async function updateLatest(repo, id, makePatch, ctx = {}) {
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const current = await repo.findById(id, { fresh: attempt > 1 });
      if (!current) throw new NotFoundError();
      try {
        return await repo.update(id, makePatch(current), { ...ctx, expectedVersion: Number(current.Version) });
      } catch (err) {
        if (!(err instanceof ConflictError) || attempt === 3) throw err;
      }
    }
    return null;
  }

  function publicUser(user, cred) {
    const role = normalizeRole(user.Role);
    return {
      id: user.User_ID,
      username: user.Username,
      displayName: user.Display_Name || user.Username,
      email: user.Email || '',
      role,
      roleLabel: role ? ROLES[role].label : '',
      permissions: permissionsFor(role),
      mustChangePassword: Boolean(cred && isTrue(cred.Must_Change_Password)),
      noPassword: !(cred && cred.Password_Hash), // first sign-in: the change screen asks for no current password
    };
  }

  // 30 Dec 2026 (audit priority 4): with ADMIN_GOOGLE_ONLY on, Super Admin and Admin sign in with Google only.
  const GOOGLE_ONLY_ROLES = new Set(['SUPER_ADMIN', 'ADMIN']);
  const googleOnly = (user) => Boolean(config.auth.adminGoogleOnly && googleVerify && GOOGLE_ONLY_ROLES.has(normalizeRole(user.Role)));
  const GOOGLE_ONLY_MSG = 'Super Admin and Admin sign in with Google. Use the "Sign in with Google" button.';

  async function findUserByIdentifier(identifier) {
    const key = lower(identifier);
    if (!key) return null;
    const matches = (await users.findAll()).filter((u) => lower(u.Username) === key || (u.Email && lower(u.Email) === key));
    if (matches.length > 1) {
      logger.error('auth.duplicate_identifier', { count: matches.length });
      return null;
    }
    return matches[0] || null;
  }

  async function activeUser(userId) {
    const user = await users.findById(userId);
    return user && isActive(user) && normalizeRole(user.Role) ? user : null;
  }

  async function startSession(user, cred, method, meta) {
    const token = newRefreshToken();
    const session = await sessions.insert({
      User_ID: user.User_ID,
      Token_Hash: hashRefreshToken(token, config.jwt.refreshSecret),
      Previous_Token_Hash: '',
      Rotated_At: nowIso(),
      Expires_At: toIstIso(new Date(now().getTime() + refreshTtlMs)),
      Revoked_At: '', Revoke_Reason: '',
      Auth_Method: method,
      User_Agent: String(meta.userAgent || '').slice(0, 200),
      IP_Address: String(meta.ip || '').slice(0, 64),
    }, { userId: user.User_ID, requestId: meta.requestId });
    return issue(user, cred, session.Session_ID, token);
  }

  function issue(user, cred, sessionId, refreshToken) {
    const profile = publicUser(user, cred);
    const { token, expiresIn } = signAccessToken(
      { sub: user.User_ID, sid: sessionId, mcp: profile.mustChangePassword },
      { secret: config.jwt.accessSecret, ttlSeconds: accessTtl, now: now().getTime() },
    );
    return {
      accessToken: token,
      expiresIn,
      user: profile,
      refreshCookie: refreshToken ? { value: `${sessionId}.${refreshToken}`, maxAgeMs: refreshTtlMs } : null,
    };
  }

  async function revokeSession(sessionId, reason, meta = {}) {
    try {
      await updateLatest(sessions, sessionId, (s) => (s.Revoked_At ? {} : { Revoked_At: nowIso(), Revoke_Reason: reason }), meta);
    } catch (err) {
      if (!(err instanceof NotFoundError)) throw err;
    }
  }

  async function revokeUserSessions(userId, { exceptSessionId, reason, meta } = {}) {
    const open = (await sessions.findAll()).filter((s) => s.User_ID === userId && !s.Revoked_At && s.Session_ID !== exceptSessionId);
    for (const s of open) await revokeSession(s.Session_ID, reason, meta); // eslint-disable-line no-await-in-loop
    return open.length;
  }

  // ------------------------------------------------------------ public API

  async function login({ identifier, password, meta = {} }) {
    const fail = new UnauthorizedError('Incorrect username or password');
    const user = await findUserByIdentifier(identifier);
    const cred = user ? await credentials.findById(user.User_ID, { fresh: true }) : null;

    // One-time reset code (Credentials › Reset_Code, typed by the owner of the private auth sheet): sign in with it
    // once → it becomes a temporary password that must be changed straight away, and the code is wiped.
    const code = cred ? String(cred.Reset_Code ?? '').trim() : '';
    if (user && cred && code && isActive(user) && code.length >= 8 && /[A-Za-z]/.test(code) && /\d/.test(code) && safeEqual(String(password), code)) {
      if (!normalizeRole(user.Role)) throw new ForbiddenError('Your account has no valid role. Contact an administrator.');
      if (googleOnly(user)) {
        await audit('LOGIN_BLOCKED', user.User_ID, { method: 'reset_code', reason: 'google_only', ip: meta.ip }, meta);
        throw new ForbiddenError(GOOGLE_ONLY_MSG);
      }
      const hash = await hashPassword(code, passwordParams);
      const updatedCred = await updateLatest(credentials, user.User_ID, () => ({
        Password_Hash: hash, Password_Updated_At: nowIso(), Must_Change_Password: true, Failed_Attempts: 0, Locked_Until: '',
        Last_Login_At: nowIso(), Reset_Code: '',
      }), { userId: user.User_ID, requestId: meta.requestId });
      await revokeUserSessions(user.User_ID, { reason: 'reset_code_used', meta });
      const result = await startSession(user, updatedCred, 'reset_code', meta);
      await audit('LOGIN_SUCCESS', user.User_ID, { method: 'reset_code', ip: meta.ip }, meta);
      return result;
    }

    // First sign-in (31 Dec 2026, owner): an active user who has NEVER had a password (and is not Super Admin /
    // Admin) signs in with the username alone; the session can only set a password until one is set. Once the
    // password exists this way is closed for that user for good (an admin's "Set password" also closes it).
    const neverHadPassword = !(cred && cred.Password_Hash) && !(cred && cred.Password_Updated_At);
    if (config.auth.firstSignin && user && isActive(user) && String(password) === '' && neverHadPassword
      && normalizeRole(user.Role) && !GOOGLE_ONLY_ROLES.has(normalizeRole(user.Role))) {
      const fields = { Must_Change_Password: true, Failed_Attempts: 0, Locked_Until: '', Last_Login_At: nowIso() };
      const firstCred = cred
        ? await updateLatest(credentials, user.User_ID, () => fields, { userId: user.User_ID, requestId: meta.requestId })
        : await credentials.insert({ User_ID: user.User_ID, Password_Hash: '', Password_Updated_At: '', ...fields }, { userId: user.User_ID, requestId: meta.requestId });
      const result = await startSession(user, firstCred, 'first_signin', meta);
      await audit('LOGIN_SUCCESS', user.User_ID, { method: 'first_signin', ip: meta.ip }, meta);
      return result;
    }

    if (!user || !cred || !cred.Password_Hash || !isActive(user)) {
      await burnTime(passwordParams);
      await audit('LOGIN_FAILED', user ? user.User_ID : '', { method: 'password', reason: user ? 'inactive_or_no_password' : 'unknown_user', ip: meta.ip }, meta);
      throw fail;
    }

    const lockedUntil = timeOf(cred.Locked_Until);
    if (lockedUntil && lockedUntil > now().getTime()) {
      await audit('LOGIN_BLOCKED', user.User_ID, { reason: 'locked', ip: meta.ip }, meta);
      throw new AccountLockedError();
    }

    const ok = await verifyPassword(password, cred.Password_Hash);
    if (!ok) {
      await updateLatest(credentials, user.User_ID, (c) => {
        const failed = (Number(c.Failed_Attempts) || 0) + 1;
        return failed >= MAX_FAILED
          ? { Failed_Attempts: 0, Locked_Until: toIstIso(new Date(now().getTime() + LOCK_MINUTES * 60000)) }
          : { Failed_Attempts: failed };
      }, { userId: user.User_ID, requestId: meta.requestId });
      await audit('LOGIN_FAILED', user.User_ID, { method: 'password', reason: 'bad_password', ip: meta.ip }, meta);
      throw fail;
    }

    if (!normalizeRole(user.Role)) {
      await audit('LOGIN_FAILED', user.User_ID, { method: 'password', reason: 'no_valid_role' }, meta);
      throw new ForbiddenError('Your account has no valid role. Contact an administrator.');
    }

    if (googleOnly(user)) {
      // Checked only after the right password, so it does not tell a stranger which usernames are admins.
      await updateLatest(credentials, user.User_ID, () => ({ Failed_Attempts: 0, Locked_Until: '' }), { userId: user.User_ID, requestId: meta.requestId });
      await audit('LOGIN_BLOCKED', user.User_ID, { method: 'password', reason: 'google_only', ip: meta.ip }, meta);
      throw new ForbiddenError(GOOGLE_ONLY_MSG);
    }

    const upgrade = needsRehash(cred.Password_Hash, passwordParams) ? await hashPassword(password, passwordParams) : null;
    const updatedCred = await updateLatest(credentials, user.User_ID, () => ({
      Failed_Attempts: 0, Locked_Until: '', Last_Login_At: nowIso(),
      ...(upgrade ? { Password_Hash: upgrade } : {}),
    }), { userId: user.User_ID, requestId: meta.requestId });

    const result = await startSession(user, updatedCred, 'password', meta);
    await audit('LOGIN_SUCCESS', user.User_ID, { method: 'password', ip: meta.ip }, meta);
    return result;
  }

  async function loginWithGoogle({ credential, meta = {} }) {
    if (!googleVerify) throw new AppError('Google sign-in is not enabled', { status: 400, code: 'GOOGLE_LOGIN_DISABLED' });
    const { email } = await googleVerify(credential);
    const user = (await users.findAll()).filter((u) => u.Email && lower(u.Email) === email);
    if (user.length !== 1 || !isActive(user[0]) || !normalizeRole(user[0].Role)) {
      await audit('LOGIN_FAILED', user.length === 1 ? user[0].User_ID : '', { method: 'google', reason: 'no_matching_active_user', ip: meta.ip }, meta);
      throw new UnauthorizedError('This Google account is not registered in OTMS. Contact an administrator.');
    }
    const cred = await credentials.findById(user[0].User_ID);
    const result = await startSession(user[0], cred, 'google', meta);
    await audit('LOGIN_SUCCESS', user[0].User_ID, { method: 'google', ip: meta.ip }, meta);
    return result;
  }

  function parseCookieValue(value) {
    const m = /^([0-9a-f-]{36})\.([A-Za-z0-9_-]{43})$/.exec(String(value || ''));
    return m ? { sessionId: m[1], token: m[2] } : null;
  }

  // On Cloudflare (fastWrites) this server is the only writer of the locked auth sheet, so the kept copy of Sessions
  // is the truth: no fresh read, and the rotated token is written right after the reply (27 Dec 2026).
  const fast = Boolean(db.fastWrites);
  async function refresh({ cookieValue, meta = {} }) {
    const parsed = parseCookieValue(cookieValue);
    if (!parsed) throw new UnauthorizedError('Session expired. Please sign in again.');
    const session = await sessions.findById(parsed.sessionId, { fresh: !fast });
    const expired = !session || session.Revoked_At || !timeOf(session.Expires_At) || timeOf(session.Expires_At) <= now().getTime();
    if (expired) throw new UnauthorizedError('Session expired. Please sign in again.');
    // Not renewed for 6 hours (the app renews every 15 minutes while it is open and in use) = not in use: sign out.
    const idleMs = (config.auth.idleSignOutHours || 6) * 60 * 60 * 1000;
    const lastRenewed = timeOf(session.Rotated_At);
    if (lastRenewed && now().getTime() - lastRenewed > idleMs) {
      await revokeSession(session.Session_ID, 'idle', meta);
      throw new UnauthorizedError('Signed out after 6 hours without use. Please sign in again.');
    }

    const presented = hashRefreshToken(parsed.token, config.jwt.refreshSecret);
    if (!safeEqual(presented, session.Token_Hash)) {
      if (session.Previous_Token_Hash && safeEqual(presented, session.Previous_Token_Hash)) {
        const rotatedAt = timeOf(session.Rotated_At) || 0;
        if (now().getTime() - rotatedAt < REFRESH_RACE_GRACE_MS) throw new RefreshRaceError();
        // An old token was replayed long after rotation: treat as stolen.
        await revokeSession(session.Session_ID, 'token_reuse', meta);
        await audit('TOKEN_REUSE', session.User_ID, { sessionId: session.Session_ID, ip: meta.ip }, meta);
      }
      throw new UnauthorizedError('Session expired. Please sign in again.');
    }

    const user = await activeUser(session.User_ID);
    if (!user) {
      await revokeSession(session.Session_ID, 'user_inactive', meta);
      throw new UnauthorizedError('Your account is not active.');
    }
    if (googleOnly(user) && session.Auth_Method !== 'google') {
      // A session started with a password before the switch was turned on ends: sign in again with Google.
      await revokeSession(session.Session_ID, 'google_only', meta);
      throw new UnauthorizedError(GOOGLE_ONLY_MSG);
    }

    const token = newRefreshToken();
    try {
      await sessions.update(session.Session_ID, {
        Token_Hash: hashRefreshToken(token, config.jwt.refreshSecret),
        Previous_Token_Hash: session.Token_Hash,
        Rotated_At: nowIso(),
      }, { userId: user.User_ID, requestId: meta.requestId, expectedVersion: Number(session.Version), background: fast });
    } catch (err) {
      if (err instanceof ConflictError) throw new RefreshRaceError();
      throw err;
    }
    const cred = await credentials.findById(user.User_ID);
    const result = issue(user, cred, session.Session_ID, token);
    // Keep the original absolute expiry: sessions are not extended by refreshing.
    result.refreshCookie.maxAgeMs = Math.max(0, timeOf(session.Expires_At) - now().getTime());
    return result;
  }

  async function logout({ cookieValue, meta = {} }) {
    const parsed = parseCookieValue(cookieValue);
    if (!parsed) return;
    const session = await sessions.findById(parsed.sessionId, { fresh: !fast });
    if (!session || session.Revoked_At) return;
    if (!safeEqual(hashRefreshToken(parsed.token, config.jwt.refreshSecret), session.Token_Hash)) return;
    await revokeSession(session.Session_ID, 'logout', meta);
    await audit('LOGOUT', session.User_ID, { sessionId: session.Session_ID }, meta);
  }

  /** Checks an access token's signature and expiry with this service's clock. */
  function verifyToken(token) {
    return verifyAccessToken(token, { secret: config.jwt.accessSecret, now: now().getTime() });
  }

  /** Used by the authenticate middleware on every request (reads are cached). */
  async function resolveSession(claims) {
    const session = await sessions.findById(claims.sid);
    if (!session || session.Revoked_At || session.User_ID !== claims.sub) return null;
    const exp = timeOf(session.Expires_At);
    if (!exp || exp <= now().getTime()) return null;
    const user = await activeUser(claims.sub);
    if (!user) return null;
    const role = normalizeRole(user.Role);
    return {
      id: user.User_ID, username: user.Username, displayName: user.Display_Name || user.Username,
      role, permissions: permissionsFor(role), sessionId: session.Session_ID, mustChangePassword: Boolean(claims.mcp),
    };
  }

  async function me(userId) {
    const user = await activeUser(userId);
    if (!user) throw new UnauthorizedError();
    return publicUser(user, await credentials.findById(userId));
  }

  async function changePassword({ user: actor, currentPassword, newPassword, meta = {} }) {
    const user = await activeUser(actor.id);
    if (!user) throw new UnauthorizedError();
    const cred = await credentials.findById(user.User_ID, { fresh: true });
    // First sign-in: no password yet and the session was started for setting one → no current password asked.
    const firstSet = Boolean(config.auth.firstSignin && actor.mustChangePassword && cred && !cred.Password_Hash && !cred.Password_Updated_At
      && !GOOGLE_ONLY_ROLES.has(normalizeRole(user.Role)));
    if ((!cred || !cred.Password_Hash) && !firstSet) {
      throw new ValidationError('This account signs in with Google and has no password. Ask an administrator to set one.');
    }
    if (!firstSet && !(await verifyPassword(currentPassword, cred.Password_Hash))) {
      await audit('PASSWORD_CHANGE_FAILED', user.User_ID, { reason: 'bad_current_password' }, meta);
      throw new ValidationError('Current password is incorrect', { fields: { currentPassword: 'is incorrect' } });
    }
    const problems = checkPasswordPolicy(newPassword, { username: user.Username });
    if (!firstSet && await verifyPassword(newPassword, cred.Password_Hash)) problems.push('must be different from the current password');
    if (problems.length) throw new ValidationError('New password does not meet the rules', { fields: { newPassword: problems.join('; ') } });

    const hash = await hashPassword(newPassword, passwordParams);
    const updated = await updateLatest(credentials, user.User_ID, () => ({
      Password_Hash: hash, Password_Updated_At: nowIso(), Must_Change_Password: false, Failed_Attempts: 0, Locked_Until: '',
    }), { userId: user.User_ID, requestId: meta.requestId });
    const revoked = await revokeUserSessions(user.User_ID, { exceptSessionId: actor.sessionId, reason: 'password_changed', meta });
    await audit('PASSWORD_CHANGED', user.User_ID, { otherSessionsRevoked: revoked, firstPassword: firstSet }, meta);
    return issue(user, updated, actor.sessionId, null);
  }

  /** Admin sets a temporary password; the user must change it at next login. */
  async function setTemporaryPassword({ targetUserId, password, actor, meta = {} }) {
    const user = await users.findById(targetUserId);
    if (!user) throw new NotFoundError('User not found');
    const problems = checkPasswordPolicy(password, { username: user.Username });
    if (problems.length) throw new ValidationError('Temporary password does not meet the rules', { fields: { temporaryPassword: problems.join('; ') } });
    const hash = await hashPassword(password, passwordParams);
    const fields = {
      Password_Hash: hash, Password_Updated_At: nowIso(), Must_Change_Password: true, Failed_Attempts: 0, Locked_Until: '',
    };
    const ctx = { userId: actor.id, requestId: meta.requestId };
    const existing = await credentials.findById(user.User_ID, { fresh: true });
    if (existing) await updateLatest(credentials, user.User_ID, () => fields, ctx);
    else await credentials.insert({ User_ID: user.User_ID, ...fields, Last_Login_At: '' }, ctx);
    const revoked = await revokeUserSessions(user.User_ID, { reason: 'password_reset_by_admin', meta });
    await db.audit.record({
      action: 'PASSWORD_RESET', entity: 'auth', recordId: user.User_ID, before: null,
      after: { by: actor.id, sessionsRevoked: revoked }, userId: actor.id, requestId: meta.requestId,
    });
  }

  return {
    login, loginWithGoogle, refresh, logout, verifyToken, resolveSession, me, changePassword,
    setTemporaryPassword, revokeUserSessions, publicUser, googleEnabled: Boolean(googleVerify),
  };
}

module.exports = { createAuthService, MAX_FAILED, LOCK_MINUTES };
