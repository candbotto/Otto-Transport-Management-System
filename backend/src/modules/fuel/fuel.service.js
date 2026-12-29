'use strict';

const { limitRows } = require('../../config/mis-scope');

const { toIstDate, toIstIso } = require('../../utils/dates');
const { ConfigError, NotFoundError, ValidationError } = require('../../utils/errors');
const { quoteTab } = require('../../db/a1');
const { sanitizeCell } = require('../../db/sanitize');
const {
  collapse, letters, toNum, round2, anyDate, vehicleLookup, paginate, byVehicle,
  enteredFirst,
} = require('../expenses/expense.common');
const { addVendor } = require('../expenses/expense.vendors');
const { buildEntry, DuplicateEntryError, fieldError } = require('../expenses/expense.entry');
const { keepRows } = require('../../db/remember');

/**
 * Fuel fills.
 *
 * Old data comes from the "Fuel Fill Details" DATA SHEET, copied as the
 * IMPORT_Fuel_Transactions tab. Only rows that check out are imported; every
 * other row goes to Fuel_Import_Review with the reason:
 *   - a real date (dd/mm/yyyy), not in the future, in the same month as "Month-Year"
 *   - a vehicle number
 *   - rate and litres above 0, at most 500 litres in one fill
 *   - AMOUNT = RATE × litres (within ₹2 or 1%); when AMOUNT is blank it is worked out
 *     from RATE × litres and that is noted in Remarks
 *   - not a repeat of a fill already taken (same vehicle, date, bill no, litres and amount)
 *
 * Sheet column    → Fuel_Transactions column
 *   BUNK NAME     → Bunk_Vendor_Name (+ Vendor_ID when it matches the vendor master)
 *   VEHICLE NO    → Vehicle_No (+ Vehicle_ID and Vehicle_Type from the vehicle master)
 *   DATE          → Transaction_Date      BILL NO → Invoice_Receipt_No
 *   KM            → Odometer_KM (only when it is a number)
 *   OTHERS        → Product_Type (ADBLUE, PETROL, …); otherwise DIESEL
 *   RATE / DIESEL - Ltrs / AMOUNT → Rate_Per_Unit / Quantity / Total_Amount
 *   Discount TRUE → noted in Remarks
 * Driver and fuel card are left empty (added later).
 */
const SOURCE_TAB = 'IMPORT_Fuel_Transactions';
const REVIEW_TAB = 'Fuel_Import_Review';
const REVIEW_COLUMNS = ['Source_Row', 'Bunk', 'Vehicle_No', 'Date', 'Bill_No', 'KM', 'Others', 'Rate', 'Litres', 'Amount', 'Problem'];
const MAX_LITRES = 500;
const PRODUCT_TYPES = ['DIESEL', 'PETROL', 'ADBLUE', 'COOLANT', 'OIL', 'DISTILLED WATER', 'LPG'];

/** Fields of the Add entry / Edit form. */
const isGv = (type) => /^g\.?\s*v$|goods/i.test(collapse(type));

const ENTRY_FIELDS = {
  Transaction_Date: { type: 'date', required: true },
  Vehicle_ID: { type: 'ref', entity: 'vehicles', required: true, snapshot: { Vehicle_No: 'Vehicle_No', Vehicle_Type: 'Vehicle_Type' } },
  Driver_Name: { type: 'text', max: 80, upper: true },
  Driver_ID: { type: 'ref', entity: 'drivers', snapshot: { Driver_Name: 'Driver_Name' } },
  Bunk_Vendor_Name: { type: 'text', max: 100, upper: true },
  Vendor_ID: { type: 'ref', entity: 'vendors', snapshot: { Bunk_Vendor_Name: 'Vendor_Name' } },
  Fuel_Card_ID: { type: 'ref', entity: 'fuelCards' },
  Product_Type: { type: 'enum', options: PRODUCT_TYPES, required: true },
  Quantity: { type: 'number', min: 0, minExclusive: true, max: MAX_LITRES, required: true },
  Rate_Per_Unit: { type: 'number', min: 0, minExclusive: true, max: 10000, required: true },
  Total_Amount: { type: 'number', min: 0, max: 1000000 },
  // Required on new fills: mileage (KM per litre) needs the odometer on every fill.
  Odometer_KM: { type: 'number', min: 0, max: 5000000, required: true, requiredMessage: 'is required – needed for mileage' },
  Invoice_Receipt_No: { type: 'text', max: 40 },
  Remarks: { type: 'text', max: 500 },
  // Fleet MIS: a full-tank fill closes a full-to-full mileage window (KM per litre per vehicle).
  Full_Tank: { type: 'enum', options: ['Yes', 'No'] },
};
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

function strictDmy(v) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(collapse(v));
  if (!m) return null;
  const [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/**
 * OTHERS → a clean product type. Spelling variants are merged; text that is not a
 * product (dates, places, codes like IN/W) leaves the fill as DIESEL and is kept in Remarks.
 */
const PRODUCTS = [
  ['ADBLUE', /^AD\s*B?L?U?I?E|^ADLUE|^ADBLIE/],
  ['PETROL', /PETROL/],
  ['LPG', /^LPG$/],
  ['COOLANT', /KOOL|COOL/],
  ['DISTILLED WATER', /WATER/],
  ['OIL', /OIL|ATF|GREASE|15\s*W|1SW|15\/40|20\/40/],
];
function productOf(others) {
  const t = collapse(others).toUpperCase();
  if (!t || t === '-') return { product: 'DIESEL', note: '' };
  for (const [name, re] of PRODUCTS) if (re.test(t)) return { product: name, note: name === t ? '' : `Others: ${collapse(others)}` };
  return { product: 'DIESEL', note: `Others: ${collapse(others)}` };
}

const dupKey = (r) => [
  letters(r.Vehicle_No) + String(r.Vehicle_No || '').replace(/\D/g, ''), anyDate(r.Transaction_Date) || '',
  collapse(r.Invoice_Receipt_No).toUpperCase(), round2(toNum(r.Quantity) || 0), round2(toNum(r.Total_Amount) || 0),
].join('|');
/** Bunk + bill number + vehicle (only when a real bill number is typed). */
const billKey = (r) => {
  const inv = collapse(r.Invoice_Receipt_No).toUpperCase();
  if (!inv || /^(0|-|NA|N\/A|NIL)$/.test(inv)) return '';
  return [letters(r.Bunk_Vendor_Name), inv, letters(r.Vehicle_No) + String(r.Vehicle_No || '').replace(/\D/g, '')].join('|');
};

function createFuelService({ db, clock = () => new Date(), logger }) {
  const repo = db.repo('fuel');
  const present = (r) => ({
    ...r,
    Transaction_Date: anyDate(r.Transaction_Date) || String(r.Transaction_Date || ''),
    Quantity: toNum(r.Quantity) ?? '', Rate_Per_Unit: toNum(r.Rate_Per_Unit) ?? '', Total_Amount: toNum(r.Total_Amount) ?? '',
    Odometer_KM: toNum(r.Odometer_KM) ?? '',
    Version: Number(r.Version) || null,
  });

  async function vendorLookup() {
    const vendors = await db.repo('vendors').findAll();
    return (bunk) => {
      const k = letters(bunk);
      if (!k) return null;
      let hit = vendors.filter((v) => letters(v.Vendor_Name) === k);
      if (!hit.length) hit = vendors.filter((v) => letters(v.Vendor_Name).startsWith(k) && /fuel/i.test(v.Vendor_Category || ''));
      return hit.length === 1 ? hit[0] : null;
    };
  }

  function check(raw, row, today) {
    const g = (...names) => { for (const n of names) if (raw[n] !== undefined) return raw[n]; return ''; };
    const out = {
      Source_Row: row, Bunk: collapse(g('BUNK NAME')), Vehicle_No: collapse(g('VEHICLE NO')).toUpperCase(),
      Date: collapse(g('DATE')), Bill_No: collapse(g('BILL NO')), KM: collapse(g('KM')), Others: collapse(g('OTHERS')),
      Rate: collapse(g('RATE')), Litres: collapse(g('DIESEL - Ltrs', 'DIESEL - LTRS', 'LITRES')), Amount: collapse(g('AMOUNT')),
    };
    const date = strictDmy(out.Date);
    if (!date) return { out, problem: out.Date ? 'Date is not a real dd/mm/yyyy date' : 'Date missing' };
    if (date > today) return { out, problem: 'Date is in the future' };
    const my = collapse(g('Month-Year')).toLowerCase().split('-');
    if (my.length === 2 && MONTHS.includes(my[0])) {
      if (MONTHS.indexOf(my[0]) + 1 !== Number(date.slice(5, 7)) || Number(my[1]) !== Number(date.slice(0, 4))) {
        return { out, problem: 'Date does not match the Month-Year column' };
      }
    }
    if (!out.Vehicle_No) return { out, problem: 'Vehicle number missing' };
    const rate = toNum(out.Rate);
    const qty = toNum(out.Litres);
    if (!rate || rate <= 0) return { out, problem: 'Rate missing or not a number' };
    if (!qty || qty <= 0) return { out, problem: 'Litres missing or not a number' };
    if (qty > MAX_LITRES) return { out, problem: `More than ${MAX_LITRES} litres in one fill` };
    let amount = toNum(out.Amount);
    let worked = false;
    if (amount === null) { amount = round2(rate * qty); worked = true; } else if (Math.abs(rate * qty - amount) > Math.max(2, amount * 0.01)) {
      return { out, problem: `Amount ${amount} does not match rate × litres (${round2(rate * qty)})` };
    }
    return { out, date, rate, qty, amount, worked };
  }

  async function writeReview(items) {
    const titles = await db.client.getSheetTitles();
    if (!titles.includes(REVIEW_TAB)) throw new ConfigError(`Add a tab named "${REVIEW_TAB}" to the spreadsheet`);
    await db.client.clearRange(`${quoteTab(REVIEW_TAB)}!A:Z`);
    const rows = [REVIEW_COLUMNS, ...items.map((it) => REVIEW_COLUMNS.map((c) => sanitizeCell(it[c] ?? '')))];
    for (let i = 0; i < rows.length; i += 5000) {
      const slice = rows.slice(i, i + 5000);
      await db.client.updateRange(`${quoteTab(REVIEW_TAB)}!A${i + 1}:K${i + slice.length}`, slice);
    }
  }

  /** Add entry / Edit: amount = rate × litres (worked out when left blank). */
  async function entry(input, { creating, current }) {
    const res = await buildEntry(input, ENTRY_FIELDS, { db, today: toIstDate(clock()), creating, current });
    const m = res.merged;
    // A bunk picked from the Vendor master must be a Fuel vendor.
    if (res.data.Vendor_ID) {
      const v = await db.repo('vendors').findById(res.data.Vendor_ID);
      if (!v || !/fuel/i.test(v.Vendor_Category || '')) throw fieldError('Vendor_ID', 'must be a vendor with category Fuel');
    }
    // Fuel cards are pool cards for GV outstation trips (owner, 23 Dec 2026): any active card, GVs only.
    // The vehicle number in Fuel_Card_Master is only what is printed on the card. Checked when the card
    // or the vehicle changes, so editing an old fill does not trip over it.
    if (m.Fuel_Card_ID && (res.data.Fuel_Card_ID !== undefined || res.data.Vehicle_ID !== undefined)) {
      const veh = await db.repo('vehicles').findById(m.Vehicle_ID);
      const type = collapse(veh && veh.Vehicle_Type);
      if (!isGv(type)) throw fieldError('Fuel_Card_ID', `is only for GVs (outstation trips) – ${type ? `this is a ${type}` : 'this vehicle has no type'}; fill without a card`);
      const card = await db.repo('fuelCards').findById(m.Fuel_Card_ID);
      if (!card || /inactive/i.test(card.Status || '')) throw fieldError('Fuel_Card_ID', 'is not an active fuel card');
    }
    const rate = toNum(m.Rate_Per_Unit);
    const qty = toNum(m.Quantity);
    const sent = toNum(input.Total_Amount);
    if (rate && qty) {
      const worked = round2(rate * qty);
      if (sent === null || (input.Total_Amount === undefined && (input.Rate_Per_Unit !== undefined || input.Quantity !== undefined))) {
        res.data.Total_Amount = worked;
      } else if (Math.abs(worked - sent) > Math.max(2, sent * 0.01)) {
        throw fieldError('Total_Amount', `does not match rate × litres (${worked})`);
      }
      res.merged = { ...m, Total_Amount: res.data.Total_Amount ?? m.Total_Amount };
    }
    return res;
  }
  const guardFor = (merged) => async (others) => {
    const key = dupKey(merged);
    const other = others.find((r) => dupKey(r) === key);
    if (other) throw new DuplicateEntryError(`This fill is already entered as ${other.Fuel_ID}.`, other.Fuel_ID);
    // 29 Dec 2026: the same bunk bill number for the same vehicle is a duplicate on any date or amount.
    const bill = billKey(merged);
    const sameBill = bill && others.find((r) => r.Fuel_ID !== merged.Fuel_ID && billKey(r) === bill);
    if (sameBill) throw new DuplicateEntryError(`Bill ${collapse(merged.Invoice_Receipt_No)} of this bunk is already entered for this vehicle as ${sameBill.Fuel_ID} (${anyDate(sameBill.Transaction_Date) || ''}).`, sameBill.Fuel_ID);
  };

  return {
    SOURCE_TAB,
    REVIEW_TAB,

    async list(query = {}) {
      const from = String(query.from || '');
      const to = String(query.to || '');
      const scope = query.scope || 'master';
      const text = collapse(query.q).toUpperCase();
      const masterVehicles = await db.repo('vehicles').findAll();
      const typeOf = new Map(masterVehicles.map((v) => [v.Vehicle_ID, collapse(v.Vehicle_Type)]));
      const vehicleTypes = [...new Set(masterVehicles.map((v) => collapse(v.Vehicle_Type)).filter(Boolean))].sort();
      const vtype = collapse(query.vtype);
      const all = await limitRows(db, query, await keepRows(db, 'fuel', async () => (await repo.findAll()).map(present).map((r) => (r.Vehicle_ID && typeOf.get(r.Vehicle_ID) ? { ...r, Vehicle_Type: typeOf.get(r.Vehicle_ID) } : r)))); // Reports: Bus/Gv/Tanker only (mis-scope)
      const latestDate = all.reduce((m, r) => (r.Transaction_Date > m ? r.Transaction_Date : m), '');
      const rows = all.filter((r) => {
        if (from && r.Transaction_Date < from) return false;
        if (to && r.Transaction_Date > to) return false;
        if (scope === 'master' && !r.Vehicle_ID) return false;
        if (scope === 'outside' && r.Vehicle_ID) return false;
        if (query.vehicle && r.Vehicle_ID !== query.vehicle) return false;
        if (vtype && r.Vehicle_Type !== vtype) return false;
        if (query.product && r.Product_Type !== query.product) return false;
        if (text && ![r.Fuel_ID, r.Vehicle_No, r.Bunk_Vendor_Name, r.Invoice_Receipt_No, r.Remarks].some((v) => String(v || '').toUpperCase().includes(text))) return false;
        return true;
      });
      if (query.sort === 'entered') rows.sort(enteredFirst('Fuel_ID'));
      else rows.sort((a, b) => b.Transaction_Date.localeCompare(a.Transaction_Date) || String(b.Fuel_ID).localeCompare(String(a.Fuel_ID)));
      const amount = (r) => toNum(r.Total_Amount) || 0;
      const vehicles = byVehicle(rows, amount);
      const qty = (pred) => round2(rows.filter(pred).reduce((s, r) => s + (toNum(r.Quantity) || 0), 0));
      const summary = {
        fills: rows.length,
        amount: round2(rows.reduce((s, r) => s + amount(r), 0)),
        dieselLitres: qty((r) => r.Product_Type === 'DIESEL'),
        vehicles: new Set(rows.filter((r) => r.Vehicle_ID).map((r) => r.Vehicle_ID)).size,
        products: [...new Set(all.map((r) => r.Product_Type).filter(Boolean))].sort(),
      };
      // Litres per vehicle as well, for the vehicle table.
      const litres = new Map();
      const types = new Map();
      for (const r of rows) {
        if (!r.Vehicle_ID) continue;
        litres.set(r.Vehicle_ID, (litres.get(r.Vehicle_ID) || 0) + (toNum(r.Quantity) || 0));
        if (r.Vehicle_Type && !types.has(r.Vehicle_ID)) types.set(r.Vehicle_ID, r.Vehicle_Type);
      }
      const list = vehicles.list.map((v) => ({ ...v, Vehicle_Type: types.get(v.Vehicle_ID) || '', litres: round2(litres.get(v.Vehicle_ID) || 0) }));

      // Product cards (filtered period): Petrol, Diesel, AdBlue, Coolant, everything else.
      const group = (p) => (['PETROL', 'DIESEL', 'ADBLUE', 'COOLANT'].includes(p) ? p : 'OTHER');
      const byProduct = {};
      for (const g of ['PETROL', 'DIESEL', 'ADBLUE', 'COOLANT', 'OTHER']) byProduct[g] = { fills: 0, litres: 0, amount: 0, products: new Set() };
      for (const r of rows) {
        const g = byProduct[group(r.Product_Type)];
        g.fills += 1; g.litres += toNum(r.Quantity) || 0; g.amount += amount(r);
        if (r.Product_Type) g.products.add(r.Product_Type);
      }
      for (const g of Object.values(byProduct)) { g.litres = round2(g.litres); g.amount = round2(g.amount); g.products = [...g.products].sort(); }

      // Every month, vehicle-master vehicles only (all dates; vehicle and product filters still apply).
      const monthMap = new Map();
      for (const r of all) {
        if (!r.Vehicle_ID || !/^\d{4}-\d{2}/.test(r.Transaction_Date)) continue;
        if (query.vehicle && r.Vehicle_ID !== query.vehicle) continue;
        if (vtype && r.Vehicle_Type !== vtype) continue;
        if (query.product && r.Product_Type !== query.product) continue;
        const m = r.Transaction_Date.slice(0, 7);
        if (!monthMap.has(m)) monthMap.set(m, { month: m, fills: 0, litres: 0, dieselLitres: 0, amount: 0, vehicles: new Set() });
        const g = monthMap.get(m);
        g.fills += 1; g.litres += toNum(r.Quantity) || 0; g.amount += amount(r); g.vehicles.add(r.Vehicle_ID);
        if (r.Product_Type === 'DIESEL') g.dieselLitres += toNum(r.Quantity) || 0;
      }
      const byMonth = [...monthMap.values()].sort((a, b) => b.month.localeCompare(a.month))
        .map((g) => ({ ...g, litres: round2(g.litres), dieselLitres: round2(g.dieselLitres), amount: round2(g.amount), vehicles: g.vehicles.size }));

      // Bunk-wise (filtered period).
      const bunkMap = new Map();
      for (const r of rows) {
        const name = collapse(r.Bunk_Vendor_Name) || '(No bunk name)';
        if (!bunkMap.has(name)) bunkMap.set(name, { bunk: name, Vendor_ID: r.Vendor_ID || '', fills: 0, litres: 0, amount: 0 });
        const g = bunkMap.get(name);
        g.fills += 1; g.litres += toNum(r.Quantity) || 0; g.amount += amount(r);
      }
      const byBunk = [...bunkMap.values()].map((g) => ({ ...g, litres: round2(g.litres), amount: round2(g.amount) })).sort((a, b) => b.amount - a.amount);

      // Fuel-card fills (filtered period): per card, with the GVs that used it.
      const cardRefs = rows.some((r) => r.Fuel_Card_ID)
        ? new Map((await db.repo('fuelCards').findAll().catch(() => [])).map((c) => [c.Card_ID, c.Card_Reference || c.Card_ID]))
        : new Map();
      const cardMap = new Map();
      for (const r of rows) {
        if (!r.Fuel_Card_ID) continue;
        if (!cardMap.has(r.Fuel_Card_ID)) cardMap.set(r.Fuel_Card_ID, { Card_ID: r.Fuel_Card_ID, card: cardRefs.get(r.Fuel_Card_ID) || r.Fuel_Card_ID, fills: 0, litres: 0, amount: 0, vehicles: new Set() });
        const g = cardMap.get(r.Fuel_Card_ID);
        g.fills += 1; g.litres += toNum(r.Quantity) || 0; g.amount += amount(r); if (r.Vehicle_No) g.vehicles.add(r.Vehicle_No);
      }
      const byCard = [...cardMap.values()].map((g) => ({ ...g, litres: round2(g.litres), amount: round2(g.amount), vehicles: [...g.vehicles].sort() })).sort((a, b) => b.amount - a.amount);

      // Fuel by vehicle (vehicle-master vehicles): fuel type, fuel litres (diesel/petrol/LPG),
      // litres of AdBlue, coolant, oil and distilled water, overall expense of all products and its share.
      const fuelTypeOf = new Map(masterVehicles.map((v) => [v.Vehicle_ID, collapse(v.Fuel_Type).toUpperCase()]));
      const FUELS = new Set(['DIESEL', 'PETROL', 'LPG']);
      const EXTRA = { ADBLUE: 'adblue', COOLANT: 'coolant', OIL: 'oil', 'DISTILLED WATER': 'water' };
      const fv = new Map();
      for (const r of rows) {
        if (!r.Vehicle_ID) continue;
        if (!fv.has(r.Vehicle_ID)) {
          fv.set(r.Vehicle_ID, {
            Vehicle_ID: r.Vehicle_ID, Vehicle_No: r.Vehicle_No, Vehicle_Type: r.Vehicle_Type || '',
            fuelFills: 0, fuelLitres: 0, fuelAmount: 0, filled: {},
            adblue: { litres: 0, amount: 0 }, coolant: { litres: 0, amount: 0 }, oil: { litres: 0, amount: 0 }, water: { litres: 0, amount: 0 },
            amount: 0,
          });
        }
        const g = fv.get(r.Vehicle_ID);
        const q = toNum(r.Quantity) || 0;
        const a = amount(r);
        g.amount += a;
        if (FUELS.has(r.Product_Type)) {
          g.fuelFills += 1; g.fuelLitres += q; g.fuelAmount += a;
          g.filled[r.Product_Type] = (g.filled[r.Product_Type] || 0) + q;
        } else if (EXTRA[r.Product_Type]) {
          g[EXTRA[r.Product_Type]].litres += q; g[EXTRA[r.Product_Type]].amount += a;
        }
      }
      const overall = [...fv.values()].reduce((t, g) => t + g.amount, 0);
      const fuelByVehicle = [...fv.values()].map((g) => {
        const master = fuelTypeOf.get(g.Vehicle_ID) || '';
        const mostFilled = Object.entries(g.filled).sort((x, y) => y[1] - x[1])[0];
        const out = {
          Vehicle_ID: g.Vehicle_ID, Vehicle_No: g.Vehicle_No, Vehicle_Type: g.Vehicle_Type,
          Fuel_Type: master || (mostFilled ? mostFilled[0] : ''), fuelTypeFrom: master ? 'master' : (mostFilled ? 'fills' : ''),
          fuelFills: g.fuelFills, fuelLitres: round2(g.fuelLitres), fuelAmount: round2(g.fuelAmount),
          amount: round2(g.amount), share: overall ? round2((g.amount / overall) * 100) : 0,
        };
        for (const k of ['adblue', 'coolant', 'oil', 'water']) out[k] = { litres: round2(g[k].litres), amount: round2(g[k].amount) };
        return out;
      }).sort((a, b) => b.amount - a.amount);

      return { ...paginate(rows, query), summary: { ...summary, vehicleTypes }, byVehicle: list, fuelByVehicle, outside: vehicles.outside, byProduct, byMonth, byBunk, byCard, latestDate };
    },

    PRODUCT_TYPES,

    /**
     * Values to fill the form from past fills: the vehicle's usual bunk and driver and last odometer,
     * and the latest rate for that bunk and product.
     */
    /** A bunk typed on the fuel form → Vendor_Master with category Fuel (an existing Fuel vendor is picked instead). */
    async addVendor(name, ctx = {}) {
      return addVendor(db, name, { category: 'Fuel', needCategory: true }, ctx);
    },

    async hints({ vehicle, vendor, bunk, product } = {}) {
      const all = (await repo.findAll()).map(present).sort((a, b) => b.Transaction_Date.localeCompare(a.Transaction_Date) || String(b.Fuel_ID).localeCompare(String(a.Fuel_ID)));
      const out = {};
      if (vehicle) {
        const mine = all.filter((r) => r.Vehicle_ID === vehicle);
        if (mine.length) {
          const last = mine[0];
          out.Vendor_ID = last.Vendor_ID || '';
          out.Bunk_Vendor_Name = last.Bunk_Vendor_Name || '';
          out.Product_Type = last.Product_Type || '';
          const withKm = mine.find((r) => r.Odometer_KM !== '');
          out.lastKm = withKm ? withKm.Odometer_KM : null;
          out.lastKmDate = withKm ? withKm.Transaction_Date : null;
          const withDriver = mine.find((r) => r.Driver_ID);
          out.Driver_ID = withDriver ? withDriver.Driver_ID : '';
        }
      }
      const p = String(product || out.Product_Type || 'DIESEL').toUpperCase();
      const v = vendor || out.Vendor_ID;
      const b = letters(bunk || out.Bunk_Vendor_Name || '');
      const sameBunk = all.find((r) => r.Product_Type === p && toNum(r.Rate_Per_Unit) && ((v && r.Vendor_ID === v) || (!v && b && letters(r.Bunk_Vendor_Name) === b)));
      const anyBunk = all.find((r) => r.Product_Type === p && toNum(r.Rate_Per_Unit));
      const pick = sameBunk || anyBunk;
      if (pick) { out.rate = toNum(pick.Rate_Per_Unit); out.rateDate = pick.Transaction_Date; out.rateFrom = sameBunk ? 'bunk' : 'any'; }
      return out;
    },

    async create(input, ctx = {}) {
      const { data, merged } = await entry(input, { creating: true });
      data.Entered_By_User_ID = ctx.userId || '';
      return present(await repo.insert(data, { ...ctx, guard: guardFor(merged) }));
    },

    async update(id, input, ctx = {}) {
      const { expectedVersion, ...body } = input || {};
      const current = await repo.findById(id, { fresh: true });
      if (!current) throw new NotFoundError('Fuel entry not found');
      const { data, merged } = await entry(body, { creating: false, current: present(current) });
      return present(await repo.update(id, data, { ...ctx, expectedVersion, guard: guardFor(merged) }));
    },

    async remove(id, { expectedVersion, ...ctx }) {
      const r = await repo.findById(id);
      if (!r) throw new NotFoundError('Fuel entry not found');
      return present(await repo.softDelete(id, { ...ctx, expectedVersion }));
    },

    /** Imports the IMPORT_Fuel_Transactions tab. Safe to run again: fills already in OTMS are skipped. */
    async importFromTab({ dryRun = true, ...ctx } = {}) {
      const values = await db.client.getValues(`${quoteTab(SOURCE_TAB)}!A:Z`);
      return importValues(values, { dryRun, ctx, sourceName: SOURCE_TAB, reviewTab: true });
    },

    /**
     * 30 Dec 2026 (audit priority 2): fuel bills from an Excel / CSV file in the fuel sheet's own layout
     * (DATE dd/mm/yyyy, VEHICLE NO, BUNK NAME, BILL NO, KM, OTHERS, RATE, LITRES, AMOUNT), with the same checks as the
     * fuel form: rate × litres = amount, no repeated bill (bunk + bill no + vehicle), no locked month. Preview first.
     */
    async importFile(rows, { dryRun = true, file = '', ...ctx } = {}) {
      if (!Array.isArray(rows) || !rows.length) throw new ValidationError('No rows found in the file');
      if (rows.length > 5000) throw new ValidationError('Send at most 5,000 fuel bills at a time');
      const header = [...new Set(rows.flatMap((r) => (r && typeof r === 'object' ? Object.keys(r) : [])))];
      const values = [header, ...rows.map((r) => header.map((h) => (r && r[h] !== undefined ? r[h] : '')))];
      const summary = await importValues(values, { dryRun, ctx, sourceName: `file ${String(file || '').slice(0, 120)}`.trim(), reviewTab: false, fromFile: true });
      return summary;
    },
  };

  async function importValues(values, { dryRun, ctx, sourceName, reviewTab, fromFile = false }) {
    {
      const hIdx = values.findIndex((r) => (r || []).map((c) => collapse(c).toUpperCase()).includes('VEHICLE NO') && (r || []).map((c) => collapse(c).toUpperCase()).includes('DATE'));
      if (hIdx < 0) {
        if (fromFile) throw new ValidationError('The file needs the columns DATE and VEHICLE NO (use the template)');
        throw new ConfigError(`"${SOURCE_TAB}" has no header row with VEHICLE NO and DATE`);
      }
      const header = values[hIdx].map(collapse);
      const findVehicle = await vehicleLookup(db);
      const findVendor = await vendorLookup();
      const today = toIstDate(clock());
      const counts = {
        sourceRows: 0, toImport: 0, alreadyIn: 0, repeated: 0, invalid: 0, amountWorkedOut: 0,
        outsideMaster: 0, vendorLinked: 0, amount: 0, litres: 0, firstDate: '', lastDate: '', reasons: {},
      };
      const review = [];
      // Locked months and months whose fuel bill is in approval are refused, as on the fuel form.
      const closed = new Map();
      {
        const dates = new Set();
        const di = header.findIndex((h) => h.toUpperCase() === 'DATE');
        for (let i = hIdx + 1; i < values.length; i += 1) { const d = strictDmy((values[i] || [])[di]); if (d) dates.add(d); }
        for (const d of dates) { const why = await repo.closedReason(d); if (why) closed.set(d, why); } // eslint-disable-line no-await-in-loop
      }
      const result = await repo.bulkInsert(async (existing) => {
        const seen = new Set(existing.map(dupKey));
        const seenBills = new Set(existing.map(billKey).filter(Boolean));
        const inRun = new Set();
        const inRunBills = new Set();
        const records = [];
        for (let i = hIdx + 1; i < values.length; i += 1) {
          const cells = values[i] || [];
          if (!cells.some((c) => collapse(c) !== '' && collapse(c).toUpperCase() !== 'FALSE')) continue;
          const raw = {};
          header.forEach((h, c) => { if (h) raw[h] = cells[c] ?? ''; });
          counts.sourceRows += 1;
          const c = check(raw, i + 1, today);
          if (c.problem) {
            counts.invalid += 1;
            counts.reasons[c.problem.replace(/[\d.,]+/g, '#')] = (counts.reasons[c.problem.replace(/[\d.,]+/g, '#')] || 0) + 1;
            review.push({ ...c.out, Problem: c.problem });
            continue;
          }
          if (closed.has(c.date)) {
            counts.invalid += 1;
            counts.reasons['Month closed'] = (counts.reasons['Month closed'] || 0) + 1;
            review.push({ ...c.out, Problem: closed.get(c.date) });
            continue;
          }
          const vehicle = findVehicle(c.out.Vehicle_No);
          const vendor = findVendor(c.out.Bunk);
          const prod = productOf(c.out.Others);
          const km = /^\d+(\.\d+)?$/.test(c.out.KM.replace(/,/g, '')) ? Number(c.out.KM.replace(/,/g, '')) : '';
          const notes = [];
          if (c.worked) notes.push('Amount worked out as rate × litres');
          if (collapse(raw.Discount).toUpperCase() === 'TRUE') notes.push('Discount');
          if (c.out.KM && km === '' && c.out.KM !== '-') notes.push(`KM written as "${c.out.KM}"`);
          if (prod.note) notes.push(prod.note);
          const rec = {
            Vendor_ID: vendor ? vendor.Vendor_ID : '', Bunk_Vendor_Name: c.out.Bunk.toUpperCase(),
            Fuel_Card_ID: '', Transaction_Date: c.date, Driver_ID: '', Driver_Name: '',
            Vehicle_ID: vehicle ? vehicle.Vehicle_ID : '', Vehicle_No: vehicle ? vehicle.Vehicle_No : c.out.Vehicle_No,
            Vehicle_Type: vehicle ? collapse(vehicle.Vehicle_Type) : '', Odometer_KM: km,
            Product_Type: prod.product, Quantity: round2(c.qty), Rate_Per_Unit: c.rate, Total_Amount: round2(c.amount),
            Invoice_Receipt_No: c.out.Bill_No, Attachment_URL: '', Entered_By_User_ID: fromFile ? (ctx.userId || 'IMPORT') : 'IMPORT', Remarks: notes.join(' · '),
          };
          const key = dupKey(rec);
          if (inRun.has(key)) { counts.repeated += 1; review.push({ ...c.out, Problem: 'Repeat of an earlier row (same vehicle, date, bill no, litres and amount) – skipped' }); continue; }
          if (seen.has(key)) { counts.alreadyIn += 1; continue; }
          const bill = billKey(rec);
          if (bill && (seenBills.has(bill) || inRunBills.has(bill))) {
            counts.repeated += 1;
            review.push({ ...c.out, Problem: seenBills.has(bill) ? 'Bill number already entered for this bunk and vehicle – skipped' : 'Same bunk, bill number and vehicle as an earlier row – skipped' });
            continue;
          }
          if (bill) inRunBills.add(bill);
          inRun.add(key);
          records.push(rec);
          if (c.worked) counts.amountWorkedOut += 1;
          if (!vehicle) counts.outsideMaster += 1;
          if (vendor) counts.vendorLinked += 1;
          counts.amount += rec.Total_Amount;
          counts.litres += rec.Quantity;
        }
        records.sort((a, b) => a.Transaction_Date.localeCompare(b.Transaction_Date));
        counts.toImport = records.length;
        counts.amount = round2(counts.amount);
        counts.litres = round2(counts.litres);
        if (records.length) { counts.firstDate = records[0].Transaction_Date; counts.lastDate = records[records.length - 1].Transaction_Date; }
        return { records };
      }, { ...ctx, dryRun, auditNote: () => ({ source: sourceName, invalid: counts.invalid, repeated: counts.repeated }) });
      if (reviewTab) await writeReview(review);
      const summary = { ...counts, imported: result.inserted.length, reviewRows: review.length, at: toIstIso(clock()) };
      if (logger) logger.info('fuel.import', { ...summary, source: sourceName });
      if (!reviewTab) summary.review = review.slice(0, 1000);
      return summary;
    }
  }
}

module.exports = { createFuelService, strictDmy, productOf, SOURCE_TAB, REVIEW_TAB };
