'use strict';

const { toIstDate } = require('../../utils/dates');
const { buildXlsx } = require('../../utils/xlsx');

/**
 * Pending-work mail (27 Dec 2026, approved by the owner): every day at 10:00 IST, one mail to each person who has
 * work pending. Nobody with nothing pending gets a mail.
 *   Data entry (Operator / Supervisor), one mail per address:
 *     - yesterday's missing trip entries (vehicles that ran in the 7 days before but have no trip yesterday);
 *       not when yesterday was a Sunday (28 Dec 2026: buses often do not run on Sunday)
 *     - bills / duty plans sent back and not yet resent
 *     - last month's bills not yet sent for approval (from the 3rd)
 *     - this week's duty plan not sent to approve
 *   Approvers (Level 1, 2, 3): bills and duty plans waiting at their level.
 * Test mode (the default): every mail goes to the test address, marked with whom it was for.
 * Sending (28 Dec 2026): a Google Apps Script in the sender's own account fetches outbox() at 10:00 and sends the
 * mails with MailApp (owner lifted the "no Apps Script" rule for this mail only; HO cannot allow Gmail for OTMS).
 */
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dmy = (iso) => `${Number(iso.slice(8, 10))} ${MON[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;
const monthName = (ym) => `${MON[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const plate = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const isDeleted = (r) => ['TRUE', 'YES', '1'].includes(String(r.Is_Deleted || '').trim().toUpperCase());
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const anyDate = (v) => {
  const s = String(v || '').trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/); if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/); if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return '';
};

const ENTRY_ROLES = new Set(['OPERATOR', 'SUPERVISOR']);
const toB64 = (bytes) => { let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(bin); };
const SITE = 'https://candbotto.github.io/Otto-Transport-Management-System/index.html';

function createDigestService({ db, bills, mailer = null, store = null, clock = () => new Date(), testTo = null, logger = null }) {
  async function setting(key) {
    const rows = await db.repo('settings').findAll().catch(() => []);
    const r = rows.find((x) => !isDeleted(x) && String(x.Setting_Key).trim() === key);
    return r ? String(r.Setting_Value || '').trim() : '';
  }

  /** What is pending for the data entry team, as of today (IST). */
  async function entryWork(today) {
    const items = [];
    const yesterday = addDays(today, -1);
    // 1. yesterday's missing trip entries
    const trips = (await db.repo('trips').findAll()).filter((t) => !isDeleted(t));
    const ran = new Map(); const done = new Set();
    for (const t of trips) {
      const d = anyDate(t.Trip_Date); const k = plate(t.Vehicle_No);
      if (!k) continue;
      if (d === yesterday) done.add(k);
      else if (d >= addDays(yesterday, -7) && d < yesterday) ran.set(k, String(t.Vehicle_No).trim());
    }
    const sunday = new Date(`${yesterday}T00:00:00Z`).getUTCDay() === 0;
    const missing = sunday ? [] : [...ran].filter(([k]) => !done.has(k)).map(([, v]) => v).sort();
    if (missing.length) items.push({ group: `Trips not entered for ${dmy(yesterday)}`, link: 'daily/trips', lines: missing.map((v) => ({ item: v, detail: 'Ran in the last 7 days – no trip entered' })) });

    // 2–4 from the bills
    const lastMonth = addDays(`${today.slice(0, 7)}-01`, -1).slice(0, 7);
    const from = addDays(`${lastMonth}-01`, -62).slice(0, 7);
    const list = (await bills.list({ from, to: today.slice(0, 7) }, { role: 'OPERATOR', userId: 'DIGEST' })).data;
    const back = list.filter((b) => b.stage === 'Rejected');
    if (back.length) items.push({ group: 'Sent back – fix and send again', link: 'bills/status', lines: back.map((b) => ({ item: `${b.label} – ${b.week ? `week of ${dmy(b.month)}` : monthName(b.month)}`, detail: b.rejected && b.rejected.reason ? `Sent back by ${b.rejected.by}: ${b.rejected.reason}` : 'Sent back' })) });
    if (Number(today.slice(8, 10)) >= 3) {
      const notSent = list.filter((b) => !b.week && b.month === lastMonth && (b.stage === 'None' || !b.stage) && b.entries > 0);
      if (notSent.length) items.push({ group: `${monthName(lastMonth)} bills not sent for approval`, link: 'bills/status', lines: notSent.map((b) => ({ item: `${b.label} – ${monthName(lastMonth)}`, detail: `${b.entries} entries – attach the documents and send for approval` })) });
    }
    const dow = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7;
    const monday = addDays(today, -dow);
    const plan = list.find((b) => b.week && b.module === 'duties' && b.month === monday);
    if (!plan || plan.stage === 'None' || !plan.stage) items.push({ group: 'Duty plan', link: 'planning/duty-plan', lines: [{ item: `Week of ${dmy(monday)}`, detail: 'Not sent to approve yet' }] });
    return items;
  }

  async function approverWork(userId, role) {
    const n = (await bills.notifications({ userId, role })).data.filter((x) => x.kind === 'waiting');
    return n.length ? [{ group: 'Waiting for your approval', link: 'approvals/bills', lines: n.map((x) => ({ item: x.title.replace(/ is waiting for your approval$/, ''), detail: x.text })) }] : [];
  }

  // 28 Dec 2026: the mail is a table in Cambria (C&B theme), with the same list attached as an Excel file.
  const F = 'font-family:Cambria,Georgia,serif';
  function html(name, items, forWhom, date) {
    let n = 0;
    const body = items.map((it) => `
      <tr><td colspan="4" style="${F};background:#0b2014;color:#fff;font-weight:bold;font-size:14px;padding:7px 10px">${esc(it.group)} (${it.lines.length})
        <a href="${SITE}#/${it.link}" style="${F};color:#f8a51a;font-weight:normal;font-size:12px;float:right">Open in OTMS ›</a></td></tr>
      ${it.lines.slice(0, 60).map((l, i) => `<tr style="background:${i % 2 ? '#fafafa' : '#fff'}">
        <td style="${F};font-size:13px;padding:6px 10px;border-bottom:1px solid #eceeef;text-align:right;color:#5f6b7a">${n += 1}</td>
        <td style="${F};font-size:13px;padding:6px 10px;border-bottom:1px solid #eceeef;font-weight:bold">${esc(l.item)}</td>
        <td style="${F};font-size:13px;padding:6px 10px;border-bottom:1px solid #eceeef" colspan="2">${esc(l.detail)}</td></tr>`).join('')}
      ${it.lines.length > 60 ? `<tr><td colspan="4" style="${F};font-size:12px;color:#5f6b7a;padding:6px 10px">… and ${it.lines.length - 60} more – see the attached Excel file</td></tr>` : ''}`).join('');
    return `<div style="background:#fafafa;padding:16px">
<table role="presentation" cellspacing="0" cellpadding="0" style="max-width:700px;width:100%;margin:auto;background:#fff;border:1px solid #dce2ea;border-radius:10px;padding:18px 22px">
  ${forWhom ? `<tr><td style="${F};background:#fff3dc;padding:8px 10px;border-radius:6px;font-size:13px;color:#b07d18"><b>Test mail</b> – in normal use this goes to ${esc(forWhom)}</td></tr>` : ''}
  <tr><td style="${F};font-weight:bold;font-size:22px;color:#0b2014;text-align:center;padding-top:8px">Otto Clothing Pvt Ltd</td></tr>
  <tr><td style="${F};font-weight:bold;font-size:16px;color:#0b2014;text-align:center;padding:2px 0 8px;border-bottom:3px solid #f8a51a">Pending Work Report – ${esc(dmy(date))}</td></tr>
  <tr><td style="${F};font-size:14px;color:#0b2014;padding:12px 0">Dear ${esc(name)},<br>the following ${n || items.reduce((s, it) => s + it.lines.length, 0)} item(s) are pending in OTMS. The same list is attached as an Excel file.</td></tr>
  <tr><td><table cellspacing="0" cellpadding="0" style="width:100%;border-collapse:collapse;border:1px solid #dce2ea">
    <tr><th style="${F};background:#f8a51a;color:#0b2014;font-size:13px;padding:7px 10px;text-align:right;width:44px">S.No</th>
        <th style="${F};background:#f8a51a;color:#0b2014;font-size:13px;padding:7px 10px;text-align:left">Pending item</th>
        <th style="${F};background:#f8a51a;color:#0b2014;font-size:13px;padding:7px 10px;text-align:left" colspan="2">Details</th></tr>
    ${body}
  </table></td></tr>
  <tr><td style="${F};font-size:12px;color:#5f6b7a;padding-top:14px">Sent every day at 10:00 only when something is pending. – OTMS, prepared by C&amp;B Consulting &amp; Beyond</td></tr>
</table></div>`;
  }
  const text = (name, items) => `Dear ${name},\nthese items are pending in OTMS:\n\n${items.map((it) => `${it.group}\n${it.lines.map((l) => ` - ${l.item}: ${l.detail}`).join('\n')}\n${SITE}#/${it.link}`).join('\n\n')}\n`;
  function excel(name, items, date) {
    let n = 0;
    const rows = items.flatMap((it) => it.lines.map((l) => [String(n += 1), it.group, l.item, l.detail]));
    return buildXlsx([{ name: 'Pending work', title: `OTMS – Pending work for ${name}`, meta: [`Otto Clothing Pvt Ltd · ${dmy(date)}`],
      head: ['S.No', 'Pending', 'Item', 'Details'], rows, types: ['int', 'text', 'text', 'text'] }], { title: `OTMS pending work ${date}` });
  }

  return {
    /** Who gets what today. Nothing is sent. */
    async preview() {
      const today = toIstDate(clock());
      const users = (await db.repo('users').findAll()).filter((u) => !isDeleted(u) && String(u.Status || 'Active') === 'Active' && String(u.Email || '').includes('@'));
      const out = [];
      const entry = users.filter((u) => ENTRY_ROLES.has(String(u.Role).toUpperCase()));
      if (entry.length) {
        const work = await entryWork(today);
        const byMail = new Map();
        for (const u of entry) { const k = u.Email.trim().toLowerCase(); if (!byMail.has(k)) byMail.set(k, []); byMail.get(k).push(u.Display_Name || u.Username); }
        if (work.length) for (const [email, names] of byMail) out.push({ to: email, name: names.length > 1 ? 'Transport data entry team' : names[0], role: 'Data entry', items: work });
      }
      // Approvers are addressed by designation (28 Dec 2026), so nothing changes when a person is replaced.
      const DESIG = { 1: 'Manager – Fleet', 2: 'Sr. Manager – Admin', 3: 'Head – Factory & WH' };
      for (const n of [1, 2, 3]) {
        const id = await setting(`approvalLevel${n}User`);
        const u = users.find((x) => x.User_ID === id);
        if (!u) continue;
        const items = await approverWork(u.User_ID, u.Role);
        if (items.length) out.push({ to: u.Email.trim(), name: DESIG[n], role: 'Approver', items });
      }
      const live = (await setting('digestMode')).toLowerCase() === 'live';
      // Test address: App_Settings "digestTestTo", else the sender itself ("mailFrom").
      return { date: today, mode: live ? 'live' : 'test', testTo: (await setting('digestTestTo')) || testTo || (await setting('mailFrom')), mails: out };
    },

    /**
     * Today's mails, ready to send (28 Dec 2026): the Google Apps Script in the sender's account fetches these at
     * 10:00 and sends them with MailApp. Test mode: every mail goes to the test address.
     */
    async outbox() {
      const p = await this.preview();
      const done = store ? await store.get('digest-sent').catch(() => null) : null;
      const mails = p.mails.map((m) => ({
        to: p.mode === 'live' ? m.to : p.testTo,
        for: m.to,
        name: m.name,
        subject: `OTMS – ${m.items.reduce((s, it) => s + it.lines.length, 0)} pending item(s) – ${dmy(p.date)}${p.mode === 'live' ? '' : ` [test: for ${m.name}]`}`,
        html: html(m.name, m.items, p.mode === 'live' ? null : `${m.name} <${m.to}>`, p.date),
        text: text(m.name, m.items),
        attachment: { name: `OTMS pending work ${p.date}.xlsx`, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', base64: toB64(excel(m.name, m.items, p.date)) },
      }));
      return { date: p.date, mode: p.mode, testTo: p.testTo, alreadySent: Boolean(done && done.date === p.date), mails };
    },

    /** The script reports what it sent; kept for the Storage page and so a second run the same day sends nothing. */
    async reportSent(body = {}) {
      const today = toIstDate(clock());
      const sent = (Array.isArray(body.sent) ? body.sent : []).slice(0, 50).map((x) => ({ to: String(x.to || '').slice(0, 120), ok: Boolean(x.ok), error: x.error ? String(x.error).slice(0, 200) : undefined }));
      const rec = { date: today, at: clock().toISOString(), test: Boolean(body.test), sent };
      if (store && !body.test) await store.put('digest-sent', rec);
      if (store) await store.put('digest-last', rec);
      if (logger) logger.info('digest.sent_by_script', { test: rec.test, mails: sent.length, failed: sent.filter((x) => !x.ok).length });
      return rec;
    },

    async lastSent() { return store ? store.get('digest-last').catch(() => null) : null; },

  };
}

module.exports = { createDigestService };
