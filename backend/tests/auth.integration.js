
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const readline = require("node:readline");
const { Writable } = require("node:stream");
const bcrypt = require("bcrypt");

const config = require("../src/config/env");
const pool = require("../src/config/db");

const BASE_URL = "http://127.0.0.1:5000";
const testFirstName = "\u0C38\u0C40\u0C24";
const testLastName = "O'Connor";

const testEmail =
    `auth-test-${crypto.randomUUID()}@example.com`;

const testPassword = crypto
    .randomBytes(24)
    .toString("hex");
const changedTestEmail =
    `auth-test-${crypto.randomUUID()}@example.com`;

const changedTestPassword = crypto
    .randomBytes(24)
    .toString("hex");
let testUserId = null;
let registrationAttempted = false;
let passed = 0;

function pass(name) {
    passed++;
    console.log(`PASS ${passed}: ${name}`);
}

async function request(
    method,
    path,
    body = undefined,
    token = undefined
) {
    const headers = {
        Accept: "application/json"
    };

    if (body !== undefined) {
        headers["Content-Type"] =
            "application/json";
    }

    if (token) {
        headers.Authorization =
            `Bearer ${token}`;
    }

    const response = await fetch(
        `${BASE_URL}${path}`,
        {
            method,
            headers,
            body: body === undefined
                ? undefined
                : JSON.stringify(body),
            redirect: "error",
            signal: AbortSignal.timeout(15000)
        }
    );

    return {
        status: response.status,
        headers: response.headers,
        body: await response.json()
    };
}

function expectStatus(result, status) {
    if (result.status !== status) {
        console.error("HTTP status mismatch:", {
            expectedStatus: status,
            actualStatus: result.status,
            errorCode: result.body?.error?.code ?? null,
            requestId:
                result.headers?.get("x-request-id") ?? null,
            retryAfter:
                result.headers?.get("retry-after") ?? null
        });
    }

    assert.ok(
        result.status === status,
        `Expected HTTP ${status}, received ${result.status}`
    );
}
function expectError(result, status, code) {
    expectStatus(result, status);

    assert.ok(
        result.body.success === false,
        "Expected unsuccessful response"
    );

    assert.ok(
        result.body.error?.code === code,
        `Expected error code ${code}`
    );
}

function checkPublicUser(
    user,
    expectedRole,
    expectedFirstName,
    expectedLastName
) {
    assert.ok(user, "Missing user object");

    assert.deepEqual(
        Object.keys(user).sort(),
        [
            "user_id",
            "first_name",
            "last_name",
            "email",
            "role_code",
            "active",
            "created_at"
        ].sort(),
        "Unexpected public user response fields"
    );

    assert.ok(
        user.role_code === expectedRole,
        "Unexpected user role"
    );

    assert.ok(
        !Object.hasOwn(user, "password_hash"),
        "Password hash exposed"
    );

    assert.ok(
        !Object.hasOwn(user, "password"),
        "Password exposed"
    );

    assert.ok(
        !Object.hasOwn(user, "token_version"),
        "Internal token version exposed"
    );

    assert.ok(
        typeof user.user_id === "string",
        "User ID must be a string"
    );

    assert.match(
        user.user_id,
        /^[1-9]\d*$/
    );

    assert.equal(
        typeof user.email,
        "string"
    );

    assert.equal(
        user.active,
        true
    );

    assert.equal(
        typeof user.created_at,
        "string"
    );

    assert.ok(
        user.first_name === null ||
        typeof user.first_name === "string",
        "Invalid public first name"
    );

    assert.ok(
        user.last_name === null ||
        typeof user.last_name === "string",
        "Invalid public last name"
    );

    assert.ok(
        user.first_name === expectedFirstName,
        "Unexpected first name"
    );

    assert.ok(
        user.last_name === expectedLastName,
        "Unexpected last name"
    );
}

async function readAdminCredentials() {
    if (
        !process.stdin.isTTY ||
        !process.stdout.isTTY
    ) {
        throw new Error(
            "Interactive terminal required"
        );
    }

    let muted = false;

    const output = new Writable({
        write(chunk, encoding, callback) {
            if (!muted) {
                process.stdout.write(
                    chunk,
                    encoding
                );
            }

            callback();
        }
    });

    const rl = readline.createInterface({
        input: process.stdin,
        output,
        terminal: true,
        historySize: 0
    });

    function question(prompt, hidden = false) {
        return new Promise((resolve, reject) => {
            const cancelled = () => {
                reject(new Error("Input cancelled"));
            };

            rl.once("close", cancelled);

            if (hidden) {
                process.stdout.write(prompt);
                muted = true;
            }

            rl.question(
                hidden ? "" : prompt,
                answer => {
                    rl.removeListener(
                        "close",
                        cancelled
                    );

                    muted = false;

                    if (hidden) {
                        process.stdout.write("\n");
                    }

                    resolve(answer);
                }
            );
        });
    }

    try {
        const email = await question(
            "Administrator email: "
        );

        const password = await question(
            "Administrator password (hidden): ",
            true
        );

        return { email, password };

    } finally {
        muted = false;
        rl.close();
    }
}

async function verifyDatabase() {
    const result = await pool.query(`
        SELECT current_database() AS name
    `);

    assert.ok(
        result.rows[0].name ===
            "water_network_db",
        "Unexpected database"
    );

    const admin = await pool.query(`
        SELECT user_id
        FROM auth.users
        WHERE role_code = 'admin'
          AND active = true
    `);

    assert.ok(
        admin.rowCount === 1,
        "Expected exactly one active administrator"
    );

    assert.ok(
    String(admin.rows[0].user_id) === "1",
    "Original administrator identity mismatch"
);

return String(admin.rows[0].user_id);
}

async function runTests() {
    const adminId = await verifyDatabase();

    const initial = await request(
        "GET",
        "/api/auth/me"
    );

    expectError(
        initial,
        401,
        "AUTHENTICATION_REQUIRED"
    );

    pass("Backend and database available");

    const credentials =
        await readAdminCredentials();

    const adminLogin = await request(
        "POST",
        "/api/auth/login",
        credentials
    );

    expectStatus(adminLogin, 200);

    const adminData = adminLogin.body.data;

    checkPublicUser(
        adminData.user,
        "admin",
        null,
        null
    );

    assert.ok(
        adminData.user.user_id === adminId,
        "Administrator identity mismatch"
    );

    assert.ok(
        typeof adminData.access_token === "string",
        "Missing administrator access token"
    );

    pass("Administrator login successful");

    const adminProfile = await request(
        "GET",
        "/api/auth/me",
        undefined,
        adminData.access_token
    );

    expectStatus(adminProfile, 200);

    checkPublicUser(
        adminProfile.body.data.user,
        "admin",
        null,
        null
    );

    assert.ok(
        adminProfile.body.data.user.user_id === adminId,
        "Administrator profile identity mismatch"
    );

    pass("Administrator JWT profile verified");

    registrationAttempted = true;

    const registration = await request(
        "POST",
        "/api/auth/register",
        {
            first_name: `  ${testFirstName}  `,
            last_name: `  ${testLastName}  `,
            email: testEmail,
            password: testPassword
        }
    );

    expectStatus(registration, 201);

    const citizen =
        registration.body.data.user;

    checkPublicUser(
        citizen,
        "citizen",
        testFirstName,
        testLastName
    );

    assert.ok(
        citizen.email === testEmail,
        "Registered email mismatch"
    );

    testUserId = citizen.user_id;
    assert.equal(
        citizen.first_name,
        testFirstName,
        "Registered first name mismatch"
    );

    assert.equal(
        citizen.last_name,
        testLastName,
        "Registered last name mismatch"
    );

    assert.deepEqual(
        Object.keys(citizen).sort(),
        [
            "user_id",
            "first_name",
            "last_name",
            "email",
            "role_code",
            "active",
            "created_at"
        ].sort(),
        "Unexpected registration response fields"
    );

    assert.ok(
        !Object.hasOwn(
            registration.body.data,
            "access_token"
        ),
        "Registration must not issue an access token"
    );
    assert.ok(
        citizen.active === true,
        "Citizen account is inactive"
    );

    pass("Citizen registration successful");
    const stored = await pool.query(`
        SELECT
            first_name,
            last_name,
            password_hash,
            role_code,
            active
        FROM auth.users
        WHERE user_id = $1
          AND email = $2
    `, [
        testUserId,
        testEmail
    ]);
    assert.ok(
        stored.rowCount === 1,
        "Registered account not found"
    );
    assert.equal(
        stored.rows[0].first_name,
        testFirstName,
        "Stored first name mismatch"
    );

    assert.equal(
        stored.rows[0].last_name,
        testLastName,
        "Stored last name mismatch"
    );

    assert.equal(
        stored.rows[0].active,
        true,
        "Stored account must be active"
    );
    assert.ok(
        stored.rows[0].role_code === "citizen",
        "Incorrect stored role"
    );

    assert.ok(
        stored.rows[0].password_hash !== testPassword,
        "Plaintext password stored"
    );

    assert.ok(
        bcrypt.getRounds(
            stored.rows[0].password_hash
        ) === config.auth.bcryptRounds,
        "Incorrect bcrypt cost factor"
    );

    assert.ok(
        await bcrypt.compare(
            testPassword,
            stored.rows[0].password_hash
        ),
        "Stored password hash verification failed"
    );

    pass("Citizen database and password hash verified");
    const duplicate = await request(
        "POST",
        "/api/auth/register",
        {
            first_name: testFirstName,
            last_name: testLastName,
            email: testEmail.toUpperCase(),
            password: testPassword
        }
    );

    expectError(
        duplicate,
        409,
        "REGISTRATION_CONFLICT"
    );

    pass("Duplicate registration rejected");

    const wrongPassword = await request(
        "POST",
        "/api/auth/login",
        {
            email: testEmail,
            password: "IncorrectTestPassword123"
        }
    );

    expectError(
        wrongPassword,
        401,
        "INVALID_CREDENTIALS"
    );

    pass("Incorrect password rejected");

    const citizenLogin = await request(
        "POST",
        "/api/auth/login",
        {
            email: testEmail,
            password: testPassword
        }
    );

    expectStatus(citizenLogin, 200);

    checkPublicUser(
        citizenLogin.body.data.user,
        "citizen",
        testFirstName,
        testLastName
    );

    const citizenToken =
        citizenLogin.body.data.access_token;

    assert.ok(
        typeof citizenToken === "string",
        "Missing citizen access token"
    );

    pass("Citizen login successful");

    const profile = await request(
        "GET",
        "/api/auth/me",
        undefined,
        citizenToken
    );

    expectStatus(profile, 200);

    checkPublicUser(
        profile.body.data.user,
        "citizen",
        testFirstName,
        testLastName
    );

    assert.ok(
        profile.body.data.user.user_id === testUserId,
        "Citizen profile identity mismatch"
    );

    pass("Citizen JWT profile verified");


    async function updateTestAccount(
        sql,
        parameters,
        expectedVersion
    ) {
        const result = await pool.query(
            sql,
            parameters
        );

        assert.equal(
            result.rowCount,
            1,
            "Temporary account update failed"
        );

        assert.equal(
            result.rows[0].token_version,
            expectedVersion,
            "Unexpected account token version"
        );
    }

    async function expectRevoked(token) {
        const result = await request(
            "GET",
            "/api/auth/me",
            undefined,
            token
        );

        expectError(
            result,
            401,
            "TOKEN_REVOKED"
        );
    }

    async function freshLogin(
        email,
        password,
        expectedRole
    ) {
        const result = await request(
            "POST",
            "/api/auth/login",
            { email, password }
        );

        expectStatus(result, 200);

        checkPublicUser(
            result.body.data.user,
            expectedRole,
            testFirstName,
            testLastName
        );

        assert.equal(
            result.body.data.user.user_id,
            testUserId
        );

        const token =
            result.body.data.access_token;

        assert.equal(typeof token, "string");

        const currentProfile = await request(
            "GET",
            "/api/auth/me",
            undefined,
            token
        );

        expectStatus(currentProfile, 200);

        checkPublicUser(
            currentProfile.body.data.user,
            expectedRole,
            testFirstName,
            testLastName
        );

        assert.equal(
            currentProfile.body.data.user.user_id,
            testUserId
        );

        return token;
    }

    // Verify the initial account version.

    const initialVersion = await pool.query(`
        SELECT token_version
        FROM auth.users
        WHERE user_id = $1
          AND email = $2
    `, [testUserId, testEmail]);

    assert.equal(initialVersion.rowCount, 1);

    assert.equal(
        initialVersion.rows[0].token_version,
        1
    );

    pass("Initial account token version verified");

    // A no-op update must not revoke a token.

    await updateTestAccount(`
        UPDATE auth.users
        SET role_code = role_code
        WHERE user_id = $1
          AND email = $2
          AND role_code = 'citizen'
        RETURNING token_version
    `, [testUserId, testEmail], 1);

    const unchangedProfile = await request(
        "GET",
        "/api/auth/me",
        undefined,
        citizenToken
    );

    expectStatus(unchangedProfile, 200);

    pass("Unchanged account update preserves token");

    // Direct version manipulation must be rejected.

    await assert.rejects(
        pool.query(`
            UPDATE auth.users
            SET token_version = token_version + 1
            WHERE user_id = $1
              AND email = $2
              AND role_code = 'citizen'
        `, [testUserId, testEmail]),
        { code: "23514" }
    );

    pass("Direct token version override rejected");

    // Role change: version 1 -> 2.

    await updateTestAccount(`
        UPDATE auth.users
        SET role_code = 'field_engineer'
        WHERE user_id = $1
          AND email = $2
          AND role_code = 'citizen'
        RETURNING token_version
    `, [testUserId, testEmail], 2);

    await expectRevoked(citizenToken);

    pass("Role change revokes existing token");

    const engineerToken = await freshLogin(
        testEmail,
        testPassword,
        "field_engineer"
    );

    pass("Fresh login recognizes updated role");

    // Deactivation: version 2 -> 3.

    await updateTestAccount(`
        UPDATE auth.users
        SET active = false
        WHERE user_id = $1
          AND email = $2
          AND role_code = 'field_engineer'
          AND active = true
        RETURNING token_version
    `, [testUserId, testEmail], 3);

    const inactiveLogin = await request(
        "POST",
        "/api/auth/login",
        {
            email: testEmail,
            password: testPassword
        }
    );

    expectError(
        inactiveLogin,
        401,
        "INVALID_CREDENTIALS"
    );

    pass("Inactive account login rejected");

    const inactiveProfile = await request(
        "GET",
        "/api/auth/me",
        undefined,
        engineerToken
    );

    expectError(
        inactiveProfile,
        401,
        "ACCOUNT_UNAVAILABLE"
    );

    pass("Inactive account existing token rejected");

    // Reactivation: version 3 -> 4.

    await updateTestAccount(`
        UPDATE auth.users
        SET active = true
        WHERE user_id = $1
          AND email = $2
          AND role_code = 'field_engineer'
          AND active = false
        RETURNING token_version
    `, [testUserId, testEmail], 4);

    await expectRevoked(engineerToken);
    await expectRevoked(citizenToken);

    pass("Reactivation does not restore old tokens");

    const reactivatedToken = await freshLogin(
        testEmail,
        testPassword,
        "field_engineer"
    );

    pass("Reactivated account accepts fresh login");

    // Password change: version 4 -> 5.

    const changedHash = await bcrypt.hash(
        changedTestPassword,
        config.auth.bcryptRounds
    );

    await updateTestAccount(`
        UPDATE auth.users
        SET password_hash = $3
        WHERE user_id = $1
          AND email = $2
          AND role_code = 'field_engineer'
        RETURNING token_version
    `, [
        testUserId,
        testEmail,
        changedHash
    ], 5);

    await expectRevoked(reactivatedToken);

    pass("Password change revokes existing token");

    const oldPasswordLogin = await request(
        "POST",
        "/api/auth/login",
        {
            email: testEmail,
            password: testPassword
        }
    );

    expectError(
        oldPasswordLogin,
        401,
        "INVALID_CREDENTIALS"
    );

    pass("Previous password rejected");

    const passwordChangedToken = await freshLogin(
        testEmail,
        changedTestPassword,
        "field_engineer"
    );

    pass("New password accepts fresh login");

    // Email change: version 5 -> 6.

    await updateTestAccount(`
        UPDATE auth.users
        SET email = $3
        WHERE user_id = $1
          AND email = $2
          AND role_code = 'field_engineer'
        RETURNING token_version
    `, [
        testUserId,
        testEmail,
        changedTestEmail
    ], 6);

    await expectRevoked(passwordChangedToken);

    pass("Email change revokes existing token");

    const emailChangedToken = await freshLogin(
        changedTestEmail,
        changedTestPassword,
        "field_engineer"
    );

    const updatedEmailProfile = await request(
        "GET",
        "/api/auth/me",
        undefined,
        emailChangedToken
    );

    expectStatus(updatedEmailProfile, 200);

    assert.equal(
        updatedEmailProfile.body.data.user.email,
        changedTestEmail
    );

    pass("Updated email accepts fresh login");

    // Multiple security changes in one update
    // must increment the version exactly once.

    await updateTestAccount(`
        UPDATE auth.users
        SET active = false,
            role_code = 'citizen'
        WHERE user_id = $1
          AND email = $2
          AND role_code = 'field_engineer'
          AND active = true
        RETURNING token_version
    `, [
        testUserId,
        changedTestEmail
    ], 7);

    const finalInactiveProfile = await request(
        "GET",
        "/api/auth/me",
        undefined,
        emailChangedToken
    );

    expectError(
        finalInactiveProfile,
        401,
        "ACCOUNT_UNAVAILABLE"
    );

    pass("Combined security update increments version once");


    let limitReached = false;

    for (let i = 0; i < 11; i++) {
        const result = await request(
            "POST",
            "/api/auth/login",
            {
                email: testEmail,
                password: "IncorrectTestPassword123"
            }
        );

        if (result.status === 429) {
            expectError(
                result,
                429,
                "RATE_LIMIT_EXCEEDED"
            );

            assert.ok(
                Number(
                    result.headers.get("Retry-After")
                ) > 0,
                "Missing rate-limit retry duration"
            );

            limitReached = true;
            break;
        }

        expectError(
            result,
            401,
            "INVALID_CREDENTIALS"
        );
    }

    assert.ok(
        limitReached,
        "HTTP rate limit was not enforced"
    );

    pass("HTTP login rate limit enforced");

    let registrationLimitReached = false;

    for (let i = 0; i < 6; i++) {
        const result = await request(
            "POST",
            "/api/auth/register",
            {
                first_name: testFirstName,
                email: "invalid-email",
                password: testPassword
            }
        );

        if (result.status === 429) {
            expectError(
                result,
                429,
                "RATE_LIMIT_EXCEEDED"
            );

            assert.ok(
                Number(
                    result.headers.get("Retry-After")
                ) > 0,
                "Missing registration retry duration"
            );

            registrationLimitReached = true;
            break;
        }

        expectError(
            result,
            400,
            "INVALID_EMAIL"
        );
    }

    assert.ok(
        registrationLimitReached,
        "Registration rate limit was not enforced"
    );

    pass("HTTP registration rate limit enforced");

}


async function cleanup() {
    if (registrationAttempted) {
        await pool.query(`
            DELETE FROM auth.users
            WHERE email IN ($1, $2)
              AND role_code IN (
                  'citizen',
                  'field_engineer'
              )
              AND (
                  $3::bigint IS NULL
                  OR user_id = $3::bigint
              )
        `, [
            testEmail,
            changedTestEmail,
            testUserId
        ]);
    }

    const remaining = await pool.query(`
        SELECT count(*)::integer AS count
        FROM auth.users
        WHERE email IN ($1, $2)
           OR user_id = $3::bigint
    `, [
        testEmail,
        changedTestEmail,
        testUserId
    ]);

    assert.equal(
        remaining.rows[0].count,
        0,
        "Temporary account cleanup failed"
    );

    console.log(
        "PASS: temporary test account removed or absent"
    );
}
async function main() {
    try {
        await runTests();

        assert.ok(
            passed === 26,
            "Unexpected number of completed tests"
        );

    } catch (error) {
        console.error(
    "FAIL: integration testing stopped:",
    error.name
);

console.error(
    "Error code:",
    error.code || "Not available"
);

console.error(
    "Stack locations:",
    String(error.stack || "")
        .split("\n")
        .filter(line => /^\s+at\s/.test(line))
        .slice(0, 8)
        .join("\n")
);
        process.exitCode = 1;

    } finally {
        try {
            await cleanup();
            await verifyDatabase();

            console.log(
                "PASS: original administrator remains active"
            );

        } catch (error) {
            console.error(
                "FAIL: cleanup or final verification:",
                error.code || error.name
            );

            process.exitCode = 1;

        } finally {
            await pool.end();
        }
    }

    console.log("\nINTEGRATION TEST SUMMARY");
    console.log("Tests passed:", passed);
    console.log("Tests expected: 26");

    if (!process.exitCode && passed === 26) {
        console.log(
            "PASS: AUTHENTICATION INTEGRATION VERIFICATION"
        );
    }
}

main();
