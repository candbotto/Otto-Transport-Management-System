import { h, mount } from '../core/dom.js';
import { auth, G_FORGET } from '../core/auth.js';
import { api } from '../core/api.js';
import { COMPANY, API_BASE } from '../config.js';

const GSI_SRC = 'https://accounts.google.com/gsi/client';

function loadGoogleScript() {
  return new Promise((resolve, reject) => {
    if (window.google && window.google.accounts) return resolve();
    const s = h('script', { src: GSI_SRC, async: true, defer: true });
    s.onload = resolve;
    s.onerror = () => reject(new Error('Google sign-in could not load'));
    document.head.appendChild(s);
  });
}

/** Sign-in screen: username/email + password, and Google when the server enables it. */
export function renderLogin(container, { onSignedIn, message } = {}) {
  const status = h('div', { class: 'status error', role: 'alert' }, message || '');
  if (message) status.className = 'status';
  const username = h('input', { id: 'username', name: 'username', autocomplete: 'username', required: true, maxlength: 254 });
  const password = h('input', { id: 'password', name: 'password', type: 'password', autocomplete: 'current-password', maxlength: 128 });
  const submit = h('button', { class: 'btn primary wide', type: 'submit' }, 'Sign in');
  const googleBox = h('div', { class: 'google-box hidden' });

  const fail = (err) => {
    status.className = 'status error';
    status.textContent = err.message || 'Sign-in failed';
  };

  const form = h('form', {
    class: 'login-form',
    novalidate: true,
    onsubmit: async (e) => {
      e.preventDefault();
      status.textContent = '';
      // 31 Dec 2026: the password may be empty on the very first sign-in (the next screen sets it).
      if (!username.value.trim()) { fail({ message: 'Enter your username.' }); return; }
      submit.disabled = true;
      submit.textContent = 'Signing in…';
      try {
        const user = await auth.login(username.value.trim(), password.value);
        password.value = '';
        onSignedIn(user);
      } catch (err) {
        fail(err);
        password.value = '';
        password.focus();
      } finally {
        submit.disabled = false;
        submit.textContent = 'Sign in';
      }
    },
  },
  h('label', { for: 'username' }, 'Username or email'), username,
  h('label', { for: 'password' }, 'Password'), password,
  submit);

  // 27 Dec 2026: layout like the owner's reference (logo on top, app name, labelled boxes, one full-width
  // button, "Powered by C&B"), in the C&B theme colours.
  mount(container,
    h('div', { class: 'login-wrap' },
      h('div', { class: 'login-card login-v2' },
        h('img', { class: 'login-logo', width: 64, height: 64, src: 'assets/img/otto-logo.png', alt: 'OTTO' }),
        h('p', { class: 'login-company' }, COMPANY),
        h('div', { class: 'login-brand' }, h('h1', { class: 'login-title' }, 'Transport Management')),
        h('p', { class: 'login-sub' }, 'Sign in with your username or email'),
        status, form, googleBox,
        h('p', { class: 'login-help' }, 'First time? Type your username, leave the password empty and press Sign in – you will set your own password next.'),
        h('p', { class: 'login-help' }, 'Forgot your password? Ask your OTMS administrator to reset it.'),
        h('div', { class: 'login-powered' }, h('span', {}, 'Powered by'),
          h('img', { width: 88, height: 28, src: 'assets/img/cb-logo.jpg', alt: 'C&B Consulting & Beyond' })))));

  username.focus();

  // Show the Google button only if the server has Google sign-in switched on.
  auth.getConfig().then(async (cfg) => {
    if (!cfg || !cfg.googleEnabled || !cfg.googleClientId) return;
    try { sessionStorage.removeItem(G_FORGET); } catch { /* storage may be off */ }
    googleBox.classList.remove('hidden');
    const note = cfg.adminGoogleOnly ? h('p', { class: 'login-help' }, 'Super Admin and Admin: sign in with Google.') : null;
    if (cfg.googleNonce && API_BASE) {
      // 30 Dec 2026 (owner): always a plain "Sign in with Google" button – never "Sign in as <name>" – on computers
      // and phones. It opens Google's own page with "Choose an account" every time; Google sends the person back to
      // the OTMS server (form POST, same checks as before), which signs them in and returns them here.
      const btn = h('button', { type: 'button', class: 'g-btn' },
        h('img', { src: 'assets/img/google-g.svg', width: 18, height: 18, alt: '' }), h('span', {}, 'Sign in with Google'));
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          const fresh = await api.get('/api/v1/auth/config').catch(() => cfg); // a fresh nonce (1 hour)
          const q = new URLSearchParams({
            client_id: fresh.googleClientId || cfg.googleClientId, response_type: 'id_token', response_mode: 'form_post',
            scope: 'openid email profile', redirect_uri: `${API_BASE}/api/v1/auth/google/redirect`,
            nonce: fresh.googleNonce || cfg.googleNonce, prompt: 'select_account',
          });
          window.location.assign(`https://accounts.google.com/o/oauth2/v2/auth?${q}`);
        } catch (err) { btn.disabled = false; fail(err); }
      });
      mount(googleBox, h('div', { class: 'or' }, h('span', {}, 'or')), btn, note);
      return;
    }
    // Older server without the redirect sign-in: Google's own button (pop-up).
    await loadGoogleScript();
    window.google.accounts.id.initialize({
      client_id: cfg.googleClientId,
      callback: async ({ credential }) => {
        status.textContent = '';
        try { onSignedIn(await auth.loginWithGoogle(credential)); } catch (err) { fail(err); }
      },
    });
    mount(googleBox, h('div', { class: 'or' }, h('span', {}, 'or')), h('div', { id: 'google-btn' }), note);
    window.google.accounts.id.renderButton(googleBox.querySelector('#google-btn'), {
      theme: 'outline', size: 'large', text: 'signin_with', shape: 'rectangular', width: 300,
    });
  }).catch(() => { /* Google button is optional */ });
}
