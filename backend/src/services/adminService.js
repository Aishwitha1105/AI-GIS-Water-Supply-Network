
const pool = require("../config/db");
const AppError = require("../utils/AppError");

const {
    publicUser
} = require("./authService");

const {
    hashPassword
} = require("../utils/password");

const {
    validateUserId,
    validateListQuery,
    validateStaffCreation,
    validateRoleChange,
    validateStatusChange
} = require("../utils/adminValidation");

const PUBLIC_COLUMNS = `
    user_id,
    first_name,
    last_name,
    email,
    role_code,
    active,
    created_at
`;

// Recheck the acting administrator inside
// the database transaction.

async function verifyAdministrator(
    client,
    actor
) {
    if (!actor) {
        throw new AppError(
            "Authentication is required",
            401,
            "AUTHENTICATION_REQUIRED"
        );
    }

    const result = await client.query(`
        SELECT
            user_id,
            role_code,
            active,
            token_version
        FROM auth.users
        WHERE user_id = $1
        FOR SHARE
    `, [actor.user_id]);

    const current = result.rows[0];

    if (!current || !current.active) {
        throw new AppError(
            "Account is unavailable",
            401,
            "ACCOUNT_UNAVAILABLE"
        );
    }

    if (
        current.token_version !==
        actor.token_version
    ) {
        throw new AppError(
            "Session is no longer valid. Please log in again.",
            401,
            "TOKEN_REVOKED"
        );
    }

    if (current.role_code !== "admin") {
        throw new AppError(
            "Administrator access is required",
            403,
            "ACCESS_DENIED"
        );
    }

    return current;
}

// Keep authorization, account changes and
// audit records in the same transaction.

async function withAdminTransaction(
    actor,
    operation,
    readOnlyOperation = false
) {
    const client = await pool.connect();

    try {
        if (readOnlyOperation) {
            await client.query(
                "BEGIN ISOLATION LEVEL REPEATABLE READ"
            );
        } else {
            await client.query("BEGIN");
        }

        await client.query(
            "SET LOCAL lock_timeout = '5s'"
        );

        const administrator =
            await verifyAdministrator(
                client,
                actor
            );

        const result = await operation(
            client,
            administrator
        );

        await client.query("COMMIT");

        return result;

    } catch (error) {
        await client.query("ROLLBACK");
        throw error;

    } finally {
        client.release();
    }
}

// Record successful administrative changes.
// Never include credentials or tokens.

async function writeAudit(
    client,
    administrator,
    action,
    targetUserId,
    details,
    requestId
) {
    await client.query(`
        INSERT INTO operations.audit_log (
            actor_user_id,
            action,
            entity_type,
            entity_id,
            details
        )
        VALUES (
            $1,
            $2,
            'user',
            $3,
            $4::jsonb
        )
    `, [
        administrator.user_id,
        action,
        String(targetUserId),
        JSON.stringify({
            ...details,
            request_id: requestId || null
        })
    ]);
}

// List accounts using validated filters
// and a consistent database snapshot.

async function listUsers(actor, query) {
    const filters = validateListQuery(query);

    return withAdminTransaction(
        actor,
        async client => {
            const conditions = [];
            const parameters = [];

            if (filters.search !== null) {
                parameters.push(filters.search);

                conditions.push(`
                    strpos(
                        lower(email),
                        $${parameters.length}
                    ) > 0
                `);
            }

            if (filters.role !== null) {
                parameters.push(filters.role);

                conditions.push(
                    `role_code = $${parameters.length}`
                );
            }

            if (filters.active !== null) {
                parameters.push(filters.active);

                conditions.push(
                    `active = $${parameters.length}`
                );
            }

            const whereClause =
                conditions.length > 0
                    ? `WHERE ${conditions.join(" AND ")}`
                    : "";

            const countResult =
                await client.query(`
                    SELECT count(*) AS total
                    FROM auth.users
                    ${whereClause}
                `, parameters);

            const total = Number(
                countResult.rows[0].total
            );

            if (!Number.isSafeInteger(total)) {
                throw new AppError(
                    "Account count exceeds supported range",
                    500,
                    "ACCOUNT_COUNT_ERROR"
                );
            }

            const listParameters = [
                ...parameters,
                filters.limit,
                filters.offset
            ];

            const result =
                await client.query(`
                    SELECT ${PUBLIC_COLUMNS}
                    FROM auth.users
                    ${whereClause}
                    ORDER BY user_id DESC
                    LIMIT $${parameters.length + 1}
                    OFFSET $${parameters.length + 2}
                `, listParameters);

            return {
                users: result.rows.map(publicUser),
                pagination: {
                    page: filters.page,
                    limit: filters.limit,
                    total,
                    total_pages: Math.ceil(
                        total / filters.limit
                    ),
                    has_previous:
                        filters.page > 1,
                    has_next:
                        filters.offset +
                        filters.limit < total
                }
            };
        },
        true
    );
}

// Retrieve one account.

async function getUser(actor, userId) {
    const id = validateUserId(userId);

    return withAdminTransaction(
        actor,
        async client => {
            const result = await client.query(`
                SELECT ${PUBLIC_COLUMNS}
                FROM auth.users
                WHERE user_id = $1
            `, [id]);

            if (result.rowCount !== 1) {
                throw new AppError(
                    "User account not found",
                    404,
                    "USER_NOT_FOUND"
                );
            }

            return publicUser(result.rows[0]);
        },
        true
    );
}

// Create permitted staff accounts.

async function createStaff(
    actor,
    body,
    requestId
) {
    const input = validateStaffCreation(body);

    const passwordHash = await hashPassword(
        input.password
    );

    try {
        return await withAdminTransaction(
            actor,
            async (client, administrator) => {
                const result =
                    await client.query(`
                        INSERT INTO auth.users (
                            first_name,
                            last_name,
                            email,
                            password_hash,
                            role_code,
                            active
                        )
                        VALUES ($1, $2, $3, $4, $5, true)
                        RETURNING ${PUBLIC_COLUMNS}
                    `, [
                        input.first_name,
                        input.last_name,
                        input.email,
                        passwordHash,
                        input.role_code
                    ]);

                const user = publicUser(
                    result.rows[0]
                );

                await writeAudit(
                    client,
                    administrator,
                    "USER_CREATED",
                    user.user_id,
                    {
                        role_code: user.role_code,
                        active: user.active
                    },
                    requestId
                );

                return user;
            }
        );

    } catch (error) {
        if (error.code === "23505") {
            throw new AppError(
                "An account with this email already exists",
                409,
                "ACCOUNT_CONFLICT"
            );
        }

        throw error;
    }
}

// Lock a target account before modification.
// Administrator accounts are protected.

async function lockManageableUser(
    client,
    userId,
    administrator
) {
    if (
        String(administrator.user_id) ===
        userId
    ) {
        throw new AppError(
            "Administrator self-modification is not permitted",
            403,
            "ADMIN_ACCOUNT_PROTECTED"
        );
    }

    const result = await client.query(`
        SELECT ${PUBLIC_COLUMNS}
        FROM auth.users
        WHERE user_id = $1
        FOR UPDATE
    `, [userId]);

    if (result.rowCount !== 1) {
        throw new AppError(
            "User account not found",
            404,
            "USER_NOT_FOUND"
        );
    }

    const user = result.rows[0];

    if (user.role_code === "admin") {
        throw new AppError(
            "Administrator accounts are protected",
            403,
            "ADMIN_ACCOUNT_PROTECTED"
        );
    }

    return user;
}

// Change a non-administrator account role.

async function changeRole(
    actor,
    userId,
    body,
    requestId
) {
    const id = validateUserId(userId);
    const input = validateRoleChange(body);

    return withAdminTransaction(
        actor,
        async (client, administrator) => {
            const previous =
                await lockManageableUser(
                    client,
                    id,
                    administrator
                );

            if (
                previous.role_code ===
                input.role_code
            ) {
                return {
                    user: publicUser(previous),
                    changed: false
                };
            }

            const result =
                await client.query(`
                    UPDATE auth.users
                    SET role_code = $2
                    WHERE user_id = $1
                    RETURNING ${PUBLIC_COLUMNS}
                `, [
                    id,
                    input.role_code
                ]);

            const user = publicUser(
                result.rows[0]
            );

            await writeAudit(
                client,
                administrator,
                "USER_ROLE_CHANGED",
                id,
                {
                    previous_role:
                        previous.role_code,
                    new_role:
                        user.role_code
                },
                requestId
            );

            return {
                user,
                changed: true
            };
        }
    );
}

// Activate or deactivate an account.

async function changeStatus(
    actor,
    userId,
    body,
    requestId
) {
    const id = validateUserId(userId);
    const input = validateStatusChange(body);

    return withAdminTransaction(
        actor,
        async (client, administrator) => {
            const previous =
                await lockManageableUser(
                    client,
                    id,
                    administrator
                );

            if (previous.active === input.active) {
                return {
                    user: publicUser(previous),
                    changed: false
                };
            }

            const result =
                await client.query(`
                    UPDATE auth.users
                    SET active = $2
                    WHERE user_id = $1
                    RETURNING ${PUBLIC_COLUMNS}
                `, [
                    id,
                    input.active
                ]);

            const user = publicUser(
                result.rows[0]
            );

            await writeAudit(
                client,
                administrator,
                user.active
                    ? "USER_ACTIVATED"
                    : "USER_DEACTIVATED",
                id,
                {
                    previous_active:
                        previous.active,
                    new_active:
                        user.active
                },
                requestId
            );

            return {
                user,
                changed: true
            };
        }
    );
}

module.exports = {
    listUsers,
    getUser,
    createStaff,
    changeRole,
    changeStatus
};
