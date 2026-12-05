
const test = require("node:test");
const assert = require("node:assert/strict");

const {
    validateUserId,
    validateListQuery,
    validateStaffCreation,
    validateRoleChange,
    validateStatusChange
} = require("../src/utils/adminValidation");

const validStaff = {
    email: "officer@example.com",
    password: "ExampleTestPassword123",
    role_code: "municipality_officer"
};

// User identifier validation

test("Accept valid user identifier", () => {
    assert.equal(validateUserId("1"), "1");
});

test("Accept maximum bigint user identifier", () => {
    const id = "9223372036854775807";
    assert.equal(validateUserId(id), id);
});

for (const value of [
    "0",
    "-1",
    "1.5",
    "abc",
    "01",
    "",
    "9223372036854775808",
    1,
    null,
    undefined
]) {
    test(`Reject invalid user ID: ${String(value)}`, () => {
        assert.throws(
            () => validateUserId(value),
            { code: "INVALID_USER_ID" }
        );
    });
}

// Pagination and filtering

test("Default account listing configuration", () => {
    assert.deepEqual(
        validateListQuery({}),
        {
            page: 1,
            limit: 20,
            offset: 0,
            search: null,
            role: null,
            active: null
        }
    );
});

test("Accept combined account filters", () => {
    assert.deepEqual(
        validateListQuery({
            page: "2",
            limit: "25",
            search: " EXAMPLE.COM ",
            role: "field_engineer",
            active: "false"
        }),
        {
            page: 2,
            limit: 25,
            offset: 25,
            search: "example.com",
            role: "field_engineer",
            active: false
        }
    );
});

test("Accept maximum pagination limits", () => {
    const result = validateListQuery({
        page: "100000",
        limit: "100"
    });

    assert.equal(result.page, 100000);
    assert.equal(result.limit, 100);
    assert.equal(result.offset, 9999900);
});

for (const [field, value] of [
    ["page", "0"],
    ["page", "-1"],
    ["page", "1.5"],
    ["page", "100001"],
    ["page", "abc"],
    ["page", ["1", "2"]],
    ["limit", "0"],
    ["limit", "101"],
    ["limit", "1e2"],
    ["limit", 20]
]) {
    test(
        `Reject invalid pagination: ${field}=${String(value)}`,
        () => {
            assert.throws(
                () => validateListQuery({
                    [field]: value
                }),
                { code: "INVALID_PAGINATION" }
            );
        }
    );
}

for (const role of [
    "admin",
    "municipality_officer",
    "field_engineer",
    "citizen"
]) {
    test(`Accept role filter: ${role}`, () => {
        assert.equal(
            validateListQuery({ role }).role,
            role
        );
    });
}

test("Reject unknown role filter", () => {
    assert.throws(
        () => validateListQuery({
            role: "superadmin"
        }),
        { code: "INVALID_ROLE" }
    );
});

test("Accept active account filter", () => {
    assert.equal(
        validateListQuery({
            active: "true"
        }).active,
        true
    );
});

test("Reject invalid account status filter", () => {
    assert.throws(
        () => validateListQuery({
            active: "yes"
        }),
        { code: "INVALID_STATUS" }
    );
});

test("Reject repeated account status filter", () => {
    assert.throws(
        () => validateListQuery({
            active: ["true", "false"]
        }),
        { code: "INVALID_STATUS" }
    );
});

test("Normalize empty search to null", () => {
    assert.equal(
        validateListQuery({
            search: "   "
        }).search,
        null
    );
});

test("Preserve literal search characters", () => {
    assert.equal(
        validateListQuery({
            search: "%_"
        }).search,
        "%_"
    );
});

test("Reject excessive search length", () => {
    assert.throws(
        () => validateListQuery({
            search: "a".repeat(255)
        }),
        { code: "INVALID_SEARCH" }
    );
});

test("Reject search control characters", () => {
    assert.throws(
        () => validateListQuery({
            search: "example\u0000"
        }),
        { code: "INVALID_SEARCH" }
    );
});

test("Reject repeated search parameters", () => {
    assert.throws(
        () => validateListQuery({
            search: ["a", "b"]
        }),
        { code: "INVALID_SEARCH" }
    );
});

test("Reject unexpected query fields", () => {
    assert.throws(
        () => validateListQuery({
            sort: "password_hash"
        }),
        { code: "UNEXPECTED_FIELDS" }
    );
});

// Staff creation

test("Accept municipality officer creation", () => {
    assert.deepEqual(
        validateStaffCreation(validStaff),
        validStaff
    );
});

test("Accept field engineer creation", () => {
    const result = validateStaffCreation({
        ...validStaff,
        role_code: "field_engineer"
    });

    assert.equal(
        result.role_code,
        "field_engineer"
    );
});

test("Normalize staff email address", () => {
    const result = validateStaffCreation({
        ...validStaff,
        email: " OFFICER@EXAMPLE.COM "
    });

    assert.equal(
        result.email,
        "officer@example.com"
    );
});

for (const role of [
    "admin",
    "citizen",
    "unknown",
    undefined
]) {
    test(`Reject staff creation role: ${String(role)}`, () => {
        assert.throws(
            () => validateStaffCreation({
                ...validStaff,
                role_code: role
            }),
            { code: "INVALID_STAFF_ROLE" }
        );
    });
}

test("Reject invalid staff email", () => {
    assert.throws(
        () => validateStaffCreation({
            ...validStaff,
            email: "invalid-email"
        }),
        { code: "INVALID_EMAIL" }
    );
});

test("Reject weak staff password", () => {
    assert.throws(
        () => validateStaffCreation({
            ...validStaff,
            password: "short"
        }),
        { code: "INVALID_PASSWORD" }
    );
});

for (const field of [
    "password_hash",
    "token_version",
    "active",
    "user_id"
]) {
    test(`Reject unexpected staff field: ${field}`, () => {
        assert.throws(
            () => validateStaffCreation({
                ...validStaff,
                [field]: "unexpected"
            }),
            { code: "UNEXPECTED_FIELDS" }
        );
    });
}

// Role changes

for (const role of [
    "municipality_officer",
    "field_engineer",
    "citizen"
]) {
    test(`Accept permitted role change: ${role}`, () => {
        assert.deepEqual(
            validateRoleChange({
                role_code: role
            }),
            { role_code: role }
        );
    });
}

test("Reject administrator promotion", () => {
    assert.throws(
        () => validateRoleChange({
            role_code: "admin"
        }),
        { code: "INVALID_ROLE" }
    );
});

test("Reject missing role", () => {
    assert.throws(
        () => validateRoleChange({}),
        { code: "INVALID_ROLE" }
    );
});

test("Reject unexpected role update fields", () => {
    assert.throws(
        () => validateRoleChange({
            role_code: "citizen",
            active: true
        }),
        { code: "UNEXPECTED_FIELDS" }
    );
});

// Account status changes

test("Accept account activation", () => {
    assert.deepEqual(
        validateStatusChange({ active: true }),
        { active: true }
    );
});

test("Accept account deactivation", () => {
    assert.deepEqual(
        validateStatusChange({ active: false }),
        { active: false }
    );
});

for (const value of [
    "true",
    "false",
    1,
    0,
    null,
    undefined
]) {
    test(`Reject invalid status: ${String(value)}`, () => {
        assert.throws(
            () => validateStatusChange({
                active: value
            }),
            { code: "INVALID_STATUS" }
        );
    });
}

test("Reject unexpected status update fields", () => {
    assert.throws(
        () => validateStatusChange({
            active: false,
            role_code: "admin"
        }),
        { code: "UNEXPECTED_FIELDS" }
    );
});

// Malformed request objects

for (const value of [
    null,
    undefined,
    [],
    "invalid",
    123
]) {
    test(`Reject malformed request: ${String(value)}`, () => {
        for (const validate of [
            validateListQuery,
            validateStaffCreation,
            validateRoleChange,
            validateStatusChange
        ]) {
            assert.throws(
                () => validate(value),
                { code: "INVALID_REQUEST_BODY" }
            );
        }
    });
}
