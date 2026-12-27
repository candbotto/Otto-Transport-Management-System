'use strict';

/**
 * Minimal structured JSON logger (one line per event, readable in Render logs).
 * Keys that look sensitive are redacted before anything is written.
 */
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const SENSITIVE = /pass(word)?|secret|token|private[_-]?key|authorization|cookie|api[_-]?key|credential/i;

function redact(value, depth = 0) {
  if (value === null || typeof value !== 'object' || depth > 5) return value;
  if (value instanceof Error) {
    return { name: value.name, message: value.message, code: value.code, status: value.status };
  }
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = SENSITIVE.test(k) ? '[REDACTED]' : redact(v, depth + 1);
  }
  return out;
}

// Listeners for warnings and errors (27 Dec 2026: the System health panel counts them). Never throw from here.
const listeners = new Set();
function onProblem(fn) { listeners.add(fn); return () => listeners.delete(fn); }

function createLogger({ level = process.env.LOG_LEVEL || 'info', write = (line) => process.stdout.write(line + '\n') } = {}) {
  const min = LEVELS[level] ?? LEVELS.info;
  const log = (lvl, msg, meta) => {
    if (LEVELS[lvl] >= LEVELS.warn && listeners.size) {
      for (const fn of listeners) { try { fn(lvl, msg, redact(meta || {})); } catch { /* a listener must not break logging */ } }
    }
    if (LEVELS[lvl] < min) return;
    write(JSON.stringify({ time: new Date().toISOString(), level: lvl, msg, ...redact(meta || {}) }));
  };
  return {
    debug: (m, meta) => log('debug', m, meta),
    info: (m, meta) => log('info', m, meta),
    warn: (m, meta) => log('warn', m, meta),
    error: (m, meta) => log('error', m, meta),
  };
}

const logger = createLogger();

module.exports = { logger, createLogger, redact, onProblem };
