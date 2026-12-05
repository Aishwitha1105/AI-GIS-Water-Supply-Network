
const test = require("node:test");
const assert = require("node:assert/strict");

const {
    createRateLimiter
} = require("../src/middleware/authRateLimit");

function request(ip) {
    return {
        ip,
        socket: {}
    };
}

function response() {
    return {
        headers: {},

        setHeader(name, value) {
            this.headers[name] = value;
        }
    };
}

test("Allow requests within configured limit", () => {
    const limiter = createRateLimiter({
        windowMs: 60000,
        maxRequests: 2
    });

    let allowed = 0;

    limiter(
        request("127.0.0.1"),
        response(),
        () => allowed++
    );

    limiter(
        request("127.0.0.1"),
        response(),
        () => allowed++
    );

    assert.equal(allowed, 2);
});

test("Reject requests exceeding limit", () => {
    const limiter = createRateLimiter({
        windowMs: 60000,
        maxRequests: 1
    });

    limiter(
        request("127.0.0.1"),
        response(),
        () => {}
    );

    const res = response();

    assert.throws(
        () => limiter(
            request("127.0.0.1"),
            res,
            () => {}
        ),
        {
            statusCode: 429,
            code: "RATE_LIMIT_EXCEEDED"
        }
    );

    assert.ok(
        Number(res.headers["Retry-After"]) > 0
    );
});

test("Maintain separate IP limits", () => {
    const limiter = createRateLimiter({
        windowMs: 60000,
        maxRequests: 1
    });

    let allowed = 0;

    limiter(
        request("127.0.0.1"),
        response(),
        () => allowed++
    );

    limiter(
        request("127.0.0.2"),
        response(),
        () => allowed++
    );

    assert.equal(allowed, 2);
});

test("Reset limit after expiry", async () => {
    const limiter = createRateLimiter({
        windowMs: 20,
        maxRequests: 1
    });

    limiter(
        request("127.0.0.1"),
        response(),
        () => {}
    );

    await new Promise(
        resolve => setTimeout(resolve, 50)
    );

    let allowed = false;

    limiter(
        request("127.0.0.1"),
        response(),
        () => { allowed = true; }
    );

    assert.equal(allowed, true);
});

test("Bound rate limiter memory usage", () => {
    const limiter = createRateLimiter({
        windowMs: 60000,
        maxRequests: 1,
        maxEntries: 1
    });

    limiter(
        request("127.0.0.1"),
        response(),
        () => {}
    );

    assert.throws(
        () => limiter(
            request("127.0.0.2"),
            response(),
            () => {}
        ),
        {
            statusCode: 503,
            code: "AUTH_SERVICE_BUSY"
        }
    );
});
