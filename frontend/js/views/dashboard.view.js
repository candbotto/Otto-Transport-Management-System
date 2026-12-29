import { h, mount, formatDate, formatNumber, todayIst } from '../core/dom.js';
import { api } from '../core/api.js';
import { auth } from '../core/auth.js';
import { tiles, toast, filterBar, monthStart, linkParams } from './expense.parts.js';

/**
 * Dashboard – what needs attention today, for everyone. No cost figures here (those are in Reports).
 */
/** Last sync of expiry dates from the Otto Reminder Sheet, with "Sync now" for users who may edit vehicles. */
function syncLine(sync) {
  const when = (iso) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
  const text = h('span', {});
  const show = (x) => {
    if (!x) { text.textContent = 'Dates come from the Otto Reminder Sheet every morning (not synced yet since the server started).'; return; }
    if (!x.ok) { text.textContent = `Reminder sheet sync failed (${when(x.at)}): ${x.message}`; text.className = 'bad'; return; }
    text.className = '';
    const n = (k, w) => `${k} ${w}${k === 1 ? '' : 's'}`;
    text.textContent = `Synced from the Otto Reminder Sheet ${when(x.at)}: ${n(x.vehicles.changed, 'vehicle')} and ${n(x.drivers.changed, 'driver')} updated`
      + `${x.vehicles.notInMaster.length ? ` · not in vehicle master: ${x.vehicles.notInMaster.join(', ')}` : ''}.`;
  };
  show(sync);
  const btn = auth.can('vehicles:update') ? h('button', { class: 'btn small', type: 'button' }, 'Sync now') : null;
  if (btn) {
    btn.addEventListener('click', async () => {
      btn.disabled = true; btn.textContent = 'Syncing…';
      try {
        const x = await api.post('/api/v1/documents/sync', {});
        show(x);
        toast(x.ok ? 'Expiry dates synced from the Otto Reminder Sheet' : x.message, x.ok ? undefined : 'bad');
        if (x.ok && (x.vehicles.changed || x.drivers.changed)) setTimeout(() => window.dispatchEvent(new HashChangeEvent('hashchange')), 800);
      } catch (err) { toast(err.message, 'bad'); } finally { btn.disabled = false; btn.textContent = 'Sync now'; }
    });
  }
  return h('p', { class: 'note sync-line' }, text, ' ', btn);
}

// 29 Dec 2026: date filters – Day (for the "today" tiles) and Period (for the period tiles). Kept while the page is open.
const pick = { day: '', from: '', to: '' };

export async function render(outlet) {
  const user = auth.user;
  const today = todayIst();
  const link = linkParams(); // Ask OTMS: #/dashboard?day=… or ?from=…&to=… – used once, then the link is cleaned
  if (link.day || link.from) {
    pick.day = link.day && link.day !== today ? link.day : '';
    if (link.from) { pick.from = link.from; pick.to = link.to; }
    history.replaceState(null, '', '#/dashboard');
  }
  const day = pick.day || today;
  const from = pick.from === null ? '' : (pick.from || monthStart());
  const to = pick.to === null ? '' : (pick.to || today);
  const q = new URLSearchParams({ day, from: from || '2000-01-01', to: to || today }).toString();
  const entryApprover = auth.can('approvals:approve') && user.role !== 'APPROVER';
  const [d, sync, bills, entryCounts] = await Promise.all([
    api.get(`/api/v1/dashboard?${q}`), api.get('/api/v1/documents/sync').catch(() => null),
    auth.can('bills:read') ? api.get('/api/v1/bills?view=all', { full: true }).catch(() => null) : null,
    entryApprover ? api.get('/api/v1/approvals/count').catch(() => null) : null,
  ]);
  const t = d.todayStats;
  const m = d.month;
  const p = d.period || { from: `${m.month}-01`, to: d.today };
  const [py, pm] = p.from.split('-').map(Number);
  const wholeMonth = p.from.endsWith('-01') && (p.to === new Date(Date.UTC(py, pm, 0)).toISOString().slice(0, 10) || (p.to === today && p.from.slice(0, 7) === today.slice(0, 7)));
  const monthLabel = !from ? 'All dates'
    : wholeMonth ? new Date(`${p.from}T00:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' })
      : `${formatDate(p.from)} – ${formatDate(p.to)}`;
  const isToday = d.today === today;
  const dayWord = isToday ? 'today' : `on ${formatDate(d.today)}`;

  const again = () => render(outlet);
  const dayIn = h('input', { type: 'date', value: day, max: today, 'aria-label': 'Day',
    onchange: (e) => { pick.day = e.target.value && e.target.value !== today ? e.target.value : ''; again(); } });
  const fromIn = h('input', { type: 'date', id: 'f-from', value: from, max: today, 'aria-label': 'From date', onchange: (e) => { pick.from = e.target.value || null; again(); } });
  const toIn = h('input', { type: 'date', id: 'f-to', value: to, max: today, 'aria-label': 'To date', onchange: (e) => { pick.to = e.target.value || null; again(); } });
  const filters = h('div', { class: 'filters' },
    h('label', {}, h('b', {}, 'From '), fromIn), h('label', {}, h('b', {}, 'To '), toIn),
    h('label', { class: 'f-day' }, h('b', {}, 'Day '), dayIn),
    pick.day || pick.from || pick.to ? h('button', { class: 'btn small', type: 'button', onclick: () => { pick.day = ''; pick.from = ''; pick.to = ''; again(); } }, 'Today') : null);
  const bar = h('header', { class: 'filter-bar' }, filterBar(filters, (a, b) => {
    pick.from = a === monthStart() ? '' : (a || null);
    pick.to = b === today ? '' : (b || null);
    again();
  }));

  const todayTiles = h('div', { class: 'tiles' });
  tiles(todayTiles, [
    [`Trips entered ${dayWord}`, formatNumber(t.trips), `${formatNumber(t.morning)} morning · ${formatNumber(t.evening)} evening`],
    [`Vehicles with a trip ${dayWord}`, `${formatNumber(t.vehiclesWithTrip)} / ${formatNumber(t.activeVehicles)}`, t.activeVehicles - t.vehiclesWithTrip > 0 ? `${formatNumber(t.activeVehicles - t.vehiclesWithTrip)} not entered yet` : 'All entered'],
    [`Cleaning checks ${dayWord}`, formatNumber(t.cleaningChecks)],
    ['Alerts', formatNumber(d.alerts.length), 'Documents / licences expired or due in 30 days'],
  ]);
  const monthTiles = h('div', { class: 'tiles' });
  tiles(monthTiles, [
    ['Trips', formatNumber(m.trips), `${formatNumber(m.km)} KM · ${formatNumber(m.passengers)} passengers`],
    ['On time', m.onTimePct === null ? '—' : `${m.onTimePct}%`, `${formatNumber(m.onTime)} on time · ${formatNumber(m.late)} late`],
    ['Overloaded trips', formatNumber(m.overloaded), 'More passengers than seats'],
    ['Alcohol check failures', formatNumber(m.alcoholFails), `${formatNumber(m.notEligible)} of ${formatNumber(m.cleaningChecks)} cleaning checks not eligible`],
  ]);

  // 27 Dec 2026: what each person has to do – bills at my level, entries to approve, bills sent back, vehicles not entered.
  const monthName = (ym) => (/^\d{4}-\d{2}-\d{2}$/.test(ym) ? `week of ${formatDate(ym)}` : new Date(`${ym}-01T00:00:00Z`).toLocaleDateString('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' }));
  const todo = [];
  const mineBills = bills ? bills.data.filter((b) => b.mine) : [];
  if (mineBills.length) todo.push(h('li', {}, h('b', {}, `${mineBills.length} bill${mineBills.length === 1 ? '' : 's'} / duty plan${mineBills.length === 1 ? '' : 's'} waiting for your approval: `), mineBills.slice(0, 6).map((b) => `${b.label} ${monthName(b.month)}`).join(', '), ' ', h('a', { href: '#/approvals/bills' }, 'Review')));
  if (entryCounts && entryCounts.overtime) todo.push(h('li', {}, h('b', {}, `${entryCounts.overtime} overtime entr${entryCounts.overtime === 1 ? 'y' : 'ies'}`), ' to approve ', h('a', { href: '#/approvals/overtime' }, 'Open')));
  if (entryCounts && entryCounts.maintenance) todo.push(h('li', {}, h('b', {}, `${entryCounts.maintenance} maintenance job card${entryCounts.maintenance === 1 ? '' : 's'}`), ' to approve ', h('a', { href: '#/approvals/maintenance' }, 'Open')));
  const sentBack = bills && auth.can('bills:create') ? bills.data.filter((b) => b.stage === 'Rejected') : [];
  if (sentBack.length) todo.push(h('li', {}, h('span', { class: 'pill bad' }, 'Sent back'), ' ', sentBack.slice(0, 6).map((b) => `${b.label} ${monthName(b.month)}${b.rejected ? ` (${b.rejected.reason})` : ''}`).join('; '), ' – fix and send again ', h('a', { href: '#/bills/status' }, 'Open')));
  const lastMonth = (() => { const [y, m] = today.split('-').map(Number); return new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7); })();
  const unsent = bills && auth.can('bills:create') && Number(today.slice(8, 10)) >= 3 ? bills.data.filter((b) => b.month === lastMonth && b.stage === 'None' && b.entries) : [];
  if (unsent.length) todo.push(h('li', {}, h('b', {}, `${monthName(lastMonth)} bills not sent yet: `), unsent.map((b) => b.label).join(', '), ' ', h('a', { href: '#/bills/status' }, 'Send')));
  if (auth.can('trips:create') && t.missingToday && t.missingToday.length) todo.push(h('li', {}, h('b', {}, `${t.missingToday.length} vehicle${t.missingToday.length === 1 ? '' : 's'} with no trip entered ${dayWord} `), h('span', { class: 's' }, '(ran in the last 7 days): '), t.missingToday.slice(0, 20).join(', '), t.missingToday.length > 20 ? ' …' : ''));
  const todoCard = todo.length ? h('div', { class: 'card todo-card' }, h('h2', {}, 'Waiting for you'), h('ul', { class: 'todo-list' }, todo)) : null;

  const quick = [
    auth.can('trips:create') ? h('a', { class: 'btn primary', href: '#/daily/trips' }, 'Enter trips') : null,
    auth.can('cleaning:create') ? h('a', { class: 'btn', href: '#/daily/cleaning' }, 'Cleaning checks') : null,
    auth.can('fuel:create') ? h('a', { class: 'btn', href: '#/daily/fuel' }, 'Fuel fill') : null,
    auth.can('maintenance:create') ? h('a', { class: 'btn', href: '#/daily/maintenance' }, 'Maintenance bill') : null,
    auth.can('reports:read') ? h('a', { class: 'btn', href: '#/reports/costs' }, 'Cost reports') : null,
  ];

  const alertRow = (a) => h('tr', {},
    h('td', {}, a.days < 0 ? h('span', { class: 'status-red' }, 'Expired') : h('span', { class: 'pill warn' }, `${a.days} day${a.days === 1 ? '' : 's'} left`)),
    h('td', {}, a.what), h('td', {}, h('b', {}, a.name)), h('td', { class: 'nowrap' }, formatDate(a.date)));
  const alerts = h('div', { class: 'card' }, h('h2', {}, 'Documents and licences', h('small', {}, ' expired or due in the next 30 days')),
    d.alerts.length ? h('div', { class: 'tbl-wrap scroll' }, h('table', {},
      h('thead', {}, h('tr', {}, ['Status', 'Document', 'Vehicle / driver', 'Expiry'].map((x) => h('th', {}, x)))),
      h('tbody', {}, (() => {
        const due = d.alerts.filter((a) => a.days >= 0); const expired = d.alerts.filter((a) => a.days < 0);
        return [
          due.length ? h('tr', { class: 'sub' }, h('td', { colspan: 4 }, h('b', {}, `Due in the next 30 days – ${formatNumber(due.length)}`))) : null, due.map(alertRow),
          expired.length ? h('tr', { class: 'sub' }, h('td', { colspan: 4 }, h('b', {}, `Expired – ${formatNumber(expired.length)}`))) : null, expired.map(alertRow),
        ];
      })()))) : h('p', { class: 'empty' }, 'Nothing expired or due soon.'),
    d.docsMissing ? h('p', { class: 'note' }, `${formatNumber(d.docsMissing)} active vehicles have no insurance / FC / permit / PUC / road tax dates yet – add them in Masters › Vehicles to get these alerts.`) : null,
    syncLine(sync));
  const alcohol = h('div', { class: 'card' }, h('h2', {}, 'Alcohol check failures', h('small', {}, ` ${monthLabel}`)),
    d.alcohol.length ? h('div', { class: 'tbl-wrap scroll' }, h('table', {},
      h('thead', {}, h('tr', {}, ['Driver', 'Vehicle', 'Failures', 'Last'].map((x, i) => h('th', { class: i === 2 ? 'num' : null }, x)))),
      h('tbody', {}, d.alcohol.map((x) => h('tr', {}, h('td', {}, h('b', {}, x.Driver_Name)), h('td', {}, x.Vehicle_No || ''), h('td', { class: 'num' }, h('span', { class: 'status-red' }, formatNumber(x.count))), h('td', { class: 'nowrap' }, formatDate(x.last))))))) : h('p', { class: 'empty' }, `No failures in ${monthLabel === 'All dates' ? 'any period' : monthLabel}.`));

  mount(outlet,
    h('div', { class: 'tbl-tools' }, h('h2', { class: 'sec-title grow' }, `${isToday ? 'Today' : 'Day'} · ${formatDate(d.today)}`, h('small', {}, ` Welcome, ${user.displayName}`)), quick),
    bar,
    todoCard,
    todayTiles,
    h('h2', { class: 'sec-title' }, monthLabel),
    monthTiles,
    h('div', { class: 'two-cards' }, alerts, alcohol),
    h('p', { class: 'note' }, 'Operational figures only. Costs are in Reports (Super Admin and Admin).'));
}
