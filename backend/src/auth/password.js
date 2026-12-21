'use strict';

const { scrypt, randomBytes, timingSafeEqual } = require('node:crypto');
const { promisify } = require('node:util');

const scryptAsync = promisify(scrypt);

/**
 * Password hashing with Node's built-in scrypt (no native add-ons to build).
 * Parameters follow OWASP's scrypt guidance (N=2^16, r=8, p=2 ≈ 64 MB per hash).
 * Stored format:  scrypt$N$r$p$<salt base64>$<hash base64>
 * so parameters can be raised later; old hashes still verify and are
 * upgraded on the user's next successful login (needsRehash).
 */
const DEFAULT_PARAMS = Object.freeze({ N: 2 ** 16, r: 8, p: 2, keyLen: 64 });

const maxmem = (N, r, p) => 128 * N * r * p + 32 * 1024 * 1024;

async function hashPassword(password, params = DEFAULT_PARAMS) {
  const { N, r, p, keyLen } = params;
  const salt = randomBytes(16);
  const hash = await scryptAsync(String(password).normalize('NFKC'), salt, keyLen, { N, r, p, maxmem: maxmem(N, r, p) });
  return `scrypt$${N}$${r}$${p}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

function parse(stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return null;
  const [, N, r, p, salt, hash] = parts;
  const out = { N: Number(N), r: Number(r), p: Number(p), salt: Buffer.from(salt, 'base64'), hash: Buffer.from(hash, 'base64') };
  if (![out.N, out.r, out.p].every(Number.isInteger) || out.hash.length < 32 || out.salt.length < 16) return null;
  if (out.N > 2 ** 20 || out.r > 32 || out.p > 16) return null; // refuse absurd values (DoS)
  return out;
}

async function verifyPassword(password, stored) {
  const h = parse(stored);
  if (!h) return false;
  const actual = await scryptAsync(String(password).normalize('NFKC'), h.salt, h.hash.length,
    { N: h.N, r: h.r, p: h.p, maxmem: maxmem(h.N, h.r, h.p) });
  return timingSafeEqual(actual, h.hash);
}

function needsRehash(stored, params = DEFAULT_PARAMS) {
  const h = parse(stored);
  return !h || h.N < params.N || h.r < params.r || h.p < params.p;
}

let dummyHash;
/** Spend the same time as a real check when the user does not exist (stops user-guessing by timing). */
async function burnTime(params = DEFAULT_PARAMS) {
  if (!dummyHash) dummyHash = await hashPassword(randomBytes(12).toString('hex'), params);
  await verifyPassword('not-the-password', dummyHash);
}

/**
 * Password rules: 10–128 characters, at least one letter and one digit,
 * and not containing the username. Returns a list of problems (empty = ok).
 */
function checkPasswordPolicy(password, { username } = {}) {
  const pw = String(password || '');
  const problems = [];
  if (pw.length < 10) problems.push('at least 10 characters');
  if (pw.length > 128) problems.push('at most 128 characters');
  if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) problems.push('at least one letter and one number');
  if (username && pw.toLowerCase().includes(String(username).toLowerCase())) problems.push('must not contain the username');
  return problems;
}

module.exports = { hashPassword, verifyPassword, needsRehash, burnTime, checkPasswordPolicy, DEFAULT_PARAMS };
