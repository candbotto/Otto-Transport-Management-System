'use strict';

const { AppError, ValidationError, NotFoundError, ForbiddenError, ConflictError } = require('../../utils/errors');
const { toIstIso, toIstDate } = require('../../utils/dates');
const { paginate, anyDate } = require('../expenses/expense.common');
const { normalizePhone, showPhone, smsParts, renderTemplate, BUILT_IN, hashKey } = require('./sms.text');

/**
 * SMS module (29 Dec 2026) – bus breakdown and alternate bus messages through the OpenSMS Android gateway.
 *
 * Every message is one SMS_Log row. Sending is two steps, so a slow phone never holds up a person:
 *   enqueue() writes the rows as "queued" (after the duplicate check) and returns at once;
 *   pump() – run by the server timer every few seconds and right after enqueue – hands queued rows to OpenSMS
 *   one by one (≤ 1 per second, ≤ 110 calls a minute, the documented limit is 120), and asks for the status of
 *   rows at the phone until they are final (OpenSMS has no webhooks yet).
 *
 * Safety:
 *   - Test mode (the default, App_Settings smsMode ≠ "live"): every message goes to the test number (smsTestTo),
 *     at most TEST_PER_BATCH of a batch; the rest are logged as "test-skipped". Only the Super Admin can switch to live.
 *   - Duplicate guard: the same text to the same number within DEDUPE_MINUTES is logged as "duplicate", not sent.
 *   - Idempotency-Key = the SMS_ID (plus the attempt), so a repeated hand-over never sends twice.
 *   - Daily SIM limit (smsDailyLimit, default 100): rows wait in the queue; anything queued over QUEUE_TTL_HOURS expires.
 *   - Failed and retryable at the phone: tried once more automatically; otherwise "Retry" on the history screen.
 */
const SYSTEM_USER = 'SYSTEM-SMS';
const DEDUPE_MINUTES = 30;
const QUEUE_TTL_HOURS = 4;          // same as the OpenSMS pending TTL
const TEST_PER_BATCH = 3;
const PER_MINUTE = 110;             // OpenSMS: 120 requests a minute per account
const SEND_GAP_MS = 1000;           // OpenSMS fair use: 1 message a second
const SENDS_PER_PUMP = 4;
const CHECKS_PER_PUMP = 5;
const CHECK_EVERY_MS = 20 * 1000;  // status of a handed-over message is asked again after 20 s
const MAX_BATCH = 500;
const FINAL = new Set(['sent', 'failed', 'unconfirmed', 'cancelled', 'expired', 'duplicate', 'test-skipped']);
const AT_PHONE = new Set(['pending', 'scheduled']);
const KINDS = ['Breakdown', 'Alternate bus', 'Test', 'Manual'];
const EVENT_TYPES = ['Breakdown', 'Alternate bus', 'General'];
const SETTING_KEYS = { mode: 'smsMode', testTo: 'smsTestTo', dailyLimit: 'smsDailyLimit', executives: 'smsExecutives', channelLink: 'smsChannelLink' };

const notSetUp = (tab) => new AppError(`The "${tab}" tab is not in the sheet yet – the SMS module needs it (ask C&B to finish the SMS setup).`, { status: 424, code: 'NOT_SET_UP' });
const isMissing = (err) => /missing from the spreadsheet|cannot open|no "/i.test(String(err && err.message));
const upper = (v) => String(v ?? '').trim().toUpperCase();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Place names as typed vary (ANAGAPUTHUR / ANAKAPUTHUR, PATTABIRAM / PATABIRAM): fold the usual Tamil spelling variants. */
const fold = (v) => upper(v).replace(/[^A-Z]/g, '').replace(/TH/g, 'T').replace(/DH/g, 'T').replace(/G/g, 'K').replace(/D/g, 'T').replace(/B/g, 'P')
  .replace(/W/g, 'V').replace(/Z/g, 'L').replace(/EE/g, 'I').replace(/OO/g, 'U').replace(/(.)\1+/g, '$1');

function createSmsService({ db, client, clock = () => new Date(), logger = null, sleepFn = sleep, keyShape = null }) {
  const log = (level, msg, meta) => { if (logger && logger[level]) logger[level](msg, meta); };
  const provider = client.provider || 'OpenSMS';
  const secretName = provider === 'OpenSMS' ? 'OPENSMS_API_KEY' : 'TRACCAR_SMS_TOKEN';
  const calls = [];            // times of OpenSMS requests in the last minute
  let pausedUntil = 0; let pausedWhy = '';
  let lastError = null;        // { at, code, message } – shown on the setup screen
  let running = null;

  const repo = (e) => db.repo(e);
  async function rows(entity, tab) {
    try { return await repo(entity).findAll(); } catch (err) { if (isMissing(err)) throw notSetUp(tab); throw err; }
  }
  const nowIso = () => toIstIso(clock());
  const today = () => toIstDate(clock());
  const ms = (iso) => { const t = Date.parse(iso || ''); return Number.isFinite(t) ? t : 0; };

  // ------------------------------------------------------------------ settings
  async function settings() {
    let list = [];
    try { list = await repo('settings').findAll(); } catch { list = []; }
    const get = (k) => { const r = list.find((x) => String(x.Setting_Key).trim() === k); return r ? String(r.Setting_Value ?? '').trim() : ''; };
    const limit = Number(get(SETTING_KEYS.dailyLimit));
    return {
      mode: get(SETTING_KEYS.mode).toLowerCase() === 'live' ? 'live' : 'test',
      testTo: normalizePhone(get(SETTING_KEYS.testTo)),
      dailyLimit: Number.isInteger(limit) && limit > 0 ? limit : 100,
      executives: parseExecutives(get(SETTING_KEYS.executives)),
      channelLink: get(SETTING_KEYS.channelLink) || null, // WhatsApp channel for Android users (29 Dec 2026)
    };
  }
  /** "Pechimuthu:6385577683; Surya:9597014779" → [{ name, phone }] */
  function parseExecutives(s) {
    return String(s || '').split(/[;\n]+/).map((x) => x.trim()).filter(Boolean).map((x) => {
      const [name, num] = x.includes(':') ? x.split(':') : ['', x];
      return { name: String(name || 'Executive').trim(), phone: normalizePhone(num) };
    }).filter((x) => x.phone);
  }

  async function saveSettings(body = {}, user = {}) {
    const cur = await settings();
    const want = {};
    if (body.mode !== undefined) {
      const m = String(body.mode).toLowerCase() === 'live' ? 'live' : 'test';
      if (m === 'live' && cur.mode !== 'live' && user.role !== 'SUPER_ADMIN') throw new ForbiddenError('Only the Super Admin can switch SMS to live.');
      // 29 Dec 2026: no gateway key needed – live means the Google Messages button holds the real keypad numbers
      // (and, if a gateway is ever connected again, that it sends to the employees).
      want[SETTING_KEYS.mode] = m;
    }
    if (body.testTo !== undefined) {
      const p = normalizePhone(body.testTo);
      if (body.testTo && !p) throw new ValidationError('Test number must be a 10-digit Indian mobile number.');
      want[SETTING_KEYS.testTo] = p || '';
    }
    if (body.dailyLimit !== undefined) {
      const n = Number(body.dailyLimit);
      if (!Number.isInteger(n) || n < 1 || n > 2000) throw new ValidationError('Daily SMS limit must be a whole number from 1 to 2000.');
      want[SETTING_KEYS.dailyLimit] = String(n);
    }
    if (body.executives !== undefined) {
      const list = Array.isArray(body.executives) ? body.executives : parseExecutives(body.executives);
      const clean = list.map((x) => ({ name: String(x.name || 'Executive').trim().slice(0, 40), phone: normalizePhone(x.phone) }));
      if (clean.some((x) => !x.phone)) throw new ValidationError('Every executive needs a 10-digit mobile number.');
      want[SETTING_KEYS.executives] = clean.map((x) => `${x.name}:${x.phone.replace(/^\+91/, '')}`).join('; ');
    }
    if (body.channelLink !== undefined) {
      const link = String(body.channelLink || '').trim();
      if (link && !/^https:\/\/(www\.)?(whatsapp\.com\/channel\/|chat\.whatsapp\.com\/)[A-Za-z0-9_-]+\/?$/.test(link)) throw new ValidationError('WhatsApp channel link must look like https://whatsapp.com/channel/…');
      want[SETTING_KEYS.channelLink] = link;
    }
    const ctx = { userId: user.id, requestId: user.requestId, reason: 'SMS settings' };
    const list = await repo('settings').findAll();
    for (const [k, v] of Object.entries(want)) {
      const r = list.find((x) => String(x.Setting_Key).trim() === k);
      if (r) { if (String(r.Setting_Value ?? '') !== v) await repo('settings').update(r.Setting_ID, { Setting_Value: v }, { ...ctx, expectedVersion: Number(r.Version) || 1 }); }
      else await repo('settings').insert({ Setting_Key: k, Setting_Value: v, Notes: 'SMS module (OpenSMS)' }, ctx);
    }
    return status();
  }

  // ------------------------------------------------------------------ status
  async function status() {
    const s = await settings();
    let book = []; let ready = true;
    try { book = await repo('smsLog').findAll(); } catch (err) { if (isMissing(err)) ready = false; else throw err; }
    const t = today();
    const count = (f) => book.filter(f).length;
    return {
      configured: client.configured, provider, secretName, statusTracking: client.statusTracking !== false, keyShape, ready, mode: s.mode, testTo: s.testTo ? showPhone(s.testTo) : null, dailyLimit: s.dailyLimit,
      executives: s.executives.map((x) => ({ name: x.name, phone: showPhone(x.phone) })),
      channelLink: s.channelLink,
      sentToday: count((r) => String(r.Submitted_At || '').slice(0, 10) === t),
      queued: count((r) => r.Status === 'queued'), atPhone: count((r) => AT_PHONE.has(r.Status)),
      failedToday: count((r) => r.Status === 'failed' && String(r.Status_At || '').slice(0, 10) === t),
      paused: pausedUntil > Date.now() ? { until: new Date(pausedUntil).toISOString(), why: pausedWhy } : null,
      lastError,
      limits: { perMinute: 120, pendingPerKey: 150, pendingHours: QUEUE_TTL_HOURS, perSecond: 1, testPerBatch: TEST_PER_BATCH, dedupeMinutes: DEDUPE_MINUTES },
    };
  }

  // ------------------------------------------------------------------ enqueue
  /**
   * items: [{ name, phone, message }]; meta: { kind, eventId, templateId, retryOf, test }.
   * → { queued, duplicates, invalid, testSkipped, ids }
   */
  async function enqueue(items, meta = {}, ctx = {}) {
    if (!Array.isArray(items) || !items.length) throw new ValidationError('No recipients.');
    if (items.length > MAX_BATCH) throw new ValidationError(`At most ${MAX_BATCH} messages at a time.`);
    const kind = KINDS.includes(meta.kind) ? meta.kind : 'Manual';
    const s = await settings();
    const direct = Boolean(meta.direct); // admin test SMS: always to the number typed
    if (!direct && s.mode !== 'live' && !s.testTo) throw new ValidationError('SMS is in test mode and no test number is set – add one on Fleet Planning › SMS setup.');
    await rows('smsLog', 'SMS_Log');
    const now = nowIso();
    const since = ms(now) - DEDUPE_MINUTES * 60000;
    const out = { queued: 0, duplicates: 0, invalid: [], testSkipped: 0, ids: [] };
    const res = await repo('smsLog').bulkInsert((active) => {
      const recent = new Set(active.filter((r) => ms(r.Queued_At) >= since && !['failed', 'cancelled', 'expired', 'duplicate', 'test-skipped'].includes(r.Status)).map((r) => r.Dedupe_Key));
      const records = [];
      let testSent = 0;
      for (const it of items) {
        const phone = normalizePhone(it.phone);
        const message = String(it.message ?? '').trim();
        if (!phone || !message) { out.invalid.push({ name: it.name || '', phone: it.phone || '', why: !phone ? 'not a valid mobile number' : 'empty message' }); continue; }
        if (message.length > 1600) { out.invalid.push({ name: it.name || '', phone: it.phone, why: 'message longer than 1600 characters' }); continue; }
        const key = hashKey(`${phone}|${message}`);
        let st = 'queued'; let sentTo = phone; let note = '';
        if (!meta.retryOf && recent.has(key)) { st = 'duplicate'; note = `Same message to this number within ${DEDUPE_MINUTES} minutes`; }
        else if (!direct && s.mode !== 'live') {
          sentTo = s.testTo;
          if (testSent >= TEST_PER_BATCH) { st = 'test-skipped'; note = `Test mode: only ${TEST_PER_BATCH} messages of a batch go to the test number`; } else testSent += 1;
        }
        recent.add(key);
        records.push({
          Event_ID: meta.eventId || '', Kind: KINDS.includes(it.kind) ? it.kind : kind, Template_ID: meta.templateId || it.templateId || '', Recipient_Name: String(it.name || '').slice(0, 80),
          Recipient_No: phone, Sent_To: sentTo, Message: message, Parts: smsParts(message).parts, Mode: direct ? 'Direct' : s.mode === 'live' ? 'Live' : 'Test',
          Status: st, Job_ID: '', Attempts: 0, Error_Code: '', Error_Label: note, Retryable: '', Delivery_Status: '', Queued_At: now,
          Submitted_At: '', Status_At: now, Last_Checked: '', Retry_Of: meta.retryOf || '', Dedupe_Key: key, Requested_By: ctx.userId || '',
        });
        if (st === 'queued') out.queued += 1; else if (st === 'duplicate') out.duplicates += 1; else out.testSkipped += 1;
      }
      return { records };
    }, { userId: ctx.userId, requestId: ctx.requestId, reason: `SMS ${kind}` });
    out.ids = (res.inserted || []).map((r) => r.SMS_ID);
    if (out.queued) kick();
    return out;
  }

  // ------------------------------------------------------------------ pump (timer)
  const budget = () => { const t = Date.now(); while (calls.length && calls[0] < t - 60000) calls.shift(); return PER_MINUTE - calls.length; };
  const spend = () => calls.push(Date.now());
  function pause(seconds, why) { pausedUntil = Date.now() + seconds * 1000; pausedWhy = why; }
  function remember(err) { lastError = { at: nowIso(), code: err.code || 'error', message: String(err.message || err).slice(0, 300) }; }

  /** Starts a pump soon (after the reply has gone). */
  function kick() { setTimeout(() => { pump().catch(() => {}); }, 0); }

  /** True while there is work left – the server keeps its timer running (also at night). */
  let busyFlag = false;
  const busy = () => busyFlag;

  async function pump() {
    if (running) return running;
    running = (async () => {
      let book;
      try { book = await repo('smsLog').findAll(); } catch { busyFlag = false; return { skipped: 'no tab' }; }
      const patches = new Map();
      const set = (id, p) => patches.set(id, { ...(patches.get(id) || {}), ...p });
      const t = clock().getTime(); // row times come from the same clock
      // 1. Expire rows that waited too long (a breakdown message is no use hours later).
      for (const r of book) if (r.Status === 'queued' && ms(r.Queued_At) && ms(r.Queued_At) < t - QUEUE_TTL_HOURS * 3600000) set(r.SMS_ID, { Status: 'expired', Status_At: nowIso(), Error_Label: `Not sent within ${QUEUE_TTL_HOURS} hours` });
      let sent = 0; let checked = 0;
      // 2. Hand queued rows to the phone.
      if (client.configured && pausedUntil <= Date.now()) {
        const s = await settings();
        const d = today();
        let usedToday = book.filter((r) => String(r.Submitted_At || '').slice(0, 10) === d).length;
        const atPhone = book.filter((r) => AT_PHONE.has(r.Status)).length;
        const queue = book.filter((r) => r.Status === 'queued' && !patches.has(r.SMS_ID)).sort((a, b) => String(a.Queued_At).localeCompare(String(b.Queued_At)) || String(a.SMS_ID).localeCompare(String(b.SMS_ID)));
        for (const r of queue) {
          if (sent >= SENDS_PER_PUMP || budget() <= 0 || atPhone + sent >= 150) break;
          if (usedToday >= s.dailyLimit) { pause(300, `Daily SIM limit of ${s.dailyLimit} SMS reached`); break; }
          if (sent) await sleepFn(SEND_GAP_MS);
          const attempt = (Number(r.Attempts) || 0) + 1;
          spend();
          try {
            const res = await client.send({ to: r.Sent_To || r.Recipient_No, message: r.Message, idempotencyKey: attempt > 1 ? `${r.SMS_ID}-a${attempt}` : r.SMS_ID });
            set(r.SMS_ID, { Status: String(res.status || 'pending').toLowerCase(), Job_ID: res.id || '', Attempts: attempt, Submitted_At: nowIso(), Status_At: nowIso(), Error_Code: '', Error_Label: res.handedOver ? `Handed to the phone by ${provider} (no delivery report)` : '', Retryable: '' });
            sent += 1; usedToday += 1;
          } catch (err) {
            remember(err);
            const code = err.code || 'error';
            if (['invalid_phone_number', 'validation_error', 'idempotency_conflict'].includes(code)) {
              set(r.SMS_ID, { Status: 'failed', Attempts: attempt, Error_Code: code, Error_Label: err.message, Retryable: 'No', Status_At: nowIso() });
              continue;
            }
            // Phone or account not ready, limits, network: keep it queued and wait.
            set(r.SMS_ID, { Error_Code: code, Error_Label: `Waiting: ${err.message}` });
            if (code === 'rate_limited' || code === 'queue_full') pause(err.retryAfter || 30, 'OpenSMS asked to slow down');
            else if (['no_active_gateway', 'gateway_paused', 'gateway_permission_required', 'gateway_error'].includes(code)) pause(60, 'The gateway phone is offline or paused');
            else if (code === 'invalid_api_key' || code === 'api_key_revoked' || err.status === 401) pause(600, `The ${provider} key was refused`);
            else pause(30, `${provider} could not be reached`);
            log('warn', 'sms.send_failed', { sms: r.SMS_ID, code });
            break;
          }
        }
      }
      // 3. Ask the phone how the handed-over messages went.
      if (client.configured) {
        const due = book.filter((r) => r.Job_ID && !patches.has(r.SMS_ID) && (AT_PHONE.has(r.Status)
          || (r.Status === 'sent' && !r.Delivery_Status && ms(r.Submitted_At) > t - 30 * 60000))
          && (!r.Last_Checked || ms(r.Last_Checked) < t - CHECK_EVERY_MS))
          .sort((a, b) => String(a.Last_Checked || '').localeCompare(String(b.Last_Checked || '')));
        for (const r of due) {
          if (checked >= CHECKS_PER_PUMP || budget() <= 0) break;
          spend(); checked += 1;
          try {
            const j = await client.get(r.Job_ID);
            const st = String(j.status || r.Status).toLowerCase();
            const p = { Status: st, Last_Checked: nowIso(), Delivery_Status: j.deliveryStatus ? String(j.deliveryStatus) : r.Delivery_Status || '' };
            if (st !== r.Status) p.Status_At = nowIso();
            if (j.parts) p.Parts = j.parts;
            const code = j.failureCode || j.errorCode || '';
            if (code || j.errorLabel || j.error) { p.Error_Code = String(code); p.Error_Label = String(j.errorLabel || (typeof j.error === 'string' ? j.error : '') || ''); }
            if (j.retryable !== undefined) p.Retryable = j.retryable ? 'Yes' : 'No';
            // Failed but safe to retry: once more, automatically.
            if (st === 'failed' && j.retryable && (Number(r.Attempts) || 0) < 2) { p.Status = 'queued'; p.Error_Label = `Retrying: ${p.Error_Label || code || 'failed at the phone'}`; }
            set(r.SMS_ID, p);
          } catch (err) {
            remember(err);
            set(r.SMS_ID, { Last_Checked: nowIso() });
            if (err.status === 404) set(r.SMS_ID, { Status: 'unconfirmed', Status_At: nowIso(), Error_Label: 'OpenSMS no longer has this job' });
            if (err.code === 'rate_limited') { pause(err.retryAfter || 30, 'OpenSMS asked to slow down'); break; }
          }
        }
      }
      if (patches.size) await repo('smsLog').bulkPatch(() => patches, { userId: SYSTEM_USER, reason: 'SMS status' });
      const after = book.map((r) => ({ ...r, ...(patches.get(r.SMS_ID) || {}) }));
      busyFlag = after.some((r) => r.Status === 'queued' || AT_PHONE.has(r.Status) || (r.Status === 'sent' && r.Job_ID && !r.Delivery_Status && ms(r.Submitted_At) > t - 30 * 60000));
      return { sent, checked, changed: patches.size };
    })().finally(() => { running = null; });
    return running;
  }

  // ------------------------------------------------------------------ history
  async function history(query = {}) {
    const all = await rows('smsLog', 'SMS_Log');
    const from = anyDate(query.from) || ''; const to = anyDate(query.to) || '';
    const q = upper(query.q);
    const list = all.filter((r) => {
      const d = String(r.Queued_At || r.Created_At || '').slice(0, 10);
      if (from && d < from) return false;
      if (to && d > to) return false;
      if (query.kind && r.Kind !== query.kind) return false;
      if (query.event && r.Event_ID !== query.event) return false;
      if (q && ![r.SMS_ID, r.Recipient_Name, r.Recipient_No, r.Sent_To, r.Message, r.Job_ID, r.Event_ID].some((v) => upper(v).includes(q))) return false;
      return true;
    });
    const counts = {};
    for (const r of list) counts[r.Status] = (counts[r.Status] || 0) + 1;
    const shown = query.status ? list.filter((r) => (query.status === 'at-phone' ? AT_PHONE.has(r.Status) : r.Status === query.status)) : list;
    shown.sort((a, b) => String(b.Queued_At).localeCompare(String(a.Queued_At)) || String(b.SMS_ID).localeCompare(String(a.SMS_ID)));
    const page = paginate(shown, { pageSize: 50, ...query });
    return { ...page, data: page.data.map(view), counts, total: shown.length, active: list.some((r) => r.Status === 'queued' || AT_PHONE.has(r.Status)) };
  }
  const view = (r) => ({
    SMS_ID: r.SMS_ID, Event_ID: r.Event_ID, Kind: r.Kind, Recipient_Name: r.Recipient_Name, Recipient_No: showPhone(r.Recipient_No), Sent_To: showPhone(r.Sent_To),
    Message: r.Message, Parts: Number(r.Parts) || 1, Mode: r.Mode, Status: r.Status, Job_ID: r.Job_ID, Attempts: Number(r.Attempts) || 0,
    Error_Code: r.Error_Code, Error_Label: r.Error_Label, Retryable: r.Retryable, Delivery_Status: r.Delivery_Status,
    Queued_At: r.Queued_At, Submitted_At: r.Submitted_At, Status_At: r.Status_At, Retry_Of: r.Retry_Of,
    canRetry: ['failed', 'unconfirmed', 'expired', 'cancelled'].includes(r.Status), canCancel: r.Status === 'queued' || AT_PHONE.has(r.Status),
  });

  async function retry(id, ctx = {}) {
    const all = await rows('smsLog', 'SMS_Log');
    const r = all.find((x) => x.SMS_ID === id);
    if (!r) throw new NotFoundError('No such SMS');
    if (!['failed', 'unconfirmed', 'expired', 'cancelled'].includes(r.Status)) throw new ConflictError(`This SMS is ${r.Status} – only failed, unconfirmed, expired or cancelled ones can be sent again.`);
    return enqueue([{ name: r.Recipient_Name, phone: r.Recipient_No, message: r.Message }], { kind: r.Kind, eventId: r.Event_ID, templateId: r.Template_ID, retryOf: r.SMS_ID, direct: r.Mode === 'Direct' && r.Kind === 'Test' }, ctx);
  }

  async function cancel(id, ctx = {}) {
    const all = await rows('smsLog', 'SMS_Log');
    const r = all.find((x) => x.SMS_ID === id);
    if (!r) throw new NotFoundError('No such SMS');
    if (r.Status === 'queued') {
      await repo('smsLog').update(id, { Status: 'cancelled', Status_At: nowIso(), Error_Label: 'Cancelled in OTMS before sending' }, { ...ctx, expectedVersion: Number(r.Version) || 1 });
      return { cancelled: true };
    }
    if (AT_PHONE.has(r.Status) && r.Job_ID) {
      try { await client.cancel(r.Job_ID); } catch (err) { throw new ConflictError(`The phone could not cancel it: ${err.message}`); }
      await repo('smsLog').update(id, { Status: 'cancelled', Status_At: nowIso(), Error_Label: 'Cancelled before the phone sent it' }, { ...ctx, expectedVersion: Number(r.Version) || 1 });
      return { cancelled: true };
    }
    throw new ConflictError(`This SMS is ${r.Status} – it can no longer be cancelled.`);
  }

  /** Admin test SMS: always to the number typed (or the test number), whatever the mode. */
  async function test(body = {}, ctx = {}) {
    if (!client.configured) throw new AppError(`The ${secretName} secret is not set on the server yet.`, { status: 424, code: 'NOT_SET_UP' });
    const s = await settings();
    const phone = normalizePhone(body.to) || s.testTo;
    if (!phone) throw new ValidationError('Type the mobile number to send the test SMS to.');
    const message = String(body.message || '').trim() || `OTTO OTMS சோதனை SMS – test ${nowIso().slice(11, 16)}`;
    return enqueue([{ name: 'Test SMS', phone, message }], { kind: 'Test', direct: true }, ctx);
  }

  // ------------------------------------------------------------------ templates
  async function templates() {
    let saved = [];
    try { saved = await repo('smsTemplates').findAll(); } catch (err) { if (!isMissing(err)) throw err; }
    const list = saved.map((t) => ({ Template_ID: t.Template_ID, Template_Name: t.Template_Name, Event_Type: t.Event_Type, Body: t.Body, Status: t.Status || 'Active', Notes: t.Notes || '', Version: t.Version, builtIn: false }));
    return [...list, ...BUILT_IN.map((t) => ({ ...t }))].map((t) => ({ ...t, ...smsParts(t.Body) }));
  }
  async function saveTemplate(body = {}, ctx = {}) {
    const name = String(body.Template_Name || '').trim();
    const text = String(body.Body || '').trim();
    const type = EVENT_TYPES.includes(body.Event_Type) ? body.Event_Type : null;
    if (!name) throw new ValidationError('Give the template a name.');
    if (!type) throw new ValidationError(`Type must be one of: ${EVENT_TYPES.join(', ')}.`);
    if (!text || text.length > 1600) throw new ValidationError('Message must be 1 to 1600 characters.');
    const data = { Template_Name: name.slice(0, 60), Event_Type: type, Body: text, Status: body.Status === 'Inactive' ? 'Inactive' : 'Active', Notes: String(body.Notes || '').slice(0, 200) };
    await rows('smsTemplates', 'SMS_Templates');
    if (body.Template_ID && !String(body.Template_ID).startsWith('BUILTIN')) {
      return repo('smsTemplates').update(body.Template_ID, data, { ...ctx, expectedVersion: Number(body.Version) || 1 });
    }
    return repo('smsTemplates').insert(data, ctx);
  }
  async function templateById(id) { return (await templates()).find((t) => t.Template_ID === id) || null; }

  // ------------------------------------------------------------------ employees
  async function employees(query = {}) {
    const all = (await rows('transportEmployees', 'Transport_Employees')).filter((e) => (e.Status || 'Active') !== 'Inactive' || query.all);
    const q = upper(query.q);
    const list = all.filter((e) => (!query.place || upper(e.Route_Place) === upper(query.place))
      && (!q || [e.Employee_No, e.Employee_Name, e.Mobile, e.Route_Place].some((v) => upper(v).includes(q))));
    const places = {};
    for (const e of all) { const p = upper(e.Route_Place) || '(no place)'; places[p] = (places[p] || 0) + 1; }
    list.sort((a, b) => upper(a.Route_Place).localeCompare(upper(b.Route_Place)) || upper(a.Employee_Name).localeCompare(upper(b.Employee_Name)));
    const page = paginate(list, { pageSize: 50, ...query });
    return { ...page, data: page.data.map((e) => ({ ...e, Mobile_Shown: showPhone(normalizePhone(e.Mobile)) || e.Mobile, valid: Boolean(normalizePhone(e.Mobile)) })),
      places: Object.entries(places).map(([place, count]) => ({ place, count })).sort((a, b) => a.place.localeCompare(b.place)), total: list.length };
  }

  const HEAD = {
    Employee_No: ['employee id', 'employee no', 'emp id', 'emp no', 'employee_no', 'employee number', 'id'],
    Employee_Name: ['employee name', 'name', 'employee_name'],
    Mobile: ['mobile number (10 digits)', 'mobile number', 'mobile', 'phone', 'phone number', 'mobile no'],
    Route_Place: ['route', 'place', 'route place', 'boarding place', 'route_place', 'area'],
    Phone_Call_Needed: ['phone call needed', 'call needed', 'phone_call_needed'],
    User_Type: ['user type', 'user_type', 'phone type'],
  };
  /** rows: [{ header: value }] from an Excel / CSV file (same columns as the "Bus Breakdown SMS" sheet). */
  async function importEmployees(body = {}, ctx = {}) {
    const input = Array.isArray(body.rows) ? body.rows : [];
    if (!input.length) throw new ValidationError('The file has no rows.');
    if (input.length > 5000) throw new ValidationError('At most 5,000 employees in one file.');
    const pick = (row, field) => {
      const keys = Object.keys(row);
      const k = keys.find((x) => HEAD[field].includes(String(x).trim().toLowerCase()));
      return k === undefined ? '' : String(row[k] ?? '').trim();
    };
    const problems = []; const seen = new Set(); const incoming = [];
    input.forEach((row, i) => {
      const rec = Object.fromEntries(Object.keys(HEAD).map((f) => [f, pick(row, f)]));
      if (!rec.Employee_No && !rec.Employee_Name && !rec.Mobile) return; // empty line
      const line = i + 2;
      if (!rec.Employee_No) { problems.push({ line, why: 'Employee ID is empty' }); return; }
      if (!rec.Employee_Name) { problems.push({ line, id: rec.Employee_No, why: 'Name is empty' }); return; }
      const phone = normalizePhone(rec.Mobile);
      if (!phone) { problems.push({ line, id: rec.Employee_No, why: `Mobile "${rec.Mobile}" is not a 10-digit number` }); return; }
      if (seen.has(upper(rec.Employee_No))) { problems.push({ line, id: rec.Employee_No, why: 'Same Employee ID twice in the file' }); return; }
      seen.add(upper(rec.Employee_No));
      incoming.push({
        Employee_No: rec.Employee_No, Employee_Name: rec.Employee_Name.toUpperCase(), Mobile: phone.replace(/^\+91/, ''), Route_Place: rec.Route_Place.toUpperCase(),
        Phone_Call_Needed: /^y/i.test(rec.Phone_Call_Needed) ? 'Yes' : 'No', User_Type: /android/i.test(rec.User_Type) ? 'Android' : 'Keypad', Status: rec.Route_Place ? 'Active' : 'Inactive',
      });
    });
    await rows('transportEmployees', 'Transport_Employees');
    const existing = await repo('transportEmployees').findAll();
    const byNo = new Map(existing.map((e) => [upper(e.Employee_No), e]));
    const fields = ['Employee_Name', 'Mobile', 'Route_Place', 'Phone_Call_Needed', 'User_Type', 'Status'];
    const patches = new Map(); const fresh = []; let same = 0;
    for (const rec of incoming) {
      const old = byNo.get(upper(rec.Employee_No));
      if (!old) { fresh.push(rec); continue; }
      const p = {};
      for (const f of fields) if (String(old[f] ?? '') !== String(rec[f] ?? '')) p[f] = rec[f];
      if (Object.keys(p).length) patches.set(old.Staff_ID, p); else same += 1;
    }
    if (body.dryRun) return { added: fresh.length, updated: patches.size, unchanged: same, problems, notInFile: existing.filter((e) => !seen.has(upper(e.Employee_No))).length, dryRun: true };
    if (fresh.length) await repo('transportEmployees').bulkInsert(() => ({ records: fresh }), { ...ctx, reason: 'Employees import (SMS)' });
    if (patches.size) await repo('transportEmployees').bulkPatch(() => patches, { ...ctx, reason: 'Employees import (SMS)' });
    return { added: fresh.length, updated: patches.size, unchanged: same, problems, notInFile: existing.filter((e) => !seen.has(upper(e.Employee_No))).length };
  }

  async function saveEmployee(body = {}, ctx = {}) {
    const phone = normalizePhone(body.Mobile);
    if (!String(body.Employee_No || '').trim()) throw new ValidationError('Employee ID is required.');
    if (!String(body.Employee_Name || '').trim()) throw new ValidationError('Name is required.');
    if (!phone) throw new ValidationError('Mobile must be a 10-digit Indian number.');
    const data = {
      Employee_No: String(body.Employee_No).trim(), Employee_Name: String(body.Employee_Name).trim().toUpperCase(), Mobile: phone.replace(/^\+91/, ''),
      Route_Place: String(body.Route_Place || '').trim().toUpperCase(), Phone_Call_Needed: body.Phone_Call_Needed === 'Yes' ? 'Yes' : 'No',
      User_Type: body.User_Type === 'Android' ? 'Android' : 'Keypad', Status: body.Status === 'Inactive' ? 'Inactive' : 'Active', Notes: String(body.Notes || '').slice(0, 200),
    };
    const all = await rows('transportEmployees', 'Transport_Employees');
    const clash = all.find((e) => upper(e.Employee_No) === upper(data.Employee_No) && e.Staff_ID !== body.Staff_ID);
    if (clash) throw new ConflictError(`Employee ID ${data.Employee_No} is already in the list (${clash.Employee_Name}).`);
    if (body.Staff_ID) return repo('transportEmployees').update(body.Staff_ID, data, { ...ctx, expectedVersion: Number(body.Version) || 1 });
    return repo('transportEmployees').insert(data, ctx);
  }

  // ------------------------------------------------------------------ breakdown & alternate bus
  /** Places (employee boarding places) and routes the bus runs on that day – from Bus allocation and trips. */
  async function suggest(query = {}) {
    const date = anyDate(query.date) || today();
    const vehicle = upper(query.vehicle);
    const emps = (await rows('transportEmployees', 'Transport_Employees')).filter((e) => (e.Status || 'Active') !== 'Inactive');
    const placeCount = new Map();
    for (const e of emps) { const p = place(e.Route_Place); if (p) placeCount.set(p, (placeCount.get(p) || 0) + 1); }
    const routeNames = new Set();
    if (vehicle) {
      let alloc = []; try { alloc = await repo('busAllocations').findAll(); } catch { alloc = []; }
      for (const a of alloc) if (upper(a.Vehicle_ID) === vehicle && anyDate(a.Allocation_Date) === date && a.Route_Name) routeNames.add(upper(a.Route_Name));
      const plate = upper((((await repo('vehicles').findAll()).find((v) => upper(v.Vehicle_ID) === vehicle)) || {}).Vehicle_No).replace(/\s+/g, '');
      const trips = await repo('trips').findAll();
      // By vehicle ID, or by the bus number on older rows without one.
      const mine = trips.filter((t) => t.Route_Name && (upper(t.Vehicle_ID) === vehicle || (!t.Vehicle_ID && plate && upper(t.Vehicle_No).replace(/\s+/g, '') === plate)));
      mine.filter((t) => anyDate(t.Trip_Date) === date).forEach((t) => routeNames.add(upper(t.Route_Name)));
      if (!routeNames.size) {
        const last = mine.map((t) => anyDate(t.Trip_Date)).filter(Boolean).sort().pop();
        if (last) mine.filter((t) => anyDate(t.Trip_Date) === last).forEach((t) => routeNames.add(upper(t.Route_Name)));
      }
    }
    // 30 Dec 2026 (owner, 21:20): the places list is the Route Master "From_Location" (where the bus starts and the
    // employees board). Employees are picked by their Transport Employees "Route_Place" – the same place name.
    // A place that is not in the list can be typed in on the Breakdown SMS screen.
    const master = (await repo('routes').findAll()).filter((r) => (r.Status || 'Active') !== 'Inactive');
    const from = new Set(master.map((r) => place(r.From_Location)).filter(Boolean));
    const fromOfRoute = new Map(master.map((r) => [upper(r.Route_Name), place(r.From_Location)]));
    const suggested = [...new Set([...routeNames].map((r) => fromOfRoute.get(r)).filter(Boolean))].sort();
    const count = (p) => emps.filter((e) => place(e.Route_Place) === p).length;
    return {
      date, routes: [...routeNames].sort(), suggested,
      places: [...from].map((p) => ({ place: p, count: count(p) })).sort((x, y) => x.place.localeCompare(y.place)),
      // Employee boarding places with counts – for a place typed in by hand.
      employeePlaces: [...placeCount.entries()].map(([p, n]) => ({ place: p, count: n })).sort((x, y) => x.place.localeCompare(y.place)),
    };
  }

  /** One spelling for a place: capitals, single spaces. */
  function place(v) { return upper(v).replace(/\s+/g, ' ').trim(); }

  async function plan(body = {}) {
    const vehicles = await repo('vehicles').findAll();
    const vNo = (id) => { const v = vehicles.find((x) => upper(x.Vehicle_ID) === upper(id)); return v ? String(v.Vehicle_No || '').replace(/\s+/g, '') : ''; };
    const bus = vNo(body.vehicleId);
    if (!bus) throw new ValidationError('Choose the bus that broke down.');
    const alt = body.altVehicleId ? vNo(body.altVehicleId) : '';
    if (body.altVehicleId && !alt) throw new ValidationError('The alternate bus is not in the vehicle master.');
    if (alt && alt === bus) throw new ValidationError('The alternate bus must be a different bus.');
    const places = [...new Set((Array.isArray(body.places) ? body.places : []).map(place).filter(Boolean))];
    if (!places.length) throw new ValidationError('Choose at least one place (route) whose employees should be told.');
    const ids = (Array.isArray(body.templateIds) ? body.templateIds : [body.templateIds]).filter(Boolean);
    if (!ids.length) throw new ValidationError('Choose the message to send.');
    const tpls = [];
    for (const id of ids) {
      const t = await templateById(id);
      if (!t || t.Status === 'Inactive') throw new ValidationError(`Template ${id} is not available.`);
      if (t.Event_Type === 'Alternate bus' && !alt) throw new ValidationError('An alternate bus message needs the alternate bus.');
      tpls.push(t);
    }
    const emps = (await rows('transportEmployees', 'Transport_Employees')).filter((e) => (e.Status || 'Active') !== 'Inactive' && places.includes(place(e.Route_Place)));
    // The {place} in the messages is the boarding place (short), not the whole route name.
    const boarding = [...new Set(emps.map((e) => place(e.Route_Place)).filter(Boolean))].sort();
    const placeText = boarding.length ? boarding.join(', ') : places.join(', ');
    const s = await settings();
    const vars = (place, name) => ({ bus, altbus: alt, place, time: String(body.expected || '').trim(), date: String(body.date || today()), reason: String(body.reason || '').trim(), location: String(body.location || '').trim(), name });
    const people = [];
    const seenPhone = new Set();
    const invalid = [];
    for (const e of emps) {
      const phone = normalizePhone(e.Mobile);
      if (!phone) { invalid.push({ name: e.Employee_Name, id: e.Employee_No, mobile: e.Mobile }); continue; }
      if (seenPhone.has(phone)) continue;
      seenPhone.add(phone);
      people.push({ name: e.Employee_Name, id: e.Employee_No, phone, place: place(e.Route_Place), call: e.Phone_Call_Needed === 'Yes', type: e.User_Type || 'Keypad' });
    }
    if (body.includeExecutives) for (const x of s.executives) if (!seenPhone.has(x.phone)) { seenPhone.add(x.phone); people.push({ name: x.name, id: 'Executive', phone: x.phone, place: placeText, call: false, type: 'Executive' }); }
    // 29 Dec 2026: Android users follow the WhatsApp channel – they get the channel post, not an SMS (keeps the SIM's
    // daily limit for keypad phones). "SMS Android users too" sends them an SMS as well.
    const androidBySms = Boolean(body.androidBySms);
    const channelPeople = people.filter((p) => p.type === 'Android');
    const smsPeople = androidBySms ? people : people.filter((p) => p.type !== 'Android');
    const channelText = tpls.map((t) => renderTemplate(t.Body, vars(placeText, ''))).join('\n');
    // Keypad users: by the gateway phone (automatic) or from the user's own phone – Google Messages opens with the
    // numbers and the text filled in (29 Dec 2026). In test mode the phone link holds only the test number.
    const keypadBy = body.keypadBy === 'phone' ? 'phone' : 'gateway';
    const phoneNumbers = s.mode === 'live' ? smsPeople.map((p) => p.phone) : (s.testTo ? [s.testTo] : []);
    const messages = [];
    if (keypadBy === 'gateway') for (const p of smsPeople) for (const t of tpls) {
      const text = renderTemplate(t.Body, vars(p.place.split(',')[0].trim(), p.name));
      messages.push({ name: p.name, phone: p.phone, message: text, templateId: t.Template_ID, kind: t.Event_Type === 'Alternate bus' ? 'Alternate bus' : 'Breakdown' });
    }
    const unfilled = messages.filter((m) => /\{[a-z]+\}/i.test(m.message));
    const samples = tpls.map((t) => { const text = renderTemplate(t.Body, vars(boarding[0] || places[0], '')); return { templateId: t.Template_ID, name: t.Template_Name, text, ...smsParts(text) }; });
    const sentToday = (await status()).sentToday;
    return {
      bus, alt, places, people, messages, invalid, samples, unfilled: unfilled.length,
      callList: people.filter((p) => p.call).map((p) => ({ name: p.name, id: p.id, phone: showPhone(p.phone), place: p.place })),
      totals: { people: people.length, sms: messages.length, parts: messages.reduce((n, m) => n + smsParts(m.message).parts, 0), smsPeople: smsPeople.length, channelPeople: channelPeople.length },
      channel: { people: channelPeople.length, text: channelText, link: s.channelLink, bySms: androidBySms },
      keypad: { by: keypadBy, people: smsPeople.length, text: channelText, numbers: keypadBy === 'phone' ? phoneNumbers : [], testOnly: s.mode !== 'live' },
      mode: s.mode, testTo: s.testTo ? showPhone(s.testTo) : null, dailyLimit: s.dailyLimit, sentToday,
    };
  }

  async function preview(body = {}) {
    const p = await plan(body);
    return { ...p, people: p.people.map((x) => ({ ...x, phone: showPhone(x.phone) })), messages: undefined };
  }

  async function sendBreakdown(body = {}, ctx = {}) {
    const p = await plan(body);
    if (!p.messages.length && !p.channel.people && !(p.keypad.by === 'phone' && p.keypad.people)) throw new ValidationError('Nobody to tell – no active employees with a mobile number on these places.');
    if (p.unfilled) throw new ValidationError('Some messages still have {fields} not filled (for example the expected time) – fill them or choose another template.');
    await rows('breakdowns', 'Breakdown_Events');
    const vehicles = await repo('vehicles').findAll();
    const vRec = (id) => vehicles.find((x) => upper(x.Vehicle_ID) === upper(id)) || {};
    const kinds = [...new Set(p.messages.map((m) => m.kind))];
    const event = await repo('breakdowns').insert({
      Event_Date: anyDate(body.date) || today(), Event_Time: String(body.time || nowIso().slice(11, 16)), Shift: ['Morning', 'Evening', 'Night'].includes(body.shift) ? body.shift : '',
      Vehicle_ID: vRec(body.vehicleId).Vehicle_ID || '', Vehicle_No: vRec(body.vehicleId).Vehicle_No || p.bus, Route_Places: p.places.join(', '),
      Reason: String(body.reason || '').slice(0, 200), Location: String(body.location || '').slice(0, 200),
      Alt_Vehicle_ID: body.altVehicleId ? vRec(body.altVehicleId).Vehicle_ID || '' : '', Alt_Vehicle_No: body.altVehicleId ? vRec(body.altVehicleId).Vehicle_No || p.alt : '',
      Expected_Time: String(body.expected || '').slice(0, 20),
      Status: !p.messages.length ? 'Saved – send by the buttons' : kinds.includes('Alternate bus') ? 'Alternate bus sent' : 'Breakdown sent',
      Recipients: p.people.length, SMS_Queued: 0,
      Notes: [p.channel.people ? `WhatsApp channel: ${p.channel.people} Android user(s) – to post` : '',
        p.keypad.by === 'phone' && p.keypad.people ? `Keypad SMS from phone: ${p.keypad.people} user(s) – to send` : '', String(body.notes || '').slice(0, 200)].filter(Boolean).join(' · '),
    }, ctx);
    // One batch for the whole event, so test mode sends at most TEST_PER_BATCH messages in all.
    const r = p.messages.length ? await enqueue(p.messages, { kind: 'Breakdown', eventId: event.Event_ID }, ctx) : { queued: 0, duplicates: 0, testSkipped: 0, invalid: [] };
    const total = { queued: r.queued, duplicates: r.duplicates, testSkipped: r.testSkipped, invalid: r.invalid };
    await repo('breakdowns').update(event.Event_ID, { SMS_Queued: total.queued }, { ...ctx, expectedVersion: 1 });
    return { event: event.Event_ID, ...total, mode: p.mode, callList: p.callList, channel: p.channel, keypad: p.keypad };
  }

  /** "Posted on the WhatsApp channel" / "keypad SMS sent from my phone" – recorded on the breakdown (time). */
  async function markDone(id, what = 'channel', ctx = {}) {
    const all = await rows('breakdowns', 'Breakdown_Events');
    const e = all.find((x) => x.Event_ID === id);
    if (!e) throw new NotFoundError('No such breakdown');
    const t = nowIso().slice(11, 16);
    const old = String(e.Notes || '');
    const note = what === 'keypad'
      ? old.replace(/Keypad SMS from phone: (\d+) user\(s\) – to send/, `Keypad SMS from phone: $1 user(s) – sent ${t}`)
      : old.replace(/WhatsApp channel: (\d+) Android user\(s\) – to post/, `WhatsApp channel: $1 Android user(s) – posted ${t}`);
    const done = note === old ? [old, what === 'keypad' ? `Keypad SMS sent from phone ${t}` : `WhatsApp channel posted ${t}`].filter(Boolean).join(' · ') : note;
    return repo('breakdowns').update(id, { Notes: done.slice(0, 500) }, { ...ctx, expectedVersion: Number(e.Version) || 1 });
  }
  const channelPosted = (id, ctx) => markDone(id, 'channel', ctx);

  async function events(query = {}) {
    const all = await rows('breakdowns', 'Breakdown_Events');
    const from = anyDate(query.from) || ''; const to = anyDate(query.to) || '';
    const list = all.filter((e) => { const d = anyDate(e.Event_Date) || ''; return (!from || d >= from) && (!to || d <= to); })
      .sort((a, b) => String(b.Event_Date).localeCompare(String(a.Event_Date)) || String(b.Event_ID).localeCompare(String(a.Event_ID)));
    return paginate(list, { pageSize: 25, ...query });
  }

  return {
    settings, saveSettings, status, enqueue, pump, busy, kick, history, retry, cancel, test,
    templates, saveTemplate, employees, importEmployees, saveEmployee, suggest, preview, sendBreakdown, channelPosted, markDone, events,
  };
}

module.exports = { createSmsService, FINAL, AT_PHONE, DEDUPE_MINUTES, TEST_PER_BATCH };
