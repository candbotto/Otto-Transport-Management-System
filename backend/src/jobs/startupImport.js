'use strict';

const { readTable } = require('../utils/tableFile');

/**
 * One-off imports run by the server itself after it starts, switched on with
 * environment variables (and switched off again afterwards):
 *
 *   STARTUP_IMPORT   = "trips,fuel,maintenance,maintenance-vendors,food-tab,food-drivers,fastag,food"  (any of them, in that order)
 *                      food-drivers links food entries to the Driver master (employee no, then exact name)
 *                      fuel reads the IMPORT_Fuel_Transactions tab (no Drive needed)
 *   FASTAG_FOLDER_ID = Google Drive folder with the FASTag statements
 *   FOOD_FOLDER_ID   = Google Drive folder with the food expenses workbook
 *
 * Drive folders must be shared (Viewer) with the service account. Every import
 * skips what is already in OTMS, so running it twice adds nothing.
 */
async function runStartupImport({ env = process.env, app, drive, logger }) {
  const wanted = String(env.STARTUP_IMPORT || '').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean);
  if (!wanted.length) return;
  const ctx = { userId: 'STARTUP-IMPORT', requestId: 'startup-import' };
  logger.info('startup_import.begin', { wanted });

  if (wanted.includes('trips')) {
    try {
      const importer = app.locals.tripImporter;
      const job = importer.start({ dryRun: false }, ctx);
      const done = await importer.wait(job.id);
      logger.info('startup_import.trips', { state: done.state, summary: done.summary, error: done.error });
    } catch (err) { logger.error('startup_import.trips_failed', { message: err.message }); }
  }

  if (wanted.includes('fuel')) {
    try {
      const r = await app.locals.fuelService.importFromTab({ dryRun: false, ...ctx });
      logger.info('startup_import.fuel', { imported: r.imported, alreadyIn: r.alreadyIn, invalid: r.invalid, repeated: r.repeated, reasons: r.reasons, amount: r.amount, firstDate: r.firstDate, lastDate: r.lastDate });
    } catch (err) { logger.error('startup_import.fuel_failed', { message: err.message }); }
  }

  if (wanted.includes('maintenance')) {
    try {
      const r = await app.locals.maintenanceService.importFromTab({ dryRun: false, ...ctx });
      logger.info('startup_import.maintenance', { imported: r.imported, alreadyIn: r.alreadyIn, repeated: r.repeated, unreadable: r.unreadable, dateFromBill: r.dateFromBill, vendorLinked: r.vendorLinked, vendorNotLinked: r.vendorNotLinked, total: r.total, firstDate: r.firstDate, lastDate: r.lastDate });
    } catch (err) { logger.error('startup_import.maintenance_failed', { message: err.message }); }
  }

  if (wanted.includes('maintenance-vendors')) {
    try {
      const r = await app.locals.maintenanceService.relinkVendors({ dryRun: false, ...ctx });
      logger.info('startup_import.maintenance_vendors', r);
    } catch (err) { logger.error('startup_import.maintenance_vendors_failed', { message: err.message }); }
  }

  if (wanted.includes('food-drivers')) {
    try {
      const r = await app.locals.foodService.linkDrivers({ dryRun: false, ...ctx });
      logger.info('startup_import.food_drivers', r);
    } catch (err) { logger.error('startup_import.food_drivers_failed', { message: err.message }); }
  }

  if (wanted.includes('food-tab')) {
    try {
      const r = await app.locals.foodService.importFromTab({ dryRun: false, ...ctx });
      logger.info('startup_import.food_tab', { imported: r.imported, alreadyIn: r.alreadyIn, repeated: r.repeatedInFile, unreadable: r.unreadable, vehicleFromSheet: r.vehicleFromSheet, vehicleFromTrips: r.vehicleFromTrips, noVehicle: r.noVehicle, amount: r.amount, firstDate: r.firstDate, lastDate: r.lastDate });
    } catch (err) { logger.error('startup_import.food_tab_failed', { message: err.message }); }
  }

  const fromFolder = async (name, folderId, fn) => {
    if (!folderId) { logger.warn(`startup_import.${name}_skipped`, { reason: `no ${name.toUpperCase()}_FOLDER_ID` }); return; }
    try {
      const files = await drive.listFolder(folderId);
      logger.info(`startup_import.${name}_files`, { count: files.length });
      const totals = {};
      for (const f of files) {
        try {
          const rows = readTable(await drive.download(f.id));
          const r = await fn(rows, { dryRun: false, file: f.name, ...ctx });
          logger.info(`startup_import.${name}_file`, { file: f.name, rows: r.rows, imported: r.imported, alreadyIn: r.alreadyIn });
          for (const [k, v] of Object.entries(r)) if (typeof v === 'number') totals[k] = (totals[k] || 0) + v;
        } catch (err) { logger.error(`startup_import.${name}_file_failed`, { file: f.name, message: err.message }); }
      }
      logger.info(`startup_import.${name}`, { totals });
    } catch (err) { logger.error(`startup_import.${name}_failed`, { message: err.message, status: err.code || err.status }); }
  };
  if (wanted.includes('fastag')) await fromFolder('fastag', env.FASTAG_FOLDER_ID, (rows, o) => app.locals.fastagService.importStatement(rows, o));
  if (wanted.includes('food')) await fromFolder('food', env.FOOD_FOLDER_ID, (rows, o) => app.locals.foodService.importRows(rows, o));
  logger.info('startup_import.end');
}

/** Minimal read-only Drive access for the service account. */
function createDriveReader({ clientEmail, privateKey }) {
  // eslint-disable-next-line global-require
  const { google } = require('googleapis');
  const auth = new google.auth.JWT({ email: clientEmail, key: privateKey, scopes: ['https://www.googleapis.com/auth/drive.readonly'] });
  const api = google.drive({ version: 'v3', auth });
  return {
    async listFolder(folderId) {
      const out = [];
      let pageToken;
      do {
        const res = await api.files.list({
          q: `'${folderId.replace(/'/g, '')}' in parents and trashed = false and mimeType != 'application/vnd.google-apps.folder'`,
          fields: 'nextPageToken, files(id, name)', pageSize: 200, pageToken, supportsAllDrives: true, includeItemsFromAllDrives: true,
        });
        out.push(...(res.data.files || []));
        pageToken = res.data.nextPageToken;
      } while (pageToken);
      return out.sort((a, b) => a.name.localeCompare(b.name));
    },
    async download(fileId) {
      const res = await api.files.get({ fileId, alt: 'media', supportsAllDrives: true }, { responseType: 'arraybuffer' });
      return Buffer.from(res.data);
    },
  };
}

module.exports = { runStartupImport, createDriveReader };
