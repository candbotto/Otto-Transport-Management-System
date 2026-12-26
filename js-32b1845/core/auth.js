import { api, setSession, refreshSession, on as onApi } from './api.js';

/**
 * Who is signed in, and what they may do.
 * Permissions only decide what the screen SHOWS; the backend checks every request.
 */
let currentUser = null;
const changeListeners = new Set();
const channel = 'BroadcastChannel' in window ? new BroadcastChannel('otms-auth') : null;

function setUser(user) {
  currentUser = user;
  changeListeners.forEach((fn) => fn(user));
}

onApi('session', (user) => setUser(user));

export const auth = {
  get user() { return currentUser; },

  onChange(fn) { changeListeners.add(fn); },

  can(permission) {
    const perms = (currentUser && currentUser.permissions) || [];
    if (perms.includes('*')) return true;
    const [mod] = permission.split(':');
    return perms.includes(permission) || perms.includes(`${mod}:*`);
  },

  /** On page load: try to continue an existing session from the refresh cookie. */
  async restore() {
    const data = await refreshSession();
    return data ? data.user : null;
  },

  async login(username, password) {
    const data = await api.post('/api/v1/auth/login', { username, password }, { auth: false });
    setSession(data);
    return data.user;
  },

  async loginWithGoogle(credential) {
    const data = await api.post('/api/v1/auth/google', { credential }, { auth: false });
    setSession(data);
    return data.user;
  },

  async changePassword(currentPassword, newPassword) {
    const data = await api.post('/api/v1/auth/change-password', { currentPassword, newPassword });
    setSession(data);
    return data.user;
  },

  async logout({ broadcast = true } = {}) {
    try { await api.post('/api/v1/auth/logout', undefined, { auth: false }); } catch { /* signed out locally anyway */ }
    setSession(null);
    setUser(null);
    if (broadcast && channel) channel.postMessage('logout');
  },

  getConfig() {
    return api.get('/api/v1/auth/config', { auth: false });
  },
};

// Signing out in one tab signs out the others.
if (channel) {
  channel.onmessage = (e) => {
    if (e.data === 'logout' && currentUser) { setSession(null); setUser(null); }
  };
}

onApi('expired', () => { if (currentUser) { setSession(null); setUser(null); } });
