/**
 * Tiny DOM helpers. Text is ALWAYS set with textContent (never innerHTML),
 * so data from the server can never run as code in the page.
 *
 *   h('button', { class: 'btn', onclick: save }, 'Save')
 */
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
}

export function mount(el, ...children) {
  clear(el);
  append(el, children);
  return el;
}

/** Simple line icons drawn as SVG paths (own artwork). */
const ICONS = {
  refresh: 'M20 11a8 8 0 10-2.3 5.7M20 4v7h-7',
  menu: 'M3 6h18M3 12h18M3 18h18',
  home: 'M3 11l9-8 9 8M5 10v10h5v-6h4v6h5V10',
  archive: 'M3 4h18v4H3zM5 8v12h14V8M10 12h4',
  database: 'M12 3c4.4 0 8 1.3 8 3s-3.6 3-8 3-8-1.3-8-3 3.6-3 8-3zM4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6',
  truck: 'M2 6h11v10H2zM13 10h5l3 3v3h-8M6 19a2 2 0 100-4 2 2 0 000 4zM17 19a2 2 0 100-4 2 2 0 000 4z',
  user: 'M12 12a4 4 0 100-8 4 4 0 000 8zM4 21c1-4 4-6 8-6s7 2 8 6',
  users: 'M9 11a4 4 0 100-8 4 4 0 000 8zM2 21c.8-3.5 3.5-5.5 7-5.5s6.2 2 7 5.5M16 3.5a4 4 0 010 7.5M18 15.5c2 .8 3.4 2.6 4 5.5',
  route: 'M6 19a2 2 0 100-4 2 2 0 000 4zM18 9a2 2 0 100-4 2 2 0 000 4zM6 15V9a3 3 0 013-3h7M18 9v6a3 3 0 01-3 3H8',
  store: 'M3 9l2-5h14l2 5M4 9v11h16V9M3 9h18M9 20v-6h6v6',
  card: 'M2 6h20v12H2zM2 10h20M6 15h4',
  trip: 'M4 4h16v16H4zM8 2v4M16 2v4M4 9h16M8 13h3M8 16h6',
  fuel: 'M4 21V5a2 2 0 012-2h6a2 2 0 012 2v16M4 21h10M14 9h2a2 2 0 012 2v6a1.5 1.5 0 003 0V8l-3-3M7 7h4',
  wrench: 'M14 6a4 4 0 015 5l-9 9-3 1 1-3 9-9M14 6l4 4',
  tag: 'M3 12V3h9l9 9-9 9zM7.5 7.5h.01',
  food: 'M5 3v8a2 2 0 004 0V3M7 11v10M17 3c-2 0-3 2.5-3 6h3v12',
  clean: 'M12 3l1.8 4.2L18 9l-4.2 1.8L12 15l-1.8-4.2L6 9l4.2-1.8zM18 15l.9 2.1L21 18l-2.1.9L18 21l-.9-2.1L15 18l2.1-.9z',
  bell: 'M6 16V11a6 6 0 0112 0v5l2 2H4zM10 20a2 2 0 004 0',
  clock: 'M12 21a9 9 0 100-18 9 9 0 000 18zM12 7v5l3 3',
  check: 'M4 12l5 5L20 6',
  chart: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
  shield: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z',
  key: 'M15 9a4 4 0 11-8 0 4 4 0 018 0zM13.5 11.5L21 19M18 16l2-2M16 14l2-2',
  logout: 'M15 4h4v16h-4M10 8l-4 4 4 4M6 12h11',
  // 30 Dec 2026: icons for tabs and dashboard tiles (own artwork)
  bus: 'M4 4h16v12H4zM4 10h16M7 16v3M17 16v3M7.5 13h.01M16.5 13h.01M8 7h8',
  tyre: 'M12 21a9 9 0 100-18 9 9 0 000 18zM12 15a3 3 0 100-6 3 3 0 000 6zM12 3v6M12 15v6M3 12h6M15 12h6',
  sms: 'M4 5h16v11H9l-5 4zM8 10h8M8 13h5',
  lock: 'M6 11h12v9H6zM8 11V8a4 4 0 018 0v3M12 15v2',
  rupee: 'M7 4h10M7 8h10M9 4c3 0 5 1.5 5 4s-2 4-5 4H8l7 8',
  alert: 'M12 3l10 17H2zM12 10v4M12 17h.01',
  settings: 'M12 15a3 3 0 100-6 3 3 0 000 6zM19 12l2-1-1-3-2 .3-1.3-1.3L17 5l-3-1-1 2h-2L10 4 7 5l.3 2L6 8.3 4 8l-1 3 2 1v1.5L3 15l1 3 2-.3L7.3 19 7 21l3 1 1-2h2l1 2 3-1-.3-2 1.3-1.3 2 .3 1-3-2-1.5z',
  doc: 'M6 3h9l4 4v14H6zM14 3v5h5M9 12h7M9 16h7',
  calendar: 'M4 5h16v15H4zM4 10h16M8 3v4M16 3v4M8 14h2M14 14h2',
  people: 'M8 11a3 3 0 100-6 3 3 0 000 6zM16 11a3 3 0 100-6 3 3 0 000 6zM2 20c.6-3 3-5 6-5s5.4 2 6 5M14 15.5c.6-.3 1.3-.5 2-.5 3 0 5.4 2 6 5',
  ontime: 'M12 21a9 9 0 100-18 9 9 0 000 18zM8 12l3 3 5-6',
  overload: 'M8 7a3 3 0 100-6 3 3 0 000 6zM16 7a3 3 0 100-6 3 3 0 000 6zM3 14c.6-3 2.6-4.5 5-4.5s4.4 1.5 5 4.5M11 14c.6-3 2.6-4.5 5-4.5s4.4 1.5 5 4.5M4 18h16M18 16l2 2-2 2',
  breath: 'M9 3h6v4H9zM10 7v3a2 2 0 01-2 2v7a2 2 0 002 2h4a2 2 0 002-2v-7a2 2 0 01-2-2V7M10 16h4',
  link: 'M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1',
  savings: 'M4 12a8 6 0 0116 0v4l-2 3h-3v-2H9v2H6l-2-3zM15 10h.01M9 6l2 2',
  budget: 'M12 3v9h9a9 9 0 11-9-9zM15 3a6 6 0 016 6h-6z',
  broom: 'M14 3l-4 8M7 11h8l2 10H5zM9 15v6M13 15v6',
};

export function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', ICONS[name] || ICONS.home);
  svg.appendChild(path);
  return svg;
}

// ---- formatting (India) ----
const dtFmt = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
});
export function formatDateTime(value) {
  const t = Date.parse(String(value || ''));
  return Number.isNaN(t) ? '' : dtFmt.format(new Date(t));
}
/** "2026-12-22" -> "22 Dec 2026" (dates are calendar dates; no time zone shift). */
export function formatDate(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ''));
  if (!m) return String(ymd || '');
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${Number(m[3])} ${months[Number(m[2]) - 1]} ${m[1]}`;
}

/** Today's date in India as "YYYY-MM-DD". */
export function todayIst() {
  return new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
}

export function formatNumber(n) {
  return new Intl.NumberFormat('en-IN').format(n);
}

/** Small notice in the corner that disappears by itself. */
export function toast(message, kind = 'good') {
  let box = document.getElementById('toasts');
  if (!box) { box = h('div', { id: 'toasts', 'aria-live': 'polite' }); document.body.appendChild(box); }
  const t = h('div', { class: `toast ${kind}`, role: kind === 'bad' ? 'alert' : 'status' }, message);
  box.appendChild(t);
  setTimeout(() => t.remove(), 4000);
}
