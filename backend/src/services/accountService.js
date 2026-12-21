const pool = require("../config/db");
const AppError = require("../utils/AppError");
const { validateUserNames } = require("../utils/nameValidation");
const { validatePassword, hashPassword, verifyPassword } = require("../utils/password");
const { publicUser } = require("./authService");

const ROLES = ["admin", "municipality_officer", "field_engineer", "citizen"];
const ACTIONS = ["getProfile", "updateProfile", "changePassword"];
const PUBLIC = "user_id, first_name, last_name, email, role_code, active, created_at";
const fail = (message, status, code) => { throw new AppError(message, status, code); };
function object(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value) &&
        [null, Object.prototype].includes(Object.getPrototypeOf(value));
}
function fields(value, required) {
    if (!object(value) || Reflect.ownKeys(value).length !== required.length ||
        required.some(key => !Object.hasOwn(value, key))) {
        fail("Unexpected or missing account fields", 400, "INVALID_ACCOUNT_REQUEST");
    }
}
function currentPassword(value) {
    if (typeof value !== "string" || !value.length || Buffer.byteLength(value, "utf8") > 72 ||
        /[\u0000-\u001F\u007F]/.test(value)) {
        fail("Enter a valid current password", 400, "INVALID_CURRENT_PASSWORD");
    }
    return value;
}
function validate(action, raw = {}) {
    if (!ACTIONS.includes(action) || !object(raw) ||
        Reflect.ownKeys(raw).some(key => !["query", "body"].includes(key))) {
        fail("Invalid account request", 400, "INVALID_ACCOUNT_REQUEST");
    }
    if (raw.query !== undefined) fields(raw.query, []);
    if (action === "getProfile") {
        if (raw.body !== undefined) fields(raw.body, []);
        return {};
    }
    if (action === "updateProfile") {
        fields(raw.body, ["first_name", "last_name"]);
        return validateUserNames(raw.body.first_name, raw.body.last_name);
    }
    fields(raw.body, ["current_password", "new_password"]);
    const oldPassword = currentPassword(raw.body.current_password);
    const newPassword = validatePassword(raw.body.new_password);
    if (newPassword === oldPassword) fail("Choose a different new password", 400, "PASSWORD_UNCHANGED");
    return { current_password: oldPassword, new_password: newPassword };
}
function identityId(identity) {
    if (!identity || !ROLES.includes(identity.role_code) ||
        !Number.isSafeInteger(identity.token_version) ||
        !["string", "number"].includes(typeof identity.user_id) ||
        (typeof identity.user_id === "number" && !Number.isSafeInteger(identity.user_id)) ||
        !/^[1-9]\d{0,18}$/.test(String(identity.user_id)) ||
        BigInt(identity.user_id) > 9223372036854775807n) {
        fail("Authentication required", 401, "AUTHENTICATION_REQUIRED");
    }
    return String(identity.user_id);
}
async function readActor(client, identity, action) {
    const id = identityId(identity);
    // Serialize self-service mutations with concurrent password or permission changes.
    const { rows } = await client.query(`
        SELECT ${PUBLIC}, token_version
            ${action === "changePassword" ? ", password_hash" : ""}
        FROM auth.users
        WHERE user_id = $1 AND active IS TRUE
        ${action === "getProfile" ? "" : "FOR UPDATE"}
    `, [id]);
    const user = rows[0];
    if (!user || user.token_version !== identity.token_version || user.role_code !== identity.role_code) {
        fail("Session is no longer valid. Please sign in again.", 401, "TOKEN_REVOKED");
    }
    return user;
}
async function audit(client, actor, action, details, requestId) {
    // Intentionally exclude names, email addresses, hashes and credentials.
    await client.query(`
        INSERT INTO operations.audit_log (actor_user_id, action, entity_type, entity_id, details)
        VALUES ($1, $2, 'user', $3, $4::jsonb)
    `, [actor.user_id, action, String(actor.user_id), JSON.stringify({
        ...details, request_id: typeof requestId === "string" ? requestId : null
    })]);
}
async function executeInTransaction(client, identity, action, raw, requestId = null) {
    const input = validate(action, raw);
    const actor = await readActor(client, identity, action);
    if (action === "getProfile") return { user: publicUser(actor) };

    if (action === "updateProfile") {
        const changed = ["first_name", "last_name"].filter(key => actor[key] !== input[key]);
        if (!changed.length) return { user: publicUser(actor), changed: false, reauthentication_required: false };
        const { rows } = await client.query(`
            UPDATE auth.users SET first_name = $2, last_name = $3 WHERE user_id = $1
            RETURNING ${PUBLIC}, token_version
        `, [actor.user_id, input.first_name, input.last_name]);
        const user = rows[0];
        await audit(client, actor, "SELF_PROFILE_UPDATED", { changed_fields: changed }, requestId);
        return { user: publicUser(user), changed: true, reauthentication_required: user.token_version !== actor.token_version };
    }

    if (!await verifyPassword(input.current_password, actor.password_hash)) {
        // A failed password confirmation is not a failed JWT authentication.
        fail("Current password is incorrect", 403, "CURRENT_PASSWORD_INCORRECT");
    }
    if (await verifyPassword(input.new_password, actor.password_hash)) {
        fail("Choose a different new password", 400, "PASSWORD_UNCHANGED");
    }
    const passwordHash = await hashPassword(input.new_password);
    const { rows } = await client.query(`
        UPDATE auth.users SET password_hash = $2 WHERE user_id = $1
        RETURNING token_version
    `, [actor.user_id, passwordHash]);
    // Migration 009 revokes sessions whenever password_hash changes.
    // Fail closed if the database no longer enforces the invariant.
    if (!rows[0] || rows[0].token_version !== actor.token_version + 1) {
        fail("Password could not be changed safely", 500, "SESSION_REVOCATION_FAILED");
    }
    await audit(client, actor, "SELF_PASSWORD_CHANGED", { sessions_revoked: true }, requestId);
    return { changed: true, reauthentication_required: true };
}

async function execute(identity, action, raw, requestId = null) {
    // Validate before acquiring a connection; the transaction validates again for direct callers.
    validate(action, raw);
    const client = await pool.connect();
    try {
        await client.query(action === "getProfile" ? "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY" : "BEGIN");
        await client.query("SET LOCAL statement_timeout = '10000ms'");
        await client.query("SET LOCAL lock_timeout = '5000ms'");
        const result = await executeInTransaction(client, identity, action, raw, requestId);
        await client.query("COMMIT");
        return result;
    } catch (error) {
        try { await client.query("ROLLBACK"); } catch { /* preserve original error */ }
        throw error;
    } finally {
        client.release();
    }
}

module.exports = { execute, executeInTransaction, validate };