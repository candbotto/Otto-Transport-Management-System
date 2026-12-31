'use strict';

const { normalizeRole } = require('../../config/roles');
const { ValidationError, NotFoundError, ForbiddenError } = require('../../utils/errors');

const lower = (v) => String(v || '').trim().toLowerCase();
const isActive = (u) => lower(u.Status) === 'active';
const isTrue = (v) => v === true || String(v).trim().toUpperCase() === 'TRUE';

/**
 * User administration (Super Admin only, enforced in the routes).
 * Profiles and roles live in User_Master; passwords go through the auth service.
 */
function createUsersService({ db, authService, clock = () => new Date() }) {
  const users = db.repo('users');
  const credentials = db.repo('credentials');

  function toDto(u, cred) {
    const lockedUntil = cred && Date.parse(String(cred.Locked_Until || ''));
    return {
      id: u.User_ID, username: u.Username, displayName: u.Display_Name, role: normalizeRole(u.Role),
      roleRaw: u.Role, status: u.Status, email: u.Email, notes: u.Notes, version: Number(u.Version) || null,
      hasPassword: Boolean(cred && cred.Password_Hash),
      mustChangePassword: Boolean(cred && isTrue(cred.Must_Change_Password)),
      locked: Boolean(lockedUntil && lockedUntil > clock().getTime()),
      lastLoginAt: (cred && cred.Last_Login_At) || '',
    };
  }

  async function list() {
    const [all, creds] = await Promise.all([users.findAll(), credentials.findAll()]);
    const byId = new Map(creds.map((c) => [c.User_ID, c]));
    return all.map((u) => toDto(u, byId.get(u.User_ID)));
  }

  async function assertUnique({ username, email, exceptId }) {
    const all = await users.findAll({ includeDeleted: true });
    if (username && all.some((u) => u.User_ID !== exceptId && lower(u.Username) === lower(username))) {
      throw new ValidationError('Username is already taken', { fields: { username: 'is already taken' } });
    }
    if (email && all.some((u) => u.User_ID !== exceptId && lower(u.Email) === lower(email))) {
      throw new ValidationError('Email is already used by another user', { fields: { email: 'is already used' } });
    }
  }

  async function activeSuperAdmins(exceptId) {
    return (await users.findAll()).filter((u) => u.User_ID !== exceptId && isActive(u) && normalizeRole(u.Role) === 'SUPER_ADMIN');
  }

  /**
   * 31 Dec 2026 (owner): Admin may add and edit users too, but only a Super Admin may create a Super Admin, give
   * the Super Admin role, or change a Super Admin's details or password.
   */
  const isSuper = (actor) => normalizeRole(actor && actor.role) === 'SUPER_ADMIN';
  function guardSuper(actor, { newRole, target } = {}) {
    if (isSuper(actor)) return;
    if (newRole === 'SUPER_ADMIN') throw new ForbiddenError('Only a Super Admin can give the Super Admin role');
    if (target && normalizeRole(target.Role) === 'SUPER_ADMIN') throw new ForbiddenError('Only a Super Admin can change a Super Admin');
  }
  async function assertCanManage(actor, id) {
    const target = await users.findById(id, { fresh: true });
    if (!target) throw new NotFoundError('User not found');
    guardSuper(actor, { target });
  }

  async function create(input, { actor, meta = {} }) {
    guardSuper(actor, { newRole: input.role });
    await assertUnique({ username: input.username, email: input.email });
    const created = await users.insert({
      Username: input.username,
      Display_Name: input.displayName,
      Role: input.role,
      Status: input.status || 'Active',
      Email: input.email || '',
      Notes: input.notes || '',
    }, { userId: actor.id, requestId: meta.requestId });
    if (input.temporaryPassword) {
      await authService.setTemporaryPassword({ targetUserId: created.User_ID, password: input.temporaryPassword, actor, meta });
    }
    const cred = await credentials.findById(created.User_ID);
    return toDto(created, cred);
  }

  async function update(id, input, { actor, meta = {} }) {
    const current = await users.findById(id, { fresh: true });
    if (!current) throw new NotFoundError('User not found');
    const { expectedVersion, ...changes } = input;
    guardSuper(actor, { newRole: changes.role, target: current });

    if (id === actor.id && changes.role && changes.role !== normalizeRole(current.Role)) {
      throw new ForbiddenError('You cannot change your own role');
    }
    if (id === actor.id && changes.status && lower(changes.status) !== 'active') {
      throw new ForbiddenError('You cannot deactivate your own account');
    }
    const losesSuperAdmin = isActive(current) && normalizeRole(current.Role) === 'SUPER_ADMIN' &&
      ((changes.role && changes.role !== 'SUPER_ADMIN') || (changes.status && lower(changes.status) !== 'active'));
    if (losesSuperAdmin && (await activeSuperAdmins(id)).length === 0) {
      throw new ValidationError('At least one active Super Admin must remain');
    }
    if (changes.email !== undefined) await assertUnique({ email: changes.email, exceptId: id });

    const patch = {};
    if (changes.displayName !== undefined) patch.Display_Name = changes.displayName;
    if (changes.role !== undefined) patch.Role = changes.role;
    if (changes.status !== undefined) patch.Status = changes.status;
    if (changes.email !== undefined) patch.Email = changes.email;
    if (changes.notes !== undefined) patch.Notes = changes.notes;

    const updated = await users.update(id, patch, { userId: actor.id, requestId: meta.requestId, expectedVersion });
    if (patch.Status !== undefined && !isActive(updated)) {
      await authService.revokeUserSessions(id, { reason: 'user_deactivated', meta });
    }
    return toDto(updated, await credentials.findById(id));
  }

  /** Names only (for "Entered by" on entry details) – no usernames, roles or status. Any signed-in user. */
  async function names() {
    return (await users.findAll({ includeDeleted: true })).map((u) => ({ id: u.User_ID, name: u.Display_Name || u.User_ID }));
  }

  return { list, create, update, names, assertCanManage };
}

module.exports = { createUsersService };
