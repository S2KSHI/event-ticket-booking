import test from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { createRateLimiter, isLocked, lockoutMessage, signAccessToken, verifyAccessToken, securityHeaders } from './security.js';

const secret = 'unit-test-secret-that-is-at-least-32-chars';

/** Runs a middleware once and reports whether it called next() with an error. */
function run(middleware, req = { ip: '1.1.1.1' }) {
  const headers = {};
  const res = { setHeader: (k, v) => { headers[k] = v; }, set: obj => Object.assign(headers, obj) };
  let error;
  middleware(req, res, err => { error = err; });
  return { error, headers };
}

test('rate limiter allows up to max requests per window, then answers 429', () => {
  let clock = 0;
  const limiter = createRateLimiter({ windowMs: 1000, max: 3, now: () => clock });
  for (let i = 0; i < 3; i++) assert.equal(run(limiter).error, undefined);
  const blocked = run(limiter);
  assert.equal(blocked.error.status, 429);
  assert.equal(blocked.headers['Retry-After'], 1);
});

test('rate limiter counts each client separately and resets after the window', () => {
  let clock = 0;
  const limiter = createRateLimiter({ windowMs: 1000, max: 1, now: () => clock });
  assert.equal(run(limiter, { ip: 'a' }).error, undefined);
  assert.equal(run(limiter, { ip: 'b' }).error, undefined, 'another IP has its own budget');
  assert.equal(run(limiter, { ip: 'a' }).error.status, 429);
  clock = 1000;
  assert.equal(run(limiter, { ip: 'a' }).error, undefined, 'a new window starts fresh');
});

test('an account is locked only while locked_until is in the future', () => {
  const now = new Date('2027-01-01T10:00:00Z');
  assert.equal(isLocked(null, now), false);
  assert.equal(isLocked('2027-01-01T09:59:59Z', now), false);
  assert.equal(isLocked('2027-01-01T10:05:00Z', now), true);
  assert.match(lockoutMessage('2027-01-01T10:05:00Z', now), /try again in 5 minutes/i);
  assert.match(lockoutMessage('2027-01-01T10:00:30Z', now), /try again in 1 minute\b/i);
});

test('access tokens are HS256, short-lived, and bound to issuer and audience', () => {
  const token = signAccessToken('42', secret);
  const decoded = jwt.decode(token, { complete: true });
  assert.equal(decoded.header.alg, 'HS256');
  assert.ok(decoded.payload.exp - decoded.payload.iat <= 2 * 60 * 60, 'expires within 2 hours');
  assert.equal(verifyAccessToken(token, secret).sub, '42');
});

test('tokens with a wrong issuer, an unsigned header or another secret are rejected', () => {
  assert.throws(() => verifyAccessToken(jwt.sign({ sub: '1' }, secret), secret), 'missing issuer/audience');
  const unsigned = jwt.sign({ sub: '1', iss: 'gather-api', aud: 'gather-web' }, null, { algorithm: 'none' });
  assert.throws(() => verifyAccessToken(unsigned, secret));
  assert.throws(() => verifyAccessToken(signAccessToken('1', 'a-different-secret-that-is-32-chars-long'), secret));
});

test('security headers block sniffing, framing, referrers and caching', () => {
  const { headers } = run(securityHeaders);
  assert.equal(headers['X-Content-Type-Options'], 'nosniff');
  assert.equal(headers['X-Frame-Options'], 'DENY');
  assert.equal(headers['Referrer-Policy'], 'no-referrer');
  assert.equal(headers['Cache-Control'], 'no-store');
  assert.match(headers['Content-Security-Policy'], /default-src 'none'/);
});
