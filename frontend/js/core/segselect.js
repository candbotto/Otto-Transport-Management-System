import { h, clear } from './dom.js';

/**
 * Dropdowns with 3 choices or fewer are shown as a row of buttons (owner's request, 23 Dec 2026) – Status
 * Active / Inactive, Shift Morning / Evening, approval filters and so on. The <select> stays in the page, hidden:
 * it keeps the value, fires the usual "change" event and is read by the forms exactly as before. When its list
 * later grows past 3 choices (lists that fill in after loading), it turns back into a dropdown.
 *
 * Left as dropdowns: lists inside tables, type-to-search boxes, multi-selects and any select marked data-no-seg.
 */
const MAX = 3;
const isPrompt = (t) => /choose|pick|select|type a|— *(driver|route|vehicle) *—/i.test(t);
const realOptions = (s) => [...s.options].filter((o) => o.value !== '');

function eligible(s) {
  if (s.multiple || s.dataset.searchable || 'noSeg' in s.dataset || s.closest('table, .combo')) return false;
  const n = realOptions(s).length;
  return n >= 1 && n <= MAX;
}

function labelOf(o) {
  const t = o.textContent.replace(/^[—–-]\s*|\s*[—–-]$/g, '').trim();
  return o.value === '' && /^(any|every|all)\b/i.test(t) ? 'All' : t;
}

function segment(select) {
  select.dataset.seg = '1';
  const label = select.id ? document.querySelector(`label[for="${select.id}"]`) : null;
  const group = h('div', { class: 'seg seg-auto', role: 'group', 'aria-label': (label && label.textContent.replace('*', '').trim()) || select.getAttribute('aria-label') || 'Choose' });
  select.after(group);
  select.classList.add('ss-hidden');
  let buttons = [];
  const sync = () => {
    buttons.forEach(([b, o]) => {
      const on = o.value === select.value && (o.value !== '' || select.selectedIndex === o.index);
      b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); b.disabled = select.disabled;
    });
    group.classList.toggle('disabled', select.disabled);
    group.hidden = select.hidden;
  };
  const build = () => {
    clear(group);
    buttons = [...select.options].filter((o) => o.value !== '' || !isPrompt(o.textContent)).map((o) => {
      const b = h('button', {
        type: 'button', class: 'seg-btn', 'aria-pressed': 'false',
        onclick: () => {
          if (select.disabled || select.value === o.value) return;
          select.value = o.value;
          select.dispatchEvent(new Event('input', { bubbles: true }));
          select.dispatchEvent(new Event('change', { bubbles: true }));
        },
      }, labelOf(o));
      group.appendChild(b);
      return [b, o];
    });
    sync();
  };
  const undo = () => {
    obs.disconnect(); group.remove(); select.classList.remove('ss-hidden'); delete select.dataset.seg;
    delete select.value; delete select.selectedIndex; // back to the normal property behaviour
  };
  const obs = new MutationObserver(() => {
    if (!select.isConnected) { obs.disconnect(); return; }
    if (!eligible(select)) { undo(); return; }
    build();
  });
  obs.observe(select, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'hidden'] });
  select.addEventListener('change', sync);
  // Code that sets the value directly (sticky "Save & next", hints, filters) – keep the buttons in step.
  for (const prop of ['value', 'selectedIndex']) {
    const d = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, prop);
    Object.defineProperty(select, prop, { configurable: true, get() { return d.get.call(this); }, set(v) { d.set.call(this, v); sync(); } });
  }
  const form = select.closest('form');
  if (form) form.addEventListener('reset', () => setTimeout(sync, 0));
  build();
}

function scan(root) {
  if (!root || root.nodeType !== 1) return;
  const list = root.tagName === 'SELECT' ? [root] : root.querySelectorAll('select');
  list.forEach((s) => { if (!s.dataset.seg && eligible(s)) segment(s); });
}

/** Watches the page and turns every eligible dropdown into buttons as it appears. Call once. */
export function watchSelects(root = document.body) {
  scan(root);
  let pending = new Set();
  let queued = false;
  new MutationObserver((records) => {
    for (const r of records) r.addedNodes.forEach((n) => { if (n.nodeType === 1) pending.add(n); });
    if (queued || !pending.size) return;
    queued = true;
    // After the current task, so selects built with their options (and type-to-search boxes) are complete.
    setTimeout(() => {
      queued = false;
      const nodes = pending; pending = new Set();
      nodes.forEach((n) => { if (n.isConnected) scan(n); });
    }, 0);
  }).observe(root, { childList: true, subtree: true });
}
