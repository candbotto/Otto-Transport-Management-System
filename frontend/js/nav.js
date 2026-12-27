/**
 * Menu and routes. A menu item only shows if the user's role can open at least one of its tabs.
 * Related screens are grouped as tabs (like Masters):
 *   Daily entry – Trips · Cleaning checks · Overtime · Accidents
 *   Expenses    – Fuel · Maintenance · FASTag · Food allowance · Tyres · Other expenses
 *   Reports     – Fleet MIS · Alerts · cost reports · Driver scorecard · Budget vs actual · Tyres · Compliance ·
 *                 Budgets · Savings tracker; reports:read = Super Admin and Admin only
 *   Admin       – Users · Audit log · Month lock · Alert settings
 *   Storage     – sheet sizes and the archive; C&B only (Super Admin, C&B Admin)
 */
// If a screen's script cannot be loaded (the site was updated while this page was open), reload the page once
// to pick up the new version instead of showing an error. A second failure within a minute shows the error.
const view = (file, fn = 'render') => () => import(`./views/${file}`).then((m) => m[fn]).catch((err) => {
  let last = 0;
  try { last = Number(sessionStorage.getItem('otms-reloaded-at')) || 0; } catch { /* storage blocked */ }
  if (Date.now() - last > 60000) {
    try { sessionStorage.setItem('otms-reloaded-at', String(Date.now())); } catch { /* storage blocked */ }
    window.location.reload();
    return new Promise(() => {}); // the page is reloading
  }
  throw err;
});

export const GROUPS = {
  daily: {
    title: 'Daily entry',
    tabs: [
      { key: 'trips', label: 'Trips', perm: 'trips:read', load: view('trips.view.js') },
      { key: 'cleaning', label: 'Cleaning checks', perm: 'cleaning:read', load: view('cleaning.view.js') },
      { key: 'cleaning-amount', label: 'Cleaning amount', perm: 'cleaning:read', load: view('cleaning.report.js', 'renderCleaningAmount') },
      { key: 'overtime', label: 'Overtime', perm: 'overtime:read', load: view('overtime.view.js') },
      { key: 'accidents', label: 'Accidents', perm: 'accidents:read', load: view('registers.view.js', 'renderAccidents') },
      { key: 'bus-allocation', label: 'Bus allocation', perm: 'busAllocations:read', load: view('registers.view.js', 'renderBusAllocations') },
      { key: 'duty-plan', label: 'Duty plan', perm: 'duties:read', load: view('duty.view.js') },
    ],
  },
  expenses: {
    title: 'Expenses',
    tabs: [
      { key: 'fuel', label: 'Fuel', perm: 'fuel:read', load: view('fuel.view.js') },
      { key: 'maintenance', label: 'Maintenance', perm: 'maintenance:read', load: view('maintenance.view.js') },
      { key: 'fastag', label: 'FASTag', perm: 'fastag:read', load: view('fastag.view.js') },
      { key: 'food', label: 'Food allowance', perm: 'food:read', load: view('food.view.js') },
      { key: 'food-report', label: 'Food allowance report', perm: 'food:read', load: view('reports.view.js', 'renderFood') },
      { key: 'tyres', label: 'Tyres', perm: 'tyres:read', load: view('registers.view.js', 'renderTyres') },
      { key: 'other', label: 'Other expenses', perm: 'otherExpenses:read', load: view('registers.view.js', 'renderOtherExpenses') },
    ],
  },
  reports: {
    title: 'Reports',
    // Summary first (Fleet MIS, alerts, scorecard, budget, compliance), then the cost reports, then planning registers.
    tabs: [
      { key: 'mis', label: 'Fleet MIS', perm: 'reports:read', load: view('mis.view.js', 'renderMis') },
      { key: 'alerts', label: 'Alerts', perm: 'reports:read', load: view('mis.view.js', 'renderAlerts') },
      { key: 'drivers', label: 'Driver scorecard', perm: 'reports:read', load: view('mis.view.js', 'renderDrivers') },
      { key: 'budget', label: 'Budget vs actual', perm: 'reports:read', load: view('mis.view.js', 'renderBudget') },
      { key: 'compliance', label: 'Compliance', perm: 'reports:read', load: view('mis.view.js', 'renderCompliance') },
      { key: 'costs', label: 'Cost summary', perm: 'reports:read', load: view('reports.view.js', 'renderCosts') },
      { key: 'fuel', label: 'Fuel', perm: 'reports:read', load: view('reports.view.js', 'renderFuel') },
      { key: 'maintenance', label: 'Maintenance', perm: 'reports:read', load: view('reports.view.js', 'renderMaintenance') },
      { key: 'fastag', label: 'FASTag', perm: 'reports:read', load: view('reports.view.js', 'renderFastag') },
      { key: 'overtime', label: 'Overtime', perm: 'reports:read', load: view('reports.view.js', 'renderOvertime') },
      { key: 'tyres', label: 'Tyres', perm: 'reports:read', load: view('mis.view.js', 'renderTyreReport') },
      { key: 'budgets', label: 'Budgets', perm: 'budgets:read', load: view('registers.view.js', 'renderBudgets') },
      { key: 'savings', label: 'Savings tracker', perm: 'savings:read', load: view('registers.view.js', 'renderSavings') },
    ],
  },
  // 27 Dec 2026: three-level approval – monthly bills, overtime entries, maintenance job cards.
  approvals: {
    title: 'Approvals',
    tabs: [
      { key: 'bills', label: 'Monthly bills', perm: 'bills:read', load: view('bills.view.js') },
      { key: 'overtime', label: 'Overtime entries', perm: 'approvals:read', load: view('approvals.view.js') },
      { key: 'maintenance', label: 'Maintenance job cards', perm: 'approvals:read', load: view('approvals.view.js') },
    ],
  },
  admin: {
    title: 'Admin',
    tabs: [
      { key: 'users', label: 'Users', perm: 'users:read', load: view('users.view.js') },
      { key: 'audit', label: 'Audit log', perm: 'audit:read', load: view('audit.view.js') },
      { key: 'locks', label: 'Month lock', perm: 'monthLocks:read', load: view('registers.view.js', 'renderMonthLocks') },
      { key: 'alert-settings', label: 'Alert settings', perm: 'settings:read', load: view('registers.view.js', 'renderSettings') },
    ],
  },
};

const anyTab = (g) => GROUPS[g].tabs.map((t) => t.perm);

export const NAV = [
  { name: 'dashboard', label: 'Dashboard', icon: 'home', perm: 'dashboard:read' },
  { name: 'daily', label: 'Daily entry', icon: 'trip', perms: anyTab('daily') },
  { name: 'expenses', label: 'Expenses', icon: 'fuel', perms: anyTab('expenses') },
  { name: 'masters', label: 'Masters', icon: 'database', perm: 'vehicles:read' },
  { name: 'approvals', label: 'Approvals', icon: 'check', perms: anyTab('approvals') },
  { name: 'reports', label: 'Reports', icon: 'chart', perm: 'reports:read' },
  { name: 'admin', label: 'Admin', icon: 'users', perms: anyTab('admin') },
  // C&B only (Super Admin and C&B Admin): sheet sizes and the archive.
  { name: 'storage', label: 'Storage', icon: 'archive', perm: 'storage:read' },
];

// Old addresses (#/trips, #/fuel …) open the same screen in its group.
const MOVED = {
  trips: 'daily/trips', cleaning: 'daily/cleaning', overtime: 'daily/overtime',
  fuel: 'expenses/fuel', maintenance: 'expenses/maintenance', fastag: 'expenses/fastag', food: 'expenses/food',
  users: 'admin/users', audit: 'admin/audit',
};

export function buildRoutes() {
  const redirect = (to) => async () => ({ render: () => { window.location.replace(`#/${to}`); } });
  const routes = {
    dashboard: { title: 'Dashboard', perm: 'dashboard:read', view: () => import('./views/dashboard.view.js') },
    'account/password': { title: 'Change password', view: () => import('./views/password.view.js') },
    masters: { title: 'Masters', perm: 'vehicles:read', view: () => import('./views/masters.view.js') },
    storage: { title: 'Storage', perm: 'storage:read', view: () => import('./views/storage.view.js') },
  };
  for (const [g, def] of Object.entries(GROUPS)) {
    const perm = def.tabs.map((t) => t.perm);
    routes[g] = { title: def.title, group: g, perms: perm, view: () => import('./views/group.view.js') };
    for (const t of def.tabs) routes[`${g}/${t.key}`] = { title: def.title, group: g, perm: t.perm, view: () => import('./views/group.view.js') };
  }
  for (const [from, to] of Object.entries(MOVED)) routes[from] = { title: '', view: redirect(to) };
  // #/masters/vehicles … open the Masters screen on that tab; the old #/vehicles … links still work.
  for (const [key, perm] of [['vehicles', 'vehicles'], ['drivers', 'drivers'], ['routes', 'routes'], ['vendors', 'vendors'], ['fuel-cards', 'fuelCards']]) {
    routes[`masters/${key}`] = { title: 'Masters', perm: `${perm}:read`, view: () => import('./views/masters.view.js') };
    routes[key] = { title: 'Masters', perm: `${perm}:read`, view: redirect(`masters/${key}`) };
  }
  return routes;
}
