'use strict';

/**
 * Retry a Google API call with exponential backoff and jitter.
 * Retries only errors that are temporary: rate limits (429), server errors
 * (500/502/503/504) and dropped connections. Everything else fails at once.
 */
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);
const RETRYABLE_NET = new Set(['ECONNRESET', 'ETIMEDOUT', 'ECONNREFUSED', 'EAI_AGAIN', 'ENOTFOUND', 'EPIPE']);

function statusOf(err) {
  if (!err) return undefined;
  if (typeof err.status === 'number') return err.status;
  if (typeof err.code === 'number') return err.code;
  if (err.response && typeof err.response.status === 'number') return err.response.status;
  return undefined;
}

function isRetryable(err) {
  const status = statusOf(err);
  if (status !== undefined) return RETRYABLE_STATUS.has(status);
  return typeof err?.code === 'string' && RETRYABLE_NET.has(err.code);
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function withRetry(fn, {
  attempts = 5, baseMs = 500, maxMs = 16000, sleep = defaultSleep, random = Math.random, onRetry,
} = {}) {
  let lastErr;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt === attempts || !isRetryable(err)) throw err;
      const delay = Math.min(maxMs, baseMs * 2 ** (attempt - 1)) * (0.5 + random() / 2);
      if (onRetry) onRetry({ attempt, delay, status: statusOf(err), code: err.code });
      await sleep(delay);
    }
  }
  throw lastErr;
}

module.exports = { withRetry, isRetryable, statusOf };
