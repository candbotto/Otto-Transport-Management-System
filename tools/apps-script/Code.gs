/**
 * OTMS – 10 am pending-work mail (Google Apps Script, 28 Dec 2026).
 *
 * The owner lifted the "no Apps Script" rule for this one job only: HO cannot give OTMS permission to send Gmail,
 * so this script runs in the sender's own Google account and sends the mails OTMS prepares.
 *
 *   OTMS decides everything (who gets a mail, the table, the Excel file, test or live).
 *   This script only fetches today's mails at 10:00 and sends them with MailApp, then tells OTMS what it sent.
 *   While OTMS is in test mode, every mail is addressed to the test address (the sender's own mailbox).
 *
 * One-time setup (see README.md next to this file):
 *   1. Project Settings › Script properties › add OTMS_KEY = the same private key saved in Cloudflare as DIGEST_KEY.
 *   2. Run checkConnection()  – allows the script and shows today's list in the log. Sends nothing.
 *   3. Run setupDailyTrigger() – from then on sendPendingWork() runs every day around 10:00 IST.
 * Optional: testToMe() sends today's mails only to your own mailbox, marked [TEST].
 */

var OTMS_API = 'https://otms-backend.candb-otms.workers.dev';
var SENDER_NAME = 'OTMS – Otto Transport';

/** Runs every day at 10:00 (set by setupDailyTrigger). Sends today's mails once. */
function sendPendingWork() {
  var box = fetchOutbox_();
  if (box.alreadySent) { Logger.log('Already sent today (' + box.date + ') – nothing to do.'); return; }
  if (!box.mails.length) { Logger.log('Nothing pending today – no mail sent.'); report_({ sent: [] }); return; }
  var sent = sendAll_(box.mails, null);
  report_({ sent: sent });
}

/** Sends today's mails ONLY to your own mailbox, marked [TEST]. Does not count as today's send. */
function testToMe() {
  var me = Session.getEffectiveUser().getEmail();
  var box = fetchOutbox_();
  if (!box.mails.length) { Logger.log('Nothing pending today – no test mail sent.'); return; }
  var sent = sendAll_(box.mails, me);
  report_({ test: true, sent: sent });
}

/** Checks the key and shows today's list in the log. Sends nothing. Run this first. */
function checkConnection() {
  var box = fetchOutbox_();
  Logger.log('OTMS answered. Date ' + box.date + ', mode ' + box.mode + ', ' + box.mails.length + ' mail(s) ready, already sent today: ' + box.alreadySent);
  box.mails.forEach(function (m) { Logger.log(' • for ' + m.for + ' → would go to ' + m.to + ' – ' + m.subject); });
  Logger.log('Mails this account can still send today: ' + MailApp.getRemainingDailyQuota());
}

/** Creates the daily 10:00 trigger (removes any older one first). */
function setupDailyTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'sendPendingWork') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('sendPendingWork').timeBased().everyDays(1).atHour(10).nearMinute(0).inTimezone('Asia/Kolkata').create();
  Logger.log('Daily trigger set: sendPendingWork runs every day between 10:00 and 10:15 IST.');
}

/** Stops the daily mail (removes the trigger). */
function stopDailyMail() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'sendPendingWork') ScriptApp.deleteTrigger(t);
  });
  Logger.log('Daily mail stopped.');
}

// ---------------------------------------------------------------- helpers

function key_() {
  var k = PropertiesService.getScriptProperties().getProperty('OTMS_KEY');
  if (!k) throw new Error('Add the script property OTMS_KEY first (Project Settings › Script properties).');
  return k;
}

function fetchOutbox_() {
  var res = UrlFetchApp.fetch(OTMS_API + '/api/v1/system/digest/outbox', { headers: { 'X-OTMS-Key': key_() }, muteHttpExceptions: true });
  if (res.getResponseCode() === 401) throw new Error('OTMS refused the key – OTMS_KEY here must be exactly the same as DIGEST_KEY in Cloudflare.');
  if (res.getResponseCode() !== 200) throw new Error('OTMS answered ' + res.getResponseCode() + ': ' + res.getContentText().slice(0, 300));
  return JSON.parse(res.getContentText()).data;
}

/** overrideTo: send every mail to this address instead (test). Returns [{ to, ok, error }]. */
function sendAll_(mails, overrideTo) {
  var left = MailApp.getRemainingDailyQuota();
  return mails.map(function (m, i) {
    var to = overrideTo || m.to;
    if (i >= left) return { to: to, ok: false, error: 'Daily mail limit of this Google account reached' };
    try {
      var file = Utilities.newBlob(Utilities.base64Decode(m.attachment.base64), m.attachment.mimeType, m.attachment.name);
      MailApp.sendEmail({
        to: to,
        subject: (overrideTo ? '[TEST] ' : '') + m.subject,
        body: m.text,
        htmlBody: m.html,
        name: SENDER_NAME,
        attachments: [file],
      });
      return { to: to, ok: true };
    } catch (e) {
      return { to: to, ok: false, error: String(e && e.message || e) };
    }
  });
}

function report_(body) {
  try {
    UrlFetchApp.fetch(OTMS_API + '/api/v1/system/digest/outbox/sent', {
      method: 'post', contentType: 'application/json', headers: { 'X-OTMS-Key': key_() },
      payload: JSON.stringify(body), muteHttpExceptions: true,
    });
  } catch (e) {
    Logger.log('Could not tell OTMS what was sent: ' + e);
  }
}
