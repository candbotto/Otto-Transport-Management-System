import { h, mount, formatDate, formatNumber } from '../core/dom.js';
import { api } from '../core/api.js';
import { auth } from '../core/auth.js';
import { tiles } from './expense.parts.js';

/**
 * Dashboard – what needs attention today, for everyone. No cost figures here (those are in Reports).
 */
export async function render(outlet) {
  const user = auth.user;
  const d = await api.get('/api/v1/dashboard');
  const t = d.todayStats;
  const m = d.month;
  const monthLabel = new Date(`${m.month}-01T00:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });

  const todayTiles = h('div', { class: 'tiles' });
  tiles(todayTiles, [
    ['Trips entered today', formatNumber(t.trips), `${formatNumber(t.morning)} morning · ${formatNumber(t.evening)} evening`],
    ['Vehicles with a trip today', `${formatNumber(t.vehiclesWithTrip)} / ${formatNumber(t.activeVehicles)}`, t.activeVehicles - t.vehiclesWithTrip > 0 ? `${formatNumber(t.activeVehicles - t.vehiclesWithTrip)} not entered yet` : 'All entered'],
    ['Cleaning checks today', formatNumber(t.cleaningChecks)],
    ['Alerts', formatNumber(d.alerts.length), 'Documents / licences expired or due in 30 days'],
  ]);
  const monthTiles = h('div', { class: 'tiles' });
  tiles(monthTiles, [
    ['Trips', formatNumber(m.trips), `${formatNumber(m.km)} KM · ${formatNumber(m.passengers)} passengers`],
    ['On time', m.onTimePct === null ? '—' : `${m.onTimePct}%`, `${formatNumber(m.onTime)} on time · ${formatNumber(m.late)} late`],
    ['Overloaded trips', formatNumber(m.overloaded), 'More passengers than seats'],
    ['Alcohol check failures', formatNumber(m.alcoholFails), `${formatNumber(m.notEligible)} of ${formatNumber(m.cleaningChecks)} cleaning checks not eligible`],
  ]);

  const quick = [
    auth.can('trips:create') ? h('a', { class: 'btn primary', href: '#/daily/trips' }, 'Enter trips') : null,
    auth.can('cleaning:create') ? h('a', { class: 'btn', href: '#/daily/cleaning' }, 'Cleaning checks') : null,
    auth.can('fuel:create') ? h('a', { class: 'btn', href: '#/expenses/fuel' }, 'Fuel fill') : null,
    auth.can('maintenance:create') ? h('a', { class: 'btn', href: '#/expenses/maintenance' }, 'Maintenance bill') : null,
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
    d.docsMissing ? h('p', { class: 'note' }, `${formatNumber(d.docsMissing)} active vehicles have no insurance / FC / permit / PUC / road tax dates yet – add them in Masters › Vehicles to get these alerts.`) : null);
  const alcohol = h('div', { class: 'card' }, h('h2', {}, 'Alcohol check failures', h('small', {}, ` ${monthLabel}`)),
    d.alcohol.length ? h('div', { class: 'tbl-wrap scroll' }, h('table', {},
      h('thead', {}, h('tr', {}, ['Driver', 'Vehicle', 'Failures', 'Last'].map((x, i) => h('th', { class: i === 2 ? 'num' : null }, x)))),
      h('tbody', {}, d.alcohol.map((x) => h('tr', {}, h('td', {}, h('b', {}, x.Driver_Name)), h('td', {}, x.Vehicle_No || ''), h('td', { class: 'num' }, h('span', { class: 'status-red' }, formatNumber(x.count))), h('td', { class: 'nowrap' }, formatDate(x.last))))))) : h('p', { class: 'empty' }, 'No failures this month.'));

  mount(outlet,
    h('div', { class: 'tbl-tools' }, h('h2', { class: 'sec-title grow' }, `Today · ${formatDate(d.today)}`, h('small', {}, ` Welcome, ${user.displayName}`)), quick),
    todayTiles,
    h('h2', { class: 'sec-title' }, monthLabel),
    monthTiles,
    h('div', { class: 'two-cards' }, alerts, alcohol),
    h('p', { class: 'note' }, 'Operational figures only. Costs are in Reports (Super Admin and Admin).'));
}
