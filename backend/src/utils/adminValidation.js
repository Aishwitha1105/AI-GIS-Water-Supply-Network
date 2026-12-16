
const AppError = require("./AppError");

const {
    normalizeEmail
} = require("./email");

const {
    validatePassword
} = require("./password");

const {
    validateUserNames
} = require("./nameValidation");

const VALID_ROLES = Object.freeze([
    "admin",
    "municipality_officer",
    "field_engineer",
    "citizen"
]);

const STAFF_ROLES = Object.freeze([
    "municipality_officer",
    "field_engineer"
]);

const MANAGEABLE_ROLES = Object.freeze([
    "municipality_officer",
    "field_engineer",
    "citizen"
]);

const MAX_USER_ID = 9223372036854775807n;

function validateUserId(value) {
    if (
        typeof value !== "string" ||
        !/^[1-9]\d{0,18}$/.test(value) ||
        BigInt(value) > MAX_USER_ID
    ) {
        throw new AppError(
            "Invalid user identifier",
            400,
            "INVALID_USER_ID"
        );
    }

    return value;
}

function validateObject(
    value,
    allowedFields
) {
    if (
        !value ||
        typeof value !== "object" ||
        Array.isArray(value)
    ) {
        throw new AppError(
            "A valid request object is required",
            400,
            "INVALID_REQUEST_BODY"
        );
    }

    const allowed = new Set(allowedFields);

    if (
        Object.keys(value).some(
            key => !allowed.has(key)
        )
    ) {
        throw new AppError(
            "Unexpected request fields",
            400,
            "UNEXPECTED_FIELDS"
        );
    }
}

function parsePositiveInteger(
    value,
    defaultValue,
    maximum,
    fieldName
) {
    if (value === undefined) {
        return defaultValue;
    }

    if (
        typeof value !== "string" ||
        !/^[1-9]\d{0,9}$/.test(value)
    ) {
        throw new AppError(
            `Invalid ${fieldName}`,
            400,
            "INVALID_PAGINATION"
        );
    }

    const parsed = Number(value);

    if (
        !Number.isSafeInteger(parsed) ||
        parsed > maximum
    ) {
        throw new AppError(
            `Invalid ${fieldName}`,
            400,
            "INVALID_PAGINATION"
        );
    }

    return parsed;
}

function validateListQuery(query) {
    validateObject(query, [
        "page",
        "limit",
        "search",
        "role",
        "active"
    ]);

    const page = parsePositiveInteger(
        query.page,
        1,
        100000,
        "page"
    );

    const limit = parsePositiveInteger(
        query.limit,
        20,
        100,
        "limit"
    );

    let search = null;

    if (query.search !== undefined) {
        if (
            typeof query.search !== "string" ||
            query.search.length > 254 ||
            /[\u0000-\u001F\u007F]/.test(
                query.search
            )
        ) {
            throw new AppError(
                "Invalid search value",
                400,
                "INVALID_SEARCH"
            );
        }

        search = query.search
            .trim()
            .toLowerCase();

        if (search.length === 0) {
            search = null;
        }
    }

    let role = null;

    if (query.role !== undefined) {
        if (!VALID_ROLES.includes(query.role)) {
            throw new AppError(
                "Invalid role filter",
                400,
                "INVALID_ROLE"
            );
        }

        role = query.role;
    }

    let active = null;

    if (query.active !== undefined) {
        if (
            query.active !== "true" &&
            query.active !== "false"
        ) {
            throw new AppError(
                "Invalid account status filter",
                400,
                "INVALID_STATUS"
            );
        }

        active = query.active === "true";
    }

    return {
        page,
        limit,
        offset: (page - 1) * limit,
        search,
        role,
        active
    };
}

function validateStaffCreation(body) {
    validateObject(body, [
        "first_name",
        "last_name",
        "email",
        "password",
        "role_code"
    ]);

    const email = normalizeEmail(body.email);

    const password = validatePassword(
        body.password
    );

    if (!STAFF_ROLES.includes(body.role_code)) {
        throw new AppError(
            "Only municipality officer and field engineer accounts can be created",
            400,
            "INVALID_STAFF_ROLE"
        );
    }

    const names = validateUserNames(
        body.first_name,
        body.last_name
    );

    return {
        first_name: names.first_name,
        last_name: names.last_name,
        email,
        password,
        role_code: body.role_code
    };
}

function validateRoleChange(body) {
    validateObject(body, [
        "role_code"
    ]);

    if (
        !MANAGEABLE_ROLES.includes(
            body.role_code
        )
    ) {
        throw new AppError(
            "Requested role is not permitted",
            400,
            "INVALID_ROLE"
        );
    }

    return {
        role_code: body.role_code
    };
}

function validateStatusChange(body) {
    validateObject(body, [
        "active"
    ]);

    if (typeof body.active !== "boolean") {
        throw new AppError(
            "Account status must be a boolean",
            400,
            "INVALID_STATUS"
        );
    }

    return {
        active: body.active
    };
}

module.exports = {
    VALID_ROLES,
    STAFF_ROLES,
    MANAGEABLE_ROLES,
    validateUserId,
    validateListQuery,
    validateStaffCreation,
    validateRoleChange,
    validateStatusChange
};
