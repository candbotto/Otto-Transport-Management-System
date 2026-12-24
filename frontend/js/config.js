/**
 * Frontend configuration. NO SECRETS here — everything in the frontend is public.
 *
 * API address per frontend host. Add the Render addresses once both services
 * exist, e.g.  'otms-frontend.onrender.com': 'https://otms-backend.onrender.com'
 * A <meta name="otms-api" content="..."> tag in index.html is used as a fallback.
 */
const API_BY_HOST = {
  localhost: 'http://localhost:3000',
  '127.0.0.1': 'http://localhost:3000',
  'otms-frontend-test.onrender.com': 'https://otms-backend-test.onrender.com',
  // GitHub Pages copy of the frontend (published from develop by .github/workflows/pages.yml).
  // Backend moved to Cloudflare (free, always on) on 25 Dec 2026; Render is suspended.
  'candbotto.github.io': 'https://otms-backend.candb-otms.workers.dev',
};

// Test switch for the Cloudflare backend: open the site with ?backend=cloudflare (this browser tab only;
// ?backend=render goes back). Everyone else keeps the address above.
const CLOUDFLARE_API = 'https://otms-backend.candb-otms.workers.dev';
function pickedBackend() {
  try {
    const want = new URLSearchParams(window.location.search).get('backend');
    if (want === 'cloudflare') sessionStorage.setItem('otms-backend', 'cloudflare');
    if (want === 'render') sessionStorage.removeItem('otms-backend');
    return sessionStorage.getItem('otms-backend') === 'cloudflare' ? CLOUDFLARE_API : '';
  } catch { return ''; }
}

const meta = document.querySelector('meta[name="otms-api"]');
export const API_BASE = (pickedBackend() || API_BY_HOST[window.location.hostname] || (meta && meta.content) || '').replace(/\/$/, '');

export const APP_NAME = 'Transport Management System';
export const COMPANY = 'Otto Clothing Pvt Ltd';
export const PAGE_SIZE = 10;
