const { createRateLimiter } = require("./authRateLimit");

const networkReadRateLimit = createRateLimiter({
    windowMs: 60 * 1000,
    maxRequests: 120,
    maxEntries: 10000,
    keyBy: "user"
});

module.exports = { networkReadRateLimit };
