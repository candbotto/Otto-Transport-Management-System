import { h, mount, formatDate, formatNumber, formatDateTime } from '../core/dom.js';
import { api } from '../core/api.js';
import { auth } from '../core/auth.js';
import { tiles, toast } from './expense.parts.js';
import { downloadXlsx } from '../core/xlsx.js';

/**
 * Storage – C&B only (Super Admin and C&B Admin). How full the main and archive Google Sheets are, and the archive:
 * the main sheet keeps this month and the 4 before it; older rows move to the archive sheet automatically on the
 * 1st of each month (or now, with the button). Reports still cover every year – they read the archive too.
 */
const pct = (n) => `${String(n).replace(/\.0$/, '')}%`;
const bar = (share) => h('span', { class: 'bar' }, h('i', { style: { width: `${Math.max(0, Math.min(100, share))}%` } }));
const range = (a, b) => (a ? `${formatDate(a)} – ${formatDate(b)}` : '—');

function sheetTable(s, { archive = false } = {}) {
  if (!s) return h('p', { class: 'note' }, 'The archive Google Sheet is not set up yet.');
  if (s.error) return h('p', { class: 'status error' }, `Could not read the archive sheet: ${s.error}`);
  const max = Math.max(1, ...s.tabs.map((t) => t.cells));
  return h('div', { class: 'tbl-wrap' }, h('table', {},
    h('thead', {}, h('tr', {},
      h('th', {}, 'Tab'), h('th', { class: 'num' }, 'Rows with data'), h('th', {}, archive ? 'Dates in the archive' : 'Dates in the sheet'),
      h('th', { class: 'num' }, 'Grid rows'), h('th', { class: 'num' }, 'Columns'), h('th', { class: 'num' }, 'Cells'), h('th', {}, 'Share'))),
    h('tbody', {},
      ...s.tabs.map((t) => h('tr', {},
        h('td', {}, t.tab),
        h('td', { class: 'num' }, t.dataRows === undefined ? '—' : formatNumber(t.dataRows)),
        h('td', {}, range(t.oldest, t.newest)),
        h('td', { class: 'num' }, formatNumber(t.rows)),
        h('td', { class: 'num' }, formatNumber(t.cols)),
        h('td', { class: 'num' }, formatNumber(t.cells)),
        h('td', { class: 'bar-cell' }, bar((t.cells / max) * 100), ` ${pct(Math.round((t.cells / s.cells) * 1000) / 10)}`))),
      h('tr', { class: 'total' }, h('td', {}, 'Total'), h('td', {}), h('td', {}), h('td', {}), h('td', {}),
        h('td', { class: 'num' }, formatNumber(s.cells)), h('td', {}, `${pct(s.pct)} of 20 million`)))));
}

function planTable(plan) {
  return h('div', { class: 'tbl-wrap' }, h('table', {},
    h('thead', {}, h('tr', {}, h('th', {}, 'Tab'), h('th', { class: 'num' }, 'Rows now'), h('th', { class: 'num' }, 'Will move to archive'),
      h('th', {}, 'Dates that move'), h('th', { class: 'num' }, 'Stay'))),
    h('tbody', {}, ...plan.tabs.map((t) => h('tr', {},
      h('td', {}, t.tab),
      t.error ? h('td', { colspan: 4, class: 'bad' }, t.error) : null,
      ...(t.error ? [] : [
        h('td', { class: 'num' }, formatNumber(t.rows)),
        h('td', { class: 'num' }, h('b', {}, formatNumber(t.toMove))),
        h('td', {}, range(t.oldest, t.newest)),
        h('td', { class: 'num' }, formatNumber(t.rows - t.toMove)),
      ])))),
  ));
}

function lastRunLine(status) {
  const r = status.lastRun;
  if (status.running) return h('p', { class: 'note' }, h('b', {}, 'Archive is running now… '), 'the screens keep working; this page updates when it is done.');
  if (!r) return h('p', { class: 'note' }, 'No archive run since the server last started (runs are also listed in the Archive_Log tab of the archive sheet).');
  const failed = r.results.filter((x) => x.error);
  return h('p', { class: failed.length ? 'note bad' : 'note' },
    `Last run ${formatDateTime(r.at)} (${r.trigger}): ${formatNumber(r.moved)} rows moved, kept from ${formatDate(r.keptFrom)}.`,
    failed.length ? ` Not finished: ${failed.map((x) => `${x.tab} – ${x.error}`).join('; ')}. Nothing was removed from those tabs; the next run finishes them.` : '');
}

export async function render(outlet) {
  const d = await api.get('/api/v1/storage');
  const { main, archive, plan, status } = d;
  const keepLabel = new Date(`${plan.keepFrom}T00:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });

  const top = h('div', { class: 'tiles' });
  tiles(top, [
    ['Main sheet', pct(main.pct), `${formatNumber(main.cells)} of 20,000,000 cells (${pct(main.pctOld)} of the old 10 million limit)`],
    ['Archive sheet', archive && !archive.error ? pct(archive.pct) : '—', archive && !archive.error ? `${formatNumber(archive.cells)} cells` : 'Not set up yet'],
    ['Kept in the main sheet', `From ${keepLabel}`, `This month and the ${plan.keepMonths - 1} before it`],
    ['Waiting to move', formatNumber(plan.total), plan.total ? 'Older rows still in the main sheet' : 'Nothing older than the kept months'],
  ]);

  const canRun = auth.can('storage:manage') && status.configured;
  const runBtn = canRun ? h('button', { class: 'btn primary', type: 'button', disabled: status.running || !plan.total }, status.running ? 'Archive running…' : 'Move old rows now') : null;
  if (runBtn) {
    runBtn.addEventListener('click', async () => {
      if (!window.confirm(`Move ${formatNumber(plan.total)} rows older than ${formatDate(plan.keepFrom)} to the archive sheet?\n\nEach tab is copied first and checked; rows are removed from the main sheet only after every row is safely in the archive. Reports still show them.`)) return;
      runBtn.disabled = true; runBtn.textContent = 'Archive running…';
      try {
        await api.post('/api/v1/storage/archive', { confirm: true });
        toast('Archive started – this page updates when it is done');
        const poll = setInterval(async () => {
          try {
            const s = await api.get('/api/v1/storage/status');
            if (!s.running) {
              clearInterval(poll);
              toast(s.lastRun && s.lastRun.ok ? `Archive done: ${formatNumber(s.lastRun.moved)} rows moved` : 'Archive finished with problems – see the note', s.lastRun && s.lastRun.ok ? undefined : 'bad');
              if (window.location.hash.startsWith('#/storage')) window.dispatchEvent(new HashChangeEvent('hashchange'));
            }
          } catch (err) { clearInterval(poll); }
        }, 5000);
      } catch (err) { toast(err.message, 'bad'); runBtn.disabled = false; runBtn.textContent = 'Move old rows now'; }
    });
  }

  const [healthCard, backups, mailCard] = await Promise.all([healthSection(), backupsCard(), digestCard()]);
  mount(outlet,
    healthCard,
    backups,
    h('section', { class: 'card' },
      h('h2', {}, 'Storage'),
      h('p', { class: 'note' }, 'Google counts every cell of every tab (empty ones too) against a limit of 20 million cells per spreadsheet. Only C&B (Super Admin and C&B Admin) can see this page.'),
      top),
    h('section', { class: 'card' },
      h('div', { class: 'tbl-tools' }, h('h2', { class: 'sec-title' }, 'Archive'), runBtn),
      h('p', { class: 'note' }, `Daily entry, Expenses and the Dashboard work with the main sheet: ${keepLabel} onwards. Older rows move to the archive sheet automatically on the 1st of every month – copied, checked, and only then removed from the main sheet. Reports read both, so any year or financial year can still be reported.`),
      lastRunLine(status),
      status.configured ? planTable(plan) : h('p', { class: 'status error' }, 'The archive sheet is not connected to the server yet (ARCHIVE_SPREADSHEET_ID).')),
    h('section', { class: 'card' }, h('h2', { class: 'sec-title' }, `Main sheet${main.title ? ` – ${main.title}` : ''}`), sheetTable(main)),
    h('section', { class: 'card' }, h('h2', { class: 'sec-title' }, `Archive sheet${archive && archive.title ? ` – ${archive.title}` : ''}`), sheetTable(archive, { archive: true })));
}

/**
 * Daily backups (27 Dec 2026): every tab of the main sheet each night at 23:00 IST, kept 30 days in the server's own
 * storage (apart from Google). Download a day as Excel – one sheet per tab, values exactly as stored.
 */
/** Pending-work mail (27 Dec 2026): who gets a mail at 10:00 today, and a button to send it now. */
async function digestCard() {
  const box = h('section', { class: 'card' }, h('h2', {}, 'Pending-work mail (10:00 daily)'));
  const body = h('div');
  box.appendChild(body);
  async function draw() {
    let p;
    try { p = await api.get('/api/v1/system/digest'); } catch (err) { mount(body, h('p', { class: 'note' }, err.message)); return; }
    const last = await api.get('/api/v1/system/digest/last').catch(() => null);
    const lastLine = last
      ? h('p', { class: `status${last.sent.some((x) => !x.ok) ? ' warn' : ''}` }, `Last sent by the Apps Script${last.test ? ' (test run)' : ''}: ${formatDateTime(last.at)} – ${last.sent.filter((x) => x.ok).length} mail(s) sent${last.sent.some((x) => !x.ok) ? `, ${last.sent.filter((x) => !x.ok).length} failed: ${last.sent.find((x) => !x.ok).error || ''}` : ''}.`)
      : h('p', { class: 'status warn' }, 'Not sent yet – the Google Apps Script in the sender\'s account sends these mails at 10:00 once it is set up.');
    mount(body,
      h('p', { class: 'note' }, p.mode === 'test'
        ? `Test mode: every mail goes to ${p.testTo}, marked with whom it is for. Only people with pending work get a mail.`
        : 'Live: each person gets their own mail. Only people with pending work get a mail.'),
      p.mails.length
        ? h('div', { class: 'tbl-wrap' }, h('table', { class: 'list-cards' },
          h('thead', {}, h('tr', {}, h('th', {}, 'For'), h('th', {}, 'Address'), h('th', {}, 'Pending'))),
          h('tbody', {}, p.mails.map((m) => h('tr', {}, h('td', {}, h('b', {}, m.name), h('div', { class: 's' }, m.role)), h('td', {}, m.to),
            h('td', {}, m.items.map((it) => h('div', {}, `${it.group}: ${it.lines.length}`))))))))
        : h('p', {}, 'Nothing pending today – no mail will be sent.'),
      lastLine);
  }
  await draw();
  return box;
}

async function backupsCard() {
  const r = await api.get('/api/v1/storage/backups').catch(() => ({ enabled: false, list: [] }));
  const kb = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
  const download = async (date, btn) => {
    btn.disabled = true; const label = btn.textContent; btn.textContent = 'Preparing…';
    try {
      const b = await api.get(`/api/v1/storage/backups/${date}`);
      const sheets = Object.entries(b.tabs).map(([name, rows]) => ({
        name, title: `OTMS backup ${formatDate(date)} – ${name}`, meta: [`Taken ${formatDateTime(b.at)} · values exactly as stored in the sheet`],
        head: rows[0] || [], rows: rows.slice(1), types: (rows[0] || []).map(() => 'text'),
      }));
      downloadXlsx(`OTMS backup ${date}.xlsx`, sheets, { title: `OTMS backup ${date}` });
    } catch (err) { toast(err.message, 'bad'); } finally { btn.disabled = false; btn.textContent = label; }
  };
  const runBtn = auth.can('storage:manage') && r.enabled ? h('button', { class: 'btn primary', type: 'button' }, 'Back up now') : null;
  if (runBtn) runBtn.addEventListener('click', async () => {
    runBtn.disabled = true; runBtn.textContent = 'Backing up…';
    try { const m = await api.post('/api/v1/storage/backups', {}); toast(`Backup done: ${m.tabs} tabs, ${formatNumber(m.rows)} rows`); window.dispatchEvent(new HashChangeEvent('hashchange')); } catch (err) { toast(err.message, 'bad'); runBtn.disabled = false; runBtn.textContent = 'Back up now'; }
  });
  const rows = r.list.map((m) => {
    const btn = h('button', { class: 'btn small', type: 'button' }, 'Download Excel');
    btn.addEventListener('click', () => download(m.date, btn));
    return h('tr', {}, h('td', {}, h('b', {}, formatDate(m.date))), h('td', {}, formatDateTime(m.at)), h('td', { class: 'num' }, formatNumber(m.tabs)),
      h('td', { class: 'num' }, formatNumber(m.rows)), h('td', { class: 'num' }, kb(m.bytes)), h('td', {}, m.trigger === 'manual' ? 'By hand' : 'Nightly'), h('td', { class: 'actions' }, btn));
  });
  const last = r.list[0];
  return h('section', { class: 'card' },
    h('div', { class: 'tbl-tools' }, h('h2', { class: 'sec-title grow' }, 'Daily backups'), runBtn),
    h('p', { class: 'note' }, r.enabled
      ? `Every night at 23:00 the server copies every tab of the main sheet – exactly as stored, deleted rows too – and keeps the last ${r.keepDays} days in its own storage, apart from Google. Password and session data are never copied. Download a day as Excel to look at it or to put rows back.`
      : 'Backups run on the live (Cloudflare) server.'),
    last ? h('p', { class: 'status' }, `Last backup: ${formatDateTime(last.at)} – ${formatNumber(last.tabs)} tabs, ${formatNumber(last.rows)} rows.`) : (r.enabled ? h('p', { class: 'status warn' }, 'No backup yet – the first one runs tonight at 23:00, or press "Back up now".') : null),
    rows.length ? h('div', { class: 'tbl-wrap' }, h('table', { class: 'list-cards' },
      h('thead', {}, h('tr', {}, ['Day', 'Taken', 'Tabs', 'Rows', 'Size', 'How', ''].map((x, i) => h('th', { class: [2, 3, 4].includes(i) ? 'num' : null }, x)))),
      h('tbody', {}, rows))) : null);
}

/** System health (27 Dec 2026): errors, Google limits and speed of the last 24 hours, the daily check, last backup. */
async function healthSection() {
  const d = await api.get('/api/v1/system/health').catch(() => null);
  if (!d || !d.enabled) return h('section', { class: 'card' }, h('h2', { class: 'sec-title' }, 'System health'), h('p', { class: 'note' }, 'Shown on the live (Cloudflare) server.'));
  const l = d.last24 || {};
  const sec = (ms) => (ms === null || ms === undefined ? '—' : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);
  const problems = (l.errors || 0) + (l.limits || 0);
  const backupAge = d.backup ? (Date.now() - Date.parse(d.backup.at)) / 3600000 : null;
  const top = h('div', { class: 'tiles' });
  tiles(top, [
    ['Status', problems ? `${problems} problem${problems === 1 ? '' : 's'}` : 'All OK', problems ? 'in the last 24 hours – see below' : 'no errors in the last 24 hours'],
    ['Speed', sec(l.p50), `half the answers within this · 95% within ${sec(l.p95)}`],
    ['Requests (24 h)', formatNumber(l.requests || 0), `${formatNumber(l.slow || 0)} slower than 1.5 s`],
    ['Google limit hits', formatNumber(l.limits || 0), 'Sheets read/write limit per minute'],
    ['Last backup', d.backup ? formatDateTime(d.backup.at) : 'None yet', backupAge !== null && backupAge > 26 ? 'More than a day old!' : d.backup ? `${formatNumber(d.backup.rows)} rows` : 'First one tonight at 23:00'],
    ...(d.docs ? [['Bill documents', `${formatNumber(d.docs.files)} files`, `${(d.docs.bytes / 1048576).toFixed(1)} MB of about 5,000 MB`]] : []),
  ]);
  const daily = d.daily ? h('p', { class: `status${d.daily.ok ? '' : ' error'}` }, h('b', {}, `Daily check ${formatDate(d.daily.date)}: `), d.daily.ok ? 'all OK.' : d.daily.issues.join(' · ')) : null;
  const list = d.recent.length
    ? h('div', { class: 'tbl-wrap' }, h('table', { class: 'list-cards' },
      h('thead', {}, h('tr', {}, ['When', 'What', 'Where', 'Details'].map((x) => h('th', {}, x)))),
      h('tbody', {}, d.recent.map((e) => h('tr', {}, h('td', { class: 'nowrap' }, formatDateTime(e.at)), h('td', {}, h('span', { class: `pill ${e.level === 'error' ? 'bad' : 'warn'}` }, e.what)),
        h('td', {}, [e.method, e.path].filter(Boolean).join(' ') || '—'), h('td', {}, e.detail || '—'))))))
    : h('p', { class: 'note' }, '✓ No errors in the last 24 hours.');
  return h('section', { class: 'card' }, h('h2', { class: 'sec-title' }, 'System health'),
    h('p', { class: 'note' }, `The server records every error, every time Google's limit is reached and how long each answer takes. A check runs every morning at 09:00. Running since ${formatDateTime(d.since)}.`),
    top, daily, speedTable(d.routes), h('h2', { class: 'sec-title' }, 'Errors in the last 24 hours'), list);
}

/** 30 Dec 2026 (audit Phase 6): server time per screen, slowest first (time inside the server, network not included). */
function speedTable(routes) {
  if (!routes || !routes.length) return null;
  const sec = (ms) => (ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${ms} ms`);
  return h('details', { class: 'insights' }, h('summary', {}, h('b', {}, 'Speed per screen (last 24 hours)'), ' – slowest first'),
    h('div', { class: 'tbl-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, ['Request', 'Times', 'Usually', '95% within', 'Slowest'].map((x, i) => h('th', { class: i ? 'num' : '' }, x)))),
      h('tbody', {}, routes.map((r) => h('tr', {}, h('td', {}, r.route), h('td', { class: 'num' }, formatNumber(r.count)),
        h('td', { class: 'num' }, sec(r.p50)), h('td', { class: `num${r.p95 > 1500 ? ' bad' : ''}` }, sec(r.p95)), h('td', { class: 'num' }, sec(r.max))))))),
    h('p', { class: 'note' }, 'Time inside the server, from the request arriving to the answer leaving (Google Sheets reads included, the network to your browser not included).'));
}
