
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

const {
    validatePassword,
    hashPassword,
    verifyPassword
} = require("../src/utils/password");

const {
    normalizeEmail
} = require("../src/utils/email");

test("Reject short passwords", () => {
    assert.throws(
        () => validatePassword("short")
    );
});

test("Reject passwords exceeding bcrypt byte limit", () => {
    assert.throws(
        () => validatePassword("a".repeat(73))
    );
});

test("Reject multibyte passwords exceeding byte limit", () => {
    assert.throws(
        () => validatePassword("😀".repeat(19))
    );
});

test("Reject whitespace-only passwords", () => {
    assert.throws(
        () => validatePassword(" ".repeat(20))
    );
});

test("Reject non-string passwords", () => {
    assert.throws(
        () => validatePassword(123456789)
    );
});

test("Reject password control characters", () => {
    assert.throws(
        () => validatePassword(
            "ExamplePassword123\n"
        )
    );
});

test("Accept valid password", () => {
    const password = crypto
        .randomBytes(24)
        .toString("hex");

    assert.equal(
        validatePassword(password),
        password
    );
});

test("Normalize email consistently", () => {
    assert.equal(
        normalizeEmail("  Example@Example.com  "),
        "example@example.com"
    );
});

test("Reject invalid email", () => {
    assert.throws(
        () => normalizeEmail("invalid-email")
    );
});

test("Hash and verify passwords securely", async () => {
    const password = crypto
        .randomBytes(24)
        .toString("hex");

    const hash = await hashPassword(password);

    assert.notEqual(hash, password);

    assert.equal(
        await verifyPassword(password, hash),
        true
    );

    assert.equal(
        await verifyPassword("incorrect-password", hash),
        false
    );
});

test("Identical passwords receive different salts", async () => {
    const password = crypto
        .randomBytes(24)
        .toString("hex");

    const first = await hashPassword(password);
    const second = await hashPassword(password);

    assert.notEqual(first, second);

    assert.equal(
        await verifyPassword(password, first),
        true
    );

    assert.equal(
        await verifyPassword(password, second),
        true
    );
});
