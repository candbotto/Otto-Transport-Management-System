'use strict';

const { randomUUID } = require('node:crypto');
const { getTab } = require('../config/sheets.map');
const { sanitizeCell } = require('../db/sanitize');
const { toIstIso } = require('../utils/dates');
const { redact, logger: defaultLogger } = require('../utils/logger');

const MAX_JSON = 40000; // a Sheets cell holds 50,000 characters

function toJson(value) {
  if (value === null || value === undefined) return '';
  const json = JSON.stringify(redact(value));
  return json.length > MAX_JSON ? `${json.slice(0, MAX_JSON)}…[truncated]` : json;
}

/**
 * Append-only audit trail in the "Audit_Log" tab: who did what, when, and the
 * record before and after. Rows are only ever appended, never edited.
 *
 * If the audit write fails, the business change has already been saved, so
 * the failure is logged loudly instead of being reported to the user as a
 * failed save.
 */
function createAuditService({ client, clock = () => new Date(), logger = defaultLogger, newId = randomUUID }) {
  const def = getTab('auditLog');
  return {
    async record({ action, entity, recordId, before, after, userId, requestId }) {
      const row = [
        newId(), toIstIso(clock()), userId || '', action, entity, recordId || '',
        toJson(before), toJson(after), requestId || '',
      ].map(sanitizeCell);
      try {
        await client.appendRow(def.tab, row);
      } catch (err) {
        logger.error('audit.write_failed', { action, entity, recordId, requestId, error: err });
      }
    },
  };
}

module.exports = { createAuditService };
