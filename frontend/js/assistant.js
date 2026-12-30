import { h } from './core/dom.js';
import { api } from './core/api.js';

/**
 * Ask OTMS (29 Dec 2026) – a small chat panel, bottom right on every screen after sign-in.
 * Read-only: it explains the modules and how to enter data, and answers from OTMS data. No Reports or costs (30 Dec 2026).
 */
let root = null;

function bubble(who, ...kids) { return h('div', { class: `ask-msg ${who}` }, ...kids); }

function answerView(a) {
  const parts = (a.lines || []).map((t) => h('p', {}, t));
  if (a.table && a.table.rows && a.table.rows.length) {
    parts.push(h('div', { class: 'ask-table' },
      a.table.note ? h('small', {}, a.table.note) : null,
      h('table', {},
        h('thead', {}, h('tr', {}, a.table.head.map((x, i) => h('th', { class: i ? 'num' : null }, x)))),
        h('tbody', {}, a.table.rows.map((r) => h('tr', {}, r.map((x, i) => h('td', { class: i ? 'num' : null }, x))))))));
  }
  if (a.links && a.links.length) parts.push(h('p', { class: 'ask-links' }, a.links.map((l) => h('a', { href: l.route, onclick: () => close() }, `${l.label} ›`))));
  return parts;
}

function close() { if (root) { root.panel.hidden = true; root.btn.setAttribute('aria-expanded', 'false'); } }

export function showAssistant(on) {
  if (!root && on) build();
  if (!root) return;
  root.wrap.hidden = !on;
  if (!on) close();
}

function build() {
  const log = h('div', { class: 'ask-log', 'aria-live': 'polite' },
    bubble('bot', h('p', {}, 'Hi! I can explain how each OTMS module works and how to enter data (trips, fuel, maintenance, overtime, bills…), and look up trips, KM, diesel, vehicle documents and vehicles with no trip. I only read; I never change anything.')));
  const chips = h('div', { class: 'ask-chips' });
  const input = h('input', { type: 'text', maxlength: 400, placeholder: 'e.g. How do I enter a trip?', 'aria-label': 'Your question', autocomplete: 'off' });
  const send = h('button', { class: 'btn primary small', type: 'submit' }, 'Ask');
  const form = h('form', { class: 'ask-form' }, input, send);

  async function ask(q) {
    const question = String(q || '').trim();
    if (!question) return;
    log.append(bubble('me', h('p', {}, question)));
    chips.hidden = true; // more room for answers once the chat has started
    const wait = bubble('bot', h('p', { class: 'muted' }, 'Looking it up…'));
    log.append(wait); log.scrollTop = log.scrollHeight;
    input.value = ''; send.disabled = true;
    try {
      const a = await api.post('/api/v1/assistant/ask', { question });
      wait.replaceChildren(...answerView(a));
    } catch (err) {
      wait.replaceChildren(h('p', { class: 'bad' }, err.message || 'Could not get an answer – try again.'));
    } finally { send.disabled = false; log.scrollTop = log.scrollHeight; input.focus(); }
  }
  form.addEventListener('submit', (e) => { e.preventDefault(); ask(input.value); });

  const panel = h('section', { class: 'ask-panel', hidden: true, role: 'dialog', 'aria-label': 'Ask OTMS' },
    h('header', {}, h('b', {}, 'Ask OTMS'), h('small', {}, ' read-only · answers from OTMS data'),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close', onclick: () => close() }, '✕')),
    log, chips, form);
  const btn = h('button', { class: 'ask-btn', type: 'button', 'aria-expanded': 'false', 'aria-label': 'Ask OTMS', title: 'Ask OTMS' }, '💬 Ask OTMS');
  let loaded = false;
  btn.addEventListener('click', async () => {
    const open = panel.hidden;
    panel.hidden = !open; btn.setAttribute('aria-expanded', String(open));
    if (open) {
      input.focus();
      if (!loaded) {
        loaded = true;
        try {
          const samples = await api.get('/api/v1/assistant/samples');
          chips.replaceChildren(...samples.map((s) => h('button', { class: 'chip', type: 'button', onclick: () => ask(s) }, s)));
        } catch { /* samples are optional */ }
      }
    }
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !panel.hidden) close(); });
  const wrap = h('div', { class: 'ask-wrap', hidden: true }, panel, btn);
  document.body.append(wrap);
  root = { wrap, panel, btn };
}
