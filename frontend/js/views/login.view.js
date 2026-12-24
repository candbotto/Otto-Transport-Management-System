import { h, mount } from '../core/dom.js';
import { auth } from '../core/auth.js';
import { APP_NAME, COMPANY } from '../config.js';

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
  const password = h('input', { id: 'password', name: 'password', type: 'password', autocomplete: 'current-password', required: true, maxlength: 128 });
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
      if (!username.value.trim() || !password.value) { fail({ message: 'Enter your username and password.' }); return; }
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

  mount(container,
    h('div', { class: 'login-wrap' },
      h('div', { class: 'login-card' },
        h('div', { class: 'masthead' },
          h('img', { class: 'logo-l', width: 56, height: 56, src: 'assets/img/otto-logo.png', alt: 'OTTO' }),
          h('p', { class: 'company' }, COMPANY),
          h('img', { class: 'logo-r', width: 119, height: 38, src: 'assets/img/cb-logo.jpg', alt: 'C&B Consulting & Beyond' })),
        h('h1', { class: 'report-title' }, APP_NAME),
        h('p', { class: 'compare' }, 'Sign in to continue'),
        status, form, googleBox,
        h('p', { class: 'login-help' }, 'Forgot your password? Ask your OTMS administrator to reset it.'))));

  username.focus();

  // Show the Google button only if the server has Google sign-in switched on.
  auth.getConfig().then(async (cfg) => {
    if (!cfg || !cfg.googleEnabled || !cfg.googleClientId) return;
    await loadGoogleScript();
    window.google.accounts.id.initialize({
      client_id: cfg.googleClientId,
      callback: async ({ credential }) => {
        status.textContent = '';
        try { onSignedIn(await auth.loginWithGoogle(credential)); } catch (err) { fail(err); }
      },
    });
    googleBox.classList.remove('hidden');
    mount(googleBox, h('div', { class: 'or' }, h('span', {}, 'or')), h('div', { id: 'google-btn' }));
    window.google.accounts.id.renderButton(googleBox.querySelector('#google-btn'), {
      theme: 'outline', size: 'large', text: 'signin_with', shape: 'rectangular', width: 300,
    });
  }).catch(() => { /* Google button is optional */ });
}
