'use strict';

const { toIstDate } = require('../../utils/dates');
const { normalizeRole } = require('../../config/roles');

const COST_ROLES = new Set(['SUPER_ADMIN', 'ADMIN']);
const seesCosts = (user) => COST_ROLES.has(normalizeRole(user && user.role) || String((user && user.role) || '').toUpperCase());

/**
 * Ask OTMS (29 Dec 2026) – a read-only help bot that answers only from OTMS data.
 *
 *   1. Understand the question: Cloudflare Workers AI turns it into { topic, vehicle, period } (JSON only).
 *      If the AI is not set up, busy or over the daily limit, a simple word match does the same job.
 *   2. Fetch: the same services the screens use (trips, Fleet MIS costs, dashboard, vehicle master).
 *      The AI never sees the data and never writes a number – every figure comes from OTMS's own code.
 *   3. Answer: fixed sentences with the figures, and a link to the screen that shows them.
 *
 * Nothing is ever written to the sheets. Cost figures, cost questions and cost links only for Super Admin and Admin
 * (29 Dec 2026, owner's rule) – everyone else gets no ₹ figure, no cost example and no mention that costs exist.
 */
const MODEL = '@cf/meta/llama-3.1-8b-instruct';
const TOPICS = ['trips', 'fuel', 'cost', 'documents', 'missing', 'overview', 'vehicle', 'help', 'none'];
const COST_TOPICS = new Set(['cost']);
const PER_USER_HOUR = 40;      // questions per person per hour
const AI_PER_DAY = 400;        // AI calls per day (inside the free Workers AI allowance); after that the word match answers

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const inr = (n) => `₹${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
const num = (n) => Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const plate = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const ymd = (d) => d.toISOString().slice(0, 10);
const nice = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/**
 * How-to guides (30 Dec 2026, owner): Ask OTMS explains how each module works and how to enter data.
 * It never talks about Reports. Each entry: [words, module title, steps, screen].
 */
const HELP = [
  [/trip|km|odometer|passenger/, 'Daily Entry › Trips', [
    'Open Daily Entry › Trips and press Add entry.',
    'Pick the date, vehicle, driver and route from the lists (do not type a new spelling).',
    'Type the start KM and closing KM – the total KM is worked out for you. Closing KM must be more than start KM, and a trip may not overlap the same bus\'s earlier trip.',
    'Add passengers, times and remarks if asked, then Save. For many trips at once use Daily sheet, or Import from Excel › Download template › Preview › Import.',
  ], '#/daily/trips'],
  [/fuel|diesel|litre|liter|fill/, 'Daily Entry › Fuel', [
    'Open Daily Entry › Fuel and press Add entry.',
    'Pick the date, card number and vehicle, choose the product (diesel), then type the litres and rate per litre – the amount fills in as litres × rate.',
    'Pick the bunk and driver, type the odometer KM at the fill and the bill no.',
    'Set Full tank? to Yes when the tank was filled to the top – KM per litre is counted from full tank to full tank.',
    'The same bill number cannot be entered twice. Save. Many fills: Import from Excel › Download template.',
  ], '#/daily/fuel'],
  [/maint|repair|service|job card|spare|tyre/, 'Daily Entry › Maintenance', [
    'Open Daily Entry › Maintenance and press Add entry.',
    'Type the bill date and bill no, pick the vehicle and vendor (type a new name to add it), choose the work category and service type.',
    'Type the workshop in / out dates, odometer KM, work done and the spares, labour and other amounts.',
    'Attach the bill copy under Documents before Save – the monthly bill cannot be sent without it.',
    'Job cards go to Approvals › Maintenance job cards for approval.',
  ], '#/daily/maintenance'],
  [/fastag|toll/, 'Daily Entry › FASTag', [
    'Open Daily Entry › FASTag. Press Add entry for one recharge or toll, or Import statement for the bank\'s FASTag statement.',
    'Type the date and time, pick the vehicle and type, then the toll plaza, amount and bank reference. Save.',
  ], '#/daily/fastag'],
  [/clean|alcohol|breath/, 'Daily Entry › Cleaning', [
    'Open Daily Entry › Cleaning and press Daily sheet, then choose the date – every driver who ran a trip that day is listed.',
    'For each driver mark Cleaning, Alcohol check and Uniform as OK or Not OK (use "+ Add a vehicle not in trips" if one is missing).',
    'Attach the gate entry register and alcohol check report once for the whole sheet under Documents, then Save.',
  ], '#/daily/cleaning'],
  [/overtime|\bot\b/, 'Daily Entry › Overtime', [
    'Open Daily Entry › Overtime and press Add entry.',
    'Pick the OT date, driver and vehicle, type the start / end KM, purpose, in time and out time. The OT rule and amount are worked out from the OT slab.',
    'Attach the vehicle entry pass and gate entry register under Documents, then Save. It goes to Approvals › Overtime entries; only approved OT is paid.',
  ], '#/daily/overtime'],
  [/food|allowance|batta/, 'Daily Entry › Food allowance', [
    'Open Daily Entry › Food allowance and press Add entry.',
    'Pick the date, driver and vehicle and choose the allowance type. Attach the gate entry register under Documents, then Save.',
  ], '#/daily/food'],
  [/other expense|misc/, 'Daily Entry › Other expenses', [
    'Open Daily Entry › Other expenses and press Add entry. Pick the date and vehicle, choose the type, type the amount and details, then Save.',
  ], '#/daily/other'],
  [/bill|send|month end|approv|sent back/, 'Monthly Bills › Bills', [
    'At month end open Monthly Bills › Bills. Cleaning, Maintenance, Food allowance and Overtime each have a bill for the month.',
    'Open the bill and read the checks (missing days, duplicates, odometer going back). Fix any red item in Daily Entry first.',
    'Press Send for approval. It goes to Manager – Fleet → Sr. Manager – Admin → Head – Factory & WH. The bell (top right) shows when it is approved or sent back, and why.',
    'After the final approval the month is locked and its entries cannot be changed.',
  ], '#/bills/status'],
  [/duty|week plan|namaz|loadman/, 'Fleet Planning › Duty plan', [
    'Open Fleet Planning › Duty plan and choose the week.',
    'Check the driver and bus for each duty (pick from the list or swap two drivers), then Save.',
    'Press Send to approve. After the Factory Head approves, the plan is locked. PDF gives the Tamil duty sheet.',
  ], '#/planning/duty-plan'],
  [/allocation|allocate|which bus|bus plan/, 'Fleet Planning › Bus allocation', [
    'Open Fleet Planning › Bus allocation and press Add.',
    'Pick the date, the bus and the route. Pick the driver if known – the Emp ID fills in by itself from Driver Master. Save.',
    'PDF for a date prints the plan of one day (a Sunday plan gets the Tamil note at the bottom).',
  ], '#/planning/bus-allocation'],
  [/breakdown|sms|whatsapp|alternate bus/, 'Fleet Planning › Breakdown SMS', [
    'Open Fleet Planning › Breakdown SMS and pick the bus that broke down (and the alternate bus if one is sent).',
    'The starting place (Route Master From location) of the route that bus ran that day is added. Add more with "+ Add a place", or type a place that is not in the list and press Add place.',
    'Employees whose Route Place (Transport Employees) is one of the chosen places get the message.',
    'Choose the message, type the expected time and press Preview to see who will be told. Then Save / Send, and use the WhatsApp channel and Google Messages buttons.',
  ], '#/planning/breakdown-sms'],
  [/vehicle master|driver master|route master|vendor|fuel card|master|add (a )?(vehicle|driver|route)/, 'Masters', [
    'Open Masters and pick Vehicles, Drivers, Routes, Vendors or Fuel cards.',
    'Press Add, fill the form and Save. Keep insurance, FC, permit, PUC and licence dates up to date – the Dashboard warns 30 days before they expire.',
  ], '#/masters/vehicles'],
  [/edit|mistake|wrong|correct|delete|remove/, 'Fixing a wrong entry', [
    'Open the entry and press Edit, change the value and Save. Every change is kept in the audit log.',
    'Data entry users can view, edit and download but not delete. Ask an Admin if a row must be removed.',
    'Entries of a locked (approved) month cannot be changed.',
  ], '#/daily/trips'],
  [/password|sign in|login|log in/, 'Signing in', [
    'Sign in with the user name and password given by the Admin. Change it: your name (top right) › Change password.',
    'Forgot it? Ask your OTMS administrator to reset it. Super Admin and Admin sign in with Google.',
  ], '#/dashboard'],
];

const MODULES = [
  'OTMS has these modules:',
  'Dashboard – today\'s trips, vehicles with no trip yet, documents expiring and alcohol check failures.',
  'Daily Entry – Trips, Fuel, FASTag, Maintenance, Food allowance, Cleaning, Overtime and Other expenses, entered every day.',
  'Monthly Bills – the month-end bills for Cleaning, Maintenance, Food allowance and Overtime, sent for approval.',
  'Approvals – managers approve bills, duty plans, overtime entries and job cards.',
  'Fleet Planning – Duty plan, Bus allocation, Breakdown SMS and SMS history.',
  'Masters – Vehicles, Drivers, Routes, Vendors and Fuel cards used by every form.',
  'Ask "how do I enter trips?" (or fuel, maintenance, overtime, bills…) for the steps.',
];

function createAssistantService({ db, services, reports, dashboard, clock = () => new Date(), ai = null, model = MODEL, logger = null }) {
  const perUser = new Map();   // userId -> [timestamps]
  const aiDay = { day: '', count: 0 };

  // ---- dates ---------------------------------------------------------------------------------------------------
  function period(text, now) {
    const t = String(text || '').toLowerCase();
    const [y, m] = now.split('-').map(Number);
    const first = (yy, mm) => ymd(new Date(Date.UTC(yy, mm - 1, 1)));
    const last = (yy, mm) => ymd(new Date(Date.UTC(yy, mm, 0)));
    const range = t.match(/(\d{4}-\d{2}-\d{2})\s*(?:\.\.|to|–|-)\s*(\d{4}-\d{2}-\d{2})/);
    if (range) return { from: range[1] <= range[2] ? range[1] : range[2], to: range[1] <= range[2] ? range[2] : range[1] };
    const one = t.match(/\b(\d{4}-\d{2}-\d{2})\b/);
    if (one) return { from: one[1], to: one[1] };
    if (/yesterday|நேற்று/.test(t)) { const d = ymd(new Date(Date.parse(`${now}T00:00:00Z`) - 86400000)); return { from: d, to: d }; }
    if (/today|இன்று/.test(t)) return { from: now, to: now };
    if (/last\s*3\s*months|last three months/.test(t)) return { from: first(y, m - 2), to: now };
    if (/last\s*6\s*months/.test(t)) return { from: first(y, m - 5), to: now };
    if (/last\s*month|previous month|கடந்த மாதம்/.test(t)) return { from: first(y, m - 1), to: last(y, m - 1) };
    if (/this\s*year/.test(t)) return { from: `${y}-01-01`, to: now };
    for (let i = 0; i < 12; i += 1) {
      const name = MONTHS[i];
      const re = new RegExp(`\\b(${name}|${name.slice(0, 3)})\\b\\s*(\\d{4})?`);
      const hit = t.match(re);
      if (hit) {
        const yy = hit[2] ? Number(hit[2]) : (i + 1 > m ? y - 1 : y);
        return { from: first(yy, i + 1), to: last(yy, i + 1) < now ? last(yy, i + 1) : now };
      }
    }
    return { from: first(y, m), to: now }; // this month
  }

  // ---- understanding the question -------------------------------------------------------------------------------
  function wordMatch(q) {
    const t = q.toLowerCase();
    let topic = 'none';
    if (/how (do|to|can|does)|where (do|can|is)|எப்படி|module|menu|what can|features|steps/.test(t)) topic = 'help';
    else if (/expir|insurance|\bfc\b|permit|puc|road tax|licen[cs]e|due/.test(t)) topic = 'documents';
    else if (/no trip|not entered|missing|pending entr/.test(t)) topic = 'missing';
    else if (/cost|spend|spent|expense|amount|rupee|₹|cheap|costl|price|bill amount|செலவு/.test(t)) topic = 'cost';
    else if (/fuel|diesel|litre|liter|mileage|km\s*\/?\s*l|kmpl|km per litre|டீசல்/.test(t)) topic = 'fuel';
    else if (/trip|km|kilomet|passenger|overload|on time|late|பயணம்/.test(t)) topic = 'trips';
    else if (/alcohol|cleaning|summary|overview|how many vehicles/.test(t)) topic = 'overview';
    else if (/seat|capacity|tank|type of|details of|vehicle info/.test(t)) topic = 'vehicle';
    else if (/(tn|ka|ap|py)\s?\d{2}/.test(t)) topic = 'vehicle';
    return { topic, vehicle: '', period: q, via: 'words' };
  }

  async function understand(q, now) {
    const fallback = wordMatch(q);
    if (!ai || typeof ai.run !== 'function') return fallback;
    if (aiDay.day !== now) { aiDay.day = now; aiDay.count = 0; }
    if (aiDay.count >= AI_PER_DAY) return fallback;
    aiDay.count += 1;
    const system = [
      'You sort questions for OTMS, a bus and vehicle fleet system of Otto Clothing. Reply with ONE JSON object only, no other text.',
      `Keys: "topic" (one of ${TOPICS.join(', ')}), "vehicle" (vehicle number written in the question, else ""), "period" (the time words from the question, e.g. "last month", "november 2026", "today", else "").`,
      'trips = trips, KM run, passengers, overloaded, on time / late. fuel = diesel litres, KM per litre, mileage. cost = money, cost, expense, cost per KM, costliest vehicles.',
      'documents = insurance / FC / permit / PUC / road tax / licence expiry. missing = vehicles with no trip entered. overview = month summary, alcohol check failures, cleaning checks.',
      'vehicle = details of one vehicle (type, seats, tank). help = how an OTMS module works, what modules there are, or how to enter data. none = anything not about this fleet data (general knowledge, jokes, other companies, writing, coding).',
      'The question may be in English or Tamil.',
    ].join('\n');
    try {
      const out = await ai.run(model, { messages: [{ role: 'system', content: system }, { role: 'user', content: q.slice(0, 400) }], max_tokens: 80, temperature: 0 });
      const text = String((out && (out.response ?? out.result?.response)) || '');
      const json = JSON.parse((text.match(/\{[\s\S]*\}/) || ['{}'])[0]);
      const topic = TOPICS.includes(json.topic) ? json.topic : fallback.topic;
      return { topic, vehicle: String(json.vehicle || ''), period: `${json.period || ''} ${q}`, via: 'ai' };
    } catch (err) {
      if (logger) logger.warn('assistant.ai_failed', { message: err.message });
      return fallback;
    }
  }

  // ---- vehicle lookup ------------------------------------------------------------------------------------------
  async function findVehicle(q, hint) {
    const vehicles = (await db.repo('vehicles').findAll()).filter((v) => v.Vehicle_No);
    const text = plate(`${hint} ${q}`);
    let best = null;
    for (const v of vehicles) {
      const p = plate(v.Vehicle_No);
      if (p.length >= 6 && text.includes(p) && (!best || p.length > plate(best.Vehicle_No).length)) best = v;
    }
    if (best) return { vehicle: best };
    // Only the last 4 digits ("6138"): fine when exactly one vehicle ends with them.
    const digits = [...`${hint} ${q}`.matchAll(/\b(\d{4})\b/g)].map((x) => x[1]).filter((d) => !/^20\d{2}$/.test(d));
    for (const d of digits) {
      const hits = vehicles.filter((v) => plate(v.Vehicle_No).endsWith(d));
      if (hits.length === 1) return { vehicle: hits[0] };
      if (hits.length > 1) return { vehicle: null, many: hits.map((v) => v.Vehicle_No) };
    }
    return { vehicle: null };
  }

  // ---- answers -------------------------------------------------------------------------------------------------
  const linkTo = (route, label, params = {}) => {
    const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v)).toString();
    return { route: q ? `${route}?${q}` : route, label };
  };
  const span = (p) => ({ from: p.from, to: p.to });
  const when = (p) => (p.from === p.to ? nice(p.from) : `${nice(p.from)} – ${nice(p.to)}`);

  async function tripsAnswer(v, p) {
    const out = await services.trips.list({ from: p.from, to: p.to, ...(v ? { vehicle: v.Vehicle_No } : {}), page: 1, pageSize: 1, export: '1' });
    const s = out.summary;
    const who = v ? v.Vehicle_No : 'all vehicles';
    const tripsLink = linkTo('#/daily/trips', v ? `Open ${v.Vehicle_No} trips` : 'Open these trips', { vehicle: v && v.Vehicle_ID, ...span(p) });
    if (!s.trips) return { lines: [`No trips are entered for ${who} in ${when(p)}.`], links: [tripsLink] };
    const lines = [
      `${who} – ${when(p)}: ${num(s.trips)} trips, ${num(s.km)} KM, ${num(s.employees)} passengers.`,
      `Overloaded trips: ${num(s.overloaded)}${s.onTime + s.late ? ` · On time: ${num(s.onTime)} · Late: ${num(s.late)}` : ''}.`,
    ];
    let table = null;
    if (!v && out.byVehicle.length) {
      const top = [...out.byVehicle].sort((a, b) => b.km - a.km).slice(0, 5);
      table = { head: ['Vehicle', 'Trips', 'KM', 'Overloaded'], rows: top.map((x) => [x.Vehicle_No, num(x.trips), num(x.km), num(x.overloaded)]), note: 'Top 5 by KM' };
    }
    return { lines, table, links: [tripsLink] };
  }

  async function fuelAnswer(v, p, canCost) {
    const r = await reports.vehicleCosts({ from: p.from, to: p.to });
    const fills = linkTo('#/daily/fuel', v ? `Open ${v.Vehicle_No} fuel fills` : 'Open these fuel fills', { vehicle: v && v.Vehicle_ID, ...span(p) });
    const fuelLinks = [fills];
    if (v) {
      const row = r.rows.find((x) => x.Vehicle_ID === v.Vehicle_ID || plate(x.Vehicle_No) === plate(v.Vehicle_No));
      if (!row || !row.fuelLitres) return { lines: [`No diesel fills found for ${v.Vehicle_No} in ${when(p)}${row ? '' : ' (or the vehicle has Include in MIS = No)'}.`], links: [fills] };
      const lines = [`${v.Vehicle_No} – ${when(p)}: ${num(row.fuelLitres)} litres diesel, ${num(row.km)} KM, KM per litre ${row.kmPerLitre ?? 'N/A'}${row.typeKmPerLitre ? ` (${row.Vehicle_Type} average ${row.typeKmPerLitre})` : ''}.`];
      if (row.lowMileage) lines.push('Mileage is well below the average for this vehicle type – check fills against the odometer.');
      if (canCost) lines.push(`Fuel cost: ${inr(row.fuel)}.`);
      return { lines, links: fuelLinks };
    }
    const t = r.totals;
    const low = r.rows.filter((x) => x.kmPerLitre !== null).sort((a, b) => a.kmPerLitre - b.kmPerLitre).slice(0, 5);
    const lines = [`${when(p)} (${(r.scope && r.scope.label) || 'counted vehicles'}): ${num(t.fuelLitres)} litres diesel, fleet KM per litre ${t.kmPerLitre ?? 'N/A'}.`];
    if (canCost) lines.push(`Fuel cost: ${inr(t.fuel)}.`);
    return { lines, table: low.length ? { head: ['Vehicle', 'KM / L', 'Litres', 'KM'], rows: low.map((x) => [x.Vehicle_No, num(x.kmPerLitre), num(x.fuelLitres), num(x.km)]), note: 'Lowest KM per litre' } : null, links: fuelLinks };
  }

  async function documentsAnswer(v, canCost) {
    const d = await dashboard.summary();
    let list = d.alerts;
    if (v) list = list.filter((a) => plate(a.name) === plate(v.Vehicle_No));
    if (!list.length) return { lines: [v ? `Nothing expired or due in the next 30 days for ${v.Vehicle_No}.` : 'Nothing expired or due in the next 30 days.'], links: [linkTo('#/dashboard', 'Open Dashboard')] };
    const due = list.filter((a) => a.days >= 0); const exp = list.filter((a) => a.days < 0);
    const docLink = v ? linkTo('#/masters/vehicles', `Open ${v.Vehicle_No} in Vehicles`, { q: v.Vehicle_No }) : linkTo('#/dashboard', 'Open Dashboard');
    return {
      lines: [`${v ? `${v.Vehicle_No}: ` : ''}${due.length} due in the next 30 days, ${exp.length} expired.`],
      table: { head: ['Status', 'Document', 'Vehicle / driver', 'Expiry'], rows: [...due, ...exp].slice(0, 12).map((a) => [a.days < 0 ? 'Expired' : `${a.days} days left`, a.what, a.name, nice(a.date)]), note: list.length > 12 ? `First 12 of ${list.length}` : '' },
      links: [docLink],
    };
  }

  async function missingAnswer(p, now) {
    const day = p.from === p.to ? p.from : now;
    const d = await dashboard.summary({ day });
    const miss = d.todayStats.missingToday || [];
    const head = `${nice(d.today)}: ${num(d.todayStats.vehiclesWithTrip)} of ${num(d.todayStats.activeVehicles)} vehicles have a trip entered.`;
    const links = [linkTo('#/dashboard', `Open Dashboard for ${nice(d.today)}`, { day: d.today }), linkTo('#/daily/trips', `Open trips of ${nice(d.today)}`, { from: d.today, to: d.today })];
    return { lines: miss.length ? [head, `No trip yet (ran in the 7 days before): ${miss.slice(0, 30).join(', ')}${miss.length > 30 ? ' …' : ''}.`] : [head, 'Every vehicle that ran in the last 7 days has a trip.'], links };
  }

  async function overviewAnswer(p) {
    const d = await dashboard.summary({ from: p.from, to: p.to });
    const m = d.month;
    const lines = [
      `${when(p)}: ${num(m.trips)} trips, ${num(m.km)} KM, ${num(m.passengers)} passengers, ${num(m.overloaded)} overloaded.`,
      `Cleaning checks: ${num(m.cleaningChecks)} · Alcohol check failures: ${num(m.alcoholFails)}.`,
    ];
    return { lines, table: d.alcohol.length ? { head: ['Driver', 'Vehicle', 'Failures'], rows: d.alcohol.slice(0, 10).map((x) => [x.Driver_Name, x.Vehicle_No || '', num(x.count)]), note: 'Alcohol check failures' } : null, links: [linkTo('#/dashboard', 'Open Dashboard for this period', span(p))] };
  }

  function vehicleAnswer(v) {
    const pick = (k) => (v[k] === undefined || v[k] === '' ? '—' : v[k]);
    return {
      lines: [
        `${v.Vehicle_No}: ${pick('Vehicle_Type')}, ${pick('Capacity')} seats, tank ${pick('Tank_Capacity')} L, status ${pick('Status')}, Include in MIS: ${pick('Include_In_MIS')}.`,
        `Insurance ${pick('Insurance_Expiry')} · FC ${pick('FC_Expiry')} · Permit ${pick('Permit_Expiry')} · PUC ${pick('PUC_Expiry')}.`,
      ],
      links: [linkTo('#/masters/vehicles', `Open ${v.Vehicle_No} in Vehicles`, { q: v.Vehicle_No })],
    };
  }

  function helpAnswer(q) {
    const t = q.toLowerCase();
    if (/module|menu|what can|what does otms|how does otms|overview of otms|features/.test(t)) return { lines: MODULES, links: [] };
    const hits = HELP.filter(([re]) => re.test(t)).slice(0, 2);
    if (!hits.length) return { lines: MODULES, links: [] };
    const lines = [];
    hits.forEach(([, title, steps]) => { lines.push(`${title}:`); steps.forEach((x, i) => lines.push(`${i + 1}. ${x}`)); });
    return { lines, links: hits.map(([, title, , route]) => linkTo(route, `Open ${title}`)) };
  }

  const OUTSIDE = 'I can explain how each OTMS module works and how to enter data, and look up trips, KM, passengers, diesel, vehicle documents, vehicles with no trip and vehicle details.';
  const SAMPLES = ['What modules does OTMS have?', 'How do I enter a trip?', 'How do I enter a fuel fill?', 'How do I send a monthly bill?', 'Vehicles with no trip today', 'Which documents expire soon?'];

  return {
    samples() { return SAMPLES; },

    async ask({ question, user }) {
      const q = String(question || '').trim().slice(0, 400);
      if (!q) return { lines: ['Type a question about OTMS data.'], links: [] };
      const nowMs = clock().getTime();
      const mine = (perUser.get(user.id) || []).filter((t) => nowMs - t < 3600000);
      if (mine.length >= PER_USER_HOUR) return { lines: [`You have asked ${PER_USER_HOUR} questions in the last hour – please wait a little.`], links: [] };
      mine.push(nowMs); perUser.set(user.id, mine);

      const now = toIstDate(clock());
      const u = await understand(q, now);
      const p = period(u.period, now);
      const canCost = seesCosts(user);
      const found = await findVehicle(q, u.vehicle);
      let res;
      if (found.many) res = { lines: [`More than one vehicle matches: ${found.many.join(', ')}. Please type the full number.`], links: [] };
      else if (COST_TOPICS.has(u.topic)) res = { lines: [OUTSIDE], links: [] }; // 30 Dec 2026: no Reports / cost answers in Ask OTMS
      else if (u.topic === 'trips') res = await tripsAnswer(found.vehicle, p);
      else if (u.topic === 'fuel') res = await fuelAnswer(found.vehicle, p, canCost);
            else if (u.topic === 'documents') res = await documentsAnswer(found.vehicle, canCost);
      else if (u.topic === 'missing') res = await missingAnswer(p, now);
      else if (u.topic === 'overview') res = await overviewAnswer(p);
      else if (u.topic === 'vehicle' && found.vehicle) res = vehicleAnswer(found.vehicle);
      else if (u.topic === 'vehicle') res = { lines: ['Which vehicle? Type its number, e.g. TN 87 H 6138.'], links: [] };
      else if (u.topic === 'help') res = helpAnswer(q);
      else res = { lines: [OUTSIDE], links: [] };
      if (logger) logger.info('assistant.ask', { userId: user.id, topic: u.topic, via: u.via });
      return { ...res, topic: u.topic, via: u.via, period: p };
    },
  };
}

module.exports = { createAssistantService, MODEL };
