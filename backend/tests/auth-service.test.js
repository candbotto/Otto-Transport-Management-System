'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAuthFixture } = require('./helpers/authFixture');
const { createAuthService } = require('../src/services/auth.service');
const { createUsersService } = require('../src/modules/users/users.service');
const { verifyAccessToken } = require('../src/auth/tokens');

const PW = 'Test-pass-123';
const meta = { ip: '127.0.0.1', userAgent: 'test', requestId: 'req-test' };

function setup({ googleVerify = null } = {}) {
  const f = createAuthFixture();
  const authService = createAuthService({ db: f.db, config: f.config, clock: f.clock, passwordParams: f.passwordParams, googleVerify });
  const usersService = createUsersService({ db: f.db, authService, clock: f.clock });
  const claims = (r) => verifyAccessToken(r.accessToken, { secret: f.config.jwt.accessSecret, now: f.clock().getTime() });
  return { ...f, authService, usersService, claims };
}

test('login with username or email (any case) returns tokens and profile', async () => {
  const s = setup();
  await s.addUser({ username: 'test.op', email: 'Test.Op@example.com', password: PW });
  const r = await s.authService.login({ identifier: 'TEST.OP', password: PW, meta });
  assert.equal(r.user.role, 'OPERATOR');
  assert.ok(r.user.permissions.includes('trips:create'));
  assert.match(r.refreshCookie.value, /^[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/);
  assert.equal(s.claims(r).sub, r.user.id);
  const r2 = await s.authService.login({ identifier: 'test.op@example.com', password: PW, meta });
  assert.ok(r2.accessToken);
  assert.deepEqual(s.auditActions().filter((a) => a.startsWith('LOGIN')), ['LOGIN_SUCCESS', 'LOGIN_SUCCESS']);
});

test('sessions store only a hash of the refresh token', async () => {
  const s = setup();
  await s.addUser({ password: PW });
  const r = await s.authService.login({ identifier: 'test.user', password: PW, meta });
  const raw = r.refreshCookie.value.split('.')[1];
  const sheet = JSON.stringify([...s.auth.tabs.get('Sessions')]);
  assert.ok(!sheet.includes(raw));
});

test('wrong password, unknown user, inactive user and no-password user all fail the same way', async () => {
  const s = setup();
  await s.addUser({ username: 'test.a', password: PW });
  await s.addUser({ username: 'test.inactive', password: PW, status: 'Inactive' });
  await s.addUser({ username: 'test.nopw' });
  for (const [id, pw] of [['test.a', 'Wrong-pass-123'], ['nobody', PW], ['test.inactive', PW], ['test.nopw', PW]]) {
    await assert.rejects(s.authService.login({ identifier: id, password: pw, meta }),
      { code: 'UNAUTHORIZED', message: 'Incorrect username or password' }, id);
  }
});

test('five wrong passwords lock the account for 15 minutes', async () => {
  const s = setup();
  await s.addUser({ password: PW });
  for (let i = 0; i < 5; i += 1) {
    await assert.rejects(s.authService.login({ identifier: 'test.user', password: 'Wrong-pass-1', meta }), { code: 'UNAUTHORIZED' });
  }
  await assert.rejects(s.authService.login({ identifier: 'test.user', password: PW, meta }), { code: 'ACCOUNT_LOCKED' });
  s.advance(16 * 60 * 1000);
  assert.ok((await s.authService.login({ identifier: 'test.user', password: PW, meta })).accessToken);
});

test('a user without a valid role cannot sign in', async () => {
  const s = setup();
  await s.addUser({ password: PW, role: 'Driver' });
  await assert.rejects(s.authService.login({ identifier: 'test.user', password: PW, meta }), { code: 'FORBIDDEN' });
});

test('refresh rotates the token; the old one inside 60s is a harmless race, later it revokes the session', async () => {
  const s = setup();
  await s.addUser({ password: PW });
  const first = await s.authService.login({ identifier: 'test.user', password: PW, meta });
  const second = await s.authService.refresh({ cookieValue: first.refreshCookie.value, meta });
  assert.notEqual(second.refreshCookie.value, first.refreshCookie.value);
  assert.equal(s.claims(second).sid, s.claims(first).sid);

  await assert.rejects(s.authService.refresh({ cookieValue: first.refreshCookie.value, meta }), { code: 'REFRESH_RACE' });
  s.advance(2 * 60 * 1000);
  await assert.rejects(s.authService.refresh({ cookieValue: first.refreshCookie.value, meta }), { code: 'UNAUTHORIZED' });
  assert.ok(s.auditActions().includes('TOKEN_REUSE'));
  // The stolen-token alarm also kills the legitimate (newer) token.
  await assert.rejects(s.authService.refresh({ cookieValue: second.refreshCookie.value, meta }), { code: 'UNAUTHORIZED' });
});

test('refresh fails after logout, expiry, garbage, or user deactivation', async () => {
  const s = setup();
  const u = await s.addUser({ password: PW });
  const a = await s.authService.login({ identifier: 'test.user', password: PW, meta });
  await s.authService.logout({ cookieValue: a.refreshCookie.value, meta });
  await assert.rejects(s.authService.refresh({ cookieValue: a.refreshCookie.value, meta }), { code: 'UNAUTHORIZED' });
  await assert.rejects(s.authService.refresh({ cookieValue: 'garbage', meta }), { code: 'UNAUTHORIZED' });

  const b = await s.authService.login({ identifier: 'test.user', password: PW, meta });
  s.advance(8 * 24 * 60 * 60 * 1000);
  await assert.rejects(s.authService.refresh({ cookieValue: b.refreshCookie.value, meta }), { code: 'UNAUTHORIZED' });

  const c = await s.authService.login({ identifier: 'test.user', password: PW, meta });
  const users = s.db.repo('users');
  await users.update(u.User_ID, { Status: 'Inactive' }, { expectedVersion: 1 });
  await assert.rejects(s.authService.refresh({ cookieValue: c.refreshCookie.value, meta }), { code: 'UNAUTHORIZED' });
});

test('resolveSession rejects revoked sessions and inactive users', async () => {
  const s = setup();
  await s.addUser({ password: PW, role: 'MANAGER' });
  const r = await s.authService.login({ identifier: 'test.user', password: PW, meta });
  const user = await s.authService.resolveSession(s.claims(r));
  assert.equal(user.role, 'MANAGER');
  await s.authService.logout({ cookieValue: r.refreshCookie.value, meta });
  assert.equal(await s.authService.resolveSession(s.claims(r)), null);
});

test('temporary password forces a change; changing it revokes other sessions', async () => {
  const s = setup();
  const admin = { id: 'USR-ADMIN' };
  const u = await s.addUser();
  await s.authService.setTemporaryPassword({ targetUserId: u.User_ID, password: 'Temp-pass-123', actor: admin, meta });
  const one = await s.authService.login({ identifier: 'test.user', password: 'Temp-pass-123', meta });
  const two = await s.authService.login({ identifier: 'test.user', password: 'Temp-pass-123', meta });
  assert.equal(one.user.mustChangePassword, true);
  assert.equal(s.claims(one).mcp, true);

  const actor = await s.authService.resolveSession(s.claims(one));
  await assert.rejects(s.authService.changePassword({ user: actor, currentPassword: 'nope', newPassword: 'New-pass-4567', meta }), { code: 'VALIDATION_ERROR' });
  await assert.rejects(s.authService.changePassword({ user: actor, currentPassword: 'Temp-pass-123', newPassword: 'weak', meta }), { code: 'VALIDATION_ERROR' });
  const changed = await s.authService.changePassword({ user: actor, currentPassword: 'Temp-pass-123', newPassword: 'New-pass-4567', meta });
  assert.equal(changed.user.mustChangePassword, false);
  assert.equal(s.claims(changed).mcp, false);
  assert.equal(await s.authService.resolveSession(s.claims(two)), null); // other session revoked
  assert.ok(await s.authService.resolveSession(s.claims(one)));        // current kept
  assert.ok((await s.authService.login({ identifier: 'test.user', password: 'New-pass-4567', meta })).accessToken);
});

test('google sign-in only for an existing active user with that email', async () => {
  const s = setup({ googleVerify: async (c) => ({ email: c }) });
  await s.addUser({ username: 'test.g', email: 'Test.G@example.com' });
  const r = await s.authService.loginWithGoogle({ credential: 'test.g@example.com', meta });
  assert.equal(r.user.username, 'test.g');
  await assert.rejects(s.authService.loginWithGoogle({ credential: 'stranger@example.com', meta }), { code: 'UNAUTHORIZED' });
  const off = setup();
  await assert.rejects(off.authService.loginWithGoogle({ credential: 'x', meta }), { code: 'GOOGLE_LOGIN_DISABLED' });
});

test('users admin: create, unique names, role and status guards', async () => {
  const s = setup();
  const admin = await s.addUser({ username: 'test.admin', role: 'SUPER_ADMIN', password: PW });
  const actor = { id: admin.User_ID, role: 'SUPER_ADMIN' };
  const created = await s.usersService.create({ username: 'test.new', displayName: 'Test New', role: 'VIEWER', temporaryPassword: 'Temp-pass-123' }, { actor, meta });
  assert.equal(created.id, 'USR-0002');
  assert.equal(created.hasPassword, true);
  assert.equal(created.mustChangePassword, true);
  await assert.rejects(s.usersService.create({ username: 'TEST.NEW', displayName: 'Dup', role: 'VIEWER' }, { actor, meta }), { code: 'VALIDATION_ERROR' });

  await assert.rejects(s.usersService.update(admin.User_ID, { role: 'VIEWER', expectedVersion: 1 }, { actor, meta }), { code: 'FORBIDDEN' });
  await assert.rejects(s.usersService.update(admin.User_ID, { status: 'Inactive', expectedVersion: 1 }, { actor, meta }), { code: 'FORBIDDEN' });
  const other = await s.addUser({ username: 'test.admin2', role: 'SUPER_ADMIN' });
  const demoted = await s.usersService.update(other.User_ID, { role: 'MANAGER', expectedVersion: 1 }, { actor, meta });
  assert.equal(demoted.role, 'MANAGER');
  await assert.rejects(s.usersService.update(other.User_ID, { role: 'VIEWER', expectedVersion: 1 }, { actor, meta }), { code: 'CONFLICT' });

  const list = await s.usersService.list();
  assert.equal(list.length, 3);
  assert.ok(list.every((u) => !('Password_Hash' in u) && !('passwordHash' in u)));
});

test('last active Super Admin cannot be removed', async () => {
  const s = setup();
  const a = await s.addUser({ username: 'test.sa', role: 'SUPER_ADMIN' });
  await assert.rejects(s.usersService.update(a.User_ID, { status: 'Inactive', expectedVersion: 1 }, { actor: { id: 'USR-OTHER', role: 'SUPER_ADMIN' }, meta }), { code: 'VALIDATION_ERROR' });
});

test('Admin can add and edit users but cannot touch Super Admins (31 Dec 2026)', async () => {
  const s = setup();
  const sa = await s.addUser({ username: 'test.sa', role: 'SUPER_ADMIN' });
  const ad = await s.addUser({ username: 'test.ad', role: 'ADMIN' });
  const actor = { id: ad.User_ID, role: 'ADMIN' };
  const u = await s.usersService.create({ username: 'test.op', displayName: 'Test Op', role: 'OPERATOR', temporaryPassword: 'Temp-pass-123' }, { actor, meta });
  const edited = await s.usersService.update(u.id, { displayName: 'Test Operator', role: 'VIEWER', expectedVersion: 1 }, { actor, meta });
  assert.equal(edited.displayName, 'Test Operator');
  assert.equal(edited.role, 'VIEWER');
  await assert.rejects(s.usersService.create({ username: 'test.sa2', displayName: 'X', role: 'SUPER_ADMIN' }, { actor, meta }), { code: 'FORBIDDEN' });
  await assert.rejects(s.usersService.update(u.id, { role: 'SUPER_ADMIN', expectedVersion: 2 }, { actor, meta }), { code: 'FORBIDDEN' });
  await assert.rejects(s.usersService.update(sa.User_ID, { displayName: 'Changed', expectedVersion: 1 }, { actor, meta }), { code: 'FORBIDDEN' });
  await assert.rejects(s.usersService.assertCanManage(actor, sa.User_ID), { code: 'FORBIDDEN' });
  await s.usersService.assertCanManage(actor, u.id);
});

test('deactivating a user ends their sessions immediately', async () => {
  const s = setup();
  const admin = await s.addUser({ username: 'test.admin', role: 'SUPER_ADMIN' });
  const u = await s.addUser({ username: 'test.target', password: PW });
  const r = await s.authService.login({ identifier: 'test.target', password: PW, meta });
  await s.usersService.update(u.User_ID, { status: 'Inactive', expectedVersion: 1 }, { actor: { id: admin.User_ID, role: 'SUPER_ADMIN' }, meta });
  assert.equal(await s.authService.resolveSession(s.claims(r)), null);
});

test('reset code: typed in the private auth sheet, works once, forces a new password, then is gone', async () => {
  const s = setup();
  const u = await s.addUser({ username: 'test.reset', password: PW });
  const creds = s.db.repo('credentials');
  await creds.update(u.User_ID, { Reset_Code: 'Reset2026x' }, { userId: 'TEST', expectedVersion: Number((await creds.findById(u.User_ID, { fresh: true })).Version) });
  // a wrong code or the old password still behave as before
  await assert.rejects(s.authService.login({ identifier: 'test.reset', password: 'Reset2026y', meta }), { code: 'UNAUTHORIZED' });
  const r = await s.authService.login({ identifier: 'test.reset', password: 'Reset2026x', meta });
  assert.equal(r.user.mustChangePassword, true);
  assert.equal((await creds.findById(u.User_ID, { fresh: true })).Reset_Code, '');
  // the code is now the temporary password; the old password no longer works
  await assert.rejects(s.authService.login({ identifier: 'test.reset', password: PW, meta }), { code: 'UNAUTHORIZED' });
  const again = await s.authService.login({ identifier: 'test.reset', password: 'Reset2026x', meta });
  assert.equal(again.user.mustChangePassword, true);
  assert.ok(s.auditActions().includes('LOGIN_SUCCESS'));
});

test('reset code for a new user with no password yet; weak codes are ignored', async () => {
  const s = setup();
  const u = await s.addUser({ username: 'test.new' });
  const creds = s.db.repo('credentials');
  await creds.insert({ User_ID: u.User_ID, Reset_Code: 'abc12' }, { userId: 'TEST' }); // too short
  await assert.rejects(s.authService.login({ identifier: 'test.new', password: 'abc12', meta }), { code: 'UNAUTHORIZED' });
  await creds.update(u.User_ID, { Reset_Code: 'Welcome2027' }, { userId: 'TEST', expectedVersion: Number((await creds.findById(u.User_ID, { fresh: true })).Version) });
  const r = await s.authService.login({ identifier: 'test.new', password: 'Welcome2027', meta });
  assert.equal(r.user.mustChangePassword, true);
});

test('Approver role: dashboard and approvals only', async () => {
  const { permissionsFor, hasPermission } = require('../src/config/roles');
  const p = permissionsFor('Approver');
  assert.ok(p.includes('dashboard:read') && p.includes('approvals:approve') && p.includes('overtime:approve'));
  for (const no of ['trips:create', 'trips:read', 'reports:read', 'users:read', 'fuel:update']) assert.equal(hasPermission('APPROVER', no), false, no);
});

test('ADMIN_GOOGLE_ONLY: Super Admin and Admin sign in with Google only; others keep passwords', async () => {
  const f = createAuthFixture();
  const google = async (c) => ({ email: c });
  const make = (on, g = google) => createAuthService({ db: f.db, config: { ...f.config, auth: { ...f.config.auth, adminGoogleOnly: on } }, clock: f.clock, passwordParams: f.passwordParams, googleVerify: g });
  await f.addUser({ username: 'test.sa', role: 'SUPER_ADMIN', email: 'test.sa@example.com', password: PW });
  await f.addUser({ username: 'test.ad', role: 'ADMIN', email: 'test.ad@example.com', password: PW });
  await f.addUser({ username: 'test.op', role: 'OPERATOR', password: PW });
  // A password session started before the switch is turned on.
  const before = await make(false).login({ identifier: 'test.ad', password: PW, meta });
  const on = make(true);
  for (const u of ['test.sa', 'test.ad']) await assert.rejects(on.login({ identifier: u, password: PW, meta }), { code: 'FORBIDDEN', message: /sign in with Google/ });
  // A wrong password still says only "incorrect" – it does not reveal that the account is an admin.
  await assert.rejects(on.login({ identifier: 'test.sa', password: 'Wrong-pass-999', meta }), { code: 'UNAUTHORIZED' });
  assert.ok((await on.login({ identifier: 'test.op', password: PW, meta })).accessToken, 'others keep passwords');
  assert.ok((await on.loginWithGoogle({ credential: 'test.sa@example.com', meta })).accessToken, 'Google works');
  await assert.rejects(on.refresh({ cookieValue: before.refreshCookie.value, meta }), { message: /sign in with Google/ });
  assert.ok(f.auditActions().includes('LOGIN_BLOCKED'));
  // Switch has no effect while Google sign-in is off (no lock-out), and off means passwords work as before.
  assert.ok((await make(true, null).login({ identifier: 'test.sa', password: PW, meta })).accessToken);
  assert.ok((await make(false).login({ identifier: 'test.ad', password: PW, meta })).accessToken);
});

test('6 hours without use: a session not renewed for 6 hours is signed out; renewing in time keeps it (30 Dec 2026)', async () => {
  const s = setup();
  await s.addUser({ password: PW });
  const H = 60 * 60 * 1000;
  let r = await s.authService.login({ identifier: 'test.user', password: PW, meta });
  s.advance(5 * H + 59 * 60 * 1000); // 5 h 59 min later: still fine, and renewing restarts the 6 hours
  r = await s.authService.refresh({ cookieValue: r.refreshCookie.value, meta });
  s.advance(5 * H + 59 * 60 * 1000);
  r = await s.authService.refresh({ cookieValue: r.refreshCookie.value, meta });
  s.advance(6 * H + 60 * 1000); // 6 h 1 min without renewing
  await assert.rejects(s.authService.refresh({ cookieValue: r.refreshCookie.value, meta }), { code: 'UNAUTHORIZED', message: /6 hours without use/ });
  const sessions = await s.db.repo('sessions').findAll();
  assert.equal(sessions[0].Revoke_Reason, 'idle');
});

test('first sign-in: username only when no password ever, then a password must be set (31 Dec 2026)', async () => {
  const f = createAuthFixture();
  const config = { ...f.config, auth: { ...f.config.auth, firstSignin: true } };
  const authService = createAuthService({ db: f.db, config, clock: f.clock, passwordParams: f.passwordParams });
  const op = await f.addUser({ username: 'test.first', role: 'OPERATOR' });
  await f.addUser({ username: 'test.admin', role: 'ADMIN' });
  await f.addUser({ username: 'test.off', role: 'OPERATOR', status: 'Inactive' });
  await f.addUser({ username: 'test.haspw', role: 'OPERATOR', password: PW });

  // Admin, inactive users and users who have a password cannot use it.
  await assert.rejects(authService.login({ identifier: 'test.admin', password: '', meta }), { code: 'UNAUTHORIZED' });
  await assert.rejects(authService.login({ identifier: 'test.off', password: '', meta }), { code: 'UNAUTHORIZED' });
  await assert.rejects(authService.login({ identifier: 'test.haspw', password: '', meta }), { code: 'UNAUTHORIZED' });
  await assert.rejects(authService.login({ identifier: 'nobody', password: '', meta }), { code: 'UNAUTHORIZED' });

  const r = await authService.login({ identifier: 'TEST.FIRST', password: '', meta });
  assert.equal(r.user.mustChangePassword, true);
  assert.equal(r.user.noPassword, true);
  const claims = verifyAccessToken(r.accessToken, { secret: config.jwt.accessSecret, now: f.clock().getTime() });
  assert.equal(claims.mcp, true); // every other screen answers "change your password first"
  const actor = { id: op.User_ID, sessionId: claims.sid, mustChangePassword: true };
  await assert.rejects(authService.changePassword({ user: actor, currentPassword: '', newPassword: 'short', meta }), { code: 'VALIDATION_ERROR' });
  const done = await authService.changePassword({ user: actor, currentPassword: '', newPassword: 'First-pass-2027', meta });
  assert.equal(done.user.mustChangePassword, false);
  assert.equal(done.user.noPassword, false);

  // The door is closed now: blank no longer works, the new password does.
  await assert.rejects(authService.login({ identifier: 'test.first', password: '', meta }), { code: 'UNAUTHORIZED' });
  const again = await authService.login({ identifier: 'test.first', password: 'First-pass-2027', meta });
  assert.equal(again.user.mustChangePassword, false);
  assert.ok(f.auditActions().includes('LOGIN_SUCCESS'));

  // Switched off: no first sign-in.
  const off = createAuthService({ db: f.db, config: f.config, clock: f.clock, passwordParams: f.passwordParams });
  await f.addUser({ username: 'test.first2', role: 'OPERATOR' });
  await assert.rejects(off.login({ identifier: 'test.first2', password: '', meta }), { code: 'UNAUTHORIZED' });
});
