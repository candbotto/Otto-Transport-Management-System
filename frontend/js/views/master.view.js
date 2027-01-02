import { h, mount, clear, toast, formatDate, formatNumber, todayIst } from '../core/dom.js';
import { api } from '../core/api.js';
import { auth } from '../core/auth.js';
import { dialog, confirmDialog } from '../core/dialog.js';
import { PAGE_SIZE } from '../config.js';
import { MASTER_SCREENS } from '../masters.js';
import { downloadCsv } from './expense.parts.js';
import { printTable, FLEET_PLAN_DESIG } from './report.out.js';
import { inrShort, inrFull } from '../core/charts.js';
import { experience, toIso } from '../core/dates.js';
import { isAdminRole } from '../core/export.js';
import { cbPanel } from '../core/insight.js';

const DAY = 24 * 3600 * 1000;

/** Valid / Expiring (≤30 days) / Expired for an expiry date. */
function expiryState(ymd) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(ymd || ''))) return null;
  const days = Math.round((Date.parse(`${ymd}T00:00:00Z`) - Date.parse(`${todayIst()}T00:00:00Z`)) / DAY);
  if (days < 0) return { key: 'expired', pill: 'bad', text: 'Expired' };
  if (days <= 30) return { key: 'soon', pill: 'warn', text: `${days} day${days === 1 ? '' : 's'} left` };
  return { key: 'valid', pill: 'good', text: 'Valid' };
}

function csvCell(v) {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // stop spreadsheet formulas
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** One screen for every master: list, search, filters, pager, add/edit/delete, CSV. */
export async function render(outlet, { route }) {
  const base = MASTER_SCREENS[route.master];
  // 29 Dec 2026: cost fields (vehicle EMI / insurance cost, driver salary) only for Super Admin and Admin – the server
  // leaves them out for everyone else too.
  const showCost = isAdminRole();
  const cfg = { ...base, fields: base.fields.filter((f) => !f.cost || showCost), columns: base.columns.filter((c) => !c.cost || showCost) };
  const can = {
    create: auth.can(`${cfg.perm}:create`),
    update: auth.can(`${cfg.perm}:update`),
    delete: auth.can(`${cfg.perm}:delete`),
  };
  const needsVehicles = cfg.fields.some((f) => f.type === 'vehicle');
  const needsDrivers = cfg.fields.some((f) => f.type === 'driver');
  const needsRoutes = cfg.fields.some((f) => f.type === 'route');
  const [rows, vehicles, drivers, routes] = await Promise.all([
    api.get(`/api/v1/${cfg.path}`),
    needsVehicles ? api.get('/api/v1/vehicles?active=1').catch(() => []) : Promise.resolve([]),
    needsDrivers ? api.get('/api/v1/drivers?active=1').catch(() => []) : Promise.resolve([]),
    needsRoutes ? api.get('/api/v1/routes?active=1').catch(() => []) : Promise.resolve([]),
  ]);
  // Registers with a date (expenses, accidents) list the newest first.
  const order = (list) => (cfg.newestFirst ? list.slice().sort((a, b) => String(b[cfg.newestFirst] || '').localeCompare(String(a[cfg.newestFirst] || '')) || String(b[cfg.idField]).localeCompare(String(a[cfg.idField]), 'en', { numeric: true })) : list);
  const linkQ = new URLSearchParams(window.location.hash.split('?')[1] || '').get('q') || ''; // Ask OTMS: open on one vehicle
  const state = { rows: order(rows), q: linkQ.toLowerCase().trim(), status: '', expiry: '', page: 1 };

  const reload = async () => { state.rows = order(await api.get(`/api/v1/${cfg.path}`)); draw(); };

  // ---------- toolbar ----------
  const search = h('input', { type: 'search', value: linkQ, placeholder: `Search ${cfg.title.toLowerCase()}`, 'aria-label': `Search ${cfg.title}`,
    oninput: (e) => { state.q = e.target.value.toLowerCase().trim(); state.page = 1; draw(); } });
  const statusSel = h('select', { 'aria-label': 'Filter by status', onchange: (e) => { state.status = e.target.value; state.page = 1; draw(); } },
    h('option', { value: '' }, 'All statuses'), h('option', { value: 'Active' }, 'Active'), h('option', { value: 'Inactive' }, 'Inactive'));
  const expirySel = cfg.expiry ? h('select', { 'aria-label': `Filter by ${cfg.expiry.label.toLowerCase()} expiry`, onchange: (e) => { state.expiry = e.target.value; state.page = 1; draw(); } },
    h('option', { value: '' }, `${cfg.expiry.label}: any`),
    h('option', { value: 'expired' }, `${cfg.expiry.label}: expired`),
    h('option', { value: 'soon' }, `${cfg.expiry.label}: expiring in 30 days`),
    h('option', { value: 'missing' }, `${cfg.expiry.label}: no date`)) : null;

  const tiles = h('div', { class: 'tiles' });
  const cbBox = h('div'); // 29 Dec 2026: C&B view on the Reports registers (Budgets, Savings, Accidents) – costs, so Admin only
  const tbody = h('tbody');
  const pager = h('div', { class: 'pager' });

  function filtered() {
    return state.rows.filter((r) => {
      if (state.status && r.Status !== state.status) return false;
      if (state.expiry) {
        const st = expiryState(r[cfg.expiry.key]);
        if (state.expiry === 'missing' ? st !== null : (!st || st.key !== state.expiry)) return false;
      }
      if (!state.q) return true;
      return Object.values(r).some((v) => String(v ?? '').toLowerCase().includes(state.q));
    });
  }

  function drawTiles() {
    if (cfg.insight && showCost) mount(cbBox, cbPanel(cfg.insight(state.rows, todayIst())));
    const active = state.rows.filter((r) => r.Status !== 'Inactive').length;
    const items = cfg.noStatus ? [['Total', state.rows.length]] : [
      ['Total', state.rows.length], ['Active', active], ['Inactive', state.rows.length - active],
    ];
    // Registers can count by a status-like field (e.g. Claim status, Saving status) and add up amounts (Admin-only registers).
    for (const [label, test] of cfg.countTiles || []) items.push([label, state.rows.filter(test).length]);
    for (const [label, key] of cfg.sumTiles || []) items.push([label, state.rows.reduce((t, r) => t + (Number(r[key]) || 0), 0), null, true]);
    if (cfg.expiry) {
      const act = state.rows.filter((r) => r.Status !== 'Inactive');
      items.push([`${cfg.expiry.label} expired`, act.filter((r) => (expiryState(r[cfg.expiry.key]) || {}).key === 'expired').length, 'bad']);
      items.push([`Expiring ≤ 30 days`, act.filter((r) => (expiryState(r[cfg.expiry.key]) || {}).key === 'soon').length, 'warn']);
    }
    mount(tiles, items.map(([k, v, tone, isMoney]) => h('div', { class: 'tile' },
      h('div', { class: 'k' }, k), h('div', { class: `v${tone && v ? ` tone-${tone}` : ''}`, title: isMoney ? inrFull(v) : null }, isMoney ? inrShort(v) : formatNumber(v)))));
  }

  function cell(c, r) {
    const v = r[c.key];
    if (c.status) return h('td', {}, h('span', { class: `pill ${v === 'Inactive' ? 'muted' : 'good'}` }, v || '—'));
    if (c.date) {
      const st = c.expiry ? expiryState(v) : null;
      const sub = c.sub ? c.sub(r) : '';
      return h('td', {}, formatDate(toIso(v) || v), st ? h('div', {}, h('span', { class: `pill ${st.pill}` }, st.text)) : null, sub ? h('div', { class: 's' }, sub) : null);
    }
    if (c.num) return h('td', { class: 'num' }, v === '' || v === undefined || v === null ? '' : `${formatNumber(v)}${c.suffix || ''}`);
    if (c.money) return h('td', { class: 'num' }, v === '' || v === undefined || v === null ? '' : inrFull(v));
    if (c.calc === 'experience') return h('td', {}, experience(v));
    if (c.pill) return h('td', {}, v ? h('span', { class: `pill ${c.pill(v)}` }, v) : '—');
    return h('td', {}, c.strong ? h('b', {}, v ?? '') : (v ?? ''));
  }

  function draw() {
    drawTiles();
    const list = filtered();
    const pages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
    state.page = Math.min(state.page, pages);
    const slice = list.slice((state.page - 1) * PAGE_SIZE, state.page * PAGE_SIZE);
    const actions = can.update || can.delete;
    clear(tbody);
    if (!slice.length) {
      tbody.appendChild(h('tr', {}, h('td', { colspan: cfg.columns.length + (actions ? 1 : 0), class: 'empty' },
        state.rows.length ? `No ${cfg.title.toLowerCase()} match these filters.` : `No ${cfg.title.toLowerCase()} yet.`)));
    }
    for (const r of slice) {
      tbody.appendChild(h('tr', {}, cfg.columns.map((c) => cell(c, r)),
        actions ? h('td', { class: 'actions' },
          can.update ? h('button', { class: 'btn small', onclick: () => openForm(r) }, 'Edit') : null,
          can.delete ? h('button', { class: 'btn small', onclick: () => remove(r) }, 'Delete') : null) : null));
    }
    const shown = (n) => `${n} ${n === 1 ? cfg.singular : cfg.title.toLowerCase()}`;
    mount(pager,
      h('span', { class: 'info' }, `${shown(list.length)} · Page ${state.page} of ${pages}`),
      h('button', { disabled: state.page === 1, onclick: () => { state.page -= 1; draw(); } }, 'Previous'),
      pageButtons(pages).map((p) => (p === '…' ? h('span', { class: 'gap' }, '…')
        : h('button', { class: state.page === p ? 'on' : '', onclick: () => { state.page = p; draw(); } }, String(p)))),
      h('button', { disabled: state.page === pages, onclick: () => { state.page += 1; draw(); } }, 'Next'));
  }

  function pageButtons(pages) {
    if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1);
    const p = state.page;
    const set = new Set([1, pages, p - 1, p, p + 1].filter((x) => x >= 1 && x <= pages));
    const out = [];
    [...set].sort((a, b) => a - b).forEach((x, i, arr) => { if (i && x - arr[i - 1] > 1) out.push('…'); out.push(x); });
    return out;
  }

  // ---------- add / edit ----------
  function suggestions(key) {
    return [...new Set(state.rows.map((r) => String(r[key] || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  }

  function openForm(record) {
    const editing = Boolean(record);
    const inputs = {};
    const errs = {};
    const body = cfg.fields.map((f) => {
      const id = `m-${f.key}`;
      const value = editing ? (record[f.key] ?? '') : (f.type === 'status' ? 'Active' : (f.default ?? (f.type === 'date' && f.today ? todayIst() : '')));
      let input;
      if (f.type === 'status') {
        input = h('select', { id }, ['Active', 'Inactive'].map((s) => h('option', { value: s, selected: value === s }, s)));
      } else if (f.type === 'vehicle') {
        const opts = f.busOnly ? vehicles.filter((v) => String(v.Vehicle_Type || '').toLowerCase() === 'bus') : vehicles.slice();
        if (editing && value && !opts.some((v) => v.Vehicle_ID === value)) opts.unshift({ Vehicle_ID: value, Vehicle_No: `${record.Vehicle_No || value} (inactive)` });
        input = h('select', { id }, h('option', { value: '' }, f.required ? '— Choose a vehicle —' : '— Not linked —'),
          opts.map((v) => h('option', { value: v.Vehicle_ID, selected: value === v.Vehicle_ID }, `${v.Vehicle_No} (${v.Vehicle_ID})`)));
      } else if (f.type === 'route') {
        const opts = routes.slice();
        if (editing && value && !opts.some((r) => r.Route_ID === value)) opts.unshift({ Route_ID: value, Route_Name: `${record.Route_Name || value} (inactive)` });
        input = h('select', { id }, h('option', { value: '' }, '— Choose a route —'),
          opts.map((r) => h('option', { value: r.Route_ID, selected: value === r.Route_ID }, r.Route_Name)));
      } else if (f.type === 'driver') {
        const opts = drivers.slice();
        if (editing && value && !opts.some((d) => d.Driver_ID === value)) opts.unshift({ Driver_ID: value, Driver_Name: `${record.Driver_Name || value} (inactive)` });
        input = h('select', { id }, h('option', { value: '' }, '— Not linked —'),
          opts.map((d) => h('option', { value: d.Driver_ID, selected: value === d.Driver_ID }, d.Driver_Name)));
      } else if (f.type === 'auto') {
        // Read-only: filled from another field's record (e.g. driver → Emp ID); the server saves it the same way.
        input = h('input', { id, value: String(value), readonly: true, tabindex: -1, autocomplete: 'off' });
      } else if (f.type === 'choice') {
        const cur = String(value).trim().toLowerCase(); // "OWN" typed in the sheet selects "Own"
        input = h('select', { id }, h('option', { value: '', selected: !value }, 'Not set'),
          f.values.map((s) => h('option', { value: s, selected: cur === s.toLowerCase() }, s)));
      } else if (f.type === 'textarea') {
        input = h('textarea', { id, rows: 2, maxlength: f.max }, String(value));
      } else {
        const list = f.type === 'suggest' ? `dl-${f.key}` : null;
        input = h('input', {
          id, value: f.type === 'date' ? (toIso(value) || String(value)) : String(value), maxlength: f.max, list,
          type: f.type === 'number' ? 'number' : f.type === 'date' ? 'date' : 'text',
          min: f.min, max: f.type === 'date' ? undefined : (f.type === 'number' ? f.max : undefined), step: f.step,
          inputmode: f.inputmode, autocomplete: 'off',
          class: f.type === 'upper' ? 'upper' : null,
        });
        if (list) input = [input, h('datalist', { id: list }, suggestions(f.key).map((s) => h('option', { value: s })))];
      }
      const el = Array.isArray(input) ? input[0] : input;
      inputs[f.key] = el;
      errs[f.key] = h('div', { class: 'field-error', role: 'alert' });
      return h('div', { class: 'field' },
        h('label', { for: id }, f.label, f.required ? h('span', { class: 'req', 'aria-hidden': 'true' }, ' *') : null),
        input, f.hint ? h('div', { class: 's' }, f.hint) : null, errs[f.key]);
    });

    // Auto fields follow their source field (driver → Emp ID) as soon as it changes.
    const lists = { drivers, vehicles, routes };
    cfg.fields.filter((f) => f.type === 'auto' && inputs[f.from]).forEach((f) => {
      const idKey = { drivers: 'Driver_ID', vehicles: 'Vehicle_ID', routes: 'Route_ID' }[f.list];
      const fill = () => {
        const rec = (lists[f.list] || []).find((x) => x[idKey] === inputs[f.from].value);
        inputs[f.key].value = rec ? String(rec[f.field] || '') : '';
      };
      inputs[f.from].addEventListener('change', fill);
      if (!editing || !inputs[f.key].value) fill();
    });

    const title = editing ? `Edit ${cfg.singular} – ${record[cfg.nameField] || record[cfg.idField]}` : `Add ${cfg.singular}`;
    dialog(title, body, async (setError) => {
      Object.values(errs).forEach((e) => { e.textContent = ''; });
      const payload = {};
      for (const f of cfg.fields) {
        if (f.type === 'auto') continue; // worked out by the server
        let v = inputs[f.key].value;
        if (typeof v === 'string') v = v.trim();
        if (f.type === 'number') v = v === '' ? '' : Number(v);
        if (editing) {
          const before = record[f.key] ?? '';
          if (String(v) === String(before)) continue; // send only changes
        } else if (v === '') continue;
        payload[f.key] = v;
      }
      for (const f of cfg.fields) {
        if (f.required && !editing && !payload[f.key]) { errs[f.key].textContent = 'is required'; return false; }
      }
      try {
        if (editing) {
          if (!Object.keys(payload).length) return true;
          await api.patch(`/api/v1/${cfg.path}/${encodeURIComponent(record[cfg.idField])}`, { expectedVersion: record.Version, ...payload });
          toast(`${cfg.singular[0].toUpperCase()}${cfg.singular.slice(1)} updated`);
        } else {
          const saved = await api.post(`/api/v1/${cfg.path}`, payload);
          toast(`Added ${saved[cfg.idField]}`);
        }
        await reload();
        return true;
      } catch (err) {
        const fields = (err.details && err.details.fields) || {};
        Object.entries(fields).forEach(([k, m]) => { if (errs[k]) errs[k].textContent = m; });
        if (err.code === 'CONFLICT') {
          await reload();
          setError('Someone else changed this record. The list has been reloaded; open it again to edit.');
        } else if (!Object.keys(fields).some((k) => errs[k])) setError(err.message);
        return false;
      }
    });
  }

  async function remove(record) {
    const name = record[cfg.nameField] || record[cfg.idField];
    const ok = await confirmDialog(`Delete ${cfg.singular}?`,
      `${name} (${record[cfg.idField]}) will be removed from lists. The row stays in the sheet, marked as deleted, and the change is recorded in the audit log.`, 'Delete');
    if (!ok) return;
    try {
      await api.del(`/api/v1/${cfg.path}/${encodeURIComponent(record[cfg.idField])}?expectedVersion=${record.Version}`);
      toast(`Deleted ${record[cfg.idField]}`);
    } catch (err) {
      toast(err.code === 'CONFLICT' ? 'Someone else changed this record. The list has been reloaded.' : err.message, 'bad');
    }
    await reload();
  }

  function exportCsv() {
    const list = filtered();
    const cols = [...new Set([cfg.idField, ...cfg.columns.map((c) => c.key), ...cfg.fields.map((f) => f.key)])];
    // Excel (27 Dec 2026, was CSV): IDs, account and phone numbers stay text; dates and numbers are real values.
    downloadCsv(`otms-${cfg.path}-${todayIst()}.csv`, cols, list, { title: `OTMS – ${cfg.title || cfg.path} (master)` });
  }

  // ---------- Bus allocation: PDF of one day's plan (30 Dec 2026) ----------
  const TA_DAYS = ['ஞாயிறு', 'திங்கள்', 'செவ்வாய்', 'புதன்', 'வியாழன்', 'வெள்ளி', 'சனி'];
  const EN_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  // Owner's wording (30 Dec 2026): printed under a Sunday plan.
  const SUNDAY_NOTE = 'குறிப்பு: மிகக் குறைவான ஊழியர்கள் மட்டுமே பயணம் செய்தால் பேருந்து இயக்கப்படாமல் நிறுத்தி வைக்கப்படலாம், அல்லது ஊழியர்களின் வருகையைப் பொறுத்து பேருந்துகள் இணைக்கப்படலாம்.';
  const dayOfAllocation = (r) => toIso(r.Allocation_Date);
  async function printAllocation(day, list) {
    const wd = new Date(`${day}T00:00:00Z`).getUTCDay();
    await printTable({
      title: 'பேருந்து ஒதுக்கீடு – Bus Allocation',
      info: [['தேதி / Date', `${formatDate(day)} (${TA_DAYS[wd]} / ${EN_DAYS[wd]})`], ['பேருந்துகள் / Buses', formatNumber(list.length)]],
      head: [['S.No', true], ['பேருந்து / Bus'], ['வழித்தடம் / Route'], ['ஓட்டுநர் / Driver'], ['Emp Id'], ['குறிப்பு / Remarks']],
      rows: list.map((r, i) => [String(i + 1), r.Vehicle_No || '', r.Route_Name || r.Route_ID || '', r.Driver_Name || '', r.Employee_ID || '', r.Remarks || '']),
      notes: wd === 0 ? [SUNDAY_NOTE] : [],
      file: `OTMS Bus Allocation ${day}`,
      compact: true,
      desig: FLEET_PLAN_DESIG,
    });
  }
  function openDatePdf() {
    const today = todayIst();
    const upcoming = state.rows.map(dayOfAllocation).filter((d) => d && d >= today).sort()[0];
    const dateIn = h('input', { type: 'date', value: upcoming || today, 'aria-label': 'Date of the plan', required: true });
    dialog('Bus allocation PDF', h('div', {},
      h('label', { class: 'field' }, h('span', {}, 'Date'), dateIn),
      h('p', { class: 'note' }, 'The buses, routes and drivers planned for that day. Opens the print window – choose "Save as PDF". A Sunday plan gets the Tamil note about idle or clubbed buses at the bottom.')),
    async (fail) => {
      const day = dateIn.value;
      if (!day) { fail('Pick a date.'); return false; }
      const list = state.rows.filter((r) => dayOfAllocation(r) === day)
        .sort((a, b) => String(a.Route_Name || '').localeCompare(String(b.Route_Name || '')) || String(a.Vehicle_No || '').localeCompare(String(b.Vehicle_No || '')));
      if (!list.length) { fail(`No bus allocation is planned for ${formatDate(day)}.`); return false; }
      setTimeout(() => printAllocation(day, list), 0); // after this box closes, so it is not in the print
      return true;
    }, 'Download PDF');
  }

  mount(outlet,
    cbBox, tiles,
    h('div', { class: 'tbl-tools' }, search, cfg.noStatus ? null : statusSel, expirySel, h('span', { class: 'grow' }),
      cfg.datePdf ? h('button', { class: 'btn', type: 'button', onclick: openDatePdf, title: 'The plan of one day as a PDF' }, 'PDF for a date') : null,
      h('button', { class: 'btn', onclick: exportCsv, title: 'Download the filtered list – Excel or PDF' }, 'Export'),
      can.create ? h('button', { class: 'btn primary', onclick: () => openForm(null) }, 'Add entry') : null),
    h('div', { class: 'tbl-wrap' }, h('table', { class: 'list-cards' },
      h('thead', {}, h('tr', {}, cfg.columns.map((c) => h('th', { class: c.num ? 'num' : null }, c.label)), (can.update || can.delete) ? h('th', {}, '') : null)),
      tbody)),
    pager,
    h('p', { class: 'note' }, `Saved in the ${cfg.title} master sheet. Deleted records are kept in the sheet and hidden here; every change is recorded in the audit log.`));
  draw();
}
