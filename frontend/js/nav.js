/**
 * Menu and routes. A menu item only shows if the user's role can open at least one of its tabs.
 * Related screens are grouped as tabs (like Masters):
 *   Daily Entry    – Trips · Fuel · FASTag · Maintenance · Food allowance · Cleaning · Overtime · Other expenses
 *   Monthly Bills  – Bills (send / status) · Cleaning amount · Food allowance · Overtime payment · Tyres
 *   Approvals      – Monthly bills · Overtime entries · Maintenance job cards
 *   Fleet Planning – Duty plan · Bus allocation  (Other expenses in Daily Entry, Tyres in Monthly Bills, Accidents in Reports)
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
  // 27 Dec 2026 (approved by the owner): Daily Entry holds only the 7 data entry modules.
  daily: {
    title: 'Daily Entry',
    tabs: [
      { key: 'trips', label: 'Trips', perm: 'trips:read', load: view('trips.view.js') },
      { key: 'fuel', label: 'Fuel', perm: 'fuel:read', load: view('fuel.view.js') },
      { key: 'fastag', label: 'FASTag', perm: 'fastag:read', load: view('fastag.view.js') },
      { key: 'maintenance', label: 'Maintenance', perm: 'maintenance:read', load: view('maintenance.view.js') },
      { key: 'food', label: 'Food allowance', perm: 'food:read', load: view('food.view.js') },
      { key: 'cleaning', label: 'Cleaning', perm: 'cleaning:read', load: view('cleaning.view.js') },
      { key: 'overtime', label: 'Overtime', perm: 'overtime:read', load: view('overtime.view.js') },
      { key: 'other', label: 'Other expenses', perm: 'otherExpenses:read', load: view('registers.view.js', 'renderOtherExpenses') },
    ],
  },
  // Monthly bill of each module (send for approval, status) and the payment sheets.
  bills: {
    title: 'Monthly Bills',
    tabs: [
      { key: 'status', label: 'Bills', perm: 'bills:create', load: view('bills.view.js') },
      { key: 'cleaning-amount', label: 'Cleaning amount', perm: 'cleaning:read', load: view('cleaning.report.js', 'renderCleaningAmount') },
      { key: 'food', label: 'Food allowance', perm: 'food:read', load: view('reports.view.js', 'renderFood') },
      { key: 'overtime', label: 'Overtime payment', perm: 'overtime:read', load: view('payments.view.js', 'renderOvertimePayment') },
      { key: 'tyres', label: 'Tyres', perm: 'tyres:read', load: view('registers.view.js', 'renderTyres') },
    ],
  },
  planning: {
    title: 'Fleet Planning',
    tabs: [
      { key: 'duty-plan', label: 'Duty plan', perm: 'duties:read', load: view('duty.view.js') },
      { key: 'bus-allocation', label: 'Bus allocation', perm: 'busAllocations:read', load: view('registers.view.js', 'renderBusAllocations') },
      // 29 Dec 2026: bus breakdown / alternate bus SMS (OpenSMS gateway)
      { key: 'breakdown-sms', label: 'Breakdown SMS', perm: 'sms:create', load: view('sms.view.js', 'renderBreakdown') },
      { key: 'sms-history', label: 'SMS history', perm: 'sms:read', load: view('sms.view.js', 'renderSmsHistory') },
    ],
  },
  reports: {
    title: 'Reports',
    // Three parts (27 Dec 2026): Management · Cost · Drivers & compliance. Super Admin, C&B Admin and Admin only.
    tabs: [
      { key: 'mis', label: 'Fleet MIS', part: 'Management', perm: 'reports:read', load: view('mis.view.js', 'renderMis') },
      { key: 'alerts', label: 'Alerts', part: 'Management', perm: 'reports:read', load: view('mis.view.js', 'renderAlerts') },
      { key: 'tracking', label: 'Entry tracking', part: 'Management', perm: 'reports:read', load: view('tracking.view.js', 'renderTracking') },
      { key: 'budget', label: 'Budget vs actual', part: 'Management', perm: 'reports:read', load: view('mis.view.js', 'renderBudget') },
      { key: 'budgets', label: 'Budgets', part: 'Management', perm: 'budgets:read', load: view('registers.view.js', 'renderBudgets') },
      { key: 'savings', label: 'Savings tracker', part: 'Management', perm: 'savings:read', load: view('registers.view.js', 'renderSavings') },
      { key: 'costs', label: 'Cost summary', part: 'Cost', perm: 'reports:read', load: view('reports.view.js', 'renderCosts') },
      { key: 'fuel', label: 'Fuel', part: 'Cost', perm: 'reports:read', load: view('reports.view.js', 'renderFuel') },
      { key: 'maintenance', label: 'Maintenance', part: 'Cost', perm: 'reports:read', load: view('reports.view.js', 'renderMaintenance') },
      { key: 'fastag', label: 'FASTag', part: 'Cost', perm: 'reports:read', load: view('reports.view.js', 'renderFastag') },
      { key: 'overtime', label: 'Overtime', part: 'Cost', perm: 'reports:read', load: view('reports.view.js', 'renderOvertime') },
      { key: 'tyres', label: 'Tyres', part: 'Cost', perm: 'reports:read', load: view('mis.view.js', 'renderTyreReport') },
      { key: 'drivers', label: 'Driver scorecard', part: 'Drivers & compliance', perm: 'reports:read', load: view('mis.view.js', 'renderDrivers') },
      { key: 'compliance', label: 'Compliance', part: 'Drivers & compliance', perm: 'reports:read', load: view('mis.view.js', 'renderCompliance') },
      { key: 'accidents', label: 'Accidents', part: 'Drivers & compliance', perm: 'accidents:read', load: view('registers.view.js', 'renderAccidents') },
    ],
  },
  // 27 Dec 2026: three-level approval – monthly bills, overtime entries, maintenance job cards.
  approvals: {
    title: 'Approvals',
    tabs: [
      { key: 'bills', label: 'Bills & duty plans', perm: 'bills:approve', load: view('bills.view.js') },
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
      { key: 'cleanup', label: 'Data clean-up', perm: 'cleanup:read', load: view('cleanup.view.js') },
      { key: 'sms-setup', label: 'SMS setup', perm: 'sms:manage', load: view('sms.view.js', 'renderSmsSetup') },
    ],
  },
};

// 30 Dec 2026: a small icon before each tab label (group/key → icon name in core/dom.js).
export const TAB_ICONS = {
  daily: { trips: 'bus', fuel: 'fuel', fastag: 'tag', maintenance: 'wrench', food: 'food', cleaning: 'broom', overtime: 'clock', other: 'rupee' },
  bills: { status: 'doc', 'cleaning-amount': 'broom', food: 'food', overtime: 'clock', tyres: 'tyre' },
  planning: { 'duty-plan': 'calendar', 'bus-allocation': 'bus', 'breakdown-sms': 'sms', 'sms-history': 'sms' },
  reports: { mis: 'chart', alerts: 'alert', tracking: 'check', budget: 'budget', budgets: 'budget', savings: 'savings', costs: 'rupee', fuel: 'fuel', maintenance: 'wrench', fastag: 'tag', overtime: 'clock', tyres: 'tyre', drivers: 'user', compliance: 'shield', accidents: 'alert' },
  approvals: { bills: 'doc', overtime: 'clock', maintenance: 'wrench' },
  admin: { users: 'users', audit: 'doc', locks: 'lock', 'alert-settings': 'settings', cleanup: 'broom', 'sms-setup': 'sms' },
};
TAB_ICONS.masters = { vehicles: 'bus', drivers: 'user', routes: 'route', vendors: 'store', 'fuel-cards': 'card' };

const anyTab = (g) => GROUPS[g].tabs.map((t) => t.perm);

export const NAV = [
  { name: 'dashboard', label: 'Dashboard', icon: 'home', perm: 'dashboard:read' },
  { name: 'daily', label: 'Daily Entry', icon: 'trip', perms: anyTab('daily') },
  { name: 'bills', label: 'Monthly Bills', icon: 'card', perms: anyTab('bills') },
  { name: 'approvals', label: 'Approvals', icon: 'check', perms: anyTab('approvals') },
  { name: 'planning', label: 'Fleet Planning', icon: 'route', perms: anyTab('planning') },
  { name: 'reports', label: 'Reports', icon: 'chart', perm: 'reports:read' },
  { name: 'masters', label: 'Masters', icon: 'database', perm: 'vehicles:read' },
  { name: 'admin', label: 'Admin', icon: 'users', perms: anyTab('admin') },
  // C&B only (Super Admin and C&B Admin): sheet sizes and the archive.
  { name: 'storage', label: 'Storage', icon: 'archive', perm: 'storage:read' },
];

// Old addresses (#/trips, #/fuel …) open the same screen in its group.
const MOVED = {
  trips: 'daily/trips', cleaning: 'daily/cleaning', overtime: 'daily/overtime',
  fuel: 'daily/fuel', maintenance: 'daily/maintenance', fastag: 'daily/fastag', food: 'daily/food',
  users: 'admin/users', audit: 'admin/audit',
  // 27 Dec 2026 menu: Expenses is gone; screens moved to Daily Entry, Monthly Bills, Fleet Planning and Registers.
  expenses: 'daily/fuel', 'expenses/fuel': 'daily/fuel', 'expenses/maintenance': 'daily/maintenance', 'expenses/fastag': 'daily/fastag',
  'expenses/food': 'daily/food', 'expenses/food-report': 'bills/food', 'expenses/tyres': 'bills/tyres', 'expenses/other': 'daily/other',
  'daily/cleaning-amount': 'bills/cleaning-amount', 'daily/accidents': 'reports/accidents', 'daily/bus-allocation': 'planning/bus-allocation',
  // 27 Dec 2026: Registers removed – Other expenses → Daily Entry, Tyres → Monthly Bills, Accidents → Reports.
  registers: 'daily/other', 'registers/other': 'daily/other', 'registers/tyres': 'bills/tyres', 'registers/accidents': 'reports/accidents',
  'daily/duty-plan': 'planning/duty-plan',
};

export function buildRoutes() {
  const redirect = (to) => async () => ({ render: () => { window.location.replace(`#/${to}`); } });
  const routes = {
    dashboard: { title: 'Dashboard', perm: 'dashboard:read', view: () => import('./views/dashboard.view.js') },
    'account/password': { title: 'Change password', view: () => import('./views/password.view.js') },
    help: { title: 'User guide', view: () => import('./views/help.view.js') },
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
