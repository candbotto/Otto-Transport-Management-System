'use strict';

/**
 * Which vehicles count in Reports (28 Dec 2026).
 *
 * Vehicle_Master › Include_In_MIS: "Yes" = counted in Reports (Fleet MIS, alerts, budget, cost reports, driver
 * scorecard, PDF / PPT), "No" = left out (cars, bikes, tractor …). An empty cell falls back to the vehicle type:
 * Bus, Gv and Tanker count, others do not. Daily entry screens and monthly bills always show every vehicle.
 */
const MIS_TYPES = new Set(['bus', 'gv', 'tanker']);
const key = (v) => String(v || '').trim().toUpperCase();

function inMis(vehicle) {
  const x = String(vehicle?.Include_In_MIS || '').trim().toLowerCase();
  if (x === 'yes') return true;
  if (x === 'no') return false;
  return MIS_TYPES.has(String(vehicle?.Vehicle_Type || '').trim().toLowerCase());
}

/** Vehicle IDs (upper case) that count in Reports. */
const misVehicleIds = (vehicles) => new Set((vehicles || []).filter(inMis).map((v) => key(v.Vehicle_ID)));

/** True when a report asked for Reports vehicles only (?misOnly=1). */
const wantsMisOnly = (query) => ['1', 'true', 'yes'].includes(String(query?.misOnly ?? '').toLowerCase());

/**
 * Keeps only rows of Reports vehicles when the query asks for it. Rows with no vehicle are kept only when
 * `keepBlank` is true (driver-based modules such as food allowance and overtime).
 */
async function limitRows(db, query, rows, { keepBlank = false } = {}) {
  if (!wantsMisOnly(query)) return rows;
  const ids = misVehicleIds(await db.repo('vehicles').findAll());
  return rows.filter((r) => (r.Vehicle_ID ? ids.has(key(r.Vehicle_ID)) : keepBlank));
}

/** Short line for report screens, e.g. "Bus, Gv & Tanker – 69 vehicles". */
function scopeLabel(vehicles) {
  const yes = (vehicles || []).filter(inMis);
  const types = [...new Set(yes.map((v) => String(v.Vehicle_Type || '').trim()).filter(Boolean))].sort();
  const names = types.length > 1 ? `${types.slice(0, -1).join(', ')} & ${types[types.length - 1]}` : (types[0] || 'No vehicles');
  return { count: yes.length, of: (vehicles || []).length, label: `${names} – ${yes.length} vehicle${yes.length === 1 ? '' : 's'}` };
}

module.exports = { inMis, misVehicleIds, wantsMisOnly, limitRows, scopeLabel, MIS_TYPES };
