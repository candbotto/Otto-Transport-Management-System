import { h } from './dom.js';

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
  dlg.appendChild(form);
  dlg.addEventListener('close', () => dlg.remove());
  document.body.appendChild(dlg);
  dlg.showModal();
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
