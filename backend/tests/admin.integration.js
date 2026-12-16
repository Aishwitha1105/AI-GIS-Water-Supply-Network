"use strict";

const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const crypto = require("node:crypto");
const readline = require("node:readline");

const pool = require("../src/config/db");

const BASE_URL = "http://127.0.0.1:5000";

const runId = crypto.randomUUID();

const testEmails = {
    citizen: `admin-test-${runId}-citizen@example.com`,
    officer: `admin-test-${runId}-officer@example.com`,
    engineer: `admin-test-${runId}-engineer@example.com`
};
const staffIdentities = Object.freeze({
    officer: Object.freeze({
        input: Object.freeze({
            first_name: "  E\u0301lodie  ",
            last_name: "  Garci\u0301a  "
        }),
        expected: Object.freeze({
            first_name: "\u00C9lodie",
            last_name: "Garc\u00EDa"
        })
    }),

    engineer: Object.freeze({
        input: Object.freeze({
            first_name: "  Sita  "
        }),
        expected: Object.freeze({
            first_name: "Sita",
            last_name: null
        })
    })
});
const testPassword =
    `Test@9a${crypto.randomBytes(18).toString("hex")}`;

const testUserIds = new Set();
const testRequestIds = new Set();

let administratorId = null;
let administratorToken = null;
let passed = 0;

// HTTP request helper.

async function request(
    method,
    path,
    { token, body } = {}
) {
    const headers = {
        Accept: "application/json"
    };

    if (token) {
        headers.Authorization = `Bearer ${token}`;
    }

    if (body !== undefined) {
        headers["Content-Type"] = "application/json";
    }

    const response = await fetch(
        `${BASE_URL}${path}`,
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

    const data = await response.json();

    return {
        status: response.status,
        headers: response.headers,
        body: data
    };
}

// Verify successful API responses.

function expectSuccess(response, status = 200) {
    assert.equal(response.status, status);
    assert.equal(response.body.success, true);

    assert.ok(response.body.requestId);

    assert.equal(
        response.headers.get("x-request-id"),
        response.body.requestId
    );

    return response.body.data;
}

// Verify rejected API requests.

function expectError(response, status, code) {
    assert.equal(response.status, status);
    assert.equal(response.body.success, false);
    assert.equal(response.body.error.code, code);
}

// Ensure private account information is not exposed.
function verifyPublicUser(
    user,
    expectedIdentity = {
        first_name: null,
        last_name: null
    }
) {
    assert.ok(user);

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

    assert.equal(
        typeof user.user_id,
        "string"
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
        typeof user.active,
        "boolean"
    );

    assert.equal(
        typeof user.created_at,
        "string"
    );

    // Verify the expected public account identity.
    assert.ok(
        user.first_name === expectedIdentity.first_name,
        "Unexpected public first name"
    );

    assert.ok(
        user.last_name === expectedIdentity.last_name,
        "Unexpected public last name"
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
}

// Test execution helper.

async function test(name, operation) {
    await operation();

    passed += 1;

    console.log(`PASS ${passed}: ${name}`);
}

// Read-only database safety checks.

async function verifyDatabase() {
    const database = await pool.query(`
        SELECT
            current_database() AS database_name,
            has_table_privilege(
                current_user,
                'operations.audit_log',
                'SELECT'
            ) AS audit_select,
            has_table_privilege(
                current_user,
                'operations.audit_log',
                'DELETE'
            ) AS audit_delete,
            has_table_privilege(
                current_user,
                'auth.users',
                'DELETE'
            ) AS user_delete
    `);

    const permissions = database.rows[0];

    assert.equal(
        permissions.database_name,
        "water_network_db"
    );

    assert.equal(permissions.audit_select, true);
    assert.equal(permissions.audit_delete, true);
    assert.equal(permissions.user_delete, true);
    const administrators = await pool.query(`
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
        WHERE role_code = 'admin'
          AND active = TRUE
    `);

    assert.equal(administrators.rowCount, 1);

    const administrator = administrators.rows[0];

    administratorId = String(
        administrator.user_id
    );

    assert.equal(administratorId, "1");

    const accounts = await pool.query(`
        SELECT COUNT(*)::integer AS total
        FROM auth.users
    `);

    assert.equal(accounts.rows[0].total, 1);

    const audit = await pool.query(`
        SELECT COUNT(*)::integer AS total
        FROM operations.audit_log
    `);

    assert.equal(audit.rows[0].total, 0);

    console.log("PASS: Database safety checks");

    return administrator;
}
// Read administrator password without displaying it.

async function readPassword(prompt) {
    const rl = readline.createInterface({
        input: process.stdin,
        output: process.stdout,
        terminal: true
    });

    return new Promise(resolve => {
        rl.question(prompt, answer => {
            rl.close();
            process.stdout.write("\n");
            resolve(answer);
        });

        rl._writeToOutput = function () {};
    });
}
// Temporary read-only entry point.
// Full integration runner will be added next.
async function testAdministratorAuthentication(
    administrator
) {
    await test(
        "Unauthenticated administrator request rejected",
        async () => {
            const response = await request(
                "GET",
                "/api/admin/users"
            );

            expectError(
                response,
                401,
                "AUTHENTICATION_REQUIRED"
            );
        }
    );

    await test(
        "Administrator login succeeds",
        async () => {
            const password = await readPassword(
                "Enter administrator password: "
            );

            assert.ok(
                password.length > 0,
                "Administrator password is required"
            );

            const response = await request(
                "POST",
                "/api/auth/login",
                {
                    body: {
                        email: administrator.email,
                        password
                    }
                }
            );

            const data = expectSuccess(response);

            assert.ok(data.access_token);

            assert.equal(
                data.token_type,
                "Bearer"
            );

            verifyPublicUser(data.user);

            assert.equal(
                data.user.user_id,
                administratorId
            );

            assert.equal(
                data.user.role_code,
                "admin"
            );

            assert.equal(data.user.active, true);

            administratorToken = data.access_token;
        }
    );

    await test(
        "Administrator account listing succeeds",
        async () => {
            const response = await request(
                "GET",
                "/api/admin/users",
                {
                    token: administratorToken
                }
            );

            const data = expectSuccess(response);

            assert.ok(Array.isArray(data.users));

            assert.equal(
                data.pagination.total,
                1
            );

            assert.equal(
                data.users.length,
                1
            );

            verifyPublicUser(data.users[0]);

            assert.equal(
                data.users[0].user_id,
                administratorId
            );
        }
    );

    await test(
        "Administrator account details retrieved",
        async () => {
            const response = await request(
                "GET",
                `/api/admin/users/${administratorId}`,
                {
                    token: administratorToken
                }
            );

            const data = expectSuccess(response);

            verifyPublicUser(data.user);

            assert.equal(
                data.user.user_id,
                administratorId
            );

            assert.equal(
                data.user.role_code,
                "admin"
            );
        }
    );

    await test(
        "Invalid user identifier rejected",
        async () => {
            const response = await request(
                "GET",
                "/api/admin/users/invalid",
                {
                    token: administratorToken
                }
            );

            expectError(
                response,
                400,
                "INVALID_USER_ID"
            );
        }
    );

    await test(
        "Nonexistent account returns not found",
        async () => {
            const response = await request(
                "GET",
                "/api/admin/users/9223372036854775807",
                {
                    token: administratorToken
                }
            );

            expectError(
                response,
                404,
                "USER_NOT_FOUND"
            );
        }
    );

    await test(
        "Invalid pagination rejected",
        async () => {
            const response = await request(
                "GET",
                "/api/admin/users?page=0",
                {
                    token: administratorToken
                }
            );

            expectError(
                response,
                400,
                "INVALID_PAGINATION"
            );
        }
    );

    await test(
        "Invalid role filter rejected",
        async () => {
            const response = await request(
                "GET",
                "/api/admin/users?role=unknown",
                {
                    token: administratorToken
                }
            );

            expectError(
                response,
                400,
                "INVALID_ROLE"
            );
        }
    );

    await test(
        "Invalid status filter rejected",
        async () => {
            const response = await request(
                "GET",
                "/api/admin/users?active=yes",
                {
                    token: administratorToken
                }
            );

            expectError(
                response,
                400,
                "INVALID_STATUS"
            );
        }
    );
}



// Stage 2: staff creation and audit verification.
async function testStaffCreation() {
    const staff = {};
    const tokens = {};
    const expectedAudits = [];
    const adminOptions = { token: administratorToken };

    for (const [key, role] of [
        ["officer", "municipality_officer"],
        ["engineer", "field_engineer"]
    ]) {
        await test(`Create ${role} account`, async () => {
            const response = await request(
                "POST",
                "/api/admin/users",
                {
                    ...adminOptions,
                    body: {
                        ...staffIdentities[key].input,
                        email: testEmails[key],
                        password: testPassword,
                        role_code: role
                    }
                }
            );

            const user = expectSuccess(response, 201).user;

            verifyPublicUser(
                user,
                staffIdentities[key].expected
            );

            assert.equal(user.email, testEmails[key]);
            assert.equal(user.role_code, role);
            assert.equal(user.active, true);

            staff[key] = user;

            testUserIds.add(user.user_id);
            testRequestIds.add(response.body.requestId);

            expectedAudits.push({
                user,
                requestId: response.body.requestId
            });
        });
    }

    await test(
        "Staff identities are persisted and passwords are securely hashed",
        async () => {
            const {
                verifyPassword
            } = require("../src/utils/password");

            const result = await pool.query(`
                SELECT
                    user_id,
                    first_name,
                    last_name,
                    email,
                    password_hash,
                    role_code,
                    active,
                    token_version
                FROM auth.users
                WHERE email = ANY($1::text[])
            `, [
                [
                    testEmails.officer,
                    testEmails.engineer
                ]
            ]);

            assert.equal(result.rowCount, 2);

            for (const key of ["officer", "engineer"]) {
                const rows = result.rows.filter(
                    row => row.email === testEmails[key]
                );

                assert.equal(rows.length, 1);

                const row = rows[0];
                const expected = staffIdentities[key].expected;

                assert.ok(
                    testUserIds.has(String(row.user_id))
                );

                assert.equal(
                    String(row.user_id),
                    staff[key].user_id
                );

                assert.ok(
                    row.first_name === expected.first_name,
                    "Unexpected stored first name"
                );

                assert.ok(
                    row.last_name === expected.last_name,
                    "Unexpected stored last name"
                );

                assert.equal(
                    row.role_code,
                    staff[key].role_code
                );

                assert.equal(row.active, true);

                assert.ok(
                    row.password_hash !== testPassword
                );

                assert.ok(
                    typeof row.password_hash === "string" &&
                    /^\$2[aby]\$/.test(row.password_hash),
                    "Unexpected password hash format"
                );

                assert.equal(
                    await verifyPassword(
                        testPassword,
                        row.password_hash
                    ),
                    true
                );

                assert.equal(row.token_version, 1);
            }
        }
    );
    const rejectedStaffBase = Object.freeze({
        email: testEmails.citizen,
        password: testPassword,
        role_code: "field_engineer"
    });

    for (const [name, body, status, code] of [
        [
            "Duplicate staff email rejected",
            {
                ...staffIdentities.officer.input,
                email: testEmails.officer,
                password: testPassword,
                role_code: "municipality_officer"
            },
            409,
            "ACCOUNT_CONFLICT"
        ],
        [
            "Administrator creation rejected",
            {
                ...rejectedStaffBase,
                first_name: "Test",
                role_code: "admin"
            },
            400,
            "INVALID_STAFF_ROLE"
        ],
        [
            "Citizen creation through staff API rejected",
            {
                ...rejectedStaffBase,
                first_name: "Test",
                role_code: "citizen"
            },
            400,
            "INVALID_STAFF_ROLE"
        ],
        [
            "Unexpected staff fields rejected",
            {
                ...rejectedStaffBase,
                first_name: "Test",
                active: false
            },
            400,
            "UNEXPECTED_FIELDS"
        ],
        [
            "Missing staff first name rejected",
            {
                ...rejectedStaffBase
            },
            400,
            "INVALID_FIRST_NAME"
        ],
        [
            "Invalid staff first name rejected",
            {
                ...rejectedStaffBase,
                first_name: "   "
            },
            400,
            "INVALID_FIRST_NAME"
        ],
        [
            "Invalid staff last name rejected",
            {
                ...rejectedStaffBase,
                first_name: "Test",
                last_name: 123
            },
            400,
            "INVALID_LAST_NAME"
        ]
    ]) {
        await test(name, async () => {
            const response = await request(
                "POST",
                "/api/admin/users",
                {
                    ...adminOptions,
                    body
                }
            );

            expectError(response, status, code);
        });
    }
    for (const key of ["officer", "engineer"]) {
        await test(`${key} login succeeds`, async () => {
            const response = await request(
                "POST",
                "/api/auth/login",
                {
                    body: {
                        email: testEmails[key],
                        password: testPassword
                    }
                }
            );

            const data = expectSuccess(response);

            verifyPublicUser(
                data.user,
                staffIdentities[key].expected
            );

            assert.equal(
                data.user.user_id,
                staff[key].user_id
            );

            assert.equal(
                data.user.email,
                testEmails[key]
            );

            assert.equal(
                data.user.role_code,
                staff[key].role_code
            );

            assert.equal(data.user.active, true);

            assert.equal(
                data.user.created_at,
                staff[key].created_at
            );

            assert.equal(data.token_type, "Bearer");

            assert.ok(
                typeof data.access_token === "string" &&
                data.access_token.length > 0,
                "Missing staff access token"
            );

            tokens[key] = data.access_token;
        });
    }
    for (const key of ["officer", "engineer"]) {
        await test(
            `${key} authenticated profile preserves identity`,
            async () => {
                const response = await request(
                    "GET",
                    "/api/auth/me",
                    {
                        token: tokens[key]
                    }
                );

                const data = expectSuccess(response);

                verifyPublicUser(
                    data.user,
                    staffIdentities[key].expected
                );

                assert.equal(
                    data.user.user_id,
                    staff[key].user_id
                );

                assert.equal(
                    data.user.email,
                    testEmails[key]
                );

                assert.equal(
                    data.user.role_code,
                    staff[key].role_code
                );

                assert.equal(data.user.active, true);

                assert.equal(
                    data.user.created_at,
                    staff[key].created_at
                );
            }
        );
    }
    for (const key of ["officer", "engineer"]) {
        await test(`${key} administrator access rejected`, async () => {
            expectError(await request("GET", "/api/admin/users", { token: tokens[key] }), 403, "ACCESS_DENIED");
        });
    }

    await test(
        "Filtered account listing returns correct staff",
        async () => {
            const query = new URLSearchParams({
                search: runId,
                role: "field_engineer",
                active: "true",
                page: "1",
                limit: "1"
            });

            const response = await request(
                "GET",
                `/api/admin/users?${query}`,
                adminOptions
            );

            const data = expectSuccess(response);

            assert.equal(data.pagination.total, 1);
            assert.equal(data.users.length, 1);

            const user = data.users[0];

            verifyPublicUser(
                user,
                staffIdentities.engineer.expected
            );

            assert.equal(
                user.user_id,
                staff.engineer.user_id
            );

            assert.equal(
                user.email,
                testEmails.engineer
            );

            assert.equal(
                user.role_code,
                "field_engineer"
            );

            assert.equal(user.active, true);

            assert.equal(
                user.created_at,
                staff.engineer.created_at
            );
        }
    );
    for (const key of ["officer", "engineer"]) {
        await test(
            `Administrator retrieves ${key} identity`,
            async () => {
                const response = await request(
                    "GET",
                    `/api/admin/users/${staff[key].user_id}`,
                    adminOptions
                );

                const data = expectSuccess(response);

                verifyPublicUser(
                    data.user,
                    staffIdentities[key].expected
                );

                assert.equal(
                    data.user.user_id,
                    staff[key].user_id
                );

                assert.equal(
                    data.user.email,
                    testEmails[key]
                );

                assert.equal(
                    data.user.role_code,
                    staff[key].role_code
                );

                assert.equal(data.user.active, true);

                assert.equal(
                    data.user.created_at,
                    staff[key].created_at
                );
            }
        );
    }
    await test("Staff creation audit records match requests", async () => {
        const result = await pool.query(`
            SELECT actor_user_id, action, entity_type, entity_id, details
            FROM operations.audit_log
            WHERE entity_type = 'user' AND entity_id = ANY($1::text[])
        `, [[...testUserIds]]);
        assert.equal(result.rowCount, 2);
        for (const { user, requestId } of expectedAudits) {
            const rows = result.rows.filter(row => row.entity_id === user.user_id);
            assert.equal(rows.length, 1);
            const row = rows[0];
            assert.equal(String(row.actor_user_id), administratorId);
            assert.equal(row.action, "USER_CREATED");
            assert.deepEqual(row.details, { role_code: user.role_code, active: true, request_id: requestId });
        }
        const counts = await pool.query(`SELECT
            (SELECT count(*)::int FROM auth.users) AS users,
            (SELECT count(*)::int FROM operations.audit_log) AS audits`);
        assert.equal(counts.rows[0].users, 3);
        assert.equal(counts.rows[0].audits, 2);
    });
    return { staff, tokens };
}

async function testLifecycle({ staff, tokens }) {
    const id = staff.officer.user_id;
    const path = `/api/admin/users/${id}`;
    const opts = { token: administratorToken };
    const expected = [];
    let freshToken;
    async function version() {
        const r = await pool.query('SELECT token_version FROM auth.users WHERE user_id = $1', [id]);
        return r.rows[0].token_version;
    }
    async function change(endpoint, body, action, details) {
        const before = await version();
        const response = await request('PATCH', path + endpoint, { ...opts, body });
        const data = expectSuccess(response);
        verifyPublicUser(
            data.user,
            staffIdentities.officer.expected
        );

        assert.equal(
            data.user.email,
            testEmails.officer
        );

        assert.equal(
            data.user.created_at,
            staff.officer.created_at
        );
        assert.equal(data.user.user_id, id);
        assert.equal(data.changed, true);
        assert.equal(await version(), before + 1);
        expected.push({ action, details: { ...details, request_id: response.body.requestId } });
        return data.user;
    }
    async function login() {
        const data = expectSuccess(await request('POST', '/api/auth/login', { body: { email: testEmails.officer, password: testPassword } }));
        verifyPublicUser(
            data.user,
            staffIdentities.officer.expected
        );

        assert.equal(
            data.user.email,
            testEmails.officer
        );

        assert.equal(
            data.user.created_at,
            staff.officer.created_at
        );

        assert.equal(
            data.token_type,
            "Bearer"
        );
        assert.equal(data.user.user_id, id);
        assert.equal(data.user.role_code, 'field_engineer');
        assert.equal(data.user.active, true);
        assert.ok(data.access_token);
        return data.access_token;
    }
    await test('Role change increments token version', async () => {
        const user = await change('/role', { role_code: 'field_engineer' }, 'USER_ROLE_CHANGED', { previous_role: 'municipality_officer', new_role: 'field_engineer' });
        assert.equal(user.role_code, 'field_engineer');
    });
    await test('Original officer token revoked', async () => {
        expectError(await request('GET', '/api/admin/users', { token: tokens.officer }), 401, 'TOKEN_REVOKED');
    });
    await test('Fresh engineer login succeeds', async () => { freshToken = await login(); });
    await test('Fresh engineer token cannot access admin API', async () => {
        expectError(await request('GET', '/api/admin/users', { token: freshToken }), 403, 'ACCESS_DENIED');
    });
    await test('Deactivation increments token version', async () => {
        const user = await change('/status', { active: false }, 'USER_DEACTIVATED', { previous_active: true, new_active: false });
        assert.equal(user.active, false);
    });
    await test('Inactive account token rejected', async () => {
        expectError(await request('GET', '/api/admin/users', { token: freshToken }), 401, 'ACCOUNT_UNAVAILABLE');
    });
    await test('Inactive account login rejected', async () => {
        expectError(await request('POST', '/api/auth/login', { body: { email: testEmails.officer, password: testPassword } }), 401, 'INVALID_CREDENTIALS');
    });
    await test('Reactivation increments token version', async () => {
        const user = await change('/status', { active: true }, 'USER_ACTIVATED', { previous_active: false, new_active: true });
        assert.equal(user.active, true);
    });
    await test('Reactivation does not restore old tokens', async () => {
        for (const token of [tokens.officer, freshToken]) expectError(await request('GET', '/api/admin/users', { token }), 401, 'TOKEN_REVOKED');
    });
    await test('Reactivated account can log in', async () => { freshToken = await login(); });
    for (const [endpoint, body] of [['/role', { role_code: 'field_engineer' }], ['/status', { active: true }]]) {
        await test(`No-op ${endpoint} preserves token version`, async () => {
            const before = await version();
            const data = expectSuccess(await request('PATCH', path + endpoint, { ...opts, body }));
            assert.equal(data.changed, false);

            verifyPublicUser(
                data.user,
                staffIdentities.officer.expected
            );

            assert.equal(
                data.user.user_id,
                staff.officer.user_id
            );

            assert.equal(
                data.user.email,
                testEmails.officer
            );

            assert.equal(
                data.user.created_at,
                staff.officer.created_at
            );

            assert.equal(
                data.user.role_code,
                "field_engineer"
            );

            assert.equal(data.user.active, true);

            assert.equal(await version(), before);
        });
    }
    for (const [name, target, body, status, code] of [
        ['Administrator role protected', `/api/admin/users/${administratorId}/role`, { role_code: 'citizen' }, 403, 'ADMIN_ACCOUNT_PROTECTED'],
        ['Administrator status protected', `/api/admin/users/${administratorId}/status`, { active: false }, 403, 'ADMIN_ACCOUNT_PROTECTED'],
        ['Promotion to admin rejected', path + '/role', { role_code: 'admin' }, 400, 'INVALID_ROLE'],
        ['Nonboolean status rejected', path + '/status', { active: 'false' }, 400, 'INVALID_STATUS']
    ]) await test(name, async () => { expectError(await request('PATCH', target, { ...opts, body }), status, code); });
    await test('Lifecycle audit records match requests; no extra audits', async () => {
        const r = await pool.query("SELECT actor_user_id, entity_id, action, details FROM operations.audit_log WHERE action <> 'USER_CREATED'");
        assert.equal(r.rowCount, expected.length);
        for (const item of expected) {
            const rows = r.rows.filter(row => row.details.request_id === item.details.request_id);
            assert.equal(rows.length, 1);
            assert.equal(String(rows[0].actor_user_id), administratorId);
            assert.equal(rows[0].entity_id, id);
            assert.equal(rows[0].action, item.action);
            assert.deepEqual(rows[0].details, item.details);
        }
        const total = await pool.query('SELECT count(*)::int AS total FROM operations.audit_log');
        assert.equal(total.rows[0].total, 5);
    });
}

// Run rate-limit checks last: they intentionally exhaust the administrator buckets.
async function testRuntimeRateLimits({ staff }) {
    const token = administratorToken;
    const path = `/api/admin/users/${staff.officer.user_id}`;
    async function exhaust(method, endpoint, body, limit, allowedStatus, allowedCode) {
        let previousRemaining;
        for (let i = 0; i <= limit; i++) {
            const response = await request(method, endpoint, { token, body });
            const h = response.headers;
            assert.equal(h.get('ratelimit-limit'), String(limit));
            const remaining = h.get('ratelimit-remaining');
            assert.ok(remaining !== null && /^\d+$/.test(remaining));
            const reset = h.get('ratelimit-reset');
            assert.ok(reset !== null && /^\d+$/.test(reset));
            if (response.status === 429) {
                expectError(response, 429, 'RATE_LIMIT_EXCEEDED');
                assert.equal(remaining, '0');
                const retry = h.get('retry-after');
                assert.ok(retry !== null && /^\d+$/.test(retry) && Number(retry) > 0);
                assert.equal(previousRemaining, 0, 'Expected last allowed request before rejection');
                return;
            }
            if (allowedCode) expectError(response, allowedStatus, allowedCode);
            else expectSuccess(response, allowedStatus);
            const n = Number(remaining);
            assert.ok(n >= 0 && n < limit);
            if (previousRemaining !== undefined) assert.equal(n, previousRemaining - 1);
            previousRemaining = n;
        }
        assert.fail('Rate limiter did not reject excess requests');
    }
    await test('Administrator read rate limit enforced', async () => {
        await exhaust('GET', '/api/admin/users', undefined, 120, 200);
    });
    await test('Administrator creation rate limit enforced', async () => {
        await exhaust('POST', '/api/admin/users', {
            email: testEmails.citizen, password: testPassword, role_code: 'citizen'
        }, 10, 400, 'INVALID_STAFF_ROLE');
    });
    await test('Administrator mutation rate limit enforced', async () => {
        await exhaust('PATCH', path + '/status', { active: 'false' }, 30, 400, 'INVALID_STATUS');
    });
    await test('Rate-limit checks created no additional accounts or audits', async () => {
        const result = await pool.query(`SELECT
            (SELECT count(*)::int FROM auth.users) AS users,
            (SELECT count(*)::int FROM operations.audit_log) AS audits`);
        assert.equal(result.rows[0].users, 3);
        assert.equal(result.rows[0].audits, 5);
    });
}

// Cleanup is limited to this run's exact random emails and their lifecycle audits.
// Looking up emails also recovers accounts if an HTTP response was lost.
async function cleanupStaff() {
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        const result = await client.query(`
            SELECT user_id, email, role_code FROM auth.users
            WHERE email = ANY($1::text[]) FOR UPDATE
        `, [Object.values(testEmails)]);
        for (const row of result.rows) {
            assert.notEqual(String(row.user_id), administratorId);
            assert.ok(["municipality_officer", "field_engineer", "citizen"].includes(row.role_code));
        }
        const ids = result.rows.map(row => String(row.user_id));
        const deletedAudits = await client.query(`
            DELETE FROM operations.audit_log
            WHERE actor_user_id = $1 AND entity_type = 'user'
              AND entity_id = ANY($2::text[])
              AND action IN ('USER_CREATED', 'USER_ROLE_CHANGED', 'USER_DEACTIVATED', 'USER_ACTIVATED')
        `, [administratorId, ids]);
        const deletedUsers = await client.query(`
            DELETE FROM auth.users WHERE user_id = ANY($1::bigint[])
              AND email = ANY($2::text[]) AND role_code <> 'admin'
        `, [ids, Object.values(testEmails)]);
        assert.equal(deletedUsers.rowCount, ids.length);
        await client.query("COMMIT");
        console.log(`Cleanup: ${deletedUsers.rowCount} temporary accounts and ${deletedAudits.rowCount} test audit records removed.`);
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
}

async function main() {
    let initialAdministrator;
    let cleanupRequired = false;
    try {
        initialAdministrator = await verifyDatabase();
        await testAdministratorAuthentication(initialAdministrator);
        cleanupRequired = true;
        const context = await testStaffCreation();
        await testLifecycle(context);
        await testRuntimeRateLimits(context);
        assert.equal(passed, 50);
    } catch (error) {
        console.error("FAIL:", error.name, error.code || "");
        console.error("Tests passed before failure:", passed);
        console.error(error.stack?.split("\n").slice(1, 4).join("\n"));
        process.exitCode = 1;
    } finally {
        try {
            if (cleanupRequired) await cleanupStaff();
            if (initialAdministrator) {
                const finalAdministrator = await verifyDatabase();

                assert.ok(
                    isDeepStrictEqual(
                        finalAdministrator,
                        initialAdministrator
                    ),
                    "Original administrator account state changed"
                );

                console.log("PASS: Original administrator unchanged.");
            }
        } catch (error) {
            console.error("CLEANUP OR FINAL VERIFICATION FAILED:", error.name, error.code || "");
            console.error("Test run identifier:", runId);
            process.exitCode = 1;
        } finally {
            administratorToken = null;
            await pool.end();
        }
    }
    console.log(`Tests passed: ${passed}/50`);
    if (!process.exitCode) console.log("PASS: Stage 4 completed; temporary records removed.");
}

main();