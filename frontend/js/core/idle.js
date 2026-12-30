/**
 * Sign out after 6 hours without use (30 Dec 2026, owner's rule, every user).
 * Use = a click, key, touch, scroll or mouse move in any OTMS tab of this browser; the time of the last use is kept
 * in localStorage, so working in one tab keeps the others signed in too. Checked every minute, when a tab comes back
 * into view, and when OTMS is opened. The server also refuses to renew a session not renewed for 6 hours.
 */
const KEY = 'otms_last_used';
export const IDLE_HOURS = 6;
const IDLE_MS = IDLE_HOURS * 60 * 60 * 1000;

const read = () => { try { return Number(localStorage.getItem(KEY) || 0); } catch { return 0; } };
export function markUsed() { try { localStorage.setItem(KEY, String(Date.now())); } catch { /* storage may be off */ } }
export function clearUsed() { try { localStorage.removeItem(KEY); } catch { /* storage may be off */ } }
export function idleTooLong() { const t = read(); return t > 0 && Date.now() - t > IDLE_MS; }

export function watchIdle({ signedIn, onIdle }) {
  let lastWrite = 0;
  const used = () => { const n = Date.now(); if (n - lastWrite > 30000) { lastWrite = n; markUsed(); } };
  for (const ev of ['pointerdown', 'keydown', 'wheel', 'touchstart', 'scroll', 'mousemove']) {
    window.addEventListener(ev, used, { passive: true, capture: true });
  }
  const check = () => { if (signedIn() && idleTooLong()) onIdle(); };
  setInterval(check, 60 * 1000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
}
