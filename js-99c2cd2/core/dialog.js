import { h } from './dom.js';
import { searchableAll } from './searchselect.js';

/** Modal dialog with Save/Cancel. onSave returns true to close. */
export function dialog(title, body, onSave, saveLabel = 'Save') {
  const error = h('div', { class: 'status error', role: 'alert' });
  const save = h('button', { class: 'btn primary', type: 'submit' }, saveLabel);
  const dlg = h('dialog', { class: 'modal', 'aria-label': title });
  const form = h('form', {
    novalidate: true,
    onsubmit: async (e) => {
      e.preventDefault();
      error.textContent = '';
      save.disabled = true;
      const ok = await onSave((msg) => { error.textContent = msg; });
      save.disabled = false;
      if (ok) dlg.close();
    },
  }, h('h2', {}, title), error, body, h('div', { class: 'modal-actions' },
    h('button', { class: 'btn', type: 'button', onclick: () => dlg.close() }, 'Cancel'), save));
  // Enter moves to the next field (like a spreadsheet); on the last field it saves. Not in text areas,
  // and not when a search list has used the key to pick an item.
  form.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.defaultPrevented || e.shiftKey || e.ctrlKey || e.altKey) return;
    const t = e.target;
    if (!(t instanceof HTMLInputElement || t instanceof HTMLSelectElement) || t.type === 'checkbox' || t.type === 'submit') return;
    const fields = [...form.querySelectorAll('input, select, textarea')]
      .filter((el) => !el.disabled && !el.hidden && el.type !== 'hidden' && el.tabIndex !== -1 && el.offsetParent !== null && el.type !== 'checkbox');
    const i = fields.indexOf(t);
    if (i < 0) return;
    e.preventDefault();
    if (i < fields.length - 1) fields[i + 1].focus(); else form.requestSubmit(save);
  });
  dlg.appendChild(form);
  dlg.addEventListener('close', () => dlg.remove());
  document.body.appendChild(dlg);
  dlg.showModal();
  searchableAll(form); // long lists (vehicles, drivers, vendors…) become type-to-search boxes
  const first = dlg.querySelector('input, select, textarea');
  if (first) first.focus();
  return dlg;
}

/** Yes/No confirmation. Resolves true when confirmed. */
export function confirmDialog(title, message, confirmLabel = 'Confirm') {
  return new Promise((resolve) => {
    let answered = false;
    const dlg = dialog(title, [h('p', {}, message)], async () => { answered = true; resolve(true); return true; }, confirmLabel);
    dlg.addEventListener('close', () => { if (!answered) resolve(false); });
  });
}
