import { AppError } from '../utils/AppError.js';

export const DEFAULT_CHAT_RATE_LIMIT_MAX = 5;
export const DEFAULT_CHAT_RATE_LIMIT_WINDOW_MS = 10_000;

export function createUserRateLimiter(options = {}) {
  const maxRequests = options.maxRequests ?? DEFAULT_CHAT_RATE_LIMIT_MAX;
  const windowMs = options.windowMs ?? DEFAULT_CHAT_RATE_LIMIT_WINDOW_MS;
  const message =
    options.message ??
    `Rate limit exceeded: maximum ${maxRequests} messages per ${Math.round(windowMs / 1000)} seconds`;

  const buckets = new Map(); // userId -> number[] (timestamps in ms)

  function cleanupExpired(now) {
    const cutoff = now - windowMs;
    for (const [userId, timestamps] of buckets.entries()) {
      const fresh = timestamps.filter((ts) => ts > cutoff);
      if (fresh.length === 0) {
        buckets.delete(userId);
      } else {
        buckets.set(userId, fresh);
      }
    }
  }

  function middleware(req, res, next) {
    const userId = req.user?.id;
    if (!userId) {
      return next(new AppError(401, 'Authentication required'));
    }

    const now = Date.now();
    const cutoff = now - windowMs;

    if (buckets.size > 500) {
      cleanupExpired(now);
    }

    const existing = buckets.get(userId) || [];
    const recent = existing.filter((ts) => ts > cutoff);

    if (recent.length >= maxRequests) {
      buckets.set(userId, recent);
      const retryAfterSec = Math.max(
        1,
        Math.ceil((recent[0] + windowMs - now) / 1000)
      );
      res.set('Retry-After', String(retryAfterSec));
      return next(new AppError(429, message));
    }

    recent.push(now);
    buckets.set(userId, recent);
    return next();
  }

  middleware.reset = () => {
    buckets.clear();
  };

  return middleware;
}
