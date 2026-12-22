/**
 * Menu and routes. A menu item only shows if the user's role has its permission.
 * The five masters share one Masters screen with tabs; `pending` modules open
 * a holding page until their phase is built.
 */
export const NAV = [
  { name: 'dashboard', label: 'Dashboard', icon: 'home', perm: 'dashboard:read' },
  // One menu item; Vehicles, Drivers, Routes, Vendors and Fuel cards are tabs inside it.
  { name: 'masters', label: 'Masters', icon: 'database', perm: 'vehicles:read' },
  { section: 'Operations' },
  { name: 'trips', label: 'Trips', icon: 'trip', perm: 'trips:read' },
  { name: 'fuel', label: 'Fuel', icon: 'fuel', perm: 'fuel:read' },
  { name: 'maintenance', label: 'Maintenance', icon: 'wrench', perm: 'maintenance:read' },
  { name: 'fastag', label: 'FASTag', icon: 'tag', perm: 'fastag:read' },
  { name: 'food', label: 'Food allowance', icon: 'food', perm: 'food:read' },
  { name: 'cleaning', label: 'Cleaning', icon: 'clean', perm: 'cleaning:read' },
  { name: 'overtime', label: 'Overtime', icon: 'clock', perm: 'overtime:read', pending: 'Phase 5' },
  { name: 'approvals', label: 'Approvals', icon: 'check', perm: 'approvals:read', pending: 'Phase 4' },
  { name: 'reports', label: 'Reports', icon: 'chart', perm: 'reports:read', pending: 'Phase 6' },
  { section: 'Administration' },
  { name: 'users', label: 'Users', icon: 'users', perm: 'users:read' },
  { name: 'audit', label: 'Audit log', icon: 'shield', perm: 'audit:read', pending: 'Phase 7' },
];

export function buildRoutes() {
  const routes = {
    dashboard: { title: 'Dashboard', perm: 'dashboard:read', view: () => import('./views/dashboard.view.js') },
    users: { title: 'Users', perm: 'users:read', view: () => import('./views/users.view.js') },
    trips: { title: 'Trips', perm: 'trips:read', view: () => import('./views/trips.view.js') },
    fuel: { title: 'Fuel', perm: 'fuel:read', view: () => import('./views/fuel.view.js') },
    maintenance: { title: 'Maintenance', perm: 'maintenance:read', view: () => import('./views/maintenance.view.js') },
    fastag: { title: 'FASTag', perm: 'fastag:read', view: () => import('./views/fastag.view.js') },
    food: { title: 'Food allowance', perm: 'food:read', view: () => import('./views/food.view.js') },
    cleaning: { title: 'Cleaning', perm: 'cleaning:read', view: () => import('./views/cleaning.view.js') },
    'account/password': { title: 'Change password', view: () => import('./views/password.view.js') },
    masters: { title: 'Masters', perm: 'vehicles:read', view: () => import('./views/masters.view.js') },
  };
  // #/masters/vehicles … open the Masters screen on that tab; the old #/vehicles … links still work.
  for (const [key, perm] of [['vehicles', 'vehicles'], ['drivers', 'drivers'], ['routes', 'routes'], ['vendors', 'vendors'], ['fuel-cards', 'fuelCards']]) {
    routes[`masters/${key}`] = { title: 'Masters', perm: `${perm}:read`, view: () => import('./views/masters.view.js') };
    routes[key] = { title: 'Masters', perm: `${perm}:read`, view: async () => ({ render: () => { window.location.replace(`#/masters/${key}`); } }) };
  }
  for (const item of NAV) {
    if (item.pending) {
      routes[item.name] = { title: item.label, perm: item.perm, pending: item.pending, view: () => import('./views/pending.view.js') };
    }
  }
  return routes;
}
