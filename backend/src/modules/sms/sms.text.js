'use strict';

/**
 * SMS text helpers (29 Dec 2026): Indian mobile numbers in E.164, how many SMS parts a message takes (Tamil uses
 * Unicode: 70 characters in one SMS, 67 per part when longer; plain English: 160 / 153), templates with {fields}.
 */

/** "9876543210", "09876543210", "919876543210", "+91 98765 43210" → "+919876543210"; anything else → null. */
function normalizePhone(v) {
  let d = String(v ?? '').replace(/[\s\-().]/g, '');
  if (!d) return null;
  if (d.startsWith('+')) {
    d = d.slice(1);
    if (!/^\d{8,15}$/.test(d)) return null;
    if (d.startsWith('91') && !/^91[6-9]\d{9}$/.test(d)) return null;
    return `+${d}`;
  }
  if (!/^\d+$/.test(d)) return null;
  if (/^0[6-9]\d{9}$/.test(d)) d = d.slice(1);
  if (/^91[6-9]\d{9}$/.test(d)) return `+${d}`;
  if (/^[6-9]\d{9}$/.test(d)) return `+91${d}`;
  return null;
}
/** "+919876543210" → "98765 43210" for screens. */
const showPhone = (e164) => { const m = /^\+91(\d{5})(\d{5})$/.exec(String(e164 || '')); return m ? `${m[1]} ${m[2]}` : String(e164 || ''); };

// GSM 03.38 basic set (+ the extension table counted as 2).
const GSM = new Set('@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà'.split(''));
const GSM_EXT = new Set('^{}\\[~]|€'.split(''));

/** → { chars, unicode, parts, perPart } */
function smsParts(text) {
  const s = String(text ?? '');
  const chars = [...s];
  const unicode = chars.some((c) => !GSM.has(c) && !GSM_EXT.has(c));
  if (unicode) {
    const units = s.length; // UTF-16 units – Tamil letters are one unit each
    return { chars: units, unicode, parts: units <= 70 ? 1 : Math.ceil(units / 67), perPart: units <= 70 ? 70 : 67 };
  }
  const len = chars.reduce((n, c) => n + (GSM_EXT.has(c) ? 2 : 1), 0);
  return { chars: len, unicode, parts: len <= 160 ? 1 : Math.ceil(len / 153), perPart: len <= 160 ? 160 : 153 };
}

/** Fills {bus} {altbus} {place} {time} {date} {reason} {location} {name}; unknown fields stay visible so they are noticed. */
function renderTemplate(body, vars = {}) {
  return String(body ?? '').replace(/\{([a-z]+)\}/gi, (m, k) => {
    const v = vars[k.toLowerCase()];
    return v === undefined || v === null || v === '' ? m : String(v);
  }).replace(/[ \t]{2,}/g, ' ').trim();
}
const FIELDS = ['bus', 'altbus', 'place', 'time', 'date', 'reason', 'location', 'name'];

/** Built-in templates, used until templates are saved on the SMS setup screen. Tamil ones fit one SMS (≤ 70). */
const BUILT_IN = Object.freeze([
  { Template_ID: 'BUILTIN-BRK-TA', Template_Name: 'Breakdown (Tamil)', Event_Type: 'Breakdown', Body: 'OTTO: {bus} பேருந்து பழுது. மாற்று பேருந்து விரைவில் வரும்.', Status: 'Active', builtIn: true },
  { Template_ID: 'BUILTIN-ALT-TA', Template_Name: 'Alternate bus (Tamil)', Event_Type: 'Alternate bus', Body: 'OTTO: {place} மாற்று பேருந்து {altbus} {time}க்கு வரும்.', Status: 'Active', builtIn: true },
  { Template_ID: 'BUILTIN-BRK-EN', Template_Name: 'Breakdown (English)', Event_Type: 'Breakdown', Body: 'OTTO: Bus {bus} ({place}) broke down. Alternate bus is being arranged.', Status: 'Active', builtIn: true },
  { Template_ID: 'BUILTIN-ALT-EN', Template_Name: 'Alternate bus (English)', Event_Type: 'Alternate bus', Body: 'OTTO: Alternate bus {altbus} for {place} will reach by {time}.', Status: 'Active', builtIn: true },
]);

/** Small stable hash (FNV-1a) for duplicate checks – not for security. */
function hashKey(s) {
  let h = 0x811c9dc5;
  for (const ch of String(s)) { h ^= ch.codePointAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
}

module.exports = { normalizePhone, showPhone, smsParts, renderTemplate, FIELDS, BUILT_IN, hashKey };
