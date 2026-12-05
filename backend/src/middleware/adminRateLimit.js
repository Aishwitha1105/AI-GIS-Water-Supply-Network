
const {
    createRateLimiter
} = require("./authRateLimit");

const adminReadRateLimit = createRateLimiter({
    windowMs: 60 * 1000,
    maxRequests: 120,
    keyBy: "user"
});

const adminCreateRateLimit = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    maxRequests: 10,
    keyBy: "user"
});

const adminMutationRateLimit = createRateLimiter({
    windowMs: 5 * 60 * 1000,
    maxRequests: 30,
    keyBy: "user"
});

module.exports = {
    adminReadRateLimit,
    adminCreateRateLimit,
    adminMutationRateLimit
};
