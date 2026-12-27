'use strict';

/**
 * Strict driver-name → Driver Master matching (27 Dec 2026), for screens that pay people (cleaning amount).
 * A name links to a master driver only when it is the same name: same words and same initials, in any order and with
 * any punctuation – "RAJA S" = "S RAJA", "RANJITH.C" = "C RANJITH", "RAJESH KN" = "RAJESH K N", "MUTHUSELVAM.E" =
 * "MUTHUSELVAM E". Spelling guesses ("ILLAYARAJA" vs "ILAYARAJA") and bare names that may be someone else ("SOMU" vs
 * "SOMU S") do not link – a payment sheet must never carry another person's bank account.
 */
function tokens(name) {
  const out = [];
  for (const t of String(name || '').toUpperCase().match(/[A-Z]+/g) || []) {
    // "KN" written for the initials K N (two letters, no vowel)
    if (t.length === 2 && !/[AEIOU]/.test(t)) out.push(t[0], t[1]); else out.push(t);
  }
  return out;
}
const signature = (name) => tokens(name).sort().join(' ');

/** Builds a matcher over the active master drivers: (Driver_ID, Driver_Name) → master row or null. */
function createDriverMatcher(drivers = []) {
  const byId = new Map();
  const bySig = new Map(); // signature → [drivers]
  for (const d of drivers) {
    if (String(d.Is_Deleted || '').toUpperCase() === 'TRUE') continue;
    byId.set(String(d.Driver_ID || '').trim().toUpperCase(), d);
    const sig = signature(d.Driver_Name);
    if (!sig) continue;
    if (!bySig.has(sig)) bySig.set(sig, []);
    bySig.get(sig).push(d);
  }
  return (id, name) => {
    const d = byId.get(String(id || '').trim().toUpperCase());
    if (d) return d;
    const list = bySig.get(signature(name));
    return list && list.length === 1 ? list[0] : null; // two masters with the same name → not sure, no link
  };
}

module.exports = { createDriverMatcher, signature, tokens };
