
const test = require("node:test");
const assert = require("node:assert/strict");
const jwt = require("jsonwebtoken");
const crypto = require("node:crypto");

const config = require("../src/config/env");

const {
    createAccessToken,
    verifyAccessToken
} = require("../src/utils/token");

const authorize = require(
    "../src/middleware/authorize"
);

function signTestToken(overrides = {}) {
    return jwt.sign(
        {
            token_type: "access"
        },
        config.auth.jwtSecret,
        {
            algorithm: "HS256",
            subject: "1",
            issuer: config.auth.jwtIssuer,
            audience: config.auth.jwtAudience,
            expiresIn: "30m",
            jwtid: crypto.randomUUID(),
            ...overrides
        }
    );
}

test("Create and verify valid access token", () => {
    const token = createAccessToken({
        user_id: "1"
    });

    const result = verifyAccessToken(token);

    assert.equal(result.userId, "1");
    assert.equal(
        typeof result.tokenId,
        "string"
    );
});

test("Token contains no password or role", () => {
    const token = createAccessToken({
        user_id: "1",
        role_code: "admin",
        password_hash: "test-placeholder"
    });

    const payload = jwt.decode(token);

    assert.equal(payload.role_code, undefined);
    assert.equal(payload.password_hash, undefined);
    assert.equal(payload.email, undefined);
});

test("Reject malformed token", () => {
    assert.throws(
        () => verifyAccessToken("invalid-token"),
        { code: "INVALID_TOKEN" }
    );
});

test("Reject expired token", () => {
    const token = signTestToken({
        expiresIn: -1
    });

    assert.throws(
        () => verifyAccessToken(token),
        { code: "TOKEN_EXPIRED" }
    );
});

test("Reject incorrect token signature", () => {
    const token = jwt.sign(
        { token_type: "access" },
        crypto.randomBytes(64).toString("hex"),
        {
            algorithm: "HS256",
            subject: "1",
            issuer: config.auth.jwtIssuer,
            audience: config.auth.jwtAudience,
            expiresIn: "30m"
        }
    );

    assert.throws(
        () => verifyAccessToken(token),
        { code: "INVALID_TOKEN" }
    );
});

test("Reject incorrect token issuer", () => {
    const token = signTestToken({
        issuer: "invalid-issuer"
    });

    assert.throws(
        () => verifyAccessToken(token),
        { code: "INVALID_TOKEN" }
    );
});

test("Reject incorrect token audience", () => {
    const token = signTestToken({
        audience: "invalid-audience"
    });

    assert.throws(
        () => verifyAccessToken(token),
        { code: "INVALID_TOKEN" }
    );
});

test("Reject unsupported JWT algorithm", () => {
    const token = signTestToken({
        algorithm: "HS384"
    });

    assert.throws(
        () => verifyAccessToken(token),
        { code: "INVALID_TOKEN" }
    );
});

test("Reject invalid user identity", () => {
    const token = signTestToken({
        subject: "invalid-user"
    });

    assert.throws(
        () => verifyAccessToken(token),
        { code: "INVALID_TOKEN" }
    );
});

test("Reject user identity exceeding bigint range", () => {
    const token = signTestToken({
        subject: "9223372036854775808"
    });

    assert.throws(
        () => verifyAccessToken(token),
        { code: "INVALID_TOKEN" }
    );
});

test("Allow administrator access", () => {
    const middleware = authorize("admin");

    let called = false;

    middleware(
        { user: { role_code: "admin" } },
        {},
        () => { called = true; }
    );

    assert.equal(called, true);
});

test("Reject citizen access to administrator operation", () => {
    const middleware = authorize("admin");

    assert.throws(
        () => middleware(
            { user: { role_code: "citizen" } },
            {},
            () => {}
        ),
        { code: "ACCESS_DENIED" }
    );
});

test("Reject unauthenticated user", () => {
    const middleware = authorize("admin");

    assert.throws(
        () => middleware({}, {}, () => {}),
        { code: "AUTHENTICATION_REQUIRED" }
    );
});

test("Allow multiple permitted roles", () => {
    const middleware = authorize(
        "admin",
        "municipality_officer"
    );

    let called = false;

    middleware(
        {
            user: {
                role_code: "municipality_officer"
            }
        },
        {},
        () => { called = true; }
    );

    assert.equal(called, true);
});

test("Reject unknown authorization role", () => {
    assert.throws(
        () => authorize("unknown_role")
    );
});

test("Reject empty authorization configuration", () => {
    assert.throws(
        () => authorize()
    );
});
