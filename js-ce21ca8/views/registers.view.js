import { render as renderMaster } from './master.view.js';

/**
 * Fleet MIS registers on the same screen as the masters (list, search, pager, add / edit, delete for Admin, CSV):
 *   Daily entry › Accidents · Expenses › Tyres, Other expenses · Reports › Budgets, Savings tracker ·
 *   Admin › Month lock, Alert settings. The server checks every permission.
 */
const screen = (key) => (outlet) => renderMaster(outlet, { route: { master: key } });
export const renderOtherExpenses = screen('other-expenses');
export const renderTyres = screen('tyres');
export const renderAccidents = screen('accidents');
export const renderBudgets = screen('budgets');
export const renderSavings = screen('savings');
export const renderMonthLocks = screen('month-locks');
export const renderSettings = screen('settings');
export const renderBusAllocations = screen('bus-allocations');
