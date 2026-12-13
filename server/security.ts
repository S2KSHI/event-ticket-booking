// Security building blocks for the API: rate limiting, account lockout, JWT handling and HTTP headers.
import jwt from 'jsonwebtoken';
import type { Request, Response, NextFunction, RequestHandler } from 'express';
import type { JwtPayload } from 'jsonwebtoken';
import { HttpError } from './domain.ts';

/** Failed sign-ins allowed before an account is locked, and how long the lock lasts. */
export const LOCKOUT_POLICY = Object.freeze({ maxAttempts: 5, lockMinutes: 15 });

const JWT_OPTIONS = Object.freeze({ algorithm: 'HS256', issuer: 'gather-api', audience: 'gather-web' });
const ACCESS_TOKEN_TTL = '2h';

/**
 * Fixed-window rate limiter keyed by client IP (or a custom key).
 * State lives in process memory, which suits a single API instance; use a shared store such as Redis
 * when running several instances behind a load balancer.
 */
export interface RateLimiterOptions { windowMs: number; max: number; key?: (req: Request) => string | undefined; now?: () => number; message?: string }

export function createRateLimiter({ windowMs, max, key = req => req.ip, now = () => Date.now(), message = 'Too many requests. Please slow down and try again shortly.' }: RateLimiterOptions): RequestHandler {
  const windows = new Map<string, { count: number; resetAt: number }>();
  const sweeper = setInterval(() => {
    const t = now();
    for (const [k, w] of windows) if (w.resetAt <= t) windows.delete(k);
  }, windowMs);
  sweeper.unref?.();

  return function rateLimit(req: Request, res: Response, next: NextFunction): void {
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
export function isLocked(lockedUntil: string | Date | null | undefined, now: Date = new Date()): boolean {
  return Boolean(lockedUntil) && new Date(lockedUntil) > now;
}

export function lockoutMessage(lockedUntil: string | Date, now: Date = new Date()): string {
  const minutes = Math.max(1, Math.ceil((new Date(lockedUntil).getTime() - now.getTime()) / 60_000));
  return `Too many failed sign-in attempts. This account is locked; try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`;
}

/** Issues a short-lived access token for a user id. */
export function signAccessToken(userId: string | number, secret: string): string {
  return jwt.sign({ sub: String(userId) }, secret, { ...JWT_OPTIONS, expiresIn: ACCESS_TOKEN_TTL });
}

/** Verifies signature, algorithm (no "none"/RS-HS confusion), issuer, audience and expiry. Throws on any failure. */
export function verifyAccessToken(token: string, secret: string): JwtPayload {
  return jwt.verify(token, secret, { algorithms: [JWT_OPTIONS.algorithm], issuer: JWT_OPTIONS.issuer, audience: JWT_OPTIONS.audience }) as JwtPayload;
}

/** Defensive headers for a JSON-only API. */
export function securityHeaders(_req: Request, res: Response, next: NextFunction): void {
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
