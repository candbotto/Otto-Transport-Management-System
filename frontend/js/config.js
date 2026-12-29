/**
 * Frontend configuration. NO SECRETS here — everything in the frontend is public.
 *
 * API address per frontend host. localhost is for local testing and the automatic screen tests.
 * A <meta name="otms-api" content="..."> tag in index.html is used as a fallback.
 * 30 Dec 2026 (audit): the Render addresses and the ?backend= test switch were removed – the backend runs on
 * Cloudflare only (Render was suspended on 25 Dec 2026).
 */
const API_BY_HOST = {
  localhost: 'http://localhost:3000',
  '127.0.0.1': 'http://localhost:3000',
  'candbotto.github.io': 'https://otms-backend.candb-otms.workers.dev',
  'otms-web.candb-otms.workers.dev': 'https://otms-backend.candb-otms.workers.dev', // Cloudflare site (30 Dec 2026)
};

const meta = document.querySelector('meta[name="otms-api"]');
export const API_BASE = (API_BY_HOST[window.location.hostname] || (meta && meta.content) || '').replace(/\/$/, '');

export const APP_NAME = 'Transport Management System';
export const COMPANY = 'Otto Clothing Pvt Ltd';
export const PAGE_SIZE = 10;
