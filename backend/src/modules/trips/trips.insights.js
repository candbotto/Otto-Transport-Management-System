'use strict';

/**
 * Trip insights: shift, factory arrival punctuality and passenger load.
 *
 * SHIFT
 *   Morning – the trip goes TO the factory  (route "X TO OTTO FACTORY")
 *   Evening – the trip starts AT the factory (route "OTTO FACTORY TO X")
 *   Taken from the route's From/To (or its name); when the route says nothing,
 *   from the factory reach time (before 13:00 = Morning).
 *
 * ON TIME / LATE – the time the vehicle reaches the factory:
 *   Morning: on or before 09:10 = On time, otherwise Late (reach time = End time)
 *   Evening: on or before 17:50 = On time, otherwise Late (reach time = Start time)
 *   Times are stored as 24-hour HH:MM (sorts and compares correctly); screens
 *   show both 24-hour and 12-hour forms.
 *
 * LOAD – passengers against the bus's seats (Capacity "55" or "55+1" → 55 seats):
 *   more passengers than seats = Overloaded.
 */
const DEADLINES = Object.freeze({ Morning: '09:10', Evening: '17:50' });
const SHIFTS = Object.freeze(['Morning', 'Evening']);
const FACTORY = /\b(OTTO|FACTORY)\b/;

/** "8:05", "08:05", "8:05 pm", "20:05:00" → "08:05" / "20:05"; '' for blank; null if unreadable. */
function toTime24(v) {
  const s = String(v === null || v === undefined ? '' : v).trim().toLowerCase();
  if (!s) return '';
  if (/^0?\.\d+$|^0$/.test(s)) { // Excel time fraction
    const mins = Math.round(Number(s) * 1440);
    return `${String(Math.floor(mins / 60) % 24).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
  }
  const m = /^(\d{1,2})[:.](\d{2})(?::\d{2})?\s*(am|pm|a\.m\.|p\.m\.)?$/.exec(s);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2]);
  if (min > 59) return null;
  if (m[3]) {
    if (h < 1 || h > 12) return null;
    const pm = m[3].startsWith('p');
    if (h === 12) h = pm ? 12 : 0; else if (pm) h += 12;
  } else if (h > 23) return null;
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

/** "17:50" → "5:50 PM". */
function to12(t) {
  const m = /^(\d{2}):(\d{2})$/.exec(t || '');
  if (!m) return '';
  const h = Number(m[1]);
  return `${h % 12 || 12}:${m[2]} ${h < 12 ? 'AM' : 'PM'}`;
}

/** Seats from Capacity: 55 → 55, "55+1" → 55, '' → null. */
function seatsOf(capacity) {
  const m = /^\s*(\d{1,3})/.exec(String(capacity === null || capacity === undefined ? '' : capacity));
  return m ? Number(m[1]) : null;
}

/**
 * Shift from the route (Otto's rule, corrected 23 Dec 2026):
 *   a route that ENDS at the factory   ("AVADI TO OTTO FACTORY")   → Morning (bus brings employees in)
 *   a route that STARTS at the factory ("OTTO FACTORY TO AVADI")   → Evening (bus takes employees home)
 * The route NAME is read first, because some From/To columns in the route master do not match the name.
 */
function shiftFromRoute({ from = '', to = '', name = '' } = {}) {
  let f = '';
  let t = '';
  const parts = String(name || '').toUpperCase().split(/\s+TO\s+/);
  if (parts.length >= 2) { f = parts[0]; t = parts[parts.length - 1]; } else { f = String(from).toUpperCase(); t = String(to).toUpperCase(); }
  if (FACTORY.test(t) && !FACTORY.test(f)) return 'Morning';
  if (FACTORY.test(f) && !FACTORY.test(t)) return 'Evening';
  return '';
}

/** Factory reach time for a shift: Morning → End time, Evening → Start time. */
function reachTimeFor(shift, startTime, endTime) {
  if (shift === 'Morning') return toTime24(endTime) || '';
  if (shift === 'Evening') return toTime24(startTime) || '';
  return '';
}

function arrivalStatus(shift, reach) {
  if (!SHIFTS.includes(shift) || !reach) return '';
  return reach <= DEADLINES[shift] ? 'On time' : 'Late';
}

/** Minutes late (positive) or early (negative) against the deadline. */
function minutesLate(shift, reach) {
  if (!SHIFTS.includes(shift) || !reach) return null;
  const mins = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  return mins(reach) - mins(DEADLINES[shift]);
}

function loadStatus(passengers, seats) {
  const p = passengers === '' || passengers === null || passengers === undefined ? null : Number(passengers);
  if (p === null || !Number.isFinite(p) || !seats) return '';
  return p > seats ? 'Overloaded' : 'Within capacity';
}

module.exports = {
  DEADLINES, SHIFTS, toTime24, to12, seatsOf, shiftFromRoute, reachTimeFor, arrivalStatus, minutesLate, loadStatus,
};
