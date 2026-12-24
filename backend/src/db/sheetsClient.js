'use strict';

const { withRetry, statusOf } = require('./retry');
const { quoteTab } = require('./a1');
const { UpstreamError, ConfigError } = require('../utils/errors');
const { logger } = require('../utils/logger');

const SCOPES = ['https://www.googleapis.com/auth/spreadsheets'];

/**
 * Thin wrapper around the Google Sheets API (googleapis), authenticated as a
 * service account. The rest of the backend only talks to this small interface,
 * which also makes it easy to replace with a fake in tests:
 *
 *   getValues(range)            -> rows (array of arrays)
 *   batchGetValues(ranges)      -> array of rows-arrays, same order as ranges
 *   appendRow(tab, row)         -> { updatedRange }
 *   appendRows(tab, rows)       -> { updatedRange }   (bulk; inserts rows)
 *   updateRange(range, rows)    -> void
 *   clearRange(range)           -> void
 *   getSheetTitles()            -> ['Vehicle_Master', ...]
 *
 * Reads use UNFORMATTED_VALUE (numbers come back as numbers) with dates as
 * formatted strings, so the sheet's own date format is preserved.
 */
function createSheetsClient({ spreadsheetId, clientEmail, privateKey, runtimeIdentity = false, retryOptions = {}, google } = {}) {
  if (!spreadsheetId || (!runtimeIdentity && (!clientEmail || !privateKey))) {
    throw new ConfigError('Google Sheets credentials are not configured');
  }
  // Loaded lazily so unit tests never need the googleapis package.
  // eslint-disable-next-line global-require
  const g = google || require('googleapis').google;
  // runtimeIdentity: on Google Cloud Run the server runs as the service account itself – no key needed.
  const auth = runtimeIdentity && !privateKey
    ? new g.auth.GoogleAuth({ scopes: SCOPES })
    : new g.auth.JWT({ email: clientEmail, key: privateKey, scopes: SCOPES });
  const api = g.sheets({ version: 'v4', auth });

  const call = (label, fn) => withRetry(fn, {
    ...retryOptions,
    onRetry: (info) => logger.warn('sheets.retry', { op: label, ...info }),
  }).catch((err) => {
    const status = statusOf(err);
    logger.error('sheets.failed', { op: label, status, code: err.code, message: err.message });
    if (status === 403 || status === 404) {
      throw new ConfigError('The service account cannot open the spreadsheet. Check SPREADSHEET_ID and sharing.');
    }
    if (status === 400) throw err; // bad range etc. – a programming error, surface it
    throw new UpstreamError();
  });

  return {
    async getValues(range) {
      const res = await call('get', () => api.spreadsheets.values.get({
        spreadsheetId, range,
        valueRenderOption: 'UNFORMATTED_VALUE', dateTimeRenderOption: 'FORMATTED_STRING',
      }));
      return res.data.values || [];
    },

    async batchGetValues(ranges) {
      const res = await call('batchGet', () => api.spreadsheets.values.batchGet({
        spreadsheetId, ranges,
        valueRenderOption: 'UNFORMATTED_VALUE', dateTimeRenderOption: 'FORMATTED_STRING',
      }));
      return (res.data.valueRanges || []).map((vr) => vr.values || []);
    },

    async appendRow(tab, row) {
      // OVERWRITE writes into the first empty row below the table instead of
      // inserting new rows, so the grid (and the 10M-cell limit) does not grow
      // unnecessarily.
      const res = await call('append', () => api.spreadsheets.values.append({
        spreadsheetId, range: `${quoteTab(tab)}!A1`,
        valueInputOption: 'USER_ENTERED', insertDataOption: 'OVERWRITE',
        requestBody: { values: [row] },
      }));
      return { updatedRange: res.data.updates && res.data.updates.updatedRange };
    },

    async appendRows(tab, rows) {
      // Bulk append (imports). INSERT_ROWS grows the grid as needed.
      const res = await call('appendMany', () => api.spreadsheets.values.append({
        spreadsheetId, range: `${quoteTab(tab)}!A1`,
        valueInputOption: 'USER_ENTERED', insertDataOption: 'INSERT_ROWS',
        requestBody: { values: rows },
      }));
      return { updatedRange: res.data.updates && res.data.updates.updatedRange };
    },

    async clearRange(range) {
      await call('clear', () => api.spreadsheets.values.clear({ spreadsheetId, range, requestBody: {} }));
    },

    async updateRange(range, rows) {
      await call('update', () => api.spreadsheets.values.update({
        spreadsheetId, range, valueInputOption: 'USER_ENTERED', requestBody: { values: rows },
      }));
    },

    /** Spreadsheet name and each tab's grid size (rows × columns count towards Google's cell limit). */
    async getSheetInfo() {
      const res = await call('meta', () => api.spreadsheets.get({
        spreadsheetId, fields: 'properties.title,sheets.properties(sheetId,title,gridProperties(rowCount,columnCount))',
      }));
      return {
        title: res.data.properties ? res.data.properties.title : '',
        sheets: (res.data.sheets || []).map((s) => ({
          sheetId: s.properties.sheetId, title: s.properties.title,
          rows: (s.properties.gridProperties || {}).rowCount || 0, cols: (s.properties.gridProperties || {}).columnCount || 0,
        })),
      };
    },

    /** Adds an empty tab (used by the archive for tabs it does not have yet). */
    async addSheet(title, { rows = 1000, cols = 26 } = {}) {
      const res = await call('addSheet', () => api.spreadsheets.batchUpdate({
        spreadsheetId,
        requestBody: { requests: [{ addSheet: { properties: { title, gridProperties: { rowCount: rows, columnCount: cols, frozenRowCount: 1 } } } }] },
      }));
      const reply = (res.data.replies || [])[0];
      return reply && reply.addSheet ? reply.addSheet.properties.sheetId : undefined;
    },

    /**
     * Removes whole rows (1-based, inclusive ranges) from one tab in a single request, bottom-up so the row numbers
     * of the other ranges stay right. Used by the archive after the rows are safely copied.
     */
    async deleteRows(sheetId, ranges) {
      const requests = [...ranges].sort((a, b) => b.start - a.start).map((r) => ({
        deleteDimension: { range: { sheetId, dimension: 'ROWS', startIndex: r.start - 1, endIndex: r.end } },
      }));
      if (!requests.length) return;
      await call('deleteRows', () => api.spreadsheets.batchUpdate({ spreadsheetId, requestBody: { requests } }));
    },

    async getSheetTitles() {
      const res = await call('meta', () => api.spreadsheets.get({
        spreadsheetId, fields: 'sheets.properties.title',
      }));
      return (res.data.sheets || []).map((s) => s.properties.title);
    },
  };
}

module.exports = { createSheetsClient, SCOPES };
