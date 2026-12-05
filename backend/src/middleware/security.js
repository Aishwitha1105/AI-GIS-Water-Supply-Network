
const crypto = require("node:crypto");

function requestContext(req, res, next) {
    req.requestId = crypto.randomUUID();

    res.setHeader(
        "X-Request-ID",
        req.requestId
    );

    next();
}

function securityHeaders(req, res, next) {
    res.setHeader(
        "X-Content-Type-Options",
        "nosniff"
    );

    res.setHeader(
        "X-Frame-Options",
        "DENY"
    );

    res.setHeader(
        "Referrer-Policy",
        "no-referrer"
    );

    res.setHeader(
        "Permissions-Policy",
        "camera=(), microphone=(), geolocation=()"
    );

    res.setHeader(
        "Content-Security-Policy",
        "default-src 'none'; frame-ancestors 'none'; base-uri 'none'"
    );

    res.setHeader(
        "Cache-Control",
        "no-store"
    );

    next();
}

module.exports = {
    requestContext,
    securityHeaders
};
