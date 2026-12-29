import { h, clear } from './dom.js';

/**
 * Turns a <select> into a type-to-search box. The <select> stays in the page (hidden) and keeps the
 * value, so existing code that reads select.value or listens for 'change' keeps working.
 * Matches: names that start with the text first, then a word starting with it, then any part.
 * Options added or removed later (e.g. a route list that follows the shift) are picked up automatically.
 */
const norm = (x) => String(x || '').toUpperCase().replace(/\s+/g, ' ').trim();

export function searchable(select, { placeholder = 'Type to search…', minOptions = 0 } = {}) {
  if (!select || select.dataset.searchable) return select;
  if (select.options.length < minOptions) return select;
  select.dataset.searchable = '1';
  const id = `${select.id || `ss-${Math.random().toString(36).slice(2, 8)}`}-search`;
  const input = h('input', {
    id, type: 'text', autocomplete: 'off', placeholder, class: 'ss-input', role: 'combobox',
    'aria-autocomplete': 'list', 'aria-expanded': 'false', 'aria-controls': `${id}-list`,
  });
  const box = h('ul', { class: 'combo-list', id: `${id}-list`, role: 'listbox', hidden: true });
  const wrap = h('div', { class: 'combo ss-wrap' });
  select.parentNode.insertBefore(wrap, select);
  wrap.append(input, box, select);
  select.classList.add('ss-hidden');
  select.tabIndex = -1;
  // A <label for="select-id"> now points at the visible box.
  let labelled = false;
  if (select.id) document.querySelectorAll(`label[for="${select.id}"]`).forEach((l) => { l.setAttribute('for', id); labelled = true; });
  // 30 Dec 2026 (accessibility): a box with no label (filter bars) is named for screen readers.
  if (!labelled && !select.closest('label')) input.setAttribute('aria-label', select.getAttribute('aria-label') || select.title || placeholder);

  let shown = []; let active = -1;
  const opts = () => [...select.options];
  const placeholderText = () => { const o = [...select.options].find((x) => x.value === ''); return o ? o.textContent.trim() : ''; };
  const sync = () => {
    const o = select.selectedOptions[0];
    input.value = o && o.value !== '' ? o.textContent.trim() : '';
    input.placeholder = o && o.value === '' && placeholderText() ? placeholderText().replace(/^—\s*|\s*—$/g, '') : placeholder;
    input.disabled = select.disabled;
  };
  function rank(q) {
    const list = opts().filter((o) => o.value !== '');
    if (!q) return list.slice(0, 60);
    const a = []; const b = []; const c = [];
    for (const o of list) {
      const n = norm(o.textContent);
      if (n.startsWith(q)) a.push(o);
      else if (n.split(/[\s·(]+/).some((w) => w.startsWith(q))) b.push(o);
      else if (n.includes(q)) c.push(o);
    }
    return [...a, ...b, ...c].slice(0, 60);
  }
  function mark(text, q) {
    const i = q ? norm(text).indexOf(q) : -1;
    return i < 0 ? text : [text.slice(0, i), h('b', {}, text.slice(i, i + q.length)), text.slice(i + q.length)];
  }
  function open() {
    if (select.disabled) return;
    const q = norm(input.value);
    const current = select.selectedOptions[0];
    shown = rank(current && current.value !== '' && norm(current.textContent) === q ? '' : q);
    // A box that allows adding (select.onCreate set by the form) offers the typed text as a new entry
    // when nothing matches it exactly.
    const typed = input.value.trim();
    if (typeof select.onCreate === 'function' && typed.length >= 2 && !opts().some((o) => o.value !== '' && norm(o.textContent) === q)) {
      shown.push({ create: true, text: typed });
    }
    clear(box);
    if (!shown.length) box.appendChild(h('li', { class: 'empty' }, 'No match'));
    shown.forEach((o, i) => box.appendChild(h('li', {
      role: 'option', class: `${i === active ? 'active' : ''}${o.create ? ' create' : ''}`, 'aria-selected': String(i === active),
      onmousedown: (e) => { e.preventDefault(); choose(o); },
    }, o.create ? `+ Add “${o.text.toUpperCase()}” ${select.dataset.createLabel || 'as new'}` : mark(o.textContent.trim(), q))));
    box.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  }
  function close() { box.hidden = true; active = -1; input.setAttribute('aria-expanded', 'false'); }
  async function choose(o) {
    if (o.create) {
      close();
      input.disabled = true;
      try {
        const made = await select.onCreate(o.text); // → { value, label } or null
        if (made && made.value) {
          if (![...select.options].some((x) => x.value === made.value)) select.appendChild(h('option', { value: made.value }, made.label));
          select.value = made.value;
          select.dispatchEvent(new Event('change', { bubbles: true }));
        }
      } finally { input.disabled = select.disabled; sync(); }
      return;
    }
    select.value = o.value;
    sync(); close();
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }
  input.addEventListener('input', () => { active = -1; open(); });
  input.addEventListener('focus', () => { input.select(); open(); });
  input.addEventListener('blur', () => {
    setTimeout(close, 120);
    // Typed text that exactly matches an option picks it; empty text clears; anything else goes back.
    const q = norm(input.value);
    if (!q) { if (select.value !== '') { select.value = ''; select.dispatchEvent(new Event('change', { bubbles: true })); } sync(); return; }
    const exact = opts().find((o) => o.value !== '' && norm(o.textContent) === q);
    if (exact && exact.value !== select.value) choose(exact); else if (!input.disabled) sync();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (box.hidden) open();
      if (!shown.length) return;
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % shown.length;
      [...box.children].forEach((li, i) => li.classList.toggle('active', i === active));
      box.children[active].scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter' && !box.hidden) {
      if (active >= 0 && shown[active]) { e.preventDefault(); choose(shown[active]); } else if (shown.length === 1) { e.preventDefault(); choose(shown[0]); }
    } else if (e.key === 'Escape' && !box.hidden) { e.preventDefault(); e.stopPropagation(); close(); }
  });
  select.addEventListener('change', sync);
  new MutationObserver(sync).observe(select, { childList: true, attributes: true, attributeFilter: ['disabled'] });
  // Code that sets select.value directly (e.g. a filled-in hint) – watch for it.
  const desc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
  Object.defineProperty(select, 'value', { configurable: true, get() { return desc.get.call(this); }, set(v) { desc.set.call(this, v); sync(); } });
  sync();
  return select;
}

/** Makes every select with at least `min` options inside `root` searchable. */
export function searchableAll(root, min = 8) {
  root.querySelectorAll('select').forEach((s) => { if (s.options.length >= min && !s.multiple) searchable(s); });
}
