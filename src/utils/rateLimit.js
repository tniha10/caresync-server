/**
 * Bounded in-memory rate limiter (single-process).
 *
 * For multi-instance production deployments, set REDIS_URL and install the
 * optional "redis" package to enable a shared Redis-backed limiter. When
 * REDIS_URL is set but the package is unavailable, the server logs a warning
 * and falls back to in-memory limiting (safe for single instance only).
 */

const stores = new Map();

function createMemoryLimiter({ windowMs, max, name }) {
  const entries = new Map();
  const maxEntries = 5000;

  function cleanup(now) {
    if (entries.size <= maxEntries) return;
    for (const [key, entry] of entries) {
      if (now - entry.start > windowMs) entries.delete(key);
      if (entries.size <= maxEntries) break;
    }
    // If still too large (active flood), drop oldest entries.
    if (entries.size > maxEntries) {
      const overflow = entries.size - maxEntries;
      let removed = 0;
      for (const key of entries.keys()) {
        entries.delete(key);
        removed += 1;
        if (removed >= overflow) break;
      }
    }
  }

  return {
    name,
    async check(key) {
      const now = Date.now();
      const entry = entries.get(key) || { count: 0, start: now };
      if (now - entry.start > windowMs) {
        entry.count = 0;
        entry.start = now;
      }
      entry.count += 1;
      entries.set(key, entry);
      cleanup(now);
      return {
        allowed: entry.count <= max,
        remaining: Math.max(0, max - entry.count),
        retryAfterMs: Math.max(0, windowMs - (now - entry.start)),
      };
    },
  };
}

function createLimiter(options) {
  const key = options.name || "default";
  if (stores.has(key)) return stores.get(key);

  // Integration-ready Redis path: only activated when explicitly configured.
  const redisUrl = process.env.RATE_LIMIT_REDIS_URL || process.env.REDIS_URL;
  if (redisUrl) {
    try {
      // Optional dependency: only used when configured by the operator.
      // eslint-disable-next-line global-require, import/no-extraneous-dependencies
      const redis = require("redis");
      const client = redis.createClient({ url: redisUrl });
      let connected = null;
      let warned = false;
      const memoryFallback = createMemoryLimiter(options);

      async function ensureConnected() {
        if (!connected) {
          connected = client.connect().catch((error) => {
            connected = null;
            throw error;
          });
        }
        return connected;
      }

      const limiter = {
        name: options.name,
        async check(id) {
          try {
            await ensureConnected();
            const bucket = `ratelimit:${options.name}:${id}`;
            const count = await client.incr(bucket);
            if (count === 1) {
              await client.pExpire(bucket, options.windowMs);
            }
            let pttl = await client.pTTL(bucket);
            if (pttl < 0) pttl = options.windowMs;
            return {
              allowed: count <= options.max,
              remaining: Math.max(0, options.max - count),
              retryAfterMs: pttl,
            };
          } catch (error) {
            if (!warned) {
              warned = true;
              console.warn(
                `[rate-limit] Redis limiter "${options.name}" unavailable; falling back to in-memory. ${error.message}`
              );
            }
            return memoryFallback.check(id);
          }
        },
      };
      stores.set(key, limiter);
      return limiter;
    } catch (error) {
      console.warn(
        `[rate-limit] REDIS_URL is set but the "redis" package is not installed. Falling back to in-memory limiting for "${options.name}".`
      );
      // fall through to memory
    }
  }

  const limiter = createMemoryLimiter(options);
  stores.set(key, limiter);
  return limiter;
}

/**
 * Resolve the client IP for rate limiting.
 *
 * IMPORTANT: This relies on Express "trust proxy" being configured to match the
 * deployment's reverse proxy hop count. When trust proxy is set correctly,
 * req.ip is derived from the trusted X-Forwarded-For chain and cannot be
 * spoofed by the end client. We do NOT manually trust X-Forwarded-For.
 */
function getClientIp(req) {
  const ip = req.ip || req.socket?.remoteAddress || "unknown";
  // Normalize IPv6-mapped IPv4 addresses (::ffff:127.0.0.1).
  return String(ip).startsWith("::ffff:") ? String(ip).slice(7) : String(ip);
}

function rateLimitKey(req, { authenticated = true } = {}) {
  if (authenticated && req.user?.id) return `user:${req.user.id}`;
  return `ip:${getClientIp(req)}`;
}

async function enforceRateLimit(req, res, limiter, options = {}) {
  const key = rateLimitKey(req, options);
  const result = await limiter.check(key);
  if (!result.allowed) {
    const retryAfterSeconds = Math.max(1, Math.ceil(result.retryAfterMs / 1000));
    res.set("Retry-After", String(retryAfterSeconds));
    return {
      limited: true,
      retryAfterSeconds,
    };
  }
  return { limited: false, key };
}

module.exports = {
  createLimiter,
  getClientIp,
  rateLimitKey,
  enforceRateLimit,
};
