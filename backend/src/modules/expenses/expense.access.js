'use strict';

const { hasPermission } = require('../../config/roles');

/**
 * Entry screens get the entries only. Cost totals (by vehicle, by driver, monthly, bunk-wise…)
 * go only to users who may see cost reports (Super Admin, Admin).
 */
const FILTER_KEYS = ['products', 'vehicleTypes', 'vendors'];
function entriesOnly(req, out) {
  if (hasPermission(req.user.role, 'reports:read')) return out;
  const summary = {};
  for (const k of FILTER_KEYS) if (out.summary && out.summary[k] !== undefined) summary[k] = out.summary[k];
  return { data: out.data, page: out.page, pageSize: out.pageSize, pages: out.pages, total: out.total, latestDate: out.latestDate, summary };
}

module.exports = { entriesOnly };
