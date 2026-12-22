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
  'candbotto.github.io': 'https://otms-backend-test.onrender.com',
};

const meta = document.querySelector('meta[name="otms-api"]');
export const API_BASE = (API_BY_HOST[window.location.hostname] || (meta && meta.content) || '').replace(/\/$/, '');

export const APP_NAME = 'Transport Management System';
export const COMPANY = 'Otto Clothing Pvt Ltd';
export const PAGE_SIZE = 10;
