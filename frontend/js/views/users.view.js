import { h, mount, clear, toast, formatDateTime } from '../core/dom.js';
import { api } from '../core/api.js';
import { auth } from '../core/auth.js';
import { PAGE_SIZE } from '../config.js';

/** Users: list, search, add, edit, set temporary password. */
export async function render(outlet) {
  const canManage = auth.can('users:manage');
  const [users, roles] = await Promise.all([api.get('/api/v1/users'), api.get('/api/v1/roles')]);
  const roleLabel = Object.fromEntries(roles.map((r) => [r.code, r.label]));
  const state = { users, q: '', role: '', status: '', page: 1 };

  const search = h('input', { type: 'search', placeholder: 'Search name, username or email', 'aria-label': 'Search users',
    oninput: (e) => { state.q = e.target.value.toLowerCase(); state.page = 1; draw(); } });
  const roleSel = h('select', { 'aria-label': 'Filter by role', onchange: (e) => { state.role = e.target.value; state.page = 1; draw(); } },
    h('option', { value: '' }, 'All roles'), roles.map((r) => h('option', { value: r.code }, r.label)));
  const statusSel = h('select', { 'aria-label': 'Filter by status', onchange: (e) => { state.status = e.target.value; state.page = 1; draw(); } },
    h('option', { value: '' }, 'All statuses'), h('option', { value: 'Active' }, 'Active'), h('option', { value: 'Inactive' }, 'Inactive'));
  const tbody = h('tbody');
  const pager = h('div', { class: 'pager' });

  const reload = async () => { state.users = await api.get('/api/v1/users'); draw(); };

  function filtered() {
    return state.users.filter((u) => (!state.role || u.role === state.role) &&
      (!state.status || u.status === state.status) &&
      (!state.q || [u.username, u.displayName, u.email, u.id].some((v) => String(v || '').toLowerCase().includes(state.q))));
  }

  function passwordPill(u) {
    if (u.locked) return h('span', { class: 'pill bad' }, 'Locked');
    if (!u.hasPassword) return h('span', { class: 'pill muted' }, 'Google only');
    if (u.mustChangePassword) return h('span', { class: 'pill warn' }, 'Temporary');
    return h('span', { class: 'pill good' }, 'Set');
  }

  function draw() {
    const rows = filtered();
    const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
    state.page = Math.min(state.page, pages);
    const slice = rows.slice((state.page - 1) * PAGE_SIZE, state.page * PAGE_SIZE);
    clear(tbody);
    if (!slice.length) {
      tbody.appendChild(h('tr', {}, h('td', { colspan: canManage ? 8 : 7, class: 'empty' }, state.users.length ? 'No users match these filters.' : 'No users yet.')));
    }
    for (const u of slice) {
      tbody.appendChild(h('tr', {},
        h('td', {}, u.id),
        h('td', {}, u.username),
        h('td', {}, u.displayName),
        h('td', {}, roleLabel[u.role] || h('span', { class: 'pill bad', title: `Role in sheet: ${u.roleRaw || 'blank'}` }, 'No valid role')),
        h('td', {}, h('span', { class: `pill ${u.status === 'Active' ? 'good' : 'muted'}` }, u.status || '—')),
        h('td', {}, u.email || ''),
        h('td', {}, passwordPill(u), u.lastLoginAt ? h('div', { class: 's' }, `Last sign-in ${formatDateTime(u.lastLoginAt)}`) : null),
        canManage ? h('td', { class: 'actions' },
          h('button', { class: 'btn small', onclick: () => openForm(u) }, 'Edit'),
          h('button', { class: 'btn small', onclick: () => openPassword(u) }, 'Set password')) : null));
    }
    mount(pager,
      h('span', { class: 'info' }, `${rows.length} user${rows.length === 1 ? '' : 's'} · Page ${state.page} of ${pages}`),
      h('button', { disabled: state.page === 1, onclick: () => { state.page -= 1; draw(); } }, 'Previous'),
      Array.from({ length: pages }, (_, i) => h('button', { class: state.page === i + 1 ? 'on' : '', onclick: () => { state.page = i + 1; draw(); } }, String(i + 1))),
      h('button', { disabled: state.page === pages, onclick: () => { state.page += 1; draw(); } }, 'Next'));
  }

  // ---------- add / edit ----------
  function openForm(user) {
    const editing = Boolean(user);
    const f = {};
    const field = (key, label, input, help) => {
      f[key] = { input, err: h('div', { class: 'field-error' }) };
      return h('div', { class: 'field' }, h('label', { for: `f-${key}` }, label), input, help ? h('div', { class: 's' }, help) : null, f[key].err);
    };
    const inp = (key, attrs = {}) => h('input', { id: `f-${key}`, ...attrs });
    const tempPw = inp('temporaryPassword', { type: 'text', autocomplete: 'off', maxlength: 128 });
    const isSelf = editing && user.id === auth.user.id;

    const body = [
      editing ? null : field('username', 'Username', inp('username', { required: true, maxlength: 50, autocomplete: 'off' }), 'Letters, numbers, dot, dash, underscore. Cannot be changed later.'),
      field('displayName', 'Full name', inp('displayName', { required: true, maxlength: 100, value: editing ? user.displayName || '' : '' })),
      field('email', 'Email', inp('email', { type: 'email', maxlength: 254, value: editing ? user.email || '' : '' }), 'Needed for Google sign-in.'),
      field('role', 'Role', h('select', { id: 'f-role', disabled: isSelf },
        roles.map((r) => h('option', { value: r.code, selected: editing ? user.role === r.code : r.code === 'OPERATOR' }, `${r.label} – ${r.description}`)))),
      field('status', 'Status', h('select', { id: 'f-status', disabled: isSelf },
        ['Active', 'Inactive'].map((s) => h('option', { value: s, selected: editing ? user.status === s : s === 'Active' }, s)))),
      field('notes', 'Notes', h('textarea', { id: 'f-notes', maxlength: 500, rows: 2 }, editing ? user.notes || '' : '')),
      editing ? null : field('temporaryPassword', 'Temporary password (optional)', h('div', { class: 'row' }, tempPw,
        h('button', { type: 'button', class: 'btn', onclick: () => { tempPw.value = generatePassword(); } }, 'Generate')),
      'Leave empty for Google-only users. The user must change it at first sign-in.'),
    ];
    if (f.temporaryPassword) f.temporaryPassword.input = tempPw;

    dialog(editing ? `Edit ${user.username}` : 'Add user', body, async (setError) => {
      const val = (k) => (f[k] ? f[k].input.value.trim() : undefined);
      const payload = editing
        ? { expectedVersion: user.version, displayName: val('displayName'), email: val('email'), notes: val('notes') }
        : { username: val('username'), displayName: val('displayName'), email: val('email') || undefined, role: val('role'), status: val('status'), notes: val('notes') || undefined, temporaryPassword: f.temporaryPassword.input.value || undefined };
      if (editing && !isSelf) { payload.role = val('role'); payload.status = val('status'); }
      Object.values(f).forEach((x) => { x.err.textContent = ''; });
      try {
        if (editing) await api.patch(`/api/v1/users/${encodeURIComponent(user.id)}`, payload);
        else await api.post('/api/v1/users', payload);
        toast(editing ? 'User updated' : 'User added');
        await reload();
        return true;
      } catch (err) {
        const fields = (err.details && err.details.fields) || {};
        Object.entries(fields).forEach(([k, msg]) => { if (f[k]) f[k].err.textContent = msg; });
        if (err.code === 'CONFLICT') { await reload(); setError('Someone else changed this user. The list has been reloaded; open it again.'); }
        else if (!Object.keys(fields).some((k) => f[k])) setError(err.message);
        return false;
      }
    });
  }

  function openPassword(user) {
    const input = h('input', { id: 'f-temp', type: 'text', autocomplete: 'off', maxlength: 128, required: true });
    const err = h('div', { class: 'field-error' });
    dialog(`Set temporary password – ${user.username}`, [
      h('p', { class: 'note' }, 'The user will have to choose a new password at their next sign-in. They will be signed out everywhere now.'),
      h('div', { class: 'field' }, h('label', { for: 'f-temp' }, 'Temporary password'),
        h('div', { class: 'row' }, input, h('button', { type: 'button', class: 'btn', onclick: () => { input.value = generatePassword(); } }, 'Generate')), err),
      h('p', { class: 's' }, 'Give it to the user in person or by phone, not by email or chat.'),
    ], async (setError) => {
      err.textContent = '';
      try {
        await api.post(`/api/v1/users/${encodeURIComponent(user.id)}/password`, { temporaryPassword: input.value });
        toast('Temporary password set');
        await reload();
        return true;
      } catch (e) {
        const fields = (e.details && e.details.fields) || {};
        if (fields.temporaryPassword) err.textContent = fields.temporaryPassword; else setError(e.message);
        return false;
      }
    }, 'Set password');
  }

  mount(outlet,
    h('div', { class: 'tbl-tools' }, search, roleSel, statusSel, h('span', { class: 'grow' }),
      canManage ? h('button', { class: 'btn primary', onclick: () => openForm(null) }, 'Add user') : null),
    h('div', { class: 'tbl-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, ['ID', 'Username', 'Name', 'Role', 'Status', 'Email', 'Password'].map((t) => h('th', {}, t)), canManage ? h('th', {}, '') : null)),
      tbody)),
    pager,
    h('p', { class: 'note' }, 'Users are stored in User_Master. Passwords are never shown or stored in readable form.'));
  draw();
}

/** Random 14-character password with letters and digits (no look-alike characters). */
function generatePassword() {
  const letters = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ';
  const digits = '23456789';
  const all = letters + digits;
  const bytes = crypto.getRandomValues(new Uint32Array(14));
  const chars = Array.from(bytes, (b) => all[b % all.length]);
  chars[0] = letters[bytes[0] % letters.length];
  chars[13] = digits[bytes[13] % digits.length];
  return chars.join('');
}

/** Modal dialog with Save/Cancel. onSave returns true to close. */
function dialog(title, body, onSave, saveLabel = 'Save') {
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
}
