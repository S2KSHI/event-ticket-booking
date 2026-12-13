// Security building blocks for the API: rate limiting, account lockout, JWT handling and HTTP headers.
import jwt from 'jsonwebtoken';
import { RateLimiterPostgres } from 'rate-limiter-flexible';
import { HttpError } from './domain.js';

/** Failed sign-ins allowed before an account is locked, and how long the lock lasts. */
export const LOCKOUT_POLICY = Object.freeze({ maxAttempts: 5, lockMinutes: 15 });

/** PostgreSQL-backed limits shared by all API workers. Resolves only after limiter tables exist. */
export async function createPostgresRateLimiters(pool, limits) {
  const make = (keyPrefix, limit) => new Promise((resolve, reject) => {
    const limiter = new RateLimiterPostgres({ storeClient: pool, keyPrefix, points: limit.max,
      duration: Math.ceil(limit.windowMs / 1000), tableName: 'rate_limits', clearExpiredByTimeout: true }, error => error ? reject(error) : resolve(limiter));
  });
  const [api, auth] = await Promise.all([make('api', limits.api), make('auth', limits.auth)]);
  const middleware = (limiter, message) => async (req, res, next) => {
    try {
      const result = await limiter.consume(req.ip || req.socket.remoteAddress || 'unknown');
      res.setHeader('RateLimit-Limit', limiter.points);
      res.setHeader('RateLimit-Remaining', result.remainingPoints);
      res.setHeader('RateLimit-Reset', Math.ceil(result.msBeforeNext / 1000));
      next();
    } catch (error) {
      if (error && typeof error.msBeforeNext === 'number') {
        res.setHeader('Retry-After', Math.max(1, Math.ceil(error.msBeforeNext / 1000)));
        return next(new HttpError(429, message));
      }
      next(new HttpError(503, 'Service temporarily unavailable. Please try again shortly.'));
    }
  };
  return { api: middleware(api, 'Too many requests. Please slow down and try again shortly.'),
    auth: middleware(auth, 'Too many sign-in attempts from this network. Please wait and try again.') };
}

const JWT_OPTIONS = Object.freeze({ algorithm: 'HS256', issuer: 'gather-api', audience: 'gather-web' });
const ACCESS_TOKEN_TTL = '2h';

/**
 * Fixed-window rate limiter keyed by client IP (or a custom key).
 * State lives in process memory, which suits a single API instance; use a shared store such as Redis
 * when running several instances behind a load balancer.
 */
export function createRateLimiter({ windowMs, max, key = req => req.ip, now = () => Date.now(), message = 'Too many requests. Please slow down and try again shortly.' }) {
  const windows = new Map();
  const sweeper = setInterval(() => {
    const t = now();
    for (const [k, w] of windows) if (w.resetAt <= t) windows.delete(k);
  }, windowMs);
  sweeper.unref?.();

  return function rateLimit(req, res, next) {
    const t = now();
    const k = key(req) ?? 'unknown';
    let w = windows.get(k);
    if (!w || w.resetAt <= t) { w = { count: 0, resetAt: t + windowMs }; windows.set(k, w); }
    w.count += 1;
    const secondsLeft = Math.max(1, Math.ceil((w.resetAt - t) / 1000));
    res.setHeader('RateLimit-Limit', max);
    res.setHeader('RateLimit-Remaining', Math.max(0, max - w.count));
    res.setHeader('RateLimit-Reset', secondsLeft);
    if (w.count > max) {
      res.setHeader('Retry-After', secondsLeft);
      return next(new HttpError(429, message));
    }
    next();
  };
}

/** True while an account's lock is still in effect. */
export function isLocked(lockedUntil, now = new Date()) {
  return Boolean(lockedUntil) && new Date(lockedUntil) > now;
}

export function lockoutMessage(lockedUntil, now = new Date()) {
  const minutes = Math.max(1, Math.ceil((new Date(lockedUntil) - now) / 60_000));
  return `Too many failed sign-in attempts. This account is locked; try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`;
}

/** Issues a short-lived access token for a user id. */
export function signAccessToken(userId, secret) {
  return jwt.sign({ sub: String(userId) }, secret, { ...JWT_OPTIONS, expiresIn: ACCESS_TOKEN_TTL });
}

/** Verifies signature, algorithm (no "none"/RS-HS confusion), issuer, audience and expiry. Throws on any failure. */
export function verifyAccessToken(token, secret) {
  return jwt.verify(token, secret, { algorithms: [JWT_OPTIONS.algorithm], issuer: JWT_OPTIONS.issuer, audience: JWT_OPTIONS.audience });
}

/** Defensive headers for a JSON-only API. */
export function securityHeaders(_req, res, next) {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Cache-Control': 'no-store',
  });
  if (process.env.NODE_ENV === 'production') res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
}
