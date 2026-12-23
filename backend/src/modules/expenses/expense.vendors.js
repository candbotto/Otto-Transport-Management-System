'use strict';

const { collapse } = require('./expense.common');
const { fieldError } = require('./expense.entry');

const key = (x) => collapse(x).toUpperCase().replace(/[\s.]+/g, '');

/**
 * Adds a vendor typed on an entry form to Vendor_Master (in capitals, Active, with the given category) and returns it.
 * A name already in the master (same letters, ignoring case, spaces and dots) returns that vendor instead
 * (existed: true). With `needCategory`, an existing vendor of another category is refused with a clear message,
 * because that form only accepts vendors of its own category (fuel bunks).
 */
async function addVendor(db, name, { category, needCategory = false, field = 'Vendor_Name' } = {}, ctx = {}) {
  const clean = collapse(name).toUpperCase();
  if (clean.length < 2) throw fieldError(field, 'must be at least 2 letters');
  if (clean.length > 150) throw fieldError(field, 'is too long (150 letters at most)');
  const vendors = db.repo('vendors');
  const check = (v) => {
    if (needCategory && !new RegExp(category, 'i').test(v.Vendor_Category || '')) {
      throw fieldError(field, `${v.Vendor_Name} is already in the vendor master (${v.Vendor_ID}) with category ${v.Vendor_Category || 'blank'} – set its category to ${category} in Masters › Vendors to use it here`);
    }
    return { ...v, existed: true };
  };
  const same = (await vendors.findAll()).find((x) => key(x.Vendor_Name) === key(clean));
  if (same) return check(same);
  const row = await vendors.insert({ Vendor_Name: clean, Vendor_Category: category, Status: 'Active' }, {
    ...ctx,
    guard: async (others) => {
      const dup = others.find((x) => key(x.Vendor_Name) === key(clean));
      if (dup) throw fieldError(field, `is already in the vendor master as ${dup.Vendor_ID}`);
    },
  });
  return { ...row, existed: false };
}

module.exports = { addVendor };
