import { h, mount, formatDate, formatNumber, formatDateTime } from '../core/dom.js';
import { api } from '../core/api.js';
import { auth } from '../core/auth.js';
import { tiles, toast } from './expense.parts.js';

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

  mount(outlet,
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
