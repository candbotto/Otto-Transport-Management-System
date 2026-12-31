import { h, mount, formatDate, formatDateTime, formatNumber, todayIst } from '../core/dom.js';
import { api } from '../core/api.js';
import { auth } from '../core/auth.js';
import { dialog, confirmDialog } from '../core/dialog.js';
import { searchable } from '../core/searchselect.js';
import { readTableFile } from '../core/fileread.js';
import { toast, tiles, pager, downloadCsv, filterBar, monthStart } from './expense.parts.js';

/**
 * SMS (29 Dec 2026) – bus breakdown and alternate bus messages through the OpenSMS Android gateway.
 *   Fleet Planning › Breakdown SMS   pick the bus, the places, the message; preview; send
 *   Fleet Planning › SMS history     every message with its status at the phone; retry / cancel; export
 *   Fleet Planning › SMS setup                test SMS, test / live mode, daily limit, executives, templates, employees
 * The OpenSMS key stays on the server; this page never sees it.
 */
const STATUS = {
  queued: ['Queued', 'muted'], pending: ['At the phone', 'warn'], scheduled: ['Scheduled', 'warn'], sent: ['Sent', 'good'], failed: ['Failed', 'bad'],
  unconfirmed: ['Unconfirmed', 'warn'], cancelled: ['Cancelled', 'muted'], expired: ['Expired – not sent', 'muted'], duplicate: ['Duplicate – not sent', 'muted'],
  'test-skipped': ['Test – not sent', 'muted'],
};
const pill = (s) => { const [t, c] = STATUS[s] || [s || '—', 'muted']; return h('span', { class: `pill ${c}` }, t); };
const FIELDS_HELP = 'Fields: {bus} {altbus} {place} {time} {date} {reason} {location} {name}';

/** Characters and SMS parts as the phone will count them (Tamil: 70 in one SMS, 67 per part when longer). */
function parts(text) {
  const s = String(text || '');
  const unicode = /[^\x20-\x7E\n\r£¥èéùìòÇØøÅåÆæßÉÄÖÑÜ§¿äöñüà€]/.test(s);
  const n = unicode ? s.length : s.length + (s.match(/[\^{}\\[\]~|€]/g) || []).length;
  const p = unicode ? (n <= 70 ? 1 : Math.ceil(n / 67)) : (n <= 160 ? 1 : Math.ceil(n / 153));
  return { n, p, unicode, text: `${n} characters · ${p} SMS${unicode ? ' (Tamil / Unicode)' : ''}` };
}

async function statusBanner() {
  const st = await api.get('/api/v1/sms/status').catch((err) => ({ error: err.message }));
  if (st.error) return { st: null, el: h('div', { class: 'status error' }, st.error) };
  const lines = [];
  if (!st.ready) lines.push(h('div', { class: 'status error' }, 'The SMS tabs are not in the sheet yet – the module will work once C&B finishes the setup.'));
  // 29 Dec 2026: the "no gateway" note and the test / live mode line are not shown (owner's request).
  if (st.paused) lines.push(h('div', { class: 'status warn' }, `Sending paused: ${st.paused.why}. It starts again by itself.`));
  return { st, el: h('div', { class: 'sms-banner' }, lines, st.configured ? h('p', { class: 's' }, `Today: ${formatNumber(st.sentToday)} of ${formatNumber(st.dailyLimit)} SMS used · ${formatNumber(st.queued)} queued · ${formatNumber(st.atPhone)} at the phone`) : null) };
}

// ====================================================================== Breakdown SMS
export async function renderBreakdown(outlet) {
  const [vehicles, banner] = await Promise.all([api.get('/api/v1/vehicles').catch(() => []), statusBanner()]);
  // 29 Dec 2026: only buses are allocated at a breakdown – both lists show buses only.
  const buses = vehicles.filter((v) => v.Status !== 'Inactive' && String(v.Vehicle_Type || '').trim().toLowerCase() === 'bus')
    .sort((a, b) => String(a.Vehicle_No).localeCompare(String(b.Vehicle_No)));
  let templates = await api.get('/api/v1/sms/templates').catch(() => []);
  templates = templates.filter((t) => t.Status !== 'Inactive' && t.Event_Type !== 'General');
  const vOpt = (first) => [h('option', { value: '' }, first), ...buses.map((v) => h('option', { value: v.Vehicle_ID }, `${v.Vehicle_No} · ${v.Vehicle_Type}`))];
  const state = { places: new Set(), allPlaces: [], empPlaces: [], suggested: [], routes: [] };

  const dateIn = h('input', { type: 'date', value: todayIst(), max: todayIst() });
  const timeIn = h('input', { type: 'time', value: new Date().toTimeString().slice(0, 5) });
  const shiftSel = h('select', { 'aria-label': 'Shift' }, ['Morning', 'Evening', 'Night'].map((s) => h('option', { value: s }, s)));
  const busSel = h('select', { 'aria-label': 'Bus that broke down', onchange: () => loadPlaces() }, vOpt('Choose the bus…'));
  const altSel = h('select', { 'aria-label': 'Alternate bus', onchange: () => { pickDefaults(); refreshSamples(); } }, vOpt('Not decided yet'));
  const expIn = h('input', { type: 'text', placeholder: 'e.g. 7:45', maxlength: 20, oninput: () => refreshSamples() });
  const reasonIn = h('input', { type: 'text', placeholder: 'e.g. Tyre puncture, engine', maxlength: 200 });
  const locIn = h('input', { type: 'text', placeholder: 'Where the bus stopped', maxlength: 200 });
  const execChk = h('input', { type: 'checkbox', checked: true });
  const androidChk = h('input', { type: 'checkbox' }); // 29 Dec 2026: Android users get the WhatsApp channel post, not SMS
  // Keypad users: from my phone (Google Messages opens with numbers + text) – default; or the gateway phone if one is set.
  const keypadSel = h('select', { 'aria-label': 'Keypad users get the SMS from' },
    h('option', { value: 'phone' }, 'My phone (Google Messages)'), h('option', { value: 'gateway', disabled: !(banner.st && banner.st.configured) }, 'Gateway phone (automatic)'));
  const placeBox = h('div', { class: 'chips' }, h('span', { class: 's' }, 'Choose the bus first.'));
  const addPlace = h('select', { 'aria-label': 'Add a place from Route Master', 'data-no-seg': '', onchange: (e) => { if (e.target.value) { state.places.add(e.target.value); e.target.value = ''; drawPlaces(); } } });
  // A place that is not in Route Master can be typed and added (Breakdown SMS only, 30 Dec 2026).
  const typedPlace = h('input', { type: 'text', maxlength: 60, placeholder: 'Place not in the list? Type it', 'aria-label': 'Type a place', list: 'bd-emp-places', autocomplete: 'off' });
  const empPlaceList = h('datalist', { id: 'bd-emp-places' });
  const addTyped = () => {
    const v = typedPlace.value.trim().toUpperCase().replace(/\s+/g, ' ');
    if (!v) return;
    state.places.add(v); typedPlace.value = ''; drawPlaces();
  };
  typedPlace.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addTyped(); } });
  const typedBtn = h('button', { class: 'btn', type: 'button', onclick: addTyped }, 'Add place');
  const tplBox = h('div', { class: 'tpl-list' });
  const previewBox = h('div', {});
  const resultBox = h('div', {});

  const tplChecks = templates.map((t) => {
    const cb = h('input', { type: 'checkbox', value: t.Template_ID, onchange: () => refreshSamples() });
    const sample = h('div', { class: 'tpl-sample' });
    return { t, cb, sample, row: h('label', { class: 'tpl-row' }, cb, h('div', {}, h('b', {}, t.Template_Name), h('span', { class: 's' }, ` · ${t.Event_Type}`), sample)) };
  });
  mount(tplBox, tplChecks.map((x) => x.row));
  function pickDefaults() {
    const alt = Boolean(altSel.value);
    for (const x of tplChecks) {
      if (x.t.Template_ID === 'BUILTIN-BRK-TA') x.cb.checked = true;
      if (x.t.Template_ID === 'BUILTIN-ALT-TA') x.cb.checked = alt;
      if (x.t.Event_Type === 'Alternate bus' && !alt) x.cb.checked = false;
    }
  }
  const plate = (id) => { const v = buses.find((b) => b.Vehicle_ID === id); return v ? String(v.Vehicle_No).replace(/\s+/g, '') : ''; };
  function refreshSamples() {
    const place = [...state.places][0] || 'PLACE';
    const vars = { bus: plate(busSel.value) || '{bus}', altbus: plate(altSel.value) || '{altbus}', place, time: expIn.value.trim() || '{time}', date: formatDate(dateIn.value), reason: reasonIn.value.trim(), location: locIn.value.trim(), name: '' };
    for (const x of tplChecks) {
      const text = String(x.t.Body).replace(/\{([a-z]+)\}/gi, (m, k) => vars[k.toLowerCase()] || m);
      const pc = parts(text);
      mount(x.sample, h('div', { class: 'sms-bubble' }, text), h('div', { class: `s ${pc.p > 1 ? 'warn-text' : ''}` }, pc.text));
    }
  }
  pickDefaults();

  async function loadPlaces() {
    if (!busSel.value) return;
    try {
      const r = await api.get(`/api/v1/sms/breakdown/suggest?vehicle=${encodeURIComponent(busSel.value)}&date=${dateIn.value}`);
      state.allPlaces = r.places; state.empPlaces = r.employeePlaces || []; state.suggested = r.suggested; state.routes = r.routes;
      state.places = new Set(r.suggested);
      drawPlaces();
    } catch (err) { toast(err.message, 'bad'); }
  }
  function drawPlaces() {
    const count = (p) => ((state.allPlaces.find((x) => x.place === p) || state.empPlaces.find((x) => x.place === p)) || {}).count || 0;
    mount(placeBox,
      state.places.size ? [...state.places].map((p) => h('span', { class: 'chip on' }, `${p} (${count(p)})`, h('button', { type: 'button', 'aria-label': `Remove ${p}`, onclick: () => { state.places.delete(p); drawPlaces(); } }, '×')))
        : h('span', { class: 's' }, 'No trip or allocation found for this bus on this date – add the place below.'),
      state.routes.length ? h('div', { class: 's' }, `Bus route that day: ${state.routes.join(' · ')}`) : null);
    // 30 Dec 2026 (owner): the list is the Route Master "From location"; employees whose Route Place (Transport
    // Employees) is that place are told. The typed box suggests the employees' own Route Place names.
    mount(empPlaceList, ...state.empPlaces.map((x) => h('option', { value: x.place }, `${x.count} employees`)));
    mount(addPlace, h('option', { value: '' }, '+ Add a place (From location, Route Master)…'), ...state.allPlaces.filter((x) => !state.places.has(x.place)).map((x) => h('option', { value: x.place }, `${x.place} (${x.count} employees)`)));
    refreshSamples();
  }

  const body = () => ({
    date: dateIn.value, time: timeIn.value, shift: shiftSel.value, vehicleId: busSel.value, altVehicleId: altSel.value || null, places: [...state.places],
    templateIds: tplChecks.filter((x) => x.cb.checked).map((x) => x.t.Template_ID), expected: expIn.value.trim(), reason: reasonIn.value.trim(), location: locIn.value.trim(), includeExecutives: execChk.checked, androidBySms: androidChk.checked, keypadBy: keypadSel.value,
  });

  async function preview() {
    try {
      const p = await api.post('/api/v1/sms/breakdown/preview', body());
      const box = h('div', { class: 'tiles' });
      tiles(box, [
        ['Keypad users – SMS', formatNumber(p.keypad.people), p.keypad.by === 'phone' ? 'from your phone – Google Messages' : `${formatNumber(p.totals.sms)} SMS by the gateway · ${formatNumber(p.totals.parts)} parts`],
        ['Android users – WhatsApp channel', formatNumber(p.totals.channelPeople), p.channel.bySms ? 'getting an SMS too (ticked)' : 'post on the channel – no SMS'],
        ['Mode', p.mode === 'live' ? 'Live' : 'Test', p.mode === 'live' ? 'to the employees' : `only to ${p.testTo || '—'}`],
        ['Today used', `${formatNumber(p.sentToday)} / ${formatNumber(p.dailyLimit)}`, 'SIM daily limit'],
      ]);
      const over = p.sentToday + p.totals.parts > p.dailyLimit && p.mode === 'live';
      mount(previewBox,
        h('h2', { class: 'sec-title' }, 'Check before sending'),
        box,
        over ? h('div', { class: 'status warn' }, 'This goes over today’s SIM limit – the rest will wait in the queue and expire after 4 hours if not sent.') : null,
        p.unfilled ? h('div', { class: 'status error' }, 'Some messages still show {fields} – fill the expected time / alternate bus, or choose another message.') : null,
        h('div', { class: 'sms-samples' }, p.samples.map((s) => h('div', {}, h('b', {}, s.name), h('div', { class: 'sms-bubble' }, s.text), h('div', { class: `s ${s.parts > 1 ? 'warn-text' : ''}` }, `${s.chars} characters · ${s.parts} SMS`)))),
        p.channel.people ? channelBox(p.channel, null) : null,
        p.keypad.by === 'phone' && p.keypad.people ? keypadBox(p.keypad, null) : null,
        p.callList.length ? [h('h2', { class: 'sec-title' }, 'Phone call needed', h('small', {}, ' these employees cannot read SMS – call them')),
          table(['Name', 'Emp ID', 'Place', 'Mobile'], p.callList.map((c) => [h('b', {}, c.name), c.id, c.place, c.phone]))] : null,
        p.invalid.length ? h('div', { class: 'status warn' }, `${p.invalid.length} employee(s) have no valid mobile and will not get an SMS: ${p.invalid.map((x) => `${x.name} (${x.id})`).join(', ')}`) : null,
        h('details', {}, h('summary', {}, `Everyone who gets the SMS (${p.people.length})`),
          table(['Name', 'Emp ID', 'Place', 'Mobile', 'Type'], p.people.map((x) => [x.name, x.id, x.place, x.phone, x.type]))),
        h('div', { class: 'tbl-tools' }, h('span', { class: 'grow' }),
          h('button', { class: 'btn primary', type: 'button', disabled: Boolean(p.unfilled) || (!p.totals.sms && !p.totals.channelPeople && !(p.keypad.by === 'phone' && p.keypad.people)), onclick: () => send(p) },
            p.totals.sms ? `Send ${formatNumber(p.totals.sms)} SMS${p.totals.channelPeople ? ' + save channel post' : ''}` : 'Save and show the buttons')));
    } catch (err) { mount(previewBox, h('div', { class: 'status error' }, err.message)); }
  }

  async function send(p) {
    const channel = p.totals.channelPeople ? ` ${p.totals.channelPeople} Android user(s) get the WhatsApp channel post – you post it next.` : '';
    const fromPhone = p.keypad.by === 'phone' && p.keypad.people ? ` ${p.keypad.people} keypad user(s): you send the SMS from your phone with the Google Messages button.` : '';
    const msg = !p.totals.sms ? `The breakdown is saved; nothing is sent automatically.${fromPhone}${channel}`
      : p.mode === 'live'
        ? `This sends ${p.totals.sms} SMS from the gateway phone to ${p.totals.smsPeople} keypad user(s) on ${p.places.join(', ')}. It cannot be taken back once the phone sends them.${channel}`
        : `Test mode: the SMS go only to ${p.testTo} (at most 3). Nobody else gets an SMS.${channel}`;
    const title = !p.totals.sms ? 'Save breakdown?' : p.mode === 'live' ? 'Send breakdown SMS?' : 'Send test messages?';
    if (!await confirmDialog(title, msg, !p.totals.sms ? 'Save' : p.mode === 'live' ? `Send ${p.totals.sms} SMS` : 'Send test')) return;
    try {
      const r = await api.post('/api/v1/sms/breakdown/send', body());
      toast(`${r.queued} SMS queued${r.duplicates ? ` · ${r.duplicates} duplicates skipped` : ''}${r.testSkipped ? ` · ${r.testSkipped} not sent (test mode)` : ''}`);
      mount(resultBox, h('div', { class: 'status good' }, `Saved as ${r.event}. ${r.queued ? `${r.queued} SMS are going out now (about one a second). ` : 'No SMS to send. '}`,
        r.queued ? h('a', { href: `#/planning/sms-history?event=${encodeURIComponent(r.event)}` }, 'Watch them in SMS history') : null),
        r.channel && r.channel.people ? channelBox(r.channel, r.event) : null,
        r.keypad && r.keypad.by === 'phone' && r.keypad.people ? keypadBox(r.keypad, r.event) : null);
      mount(previewBox);
      loadEvents();
    } catch (err) { toast(err.message, 'bad'); }
  }

  /** The WhatsApp channel post for the Android users: copy, open the channel, mark as posted. */
  function channelBox(ch, eventId) {
    const posted = h('span', { class: 's' });
    return h('div', { class: 'card channel-box' },
      h('h2', {}, `WhatsApp channel post – ${formatNumber(ch.people)} Android user(s)`),
      h('div', { class: 'sms-bubble' }, ch.text),
      h('div', { class: 'tbl-tools' },
        h('button', { class: 'btn whatsapp', type: 'button', onclick: async () => {
          const ok = await copy(ch.text);
          if (ch.link) { window.open(ch.link, '_blank', 'noopener'); toast(ok ? 'Message copied – paste it in the channel and post' : 'Copy failed – select the text above and copy it', ok ? 'good' : 'bad'); }
          else toast(ok ? 'Message copied. Add the channel link in Fleet Planning › SMS setup to open it from here.' : 'Copy failed – select the text and copy it', ok ? 'good' : 'bad');
        } }, ch.link ? 'Copy & open WhatsApp channel' : 'Copy message'),
        eventId ? h('button', { class: 'btn primary', type: 'button', onclick: async (e) => {
          try { await api.post(`/api/v1/sms/breakdown/${encodeURIComponent(eventId)}/channel-posted`, {}); e.target.disabled = true; posted.textContent = ' Recorded as posted.'; loadEvents(); } catch (err) { toast(err.message, 'bad'); }
        } }, 'Mark as posted') : h('span', { class: 's' }, 'After sending, post this on the channel.'),
        posted));
  }

  /** Keypad users from my phone: Google Messages opens with every number and the message filled in. */
  function keypadBox(kp, eventId) {
    const done = h('span', { class: 's' });
    const nums = kp.numbers || [];
    const href = `sms:${nums.join(',')}?body=${encodeURIComponent(kp.text)}`;
    const phone = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
    return h('div', { class: 'card keypad-box' },
      h('h2', {}, `Keypad users – SMS from your phone (${formatNumber(kp.people)})`),
      h('div', { class: 'sms-bubble' }, kp.text),
      h('div', { class: 'tbl-tools' },
        h('button', { class: 'btn messages', type: 'button', disabled: !nums.length, onclick: async () => { await copy(kp.text); window.location.href = href; } }, 'Copy & open Google Messages'),
        h('button', { class: 'btn', type: 'button', onclick: async () => { toast(await copy(nums.map((n) => n.replace(/^\+91/, '')).join(', ')) ? 'Numbers copied' : 'Copy failed', 'good'); } }, 'Copy numbers'),
        eventId ? h('button', { class: 'btn primary', type: 'button', onclick: async (e) => {
          try { await api.post(`/api/v1/sms/breakdown/${encodeURIComponent(eventId)}/keypad-sent`, {}); e.target.disabled = true; done.textContent = ' Recorded as sent.'; loadEvents(); } catch (err) { toast(err.message, 'bad'); }
        } }, 'Mark as sent') : h('span', { class: 's' }, 'After saving, open Messages and send.'),
        done),
      h('p', { class: 's' }, phone ? 'Tip: in Google Messages › Settings › Advanced › Group messaging, choose “Send an SMS reply to all recipients and get individual replies (mass text)”, so each person gets a normal SMS.'
        : 'Open OTMS on your phone to use this button – a computer has no SMS app. Or press “Copy numbers” and send from your phone.'));
  }
  async function copy(text) { try { await navigator.clipboard.writeText(text); return true; } catch { return false; } }

  const eventsBox = h('div', {});
  async function loadEvents() {
    try {
      const r = await api.get('/api/v1/sms/breakdown/events?pageSize=10');
      mount(eventsBox, r.data.length ? table(['Date', 'Time', 'Bus', 'Places', 'Alternate bus', 'Expected', 'People', 'SMS', 'Status', 'WhatsApp / notes', ''],
        r.data.map((e) => [formatDate(e.Event_Date), e.Event_Time, h('b', {}, e.Vehicle_No), e.Route_Places, e.Alt_Vehicle_No || '—', e.Expected_Time || '—', formatNumber(Number(e.Recipients) || 0), formatNumber(Number(e.SMS_Queued) || 0), e.Status,
          h('span', { class: /to post/.test(e.Notes || '') ? 'warn-text' : 's' }, e.Notes || '—'),
          h('a', { href: `#/planning/sms-history?event=${encodeURIComponent(e.Event_ID)}` }, 'Messages')]))
        : h('p', { class: 'empty' }, 'No breakdowns sent yet.'));
    } catch (err) { mount(eventsBox, h('p', { class: 'empty' }, err.message)); }
  }

  const field = (label, el, hint) => h('label', { class: 'field' }, h('b', {}, label), el, hint ? h('span', { class: 's' }, hint) : null);
  mount(outlet,
    banner.el,
    h('div', { class: 'card sms-form' },
      h('h2', {}, 'Bus breakdown / alternate bus'),
      h('div', { class: 'form-grid' },
        field('Date', dateIn), field('Time', timeIn), field('Shift', shiftSel),
        field('Bus that broke down', busSel), field('Alternate bus', altSel, 'Leave empty if not decided – send the breakdown message now and the alternate bus message later.'),
        field('Alternate bus reaches by', expIn, 'Fills {time} in the message'), field('Reason', reasonIn), field('Location', locIn)),
      h('h3', {}, 'Places to tell', h('small', { class: 's' }, ' employees who board at these places get the SMS')),
      placeBox, addPlace, h('div', { class: 'bd-typed' }, typedPlace, empPlaceList, typedBtn),
      h('h3', {}, 'Message'), tplBox,
      h('label', { class: 'field keypad-by' }, h('b', {}, 'Keypad users get the SMS from'), keypadSel, h('span', { class: 's' }, 'My phone: a button opens Google Messages with the numbers and the message filled in – you press send. Android users get the WhatsApp channel post.')),
      h('label', { class: 'tick-label' }, execChk, ' Also send to the transport executives (Fleet Planning › SMS setup)'),
      h('label', { class: 'tick-label' }, androidChk, ' Also SMS the Android users (normally they get the WhatsApp channel post – tick only for those not on the channel yet)'),
      h('div', { class: 'tbl-tools' }, h('span', { class: 'grow' }), h('button', { class: 'btn', type: 'button', onclick: preview }, 'Preview'))),
    resultBox, previewBox,
    h('h2', { class: 'sec-title' }, 'Recent breakdowns'), eventsBox);
  searchable(busSel); searchable(altSel);
  refreshSamples();
  loadEvents();
}

function table(head, rows) {
  return h('div', { class: 'tbl-wrap' }, h('table', { class: 'list-cards' },
    h('thead', {}, h('tr', {}, head.map((x) => h('th', {}, x)))),
    h('tbody', {}, rows.length ? rows.map((r) => h('tr', {}, r.map((c) => h('td', {}, c ?? '')))) : h('tr', {}, h('td', { colspan: head.length, class: 'empty' }, 'Nothing here.')))));
}

// ====================================================================== SMS history
export async function renderSmsHistory(outlet) {
  const q = new URLSearchParams(window.location.hash.split('?')[1] || '');
  const state = { from: q.get('event') ? '' : monthStart(), to: todayIst(), status: '', kind: '', q: '', event: q.get('event') || '', page: 1 };
  const banner = (await statusBanner()).el;
  const tileBox = h('div', { class: 'tiles' });
  const tbody = h('tbody');
  const pagerBox = h('div', { class: 'pager' });
  const fromIn = h('input', { type: 'date', id: 'f-from', value: state.from, onchange: (e) => { state.from = e.target.value; state.page = 1; load(); } });
  const toIn = h('input', { type: 'date', id: 'f-to', value: state.to, onchange: (e) => { state.to = e.target.value; state.page = 1; load(); } });
  const statusSel = h('select', { 'aria-label': 'Status', onchange: (e) => { state.status = e.target.value; state.page = 1; load(); } },
    h('option', { value: '' }, 'Every status'), h('option', { value: 'at-phone' }, 'At the phone'), ...Object.entries(STATUS).map(([k, [t]]) => h('option', { value: k }, t)));
  const kindSel = h('select', { 'aria-label': 'Kind', onchange: (e) => { state.kind = e.target.value; state.page = 1; load(); } },
    h('option', { value: '' }, 'Every kind'), ...['Breakdown', 'Alternate bus', 'Test', 'Manual'].map((k) => h('option', { value: k }, k)));
  let t;
  const search = h('input', { type: 'search', placeholder: 'Search name, number, message, event…', oninput: (e) => { clearTimeout(t); t = setTimeout(() => { state.q = e.target.value; state.page = 1; load(); }, 400); } });
  const eventNote = h('div', {});
  const setRange = (a, b) => { state.from = a; state.to = b; fromIn.value = a; toIn.value = b; state.page = 1; load(); };
  const qs = () => new URLSearchParams(Object.entries(state).filter(([, v]) => v !== '' && v !== null)).toString();
  let last = null; let timer = null; let seq = 0;

  async function load() {
    const mine = ++seq;
    try {
      const r = await api.get(`/api/v1/sms/history?${qs()}`);
      if (mine !== seq) return;
      last = r;
      const c = r.counts;
      const notSent = ['duplicate', 'test-skipped', 'expired', 'cancelled'].reduce((n, k) => n + (c[k] || 0), 0);
      tiles(tileBox, [
        ['Queued', formatNumber(c.queued || 0), 'waiting in OTMS'], ['At the phone', formatNumber((c.pending || 0) + (c.scheduled || 0)), 'handed over'],
        ['Sent', formatNumber(c.sent || 0), 'the phone sent it'], ['Failed', formatNumber(c.failed || 0), 'see the reason'],
        ['Unconfirmed', formatNumber(c.unconfirmed || 0), 'the phone never answered'], ['Not sent', formatNumber(notSent), 'duplicate, test, expired, cancelled'],
      ]);
      mount(eventNote, state.event ? h('div', { class: 'status filtered-note' }, `Showing the messages of ${state.event}. `, h('button', { class: 'btn small', type: 'button', onclick: () => { state.event = ''; state.from = monthStart(); fromIn.value = state.from; history.replaceState(null, '', '#/planning/sms-history'); load(); } }, 'Show all')) : null);
      mount(tbody, r.data.length ? r.data.map(row) : h('tr', {}, h('td', { colspan: 8, class: 'empty' }, 'No SMS for these filters.')));
      pager(pagerBox, { page: r.page, pages: r.pages, total: r.total, noun: 'SMS', go: (p) => { state.page = p; load(); } });
      clearTimeout(timer);
      if (r.active && outlet.isConnected) timer = setTimeout(() => { if (outlet.isConnected) load(); }, 8000);
    } catch (err) { mount(tbody, h('tr', {}, h('td', { colspan: 8, class: 'empty' }, err.message))); }
  }
  const can = auth.can('sms:create');
  function row(r) {
    return h('tr', {},
      h('td', { class: 'nowrap' }, formatDateTime(r.Queued_At), r.Event_ID ? h('div', { class: 's' }, r.Event_ID) : null),
      h('td', {}, r.Kind, h('div', { class: 's' }, r.Mode)),
      h('td', {}, h('b', {}, r.Recipient_Name || '—'), h('div', { class: 's' }, r.Recipient_No), r.Sent_To && r.Sent_To !== r.Recipient_No ? h('div', { class: 's' }, `sent to ${r.Sent_To}`) : null),
      h('td', { class: 'sms-msg' }, r.Message, h('div', { class: 's' }, `${r.Parts} SMS${r.Attempts > 1 ? ` · attempt ${r.Attempts}` : ''}`)),
      h('td', {}, pill(r.Status), r.Delivery_Status ? h('div', { class: 's' }, `Delivery: ${r.Delivery_Status}`) : null),
      h('td', { class: 's' }, r.Job_ID || '—'),
      h('td', { class: 's' }, [r.Error_Code, r.Error_Label].filter(Boolean).join(' – ') || '—'),
      h('td', { class: 'actions' },
        can && r.canRetry ? h('button', { class: 'btn small', type: 'button', onclick: () => act(r, 'retry') }, 'Retry') : null,
        can && r.canCancel ? h('button', { class: 'btn small', type: 'button', onclick: () => act(r, 'cancel') }, 'Cancel') : null));
  }
  async function act(r, what) {
    if (what === 'cancel' && !await confirmDialog('Cancel this SMS?', `${r.Recipient_Name} (${r.Recipient_No}) will not get: “${r.Message}”`, 'Cancel SMS')) return;
    try { await api.post(`/api/v1/sms/${encodeURIComponent(r.SMS_ID)}/${what}`, {}); toast(what === 'retry' ? 'Queued again' : 'Cancelled'); load(); } catch (err) { toast(err.message, 'bad'); }
  }
  const exportBtn = h('button', { class: 'btn', type: 'button', onclick: async () => {
    try {
      const r = await api.get(`/api/v1/sms/history?${qs()}&export=1&page=1&pageSize=50000`);
      downloadCsv(`otms-sms-history-${state.from || 'start'}-to-${state.to}`, ['SMS_ID', 'Queued_At', 'Kind', 'Event_ID', 'Recipient_Name', 'Recipient_No', 'Sent_To', 'Message', 'Parts', 'Mode', 'Status', 'Delivery_Status', 'Job_ID', 'Attempts', 'Error_Code', 'Error_Label', 'Submitted_At', 'Status_At'], r.data);
    } catch (err) { toast(err.message, 'bad'); }
  } }, 'Export');
  mount(outlet,
    banner,
    h('header', { class: 'filter-bar' }, filterBar(h('div', {}, h('label', {}, h('b', {}, 'From '), fromIn), h('label', {}, h('b', {}, 'To '), toIn), statusSel, kindSel, search), setRange)),
    eventNote, tileBox,
    h('div', { class: 'tbl-tools' }, h('h2', { class: 'sec-title grow' }, 'SMS history', h('small', {}, ' newest first · refreshes by itself while messages are going out')), exportBtn),
    h('div', { class: 'tbl-wrap' }, h('table', { class: 'list-cards' },
      h('thead', {}, h('tr', {}, ['Time', 'Kind', 'Recipient', 'Message', 'Status', 'Job ID', 'Note', ''].map((x) => h('th', {}, x)))), tbody)),
    pagerBox,
    h('p', { class: 'note' }, '“Sent” means the gateway phone took the SMS (with Traccar: handed to the phone); carrier delivery is not reported, so “Delivery” shows only when the phone tells it. Failed messages that are safe to retry are tried once more by themselves. Every message is kept in the SMS_Log sheet.'));
  load();
}

// ====================================================================== SMS setup (admins)
export async function renderSmsSetup(outlet) {
  const statusBox = h('div', {});
  const settingsBox = h('div', {});
  const testBox = h('div', {});
  const tplBox = h('div', {});
  const empBox = h('div', {});
  const superAdmin = (auth.user || {}).role === 'SUPER_ADMIN';

  async function drawStatus() {
    const b = await statusBanner();
    mount(statusBox, b.el);
    const st = b.st;
    if (!st) return;
    const modeSel = h('select', { 'aria-label': 'Mode' }, h('option', { value: 'test' }, 'Test'), h('option', { value: 'live', disabled: !superAdmin && st.mode !== 'live' }, 'Live'));
    modeSel.value = st.mode;
    const testIn = h('input', { type: 'tel', value: st.testTo ? st.testTo.replace(/\s/g, '') : '', placeholder: '10-digit mobile', maxlength: 14 });
    const limitIn = h('input', { type: 'number', min: 1, max: 2000, step: 1, value: st.dailyLimit });
    const execIn = h('textarea', { rows: 2, placeholder: 'Name:mobile; Name:mobile' }, st.executives.map((x) => `${x.name}:${x.phone.replace(/\s/g, '')}`).join('; '));
    const channelIn = h('input', { type: 'url', value: st.channelLink || '', placeholder: 'https://whatsapp.com/channel/…' });
    const save = async () => {
      if (modeSel.value === 'live' && st.mode !== 'live' && !await confirmDialog('Switch SMS to live?', 'From now on the Google Messages button opens with the real keypad numbers of the route (not only the test number). You still press send on your phone.', 'Go live')) return;
      try { await api.put('/api/v1/sms/settings', { mode: modeSel.value, testTo: testIn.value.trim(), dailyLimit: Number(limitIn.value), executives: execIn.value, channelLink: channelIn.value.trim() }); toast('SMS settings saved'); drawStatus(); } catch (err) { toast(err.message, 'bad'); }
    };
    mount(settingsBox, h('div', { class: 'card' },
      h('h2', {}, 'Gateway and mode'),
      h('div', { class: 'form-grid' },
        h('label', { class: 'field' }, h('b', {}, `Gateway: ${st.provider}`), h('div', {}, st.configured ? h('span', { class: 'pill good' }, 'Key set on the server') : h('span', { class: 'pill bad' }, 'Key not set')), h('span', { class: 's' }, `Secret ${st.secretName} (GitHub → Cloudflare) – added by the owner, never shown here.${st.statusTracking ? '' : ' This gateway reports only “handed to the phone”, not delivery.'}`),
          st.keyShape && st.provider !== 'OpenSMS' ? h('span', { class: 's' }, `Key check: ${st.keyShape.length} characters${st.keyShape.cleaned ? ' (spaces / quotes removed)' : ''}.`) : st.keyShape ? h('span', { class: `s ${st.keyShape.startsWithOpensms ? '' : 'warn-text'}` }, st.keyShape.startsWithOpensms
            ? `Key check: starts with “opensms_”, ${st.keyShape.length} characters${st.keyShape.cleaned ? ' (spaces / quotes / “Bearer” removed)' : ''}.`
            : `Key check: does NOT start with “opensms_” (${st.keyShape.length} characters) – copy the API key again from the OpenSMS dashboard.`) : null),
        h('label', { class: 'field' }, h('b', {}, 'Mode'), modeSel, h('span', { class: 's' }, superAdmin ? 'Test: everything goes only to the test number.' : 'Only the Super Admin can switch to live.')),
        h('label', { class: 'field' }, h('b', {}, 'Test number'), testIn),
        h('label', { class: 'field' }, h('b', {}, 'SMS per day (SIM limit)'), limitIn, h('span', { class: 's' }, 'Check your SIM plan – many plans allow 100 a day.')),
        h('label', { class: 'field wide' }, h('b', {}, 'Transport executives'), execIn, h('span', { class: 's' }, 'Told about every breakdown when the box is ticked.')),
        h('label', { class: 'field wide' }, h('b', {}, 'WhatsApp channel link'), channelIn, h('span', { class: 's' }, 'Android users follow this channel and get the breakdown post there instead of an SMS. Keypad users get the SMS.'))),
      h('div', { class: 'tbl-tools' }, h('span', { class: 'grow' }), h('button', { class: 'btn primary', type: 'button', onclick: save }, 'Save')),
      h('p', { class: 's' }, `Limits: ${st.limits.perSecond} SMS a second, ${st.limits.perMinute} requests a minute, ${st.limits.pendingPerKey} waiting at the phone, unsent messages expire after ${st.limits.pendingHours} hours; the same message to the same number within ${st.limits.dedupeMinutes} minutes is not sent again.`),
      st.lastError ? h('p', { class: 's' }, `Last gateway problem: ${st.lastError.code} – ${st.lastError.message} (${formatDateTime(st.lastError.at)})`) : null));
    const toIn = h('input', { type: 'tel', value: testIn.value, placeholder: '10-digit mobile', maxlength: 14 });
    const msgIn = h('textarea', { rows: 2, maxlength: 1600, oninput: () => { cnt.textContent = parts(msgIn.value).text; } }, 'OTTO OTMS சோதனை SMS – test');
    const cnt = h('span', { class: 's' }, parts(msgIn.value).text);
    mount(testBox, h('div', { class: 'card' }, h('h2', {}, 'Send a test SMS'),
      h('div', { class: 'form-grid' }, h('label', { class: 'field' }, h('b', {}, 'To'), toIn), h('label', { class: 'field wide' }, h('b', {}, 'Message'), msgIn, cnt)),
      h('div', { class: 'tbl-tools' }, h('span', { class: 's grow' }, 'Goes to the number typed, even in test mode. Use it to check the phone and Tamil text.'),
        h('button', { class: 'btn primary', type: 'button', disabled: !st.configured, title: st.configured ? '' : 'Add the gateway key first', onclick: async () => {
          try { const r = await api.post('/api/v1/sms/test', { to: toIn.value.trim(), message: msgIn.value }); toast(r.queued ? 'Test SMS queued – see SMS history' : 'Not sent (duplicate within 30 minutes)'); } catch (err) { toast(err.message, 'bad'); }
        } }, 'Send test SMS'))));
  }

  async function drawTemplates() {
    try {
      const list = await api.get('/api/v1/sms/templates');
      mount(tplBox, h('div', { class: 'tbl-tools' }, h('h2', { class: 'sec-title grow' }, 'Message templates', h('small', {}, ` ${FIELDS_HELP}`)), h('button', { class: 'btn', type: 'button', onclick: () => editTemplate(null) }, 'Add template')),
        table(['Name', 'For', 'Message', 'Length', 'Status', ''], list.map((t) => [h('b', {}, t.Template_Name), t.Event_Type, h('div', { class: 'sms-bubble' }, t.Body), `${t.chars} chars · ${t.parts} SMS`,
          t.builtIn ? h('span', { class: 'pill muted' }, 'Built in') : h('span', { class: `pill ${t.Status === 'Inactive' ? 'muted' : 'good'}` }, t.Status),
          h('button', { class: 'btn small', type: 'button', onclick: () => editTemplate(t) }, t.builtIn ? 'Copy' : 'Edit')])));
    } catch (err) { mount(tplBox, h('div', { class: 'status error' }, err.message)); }
  }
  function editTemplate(t) {
    const copy = t && t.builtIn;
    const name = h('input', { type: 'text', maxlength: 60, value: t ? (copy ? `${t.Template_Name} (copy)` : t.Template_Name) : '' });
    const type = h('select', {}, ['Breakdown', 'Alternate bus', 'General'].map((x) => h('option', { value: x }, x)));
    type.value = t ? t.Event_Type : 'Breakdown';
    const cnt = h('span', { class: 's' });
    const bodyIn = h('textarea', { rows: 3, maxlength: 1600, oninput: () => { cnt.textContent = `${parts(bodyIn.value).text} (before filling the fields)`; } }, t ? t.Body : '');
    cnt.textContent = `${parts(bodyIn.value).text} (before filling the fields)`;
    const status = h('select', {}, h('option', { value: 'Active' }, 'Active'), h('option', { value: 'Inactive' }, 'Inactive'));
    status.value = t && !copy ? t.Status : 'Active';
    dialog(t && !copy ? 'Edit template' : 'New template', [
      h('label', { class: 'field' }, h('b', {}, 'Name'), name), h('label', { class: 'field' }, h('b', {}, 'For'), type),
      h('label', { class: 'field' }, h('b', {}, 'Message'), bodyIn, cnt, h('span', { class: 's' }, `${FIELDS_HELP}. Tamil fits one SMS up to 70 characters.`)),
      h('label', { class: 'field' }, h('b', {}, 'Status'), status),
    ], async (setError) => {
      try {
        await api.post('/api/v1/sms/templates', { Template_ID: t && !copy ? t.Template_ID : undefined, Version: t && !copy ? t.Version : undefined, Template_Name: name.value, Event_Type: type.value, Body: bodyIn.value, Status: status.value });
        toast('Template saved'); drawTemplates(); return true;
      } catch (err) { setError(err.message); return false; }
    });
  }

  const empState = { q: '', place: '', page: 1 };
  async function drawEmployees() {
    try {
      const r = await api.get(`/api/v1/sms/employees?${new URLSearchParams(Object.entries(empState).filter(([, v]) => v !== '')).toString()}`);
      const fileIn = h('input', { type: 'file', accept: '.xlsx,.csv', hidden: true, onchange: (e) => importFile(e.target.files[0]) });
      let tt;
      const search = h('input', { type: 'search', placeholder: 'Search name, ID, mobile, place…', value: empState.q, oninput: (e) => { clearTimeout(tt); tt = setTimeout(() => { empState.q = e.target.value; empState.page = 1; drawEmployees(); }, 400); } });
      const placeSel = h('select', { 'aria-label': 'Place', onchange: (e) => { empState.place = e.target.value; empState.page = 1; drawEmployees(); } }, h('option', { value: '' }, 'Every place'), ...r.places.map((p) => h('option', { value: p.place }, `${p.place} (${p.count})`)));
      placeSel.value = empState.place;
      const pg = h('div', { class: 'pager' });
      mount(empBox,
        h('div', { class: 'tbl-tools' }, h('h2', { class: 'sec-title grow' }, 'Employees using the bus', h('small', {}, ` ${formatNumber(r.places.reduce((n, p) => n + p.count, 0))} active · ${r.places.length} places`)),
          fileIn, h('button', { class: 'btn', type: 'button', title: 'Excel or CSV with the columns of the “Bus Breakdown SMS” sheet: Employee ID, Employee name, Mobile number, Route, Phone call needed, User type', onclick: () => fileIn.click() }, 'Import from Excel'),
          h('button', { class: 'btn', type: 'button', onclick: () => editEmployee(null) }, 'Add employee')),
        h('div', { class: 'filters' }, search, placeSel),
        table(['Emp ID', 'Name', 'Mobile', 'Place', 'Call needed', 'Type', ''], r.data.map((e) => [e.Employee_No, h('b', {}, e.Employee_Name), e.valid ? e.Mobile_Shown : h('span', { class: 'status-red' }, `${e.Mobile} (not valid)`), e.Route_Place || '—', e.Phone_Call_Needed || 'No', e.User_Type || 'Keypad',
          h('button', { class: 'btn small', type: 'button', onclick: () => editEmployee(e) }, 'Edit')])), pg);
      pager(pg, { page: r.page, pages: r.pages, total: r.total, noun: 'employees', go: (p) => { empState.page = p; drawEmployees(); } });
    } catch (err) { mount(empBox, h('div', { class: 'status error' }, err.message)); }
  }
  async function importFile(file) {
    if (!file) return;
    try {
      const rows = await readTableFile(file);
      const dry = await api.post('/api/v1/sms/employees/import', { rows, dryRun: true });
      const lines = [`${dry.added} new, ${dry.updated} changed, ${dry.unchanged} unchanged.`, dry.notInFile ? `${dry.notInFile} employees already in OTMS are not in this file – they stay as they are.` : ''];
      const probs = dry.problems.slice(0, 15).map((p) => h('li', {}, `Line ${p.line}${p.id ? ` (${p.id})` : ''}: ${p.why}`));
      dialog('Import employees?', [h('p', {}, lines.filter(Boolean).join(' ')), dry.problems.length ? [h('p', {}, h('b', {}, `${dry.problems.length} row(s) will be skipped:`)), h('ul', { class: 's' }, probs)] : null], async (setError) => {
        try { const r = await api.post('/api/v1/sms/employees/import', { rows }); toast(`${r.added} added, ${r.updated} updated`); drawEmployees(); return true; } catch (err) { setError(err.message); return false; }
      }, 'Import');
    } catch (err) { toast(err.message, 'bad'); }
  }
  function editEmployee(e) {
    const f = (k, attrs = {}) => h('input', { type: 'text', value: e ? e[k] || '' : '', ...attrs });
    const no = f('Employee_No', { maxlength: 20 }); const nm = f('Employee_Name', { maxlength: 80 }); const mob = f('Mobile', { type: 'tel', maxlength: 14 }); const pl = f('Route_Place', { maxlength: 60 });
    const call = h('select', {}, h('option', { value: 'No' }, 'No'), h('option', { value: 'Yes' }, 'Yes')); call.value = e ? e.Phone_Call_Needed || 'No' : 'No';
    const typ = h('select', {}, h('option', { value: 'Keypad' }, 'Keypad'), h('option', { value: 'Android' }, 'Android')); typ.value = e ? e.User_Type || 'Keypad' : 'Keypad';
    const st = h('select', {}, h('option', { value: 'Active' }, 'Active'), h('option', { value: 'Inactive' }, 'Inactive')); st.value = e ? e.Status || 'Active' : 'Active';
    dialog(e ? `Edit ${e.Employee_Name}` : 'Add employee', [
      h('label', { class: 'field' }, h('b', {}, 'Employee ID'), no), h('label', { class: 'field' }, h('b', {}, 'Name'), nm), h('label', { class: 'field' }, h('b', {}, 'Mobile'), mob),
      h('label', { class: 'field' }, h('b', {}, 'Boarding place (route)'), pl), h('label', { class: 'field' }, h('b', {}, 'Phone call needed'), call), h('label', { class: 'field' }, h('b', {}, 'Phone type'), typ),
      h('label', { class: 'field' }, h('b', {}, 'Status'), st),
    ], async (setError) => {
      try {
        await api.post('/api/v1/sms/employees', { Staff_ID: e ? e.Staff_ID : undefined, Version: e ? e.Version : undefined, Employee_No: no.value, Employee_Name: nm.value, Mobile: mob.value, Route_Place: pl.value, Phone_Call_Needed: call.value, User_Type: typ.value, Status: st.value });
        toast('Saved'); drawEmployees(); return true;
      } catch (err) { setError(err.message); return false; }
    });
  }

  mount(outlet, statusBox, h('div', { class: 'two-cards' }, settingsBox, testBox), tplBox, empBox,
    h('p', { class: 'note' }, 'Messages go out from the SIM of the gateway phone (OpenSMS or Traccar SMS Gateway app); the phone must stay on, charged and online. Your carrier plan applies to every SMS.'));
  await drawStatus();
  drawTemplates();
  drawEmployees();
}
