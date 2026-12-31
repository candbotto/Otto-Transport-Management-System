'use strict';

/**
 * Roles and permissions.
 *
 * A permission is "module:action". A user's role is the code stored in
 * User_Master.Role (e.g. SUPER_ADMIN). The BACKEND enforces these on every
 * request; the frontend only uses them to hide buttons.
 *
 * To change what a role can do, edit this file — no sheet changes needed.
 *
 * Storage (sheet size and the archive) is only for SUPER_ADMIN and CB_ADMIN (C&B's own people) – never the
 * client's ADMIN.
 *
 * Costs: every cost summary (by vehicle, by driver, monthly, cost per KM, cleaning amount…)
 * is behind reports:read, which only SUPER_ADMIN and ADMIN have (29 Dec 2026). Entry screens show the
 * entries themselves (an operator types the bill amount) but no totals.
 */
const MODULES = Object.freeze([
  'dashboard', 'vehicles', 'drivers', 'routes', 'vendors', 'fuelCards', 'otSlabs',
  'trips', 'fuel', 'maintenance', 'fastag', 'food', 'cleaning', 'overtime',
  'approvals', 'reports', 'users', 'audit', 'storage',
  'otherExpenses', 'tyres', 'accidents', 'budgets', 'savings', 'monthLocks', 'settings',
  'busAllocations', 'duties', 'bills', 'cleanup',
  'sms', // 29 Dec 2026: bus breakdown / alternate bus SMS (OpenSMS)
]);
const ACTIONS = Object.freeze(['read', 'create', 'update', 'delete', 'approve', 'export', 'manage']);

const MASTERS = ['vehicles', 'drivers', 'routes', 'vendors', 'fuelCards', 'otSlabs'];
const TRANSACTIONS = ['trips', 'fuel', 'maintenance', 'fastag', 'food', 'cleaning', 'overtime',
  // Fleet MIS registers entered by the transport team (24 Dec 2026).
  'otherExpenses', 'tyres', 'accidents',
  // Bus allocation and the weekly duty plan (26 Dec 2026).
  'busAllocations', 'duties'];
// Cost planning and control – Super Admin and Admin only (costs stay with them).
const COST_ADMIN = ['budgets', 'savings', 'monthLocks', 'settings'];
const APPROVABLE = ['trips', 'fuel', 'maintenance', 'food', 'cleaning', 'overtime'];
// Monthly bills (27 Dec 2026): read = see status; create = send for approval; approve = act at your level (see bills.service).
const BILLS_ALL = ['bills:read', 'bills:create', 'bills:approve'];

const each = (mods, actions) => mods.flatMap((m) => actions.map((a) => `${m}:${a}`));

const ROLES = Object.freeze({
  SUPER_ADMIN: {
    label: 'Super Admin',
    description: 'Everything, including users and roles',
    permissions: ['*'],
  },
  ADMIN: {
    label: 'Admin',
    description: 'All transport data, cost reports and approvals; can add and edit users (not Super Admins)',
    permissions: [
      ...BILLS_ALL,
      'dashboard:read', 'users:read', 'audit:read',
      'users:manage', // 31 Dec 2026 (owner): add and edit users; Super Admin accounts and role stay Super Admin only
      ...each([...MASTERS, ...TRANSACTIONS], ['read', 'create', 'update', 'delete', 'manage']),
      ...each(APPROVABLE, ['approve']),
      'approvals:read', 'approvals:approve', 'reports:read', 'reports:export',
      'cleanup:read', 'cleanup:manage', // data clean-up: link names to the masters (27 Dec 2026)
      'sms:read', 'sms:create', 'sms:manage', // SMS (29 Dec 2026): send, history, templates, employees; live switch = Super Admin
      ...each(COST_ADMIN, ['read', 'create', 'update', 'delete', 'manage']),
    ],
  },
  CB_ADMIN: {
    label: 'C&B Admin',
    description: 'All transport data, approvals and Storage (sheet size, archive) – no cost reports; for C&B Consulting & Beyond only',
    permissions: [
      ...BILLS_ALL,
      'dashboard:read', 'users:read', 'audit:read',
      ...each([...MASTERS, ...TRANSACTIONS], ['read', 'create', 'update', 'delete', 'manage']),
      ...each(APPROVABLE, ['approve']),
      // 29 Dec 2026 (owner's rule): costs only for Super Admin and Admin – no Reports, budgets or savings here.
      'approvals:read', 'approvals:approve',
      'storage:read', 'storage:manage', 'cleanup:read', 'cleanup:manage',
      'sms:read', 'sms:create', 'sms:manage',
      ...each(['monthLocks', 'settings'], ['read', 'create', 'update', 'delete', 'manage']),
    ],
  },
  MANAGER: {
    label: 'Transport Manager',
    description: 'All transport data, approvals and reports',
    permissions: [
      ...BILLS_ALL,
      'dashboard:read', 'users:read', 'audit:read',
      ...each([...MASTERS, ...TRANSACTIONS], ['read', 'create', 'update', 'delete']),
      ...each(APPROVABLE, ['approve']),
      'approvals:read', 'approvals:approve',
    ],
  },
  SUPERVISOR: {
    label: 'Supervisor / Approver',
    description: 'Enters and approves day-to-day transactions',
    permissions: [
      'bills:read', 'bills:create',
      'dashboard:read',
      ...each(MASTERS, ['read']),
      ...each(TRANSACTIONS, ['read', 'create', 'update']),
      ...each(APPROVABLE, ['approve']),
      'approvals:read', 'approvals:approve',
    ],
  },
  // 25 Dec 2026: head of factory / final authorization – sees the dashboard and approves; no entries, no costs.
  APPROVER: {
    label: 'Approver (dashboard and approvals only)',
    description: 'Sees the dashboard and approves or rejects pending entries; cannot add, edit or delete entries',
    permissions: [
      'bills:read', 'bills:approve',
      'dashboard:read',
      ...each(APPROVABLE, ['approve']),
      'approvals:read', 'approvals:approve',
    ],
  },
  OPERATOR: {
    label: 'Data Entry Operator',
    description: 'Enters transactions; cannot delete or approve',
    permissions: [
      'bills:read', 'bills:create',
      'dashboard:read',
      ...each(MASTERS, ['read']),
      ...each(TRANSACTIONS, ['read', 'create', 'update']),
      // 31 Dec 2026 (owner): Fleet Planning › Breakdown SMS, SMS history and SMS setup. There is no delete in SMS;
      // switching SMS to live stays Super Admin only.
      'sms:read', 'sms:create', 'sms:manage',
    ],
  },
  VIEWER: {
    label: 'Viewer / Accounts',
    description: 'Read-only access to entries (no cost reports)',
    permissions: [
      'bills:read',
      'dashboard:read',
      ...each([...MASTERS, ...TRANSACTIONS], ['read']),
      'approvals:read',
    ],
  },
});

const ROLE_CODES = Object.freeze(Object.keys(ROLES));

/** Normalise what is typed in the sheet ("super admin", "Super_Admin") to a role code. */
function normalizeRole(value) {
  const code = String(value || '').trim().toUpperCase().replace(/[\s-]+/g, '_');
  return ROLES[code] ? code : null;
}

function permissionsFor(role) {
  const code = normalizeRole(role);
  return code ? [...ROLES[code].permissions] : [];
}

function hasPermission(role, permission) {
  const perms = permissionsFor(role);
  if (perms.includes('*')) return true;
  const [mod] = String(permission).split(':');
  return perms.includes(permission) || perms.includes(`${mod}:*`);
}

module.exports = { ROLES, ROLE_CODES, MODULES, ACTIONS, normalizeRole, permissionsFor, hasPermission };
