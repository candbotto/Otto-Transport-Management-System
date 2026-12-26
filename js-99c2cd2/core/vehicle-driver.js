import { h, mount, formatDate, formatNumber } from './dom.js';
import { api } from './api.js';

/**
 * Vehicle → driver autofill for the trip, fuel, food allowance and cleaning forms (26 Dec 2026).
 * When a vehicle is picked, asks the server who drove it on that date (from trip entries) or, failing that, who drives
 * it most often, and puts that driver in the form – only while the driver box is empty or still holds an earlier
 * autofill, never over a driver the user chose. A line under the driver says why, with the other regular drivers as
 * one-tap buttons.
 *
 *   wireVehicleDriver({ vehicle, date, driver, emp, hint, drivers, editing })
 *     vehicle, date – the form's vehicle select and date input (date optional: today)
 *     driver        – the driver select (values = Driver_ID)
 *     emp           – optional Employee no input, filled the same way
 *     hint          – an element under the driver box for the message
 *     editing       – true on an existing entry: show the suggestion, change nothing by itself
 */
export async function driverFor(vehicleId, date) {
  if (!vehicleId) return null;
  const q = new URLSearchParams({ vehicle: vehicleId, ...(date ? { date } : {}) });
  return api.get(`/api/v1/vehicle-driver?${q}`).catch(() => null);
}

export function wireVehicleDriver({ vehicle, date = null, driver, emp = null, hint, editing = false }) {
  let auto = ''; // the Driver_ID this helper put in, so a later vehicle change may replace it
  let autoEmp = '';
  let seq = 0;
  let putting = false; // our own change event – any other change is the user's choice
  const has = (id) => [...driver.options].some((o) => o.value === id);
  const put = (d, { force = false } = {}) => {
    if (!d || !has(d.Driver_ID)) return false;
    if (!force && driver.value && driver.value !== auto) return false; // the user's own choice stays
    driver.value = d.Driver_ID; auto = d.Driver_ID;
    putting = true;
    try { driver.dispatchEvent(new Event('change', { bubbles: true })); } finally { putting = false; }
    if (emp && d.Employee_ID && (force || !emp.value || emp.value === autoEmp)) { emp.value = d.Employee_ID; autoEmp = d.Employee_ID; }
    return true;
  };
  const why = (d) => (d.how === 'that day'
    ? `drove it on ${formatDate(d.last)} (${formatNumber(d.trips)} trip${d.trips === 1 ? '' : 's'})`
    : `drives it most – ${formatNumber(d.trips)} trip${d.trips === 1 ? '' : 's'}, last ${formatDate(d.last)}`);
  async function run(fill) {
    const mine = ++seq;
    if (!vehicle.value) { mount(hint); return; }
    const r = await driverFor(vehicle.value, date && date.value);
    if (mine !== seq) return;
    if (!r || !r.driver) { mount(hint, h('span', { class: 's' }, 'No trips of this vehicle yet – pick the driver.')); return; }
    const d = r.driver;
    const filled = fill && !editing ? put(d) : false;
    const chooser = (x) => h('button', { type: 'button', class: 'chip', title: why(x), onclick: () => { put(x, { force: true }); run(false); } }, x.Driver_Name);
    const same = driver.value === d.Driver_ID;
    mount(hint, h('span', { class: 's vd-hint' },
      same ? `${filled ? 'Filled: ' : ''}${d.Driver_Name}${d.Employee_ID ? ` (${d.Employee_ID})` : ''} ${why(d)}.` : ['Suggested: ', chooser(d), ` ${why(d)}.`],
      r.others.length ? [' Others: ', r.others.filter((x) => x.Driver_ID !== driver.value).map(chooser)] : null));
  }
  vehicle.addEventListener('change', () => run(true));
  if (date) date.addEventListener('change', () => run(true));
  driver.addEventListener('change', () => { if (!putting) auto = ''; });
  if (vehicle.value) run(!driver.value);
  return { refresh: () => run(true) };
}
