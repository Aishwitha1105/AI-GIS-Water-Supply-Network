"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { spawn } = require("node:child_process");

const pool = require("../src/config/db");
const {
    verifyPassword
} = require("../src/utils/password");

const runId = crypto.randomUUID();

const password =
    `Identity-Test-${crypto.randomBytes(16).toString("hex")}`;

const emails = [
    `identity-test-${runId}-1@example.com`,
    `identity-test-${runId}-2@example.com`,
    `identity-test-${runId}-3@example.com`
];

const firstName = "\u0C38\u0C40\u0C24";
const lastName = "O'Connor";

let passed = 0;
let baseline = null;
let cleanupRequired = false;

function pass(message) {
    passed += 1;
    console.log(`PASS ${passed}: ${message}`);
}

async function snapshotAccounts() {
    const result = await pool.query(`
        SELECT
            user_id,
            first_name,
            last_name,
            email,
            password_hash,
            role_code,
            active,
            created_at,
            token_version
        FROM auth.users
        ORDER BY user_id
    `);

    return result.rows;
}

async function auditCount() {
    const result = await pool.query(`
        SELECT count(*)::int AS count
        FROM operations.audit_log
    `);

    return result.rows[0].count;
}

async function verifyBaseline() {
    const result = await pool.query(`
        SELECT current_database() AS name
    `);

    assert.equal(
        result.rows[0].name,
        "water_network_db",
        "Unexpected database"
    );

    const accounts = await snapshotAccounts();

    assert.equal(
        accounts.length,
        1,
        "Expected exactly one existing account"
    );

    assert.equal(accounts[0].role_code, "admin");
    assert.equal(accounts[0].active, true);
    assert.equal(accounts[0].first_name, null);
    assert.equal(accounts[0].last_name, null);

    assert.equal(await auditCount(), 0);

    const collision = await pool.query(`
        SELECT count(*)::int AS count
        FROM auth.users
        WHERE email = ANY($1::text[])
    `, [emails]);

    assert.equal(collision.rows[0].count, 0);

    baseline = accounts;

    pass("Database safety baseline verified");
}

const childSource = `
    const app = require("./src/app");
    const pool = require("./src/config/db");

    const server = app.listen(
        0,
        "127.0.0.1",
        () => {
            console.log(
                "IDENTITY_TEST_PORT=" +
                server.address().port
            );
        }
    );

    server.on("error", () => {
        process.exitCode = 1;
        pool.end().finally(() => process.exit(1));
    });

    process.on("message", message => {
        if (message === "shutdown") {
            server.close(async () => {
                await pool.end();
                process.exit(0);
            });

            server.closeAllConnections();
        }
    });
`;

async function startApplication() {
    const child = spawn(
        process.execPath,
        ["-e", childSource],
        {
            cwd: require("node:path").resolve(
                __dirname,
                ".."
            ),
            stdio: [
                "ignore",
                "pipe",
                "pipe",
                "ipc"
            ],
            windowsHide: true
        }
    );

    let output = "";

    // Drain stderr without displaying configuration
    // or potentially sensitive diagnostic details.
    child.stderr.on("data", () => {});

    try {
        const port = await new Promise(
            (resolve, reject) => {
                const timer = setTimeout(() => {
                    reject(
                        new Error(
                            "Application startup timed out"
                        )
                    );
                }, 15000);

                child.stdout.on("data", chunk => {
                    output += chunk.toString();

                    const match = output.match(
                        /IDENTITY_TEST_PORT=(\d+)/
                    );

                    if (match) {
                        clearTimeout(timer);
                        resolve(Number(match[1]));
                    }
                });

                child.once("error", () => {
                    clearTimeout(timer);
                    reject(
                        new Error(
                            "Application process failed"
                        )
                    );
                });

                child.once("exit", () => {
                    clearTimeout(timer);
                    reject(
                        new Error(
                            "Application exited during startup"
                        )
                    );
                });
            }
        );

        return {
            child,
            baseUrl: `http://127.0.0.1:${port}`
        };

    } catch (error) {
        await stopApplication(child);
        throw error;
    }
}

async function stopApplication(child) {
    if (
        child.exitCode !== null ||
        child.signalCode !== null
    ) {
        return;
    }

    await new Promise(resolve => {
        const timer = setTimeout(() => {
            child.kill();
        }, 5000);

        child.once("close", () => {
            clearTimeout(timer);
            resolve();
        });

        if (child.connected) {
            child.send("shutdown", error => {
                if (error) {
                    child.kill();
                }
            });
        } else {
            child.kill();
        }
    });
}

async function withApplication(callback) {
    const application = await startApplication();

    try {
        await callback(application.baseUrl);
    } finally {
        await stopApplication(application.child);
    }
}
async function request(
    baseUrl,
    route,
    body,
    {
        method = "POST",
        token
    } = {}
) {
    const headers = {};

    if (body !== undefined) {
        headers["Content-Type"] = "application/json";
    }

    if (token !== undefined) {
        headers.Authorization = `Bearer ${token}`;
    }

    const response = await fetch(
        `${baseUrl}/api/auth/${route}`,
        {
            method,
            headers,
            body: body === undefined
                ? undefined
                : JSON.stringify(body),
            signal: AbortSignal.timeout(15000),
            redirect: "error"
        }
    );

    return {
        status: response.status,
        headers: response.headers,
        body: await response.json()
    };
}

function expectError(response, status, code) {
    assert.equal(response.status, status);
    assert.equal(response.body.success, false);
    assert.equal(response.body.error.code, code);

    assert.equal(
        typeof response.body.requestId,
        "string"
    );

    assert.ok(
        !Object.hasOwn(response.body, "data")
    );
}

function validBody(email = emails[0]) {
    return {
        first_name: firstName,
        last_name: lastName,
        email,
        password
    };
}

function checkRegistration(
    response,
    expectedEmail,
    expectedFirstName,
    expectedLastName
) {
    assert.equal(response.status, 201);
    assert.equal(response.body.success, true);

    const user = response.body.data.user;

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
        ].sort()
    );

    assert.equal(typeof user.user_id, "string");
    assert.equal(user.email, expectedEmail);
    assert.equal(user.first_name, expectedFirstName);
    assert.equal(user.last_name, expectedLastName);
    assert.equal(user.role_code, "citizen");
    assert.equal(user.active, true);

    assert.ok(
        !Object.hasOwn(
            response.body.data,
            "access_token"
        )
    );

    assert.ok(
        !Object.hasOwn(
            response.body.data,
            "refresh_token"
        )
    );

    assert.equal(
        typeof response.body.requestId,
        "string"
    );

    return user;
}
function checkAuthenticatedUser(
    user,
    expectedEmail,
    expectedFirstName,
    expectedLastName
) {
    assert.ok(
        user &&
        typeof user === "object" &&
        !Array.isArray(user),
        "Missing authenticated user object"
    );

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
        "Unexpected authenticated user fields"
    );

    assert.equal(
        typeof user.user_id,
        "string"
    );

    assert.match(
        user.user_id,
        /^[1-9]\d*$/
    );

    assert.ok(
        user.email === expectedEmail,
        "Unexpected authenticated email"
    );

    assert.ok(
        user.first_name === expectedFirstName,
        "Unexpected authenticated first name"
    );

    assert.ok(
        user.last_name === expectedLastName,
        "Unexpected authenticated last name"
    );

    assert.equal(
        user.role_code,
        "citizen"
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
        !Object.hasOwn(user, "password")
    );

    assert.ok(
        !Object.hasOwn(user, "password_hash")
    );

    assert.ok(
        !Object.hasOwn(user, "token_version")
    );

    return user;
}
async function verifyStoredAccount(
    email,
    expectedFirstName,
    expectedLastName
) {
    const result = await pool.query(`
        SELECT
            first_name,
            last_name,
            email,
            password_hash,
            role_code,
            active,
            token_version
        FROM auth.users
        WHERE email = $1
    `, [email]);

    assert.equal(result.rowCount, 1);

    const user = result.rows[0];

    assert.equal(user.first_name, expectedFirstName);
    assert.equal(user.last_name, expectedLastName);
    assert.equal(user.email, email);
    assert.equal(user.role_code, "citizen");
    assert.equal(user.active, true);
    assert.equal(user.token_version, 1);

    assert.notEqual(user.password_hash, password);

    assert.ok(
        await verifyPassword(
            password,
            user.password_hash
        )
    );
}

async function testInvalidNames() {
    await withApplication(async baseUrl => {
        const cases = [
            [
                "Missing first name",
                { first_name: undefined },
                "INVALID_FIRST_NAME"
            ],
            [
                "Blank first name",
                { first_name: "   " },
                "INVALID_FIRST_NAME"
            ],
            [
                "Non-string first name",
                { first_name: 123 },
                "INVALID_FIRST_NAME"
            ],
            [
                "Excessively long first name",
                { first_name: "A".repeat(101) },
                "INVALID_FIRST_NAME"
            ],
            [
                "Invalid last name",
                { last_name: ["Invalid"] },
                "INVALID_LAST_NAME"
            ]
        ];

        for (const [label, fields, code] of cases) {
            const response = await request(
                baseUrl,
                "register",
                {
                    ...validBody(),
                    ...fields
                }
            );

            expectError(response, 400, code);
            pass(label + " rejected");
        }
    });
}

async function testUnauthorizedFields() {
    await withApplication(async baseUrl => {
        const cases = [
            ["role_code", "admin"],
            ["active", false],
            ["token_version", 99],
            ["user_id", "999"],
            ["password_hash", "untrusted-value"]
        ];

        for (const [field, value] of cases) {
            const response = await request(
                baseUrl,
                "register",
                {
                    ...validBody(),
                    [field]: value
                }
            );

            expectError(
                response,
                400,
                "UNEXPECTED_FIELDS"
            );

            pass(
                "Unauthorized registration field rejected: " +
                field
            );
        }
    });

    const result = await pool.query(`
        SELECT count(*)::int AS count
        FROM auth.users
        WHERE email = ANY($1::text[])
    `, [emails]);

    assert.equal(result.rows[0].count, 0);

    pass("Rejected registrations created no accounts");
}

async function testSuccessfulRegistration() {
    await withApplication(async baseUrl => {
        const first = await request(
            baseUrl,
            "register",
            {
                ...validBody(),
                first_name: `  ${firstName}  `,
                last_name: `  ${lastName}  `,
                email: emails[0].toUpperCase()
            }
        );

        const firstUser = checkRegistration(
            first,
            emails[0],
            firstName,
            lastName
        );

        pass("Registration with both names");

        const second = await request(
            baseUrl,
            "register",
            {
                ...validBody(emails[1]),
                last_name: undefined
            }
        );

        const secondUser = checkRegistration(
            second,
            emails[1],
            firstName,
            null
        );

        pass("Registration without last name");

        const third = await request(
            baseUrl,
            "register",
            {
                ...validBody(emails[2]),
                first_name: "E\u0301lodie",
                last_name: "   "
            }
        );
        const thirdUser = checkRegistration(
            third,
            emails[2],
            "\u00C9lodie",
            null
        );
        pass("Registration with blank last name");
        pass("Unicode NFC normalization verified");

        await verifyStoredAccount(
            emails[0],
            firstName,
            lastName
        );

        await verifyStoredAccount(
            emails[1],
            firstName,
            null
        );

        await verifyStoredAccount(
            emails[2],
            "\u00C9lodie",
            null
        );

        pass("All three accounts persisted correctly");
        pass("All three password hashes verified");
        pass("Registration response fields verified");

        const duplicate = await request(
            baseUrl,
            "register",
            validBody(emails[0].toUpperCase())
        );

        expectError(
            duplicate,
            409,
            "REGISTRATION_CONFLICT"
        );

        pass("Duplicate email rejected");

        const invalidLogin = await request(
            baseUrl,
            "login",
            validBody()
        );

        expectError(
            invalidLogin,
            400,
            "UNEXPECTED_FIELDS"
        );

        pass("Login rejects registration name fields");

        const identityCases = [
            {
                email: emails[0],
                expectedFirstName: firstName,
                expectedLastName: lastName,
                registeredUser: firstUser
            },
            {
                email: emails[1],
                expectedFirstName: firstName,
                expectedLastName: null,
                registeredUser: secondUser
            },
            {
                email: emails[2],
                expectedFirstName: "\u00C9lodie",
                expectedLastName: null,
                registeredUser: thirdUser
            }
        ];

        for (const identityCase of identityCases) {
            const login = await request(
                baseUrl,
                "login",
                {
                    email: identityCase.email,
                    password
                }
            );

            assert.equal(login.status, 200);
            assert.equal(login.body.success, true);

            assert.equal(
                login.body.data.token_type,
                "Bearer"
            );

            const token =
                login.body.data.access_token;

            assert.equal(
                typeof token,
                "string"
            );

            assert.ok(token.length > 0);

            const loginUser = checkAuthenticatedUser(
                login.body.data.user,
                identityCase.email,
                identityCase.expectedFirstName,
                identityCase.expectedLastName
            );

            assert.ok(
                loginUser.user_id ===
                identityCase.registeredUser.user_id,
                "Registered and authenticated user IDs differ"
            );

            assert.equal(
                loginUser.created_at,
                identityCase.registeredUser.created_at
            );

            const profile = await request(
                baseUrl,
                "me",
                undefined,
                {
                    method: "GET",
                    token
                }
            );

            assert.equal(profile.status, 200);
            assert.equal(profile.body.success, true);

            const profileUser = checkAuthenticatedUser(
                profile.body.data.user,
                identityCase.email,
                identityCase.expectedFirstName,
                identityCase.expectedLastName
            );

            assert.ok(
                profileUser.user_id === loginUser.user_id,
                "Login and profile user IDs differ"
            );

            assert.equal(
                profileUser.created_at,
                loginUser.created_at
            );
        }

        pass("Existing login functionality preserved");
        pass("All three login identities verified");
        pass("All three authenticated profiles verified");
        pass("Identity preserved across registration, login and profile");
    });
}

async function testRegistrationRateLimit() {
    await withApplication(async baseUrl => {
        for (let index = 0; index < 5; index++) {
            const response = await request(
                baseUrl,
                "register",
                {
                    ...validBody(),
                    first_name: ""
                }
            );

            expectError(
                response,
                400,
                "INVALID_FIRST_NAME"
            );

            assert.equal(
                response.headers.get("RateLimit-Limit"),
                "5"
            );

            assert.equal(
                response.headers.get(
                    "RateLimit-Remaining"
                ),
                String(4 - index)
            );
        }

        const blocked = await request(
            baseUrl,
            "register",
            validBody()
        );

        expectError(
            blocked,
            429,
            "RATE_LIMIT_EXCEEDED"
        );

        assert.ok(
            Number(
                blocked.headers.get("Retry-After")
            ) > 0
        );

        assert.equal(
            blocked.headers.get("RateLimit-Remaining"),
            "0"
        );

        pass("Registration rate limiting preserved");
    });
}

async function cleanup() {
    if (!cleanupRequired) {
        return;
    }

    const client = await pool.connect();

    try {
        await client.query("BEGIN");

        await client.query(
            "SET LOCAL lock_timeout = '5s'"
        );

        const result = await client.query(`
            SELECT user_id, email, role_code
            FROM auth.users
            WHERE email = ANY($1::text[])
            FOR UPDATE
        `, [emails]);

        for (const user of result.rows) {
            assert.equal(user.role_code, "citizen");
            assert.ok(emails.includes(user.email));
        }

        const deleted = await client.query(`
            DELETE FROM auth.users
            WHERE email = ANY($1::text[])
              AND role_code = 'citizen'
        `, [emails]);

        assert.equal(
            deleted.rowCount,
            result.rowCount
        );

        await client.query("COMMIT");

        console.log(
            "Temporary accounts removed:",
            deleted.rowCount
        );

    } catch (error) {
        await client.query("ROLLBACK");
        throw error;

    } finally {
        client.release();
    }

    const remaining = await pool.query(`
        SELECT count(*)::int AS count
        FROM auth.users
        WHERE email = ANY($1::text[])
    `, [emails]);

    assert.equal(remaining.rows[0].count, 0);

    pass("Temporary account cleanup verified");

    assert.deepEqual(
        await snapshotAccounts(),
        baseline,
        "Original account state changed"
    );

    assert.equal(await auditCount(), 0);

    pass("Original administrator and audit state preserved");
}

async function main() {
    console.log(
        "=== Registration identity integration ==="
    );

    try {
        await verifyBaseline();

        cleanupRequired = true;

        await testInvalidNames();
        await testUnauthorizedFields();
        await testSuccessfulRegistration();
        await testRegistrationRateLimit();

    } finally {
        try {
            await cleanup();
        } finally {
            await pool.end();
        }
    }

    assert.equal(passed, 28);

    console.log("\n=== Final summary ===");
    console.log("Tests expected: 28");
    console.log("Tests passed:", passed);
    console.log("Tests failed: 0");

    console.log(
        "PASS: Registration identity integration completed"
    );
}

main().catch(error => {
    // Do not print assertion objects because they
    // could contain account or credential information.
    console.error(
        "FAIL:",
        error.code || error.name
    );

    console.error(
        "Checks passed before failure:",
        passed
    );

    process.exitCode = 1;
});