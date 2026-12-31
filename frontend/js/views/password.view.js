import { h, mount, toast } from '../core/dom.js';
import { auth } from '../core/auth.js';

/** Change password. Forced after an admin sets a temporary password. */
export async function render(outlet) {
  const forced = auth.user.mustChangePassword;
  const first = Boolean(auth.user.noPassword); // first sign-in (31 Dec 2026): no current password to type
  const status = h('div', { class: 'status error', role: 'alert' });
  const field = (id, label, autocomplete) => {
    const input = h('input', { id, type: 'password', autocomplete, required: true, maxlength: 128 });
    const err = h('div', { class: 'field-error', id: `${id}-error` });
    return { input, err, el: h('div', { class: 'field' }, h('label', { for: id }, label), input, err) };
  };
  const current = field('currentPassword', forced ? 'Temporary password' : 'Current password', 'current-password');
  const next = field('newPassword', 'New password', 'new-password');
  const confirm = field('confirmPassword', 'Repeat new password', 'new-password');
  const submit = h('button', { class: 'btn primary', type: 'submit' }, first ? 'Set password' : 'Change password');

  const form = h('form', {
    class: 'form narrow',
    novalidate: true,
    onsubmit: async (e) => {
      e.preventDefault();
      status.textContent = '';
      [current, next, confirm].forEach((f) => { f.err.textContent = ''; });
      if (first) current.input.value = '';
      if (next.input.value !== confirm.input.value) { confirm.err.textContent = 'Passwords do not match'; return; }
      submit.disabled = true;
      try {
        await auth.changePassword(current.input.value, next.input.value);
        toast(first ? 'Password set. Welcome to OTMS.' : 'Password changed. Other devices have been signed out.');
        window.location.hash = '#/dashboard';
      } catch (err) {
        const f = (err.details && err.details.fields) || {};
        if (f.currentPassword) current.err.textContent = f.currentPassword;
        if (f.newPassword) next.err.textContent = f.newPassword;
        if (!f.currentPassword && !f.newPassword) status.textContent = err.message;
      } finally {
        submit.disabled = false;
      }
    },
  }, first ? null : current.el, next.el, confirm.el,
  h('p', { class: 'note' }, 'At least 10 characters, with at least one letter and one number. Must not contain your username.'),
  submit);

  mount(outlet, h('div', { class: 'card' },
    h('h2', {}, first ? 'Set your password' : 'Change password'),
    first ? h('div', { class: 'status' }, 'Welcome! This is your first sign-in. Choose your own password to open OTMS. Next time, sign in with your username and this password.')
      : forced ? h('div', { class: 'status' }, 'An administrator set a temporary password for you. Choose your own password to continue.') : null,
    status, form));
  (first ? next : current).input.focus();
}
