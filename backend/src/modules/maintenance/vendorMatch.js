'use strict';

/**
 * Matches a vendor name as typed in old sheets to the vendor master.
 *
 * 1. Known spellings (ALIASES below) – written from the old Maintenance Details
 *    sheet, matched against the master by name, so IDs are never hard-coded.
 * 2. Otherwise a normalised comparison: case, dots, spaces, "PVT LTD", "NEW",
 *    "SRI/SREE", plural S and "AUTO MOBILES" ↔ "AUTOMOBILES" are ignored, and one or
 *    two letters of difference are allowed on longer names.
 * Names that list two or more shops ("A & B", "A, B") or people (mechanics, drivers)
 * are not matched; the name is kept as typed.
 */
const ALIASES = [
  ['M.A.GLASS WORKS', [/^M\.?\s*A\.?\s*GLASS/]],
  ['MKS HEAVY DRIVING SCHOOL', [/^(MKS|MSK)\b.*DRIVING SCHOOL/, /^MKS HEAVY DEIVING/]],
  ['SHA AUTOMOBILE', [/^SHA AUTO\s*MOBILES?$/]],
  ['B.M.LAL BROS', [/^B\.?\s*M\.?\s*LAL BROS/]],
  ['SEETHA AUTOMOBILES', [/^SEETHA AUTO\s*(MOBILE|MOBILES|MOBILEES|MOBILS|MOBILERS|BILES)$/, /^SEETHA AUTOMOBIL/]],
  ['PARKING RENT', [/PARKING( RENT| AREA)?$/, /^PARKING/]],
  ['MUNICIPALITY TOLL TAX', [/MUNICIPAL/, /^TOLL TAX/]],
  ['ACCURA TRUCKING SERVICE - TATA', [/^ACCURA TRUCKING/]],
  ['SABARI AUTO ELECTRICALS', [/^SABARI\s+(AUTO|SUTO)\s+ELECTRICAL(S|E)?$/]],
  ['SASTHA AUTO ELECTRICALS', [/^SASTHA AUTO ELECTRICAL/]],
  ['SRI VENKATESWARA SPRING & BODY WORK', [/^(SRI|SREE) VENKATESH?WARA (SPRING|BODY)/, /^SRI VENKATSWARA BODY/]],
  ['M R TURNING WORKS', [/^(NEW )?M\.?\s*R\.?\s*TUR?N+I?N?G?\s*(WORKS?)?$/, /^(NEW )?M\.?\s*R\.?\s*TURNI\s*NG/, /^(NEW )?M\.?\s*R\.?\s*TURINIG/]],
  ['SRI EZHUMALAIYAN BRAKE WORKS', [/^S?S?(RI|REE|REEE)\s+E[LZ]H?UMA[LY]+[AI]*Y*[AI]*A*N\s+BR[EA]+K/, /^EZHUMALAYAN BRAKE/]],
  ['ARISTA SOLUTIONS', [/^ARI+STA SO(U)?LUTIONS?$/]],
  ['SARALA STICKERS', [/^SARALA STI+CKERS?$/]],
  ['THIRUTHANGAI MURUGAN TRADERS', [/^[TR]H?I?RUTHAN(G|IG)AI MURUGAN TRADERS/]],
  ['JAMAL RADIATOR SERVICE', [/^(C\.?\s*)?JAMAL RADIATOR/]],
  ['RTO-SRIPERUMBADUR', [/^RTO[\s-]*SRIPER[AU]M[BP][AU]DH?U?R$/, /^SRIPER[AU]M[BP][AU]DH?UR RTO$/]],
  ['NIRMAL HARDWARES', [/^NIRA?MAL HAR?DWA?RE?S?$/, /^NIRMAL HARWARES$/]],
  ['TVS VEHICLE MOBILITY SOLUTION PVT LTD', [/^TVS (VEHI?LE )?MOBILITY/]],
  ['VIJAI TRUCKS - TATA', [/^VIJAI TR(U|A)CKING$/]],
  ['VST MOTORS - TATA', [/^VST MOTORS/]],
  ['JAI COMMERCIAL - EICHER', [/^JAI COMMERCIAL/]],
  ['KIWIRAJ KAMAL MOTORS', [/^KHIVRAJ\s*(KAMAL)?\s*MOTORS/]],
  ['CARS INDIA', [/^CARS INDIA/]],
  ['LAKSHMI PAINTS', [/^LAKSHMI PAINTS?$/]],
  ['BPCL', [/^BHARATH? PETROL/]],
  ['Tvs Re-Tread Tyres', [/^TVS TREAD$/]],
  // Added to the vendor master on 22-Dec-2026.
  ['SHA AUTO PARTS', [/^S?SHA AUTO\s*PARTS$/]],
  ['ICON GLOBAL TRADE ALLIANCE PVT LTD', [/^ICON\s*GLOB(AL|LE)\s*TRADE\s*ALLIANCE/]],
  ['VGS HYDRAULIC HOSE', [/^V\s*\.?\s*G\s*\.?\s*S\.?\s*HYDR[AO]U?LIC HOSE$/]],
  ['KARTHIES MOTORS', [/^KARTH(IE|EE)S MOTO?T?RS/]],
  ['ISKB LABOUR BODY WORKS', [/^ISKB LABOUR BODY WORKS?$/]],
  ['PKS SADHANA VELGANSING WORKS', [/^P\.?\s*K\.?\s*S\.?\s*S[AU]?[DT]H?AN?A\b/, /^SATHANA VELKANAICHING/]],
  ['PRANAV MOTORS', [/^PRANAV MOTORS$/]],
  ['REDSTONE AUTOMOTIVES LLP', [/^REDSTONE AUTOMOTIVES?/]],
  ['RAMJEE BOLTS & NUTS', [/^RA+MJ(EE|I)\s+BOL[TD]S?\s*(&|AND)\s*NUTS?$/]],
  ['BAJRANG TOOLS AND METALS', [/^BAJRANG TOOLS(\s*(&|AND)\s*METALS)?$/]],
  ['NM ELECTRONIC WEIGH BRIDGE', [/^NM ELECTRONIC WEIGH ?BRIDGE/]],
  ['RHINO DIESEL SERVICE', [/^RHINO DIESEL/]],
];

const MULTI = /\s(&|AND)\s|,|\//;
const NOISE = /\b(PVT|PRIVATE|LTD|LIMITED|LTM|LMD|P|CO|THE|NEW|SRI|SREE|SHREE)\b/g;
const norm = (s) => String(s || '').toUpperCase()
  .replace(/AUTO\s+MOBILE/g, 'AUTOMOBILE')
  .replace(/[.()'-]/g, ' ')
  .replace(NOISE, ' ')
  .replace(/[^A-Z]/g, '')
  .replace(/S\b|S$/g, '');

function editDistance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j += 1) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      best = Math.min(best, cur[j]);
    }
    if (best > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

/** Builds a matcher over the vendor master. Returns (typedName) → { vendor, how } | null. */
function createVendorMatcher(vendors) {
  const byName = new Map(vendors.map((v) => [String(v.Vendor_Name || '').trim().toUpperCase(), v]));
  const keyed = vendors.map((v) => ({ v, key: norm(v.Vendor_Name) })).filter((x) => x.key.length >= 3);
  const cache = new Map();
  return (typed) => {
    const name = String(typed || '').replace(/\s+/g, ' ').trim().toUpperCase();
    if (!name || ['NA', 'NIL', 'NILL', '-'].includes(name)) return null;
    if (cache.has(name)) return cache.get(name);
    let found = null;
    if (byName.has(name)) found = { vendor: byName.get(name), how: 'exact' };
    // "SPRING & BODY" is one shop's name, not two shops.
    const single = !MULTI.test(` ${name.replace(/SPRING\s*&\s*BODY|BOL[TD]S?\s*(&|AND)\s*NUTS?|TOOLS\s*(&|AND)\s*METALS/g, 'ONE SHOP')} `);
    if (!found && single) {
      for (const [master, patterns] of ALIASES) {
        if (patterns.some((re) => re.test(name)) && byName.has(master.toUpperCase())) { found = { vendor: byName.get(master.toUpperCase()), how: 'known spelling' }; break; }
      }
      if (!found) {
        const k = norm(name);
        const hits = keyed.filter((x) => x.key === k || (k.length >= 8 && editDistance(k, x.key, k.length >= 14 ? 2 : 1) <= (k.length >= 14 ? 2 : 1)));
        if (hits.length === 1) found = { vendor: hits[0].v, how: 'similar spelling' };
      }
    }
    cache.set(name, found);
    return found;
  };
}

module.exports = { createVendorMatcher, ALIASES };
