// Small in-memory sliding-window rate limiter (single server process).
import type { NextFunction, Request, Response } from 'express';

export interface RateLimiter {
  /** Records one hit for the key and says whether it is still within the limit. */
  hit(key: string): { allowed: boolean; retryAfterSec: number };
  reset(): void;
}

export function createRateLimiter(opts: { windowMs: number; max: number }): RateLimiter {
  const hits = new Map<string, number[]>();
  return {
    hit(key: string) {
      const now = Date.now();
      if (hits.size > 5000) {
        for (const [k, times] of hits) if (!times.some((t) => t > now - opts.windowMs)) hits.delete(k);
      }
      const recent = (hits.get(key) ?? []).filter((t) => t > now - opts.windowMs);
      if (recent.length >= opts.max) {
        hits.set(key, recent);
        return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((recent[0] + opts.windowMs - now) / 1000)) };
      }
      recent.push(now);
      hits.set(key, recent);
      return { allowed: true, retryAfterSec: 0 };
    },
    reset() {
      hits.clear();
    },
  };
}

/** Express middleware: limits by the key the function returns (IP by default). */
export function rateLimit(
  limiter: RateLimiter,
  message: string,
  keyOf: (req: Request) => string = (req) => req.ip || 'local',
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const r = limiter.hit(keyOf(req));
    if (!r.allowed) {
      res.setHeader('Retry-After', String(r.retryAfterSec));
      res.status(429).json({ error: message, retryAfterSec: r.retryAfterSec });
      return;
    }
    next();
  };
}
