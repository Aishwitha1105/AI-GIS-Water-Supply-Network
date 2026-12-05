
const AppError = require("../utils/AppError");

function createRateLimiter({
    windowMs,
    maxRequests,
    maxEntries = 10000,
    keyBy = "ip"
}) {
    if (
        !Number.isSafeInteger(windowMs) ||
        windowMs < 1 ||
        windowMs > 2147483647 ||
        !Number.isSafeInteger(maxRequests) ||
        maxRequests < 1 ||
        !Number.isSafeInteger(maxEntries) ||
        maxEntries < 1 ||
        !["ip", "user"].includes(keyBy)
    ) {
        throw new Error(
            "Invalid rate limiter configuration"
        );
    }

    const entries = new Map();

    function cleanup(now) {
        for (const [key, entry] of entries) {
            if (entry.expiresAt <= now) {
                entries.delete(key);
            }
        }
    }

    const timer = setInterval(
        () => cleanup(Date.now()),
        windowMs
    );

    timer.unref();

    return function rateLimiter(req, res, next) {
        const now = Date.now();

        let key;

        if (keyBy === "user") {
            const userId = req.user?.user_id;

            if (
                typeof userId !== "string" ||
                !/^[1-9]\d{0,18}$/.test(userId) ||
                BigInt(userId) > 9223372036854775807n
            ) {
                throw new AppError(
                    "Authentication is required",
                    401,
                    "AUTHENTICATION_REQUIRED"
                );
            }

            key = `user:${userId}`;

        } else {
            key = `ip:${
                req.ip ||
                req.socket?.remoteAddress ||
                "unknown"
            }`;
        }

        let entry = entries.get(key);

        if (!entry || entry.expiresAt <= now) {
            if (entries.size >= maxEntries) {
                cleanup(now);
            }

            if (
                !entries.has(key) &&
                entries.size >= maxEntries
            ) {
                res.setHeader("Retry-After", "60");

                throw new AppError(
                    "Request service is temporarily busy",
                    503,
                    keyBy === "ip"
                        ? "AUTH_SERVICE_BUSY"
                        : "RATE_LIMIT_SERVICE_BUSY"
                );
            }

            entry = {
                count: 0,
                expiresAt: now + windowMs
            };

            entries.set(key, entry);
        }

        const retryAfter = Math.max(
            1,
            Math.ceil(
                (entry.expiresAt - now) / 1000
            )
        );

        res.setHeader(
            "RateLimit-Limit",
            String(maxRequests)
        );

        res.setHeader(
            "RateLimit-Reset",
            String(retryAfter)
        );

        if (entry.count >= maxRequests) {
            res.setHeader(
                "RateLimit-Remaining",
                "0"
            );

            res.setHeader(
                "Retry-After",
                String(retryAfter)
            );

            throw new AppError(
                "Too many requests. Try again later.",
                429,
                "RATE_LIMIT_EXCEEDED"
            );
        }

        entry.count += 1;

        res.setHeader(
            "RateLimit-Remaining",
            String(maxRequests - entry.count)
        );

        next();
    };
}

const loginRateLimit = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    maxRequests: 10
});

const registrationRateLimit = createRateLimiter({
    windowMs: 60 * 60 * 1000,
    maxRequests: 5
});

module.exports = {
    createRateLimiter,
    loginRateLimit,
    registrationRateLimit
};
