'use strict';

const { toIstDate } = require('../../utils/dates');

/**
 * Pending-work mail (27 Dec 2026, approved by the owner): every day at 10:00 IST, one mail to each person who has
 * work pending. Nobody with nothing pending gets a mail.
 *   Data entry (Operator / Supervisor), one mail per address:
 *     - yesterday's missing trip entries (vehicles that ran in the 7 days before but have no trip yesterday)
 *     - bills / duty plans sent back and not yet resent
 *     - last month's bills not yet sent for approval (from the 3rd)
 *     - this week's duty plan not sent to approve
 *   Approvers (Level 1, 2, 3): bills and duty plans waiting at their level.
 * Test mode (the default): every mail goes to the test address, marked with whom it was for.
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
const SITE = 'https://candbotto.github.io/Otto-Transport-Management-System/index.html';

function createDigestService({ db, bills, mailer, clock = () => new Date(), testTo = 'candbotto@propotentia.com', logger = null }) {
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
    const missing = [...ran].filter(([k]) => !done.has(k)).map(([, v]) => v).sort();
    if (missing.length) items.push({ group: `Trips not entered for ${dmy(yesterday)}`, link: 'daily/trips', lines: missing.map((v) => `${v} – ran in the last 7 days, no trip entered`) });

    // 2–4 from the bills
    const lastMonth = addDays(`${today.slice(0, 7)}-01`, -1).slice(0, 7);
    const from = addDays(`${lastMonth}-01`, -62).slice(0, 7);
    const list = (await bills.list({ from, to: today.slice(0, 7) }, { role: 'OPERATOR', userId: 'DIGEST' })).data;
    const back = list.filter((b) => b.stage === 'Rejected');
    if (back.length) items.push({ group: 'Sent back – fix and send again', link: 'bills/status', lines: back.map((b) => `${b.label} ${b.week ? `week of ${dmy(b.month)}` : monthName(b.month)}${b.rejected && b.rejected.reason ? ` – ${b.rejected.by}: ${b.rejected.reason}` : ''}`) });
    if (Number(today.slice(8, 10)) >= 3) {
      const notSent = list.filter((b) => !b.week && b.month === lastMonth && (b.stage === 'None' || !b.stage) && b.entries > 0);
      if (notSent.length) items.push({ group: `${monthName(lastMonth)} bills not sent for approval`, link: 'bills/status', lines: notSent.map((b) => `${b.label} – ${b.entries} entries`) });
    }
    const dow = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7;
    const monday = addDays(today, -dow);
    const plan = list.find((b) => b.week && b.module === 'duties' && b.month === monday);
    if (!plan || plan.stage === 'None' || !plan.stage) items.push({ group: 'Duty plan', link: 'planning/duty-plan', lines: [`Week of ${dmy(monday)} – not sent to approve yet`] });
    return items;
  }

  async function approverWork(userId, role) {
    const n = (await bills.notifications({ userId, role })).data.filter((x) => x.kind === 'waiting');
    return n.length ? [{ group: 'Waiting for your approval', link: 'approvals/bills', lines: n.map((x) => `${x.title.replace(/ is waiting for your approval$/, '')} – ${x.text}`) }] : [];
  }

  function html(name, items, forWhom) {
    const rows = items.map((it) => `
      <tr><td style="padding:10px 0 4px;border-bottom:2px solid #f8a51a;font:bold 15px Cambria,Georgia,serif;color:#0b2014">${esc(it.group)}</td></tr>
      <tr><td style="padding:6px 0 2px"><ul style="margin:0;padding-left:20px;font:14px/1.6 Calibri,Arial,sans-serif;color:#0b2014">${it.lines.slice(0, 40).map((l) => `<li>${esc(l)}</li>`).join('')}${it.lines.length > 40 ? `<li>… and ${it.lines.length - 40} more</li>` : ''}</ul>
        <a href="${SITE}#/${it.link}" style="display:inline-block;margin:6px 0 8px;font:13px Calibri,Arial,sans-serif;color:#b07d18">Open in OTMS ›</a></td></tr>`).join('');
    return `<div style="background:#fafafa;padding:16px"><table role="presentation" style="max-width:620px;margin:auto;background:#fff;border:1px solid #dce2ea;border-radius:10px;padding:18px 22px;border-collapse:separate">
      ${forWhom ? `<tr><td style="background:#fff3dc;padding:8px 10px;border-radius:6px;font:13px Calibri,Arial,sans-serif;color:#b07d18"><b>Test mail</b> – in normal use this goes to ${esc(forWhom)}</td></tr>` : ''}
      <tr><td style="font:bold 20px Cambria,Georgia,serif;color:#0b2014;text-align:center;padding-top:6px">Otto Clothing Pvt Ltd</td></tr>
      <tr><td style="font:14px Cambria,Georgia,serif;color:#5f6b7a;text-align:center;padding-bottom:8px;border-bottom:3px solid #f8a51a">OTMS – pending work</td></tr>
      <tr><td style="padding-top:12px;font:14px Calibri,Arial,sans-serif;color:#0b2014">Dear ${esc(name)},<br>these items are pending in OTMS:</td></tr>
      ${rows}
      <tr><td style="padding-top:14px;font:12px Calibri,Arial,sans-serif;color:#5f6b7a">Sent every day at 10:00 only when something is pending. – OTMS, prepared by C&amp;B Consulting &amp; Beyond</td></tr>
    </table></div>`;
  }
  const text = (name, items) => `Dear ${name},\nthese items are pending in OTMS:\n\n${items.map((it) => `${it.group}\n${it.lines.map((l) => ` - ${l}`).join('\n')}\n${SITE}#/${it.link}`).join('\n\n')}\n`;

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
      const ids = new Set();
      for (const n of [1, 2, 3]) { const id = await setting(`approvalLevel${n}User`); if (id) ids.add(id); }
      for (const u of users.filter((x) => ids.has(x.User_ID))) {
        const items = await approverWork(u.User_ID, u.Role);
        if (items.length) out.push({ to: u.Email.trim(), name: u.Display_Name || u.Username, role: 'Approver', items });
      }
      const live = (await setting('digestMode')).toLowerCase() === 'live';
      return { date: today, mode: live ? 'live' : 'test', testTo: (await setting('digestTestTo')) || testTo, mails: out };
    },

    /** Sends today's mails (test mode: all to the test address). */
    async run({ trigger = 'manual' } = {}) {
      const p = await this.preview();
      const sent = [];
      for (const m of p.mails) {
        const to = p.mode === 'live' ? m.to : p.testTo;
        const subject = `OTMS – ${m.items.reduce((s, it) => s + it.lines.length, 0)} pending item(s) – ${dmy(p.date)}${p.mode === 'live' ? '' : ` [test: for ${m.name}]`}`;
        try {
          await mailer.send({ to, subject, html: html(m.name, m.items, p.mode === 'live' ? null : `${m.name} <${m.to}>`), text: text(m.name, m.items) });
          sent.push({ for: m.to, to, ok: true });
        } catch (err) {
          sent.push({ for: m.to, to, ok: false, error: err.message });
          if (logger) logger.error('digest.send_failed', { error: err, for: m.to });
        }
      }
      if (logger) logger.info('digest.done', { trigger, mode: p.mode, mails: sent.length, failed: sent.filter((s) => !s.ok).length });
      return { date: p.date, mode: p.mode, sent };
    },
  };
}

module.exports = { createDigestService };
