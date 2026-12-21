const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const pool = require("../src/config/db");
const { executeInTransaction: account, validate } = require("../src/services/accountService");
const { hashPassword, verifyPassword } = require("../src/utils/password");
const oldPassword = "Fixture-Aa9!-" + randomUUID();
const newPassword = "Updated-Aa8!-" + randomUUID();
const wrongPassword = "Incorrect-Aa7!-" + randomUUID();
let passed = 0;
const pass = name => console.log("PASS " + ++passed + ": " + name);
const assertRejectsCode = (operation, code) => assert.rejects(operation, error => error.code === code);
async function run() {
    for (const field of ["user_id", "role_code", "email", "active", "token_version", "district_name", "password_hash"]) {
        assert.throws(() => validate("updateProfile", { body: { first_name: "Test", last_name: null, [field]: "spoofed" } }),
            error => error.code === "INVALID_ACCOUNT_REQUEST");
    }
    assert.throws(() => validate("getProfile", { query: { user_id: "1" } }), error => error.code === "INVALID_ACCOUNT_REQUEST");
    assert.throws(() => validate("changePassword", { body: { current_password: oldPassword, new_password: oldPassword } }),
        error => error.code === "PASSWORD_UNCHANGED");
    assert.throws(() => validate("changePassword", { body: { current_password: "a".repeat(73), new_password: newPassword } }),
        error => error.code === "INVALID_CURRENT_PASSWORD");
    assert.throws(() => validate("changePassword", { body: { current_password: oldPassword, new_password: "x" } }));
    pass("Strict fields, password bounds and self-service permission boundaries");

    const hash = await hashPassword(oldPassword);
    const client = await pool.connect();
    const users = [];
    const call = (actor, action, body) => account(client, actor, action, body === undefined ? {} : { body }, "rollback-account-test");
    async function identity(id) {
        return (await client.query("SELECT user_id::text, role_code, token_version FROM auth.users WHERE user_id=$1", [id])).rows[0];
    }
    async function stored(id) {
        return (await client.query("SELECT * FROM auth.users WHERE user_id=$1", [id])).rows[0];
    }
    try {
        await client.query("BEGIN");
        await client.query("SET LOCAL statement_timeout = '10000ms'");
        await client.query("SET LOCAL lock_timeout = '5000ms'");
        for (const role of ["admin", "municipality_officer", "field_engineer", "citizen"]) {
            const { rows } = await client.query(`
                INSERT INTO auth.users(email,password_hash,role_code,active,first_name,last_name)
                VALUES ($1,$2,$3,true,'Account','Fixture')
                RETURNING user_id::text
            `, ["profile-" + randomUUID() + "@example.invalid", hash, role]);
            users.push(rows[0].user_id);
        }
        for (const id of users) {
            const actor = await identity(id);
            const result = await call(actor, "getProfile");
            assert.equal(result.user.user_id, id);
            assert.equal(result.user.role_code, actor.role_code);
            assert.equal(result.user.active, true);
            assert.deepEqual(Object.keys(result.user).sort(), ["active","created_at","email","first_name","last_name","role_code","user_id"]);
        }
        pass("All four roles receive only their own public account information");

        for (const id of users) {
            const actor = await identity(id);
            const before = await stored(id);
            const updated = await call(actor, "updateProfile", { first_name: "Updated", last_name: "Name" });
            assert.equal(updated.changed, true);
            assert.equal(updated.user.first_name, "Updated");
            assert.equal(updated.user.last_name, "Name");
            assert.equal(updated.user.email, before.email);
            assert.equal(updated.user.role_code, before.role_code);
            const after = await stored(id);
            assert.equal(after.password_hash, before.password_hash);
            const fresh = await identity(id);
            assert.equal(updated.reauthentication_required, fresh.token_version !== actor.token_version);
            const unchanged = await call(fresh, "updateProfile", { first_name: "Updated", last_name: "Name" });
            assert.equal(unchanged.changed, false);
            assert.equal(unchanged.reauthentication_required, false);
        }
        // Null last name is an existing supported registration option.
        const citizenId = users.at(-1);
        const cleared = await call(await identity(citizenId), "updateProfile", { first_name: "Updated", last_name: null });
        assert.equal(cleared.user.last_name, null);
        pass("Name changes preserve email, role, password and identity; unchanged edits do not write");

        for (const id of users) {
            const actor = await identity(id);
            const before = await stored(id);
            await assertRejectsCode(() => call(actor, "changePassword", { current_password: wrongPassword, new_password: newPassword }), "CURRENT_PASSWORD_INCORRECT");
            const untouched = await stored(id);
            assert.equal(untouched.password_hash, before.password_hash);
            assert.equal(untouched.token_version, actor.token_version);
            const result = await call(actor, "changePassword", { current_password: oldPassword, new_password: newPassword });
            assert.deepEqual(result, { changed: true, reauthentication_required: true });
            const after = await stored(id);
            assert.notEqual(after.password_hash, before.password_hash);
            assert.equal(await verifyPassword(newPassword, after.password_hash), true);
            assert.equal(await verifyPassword(oldPassword, after.password_hash), false);
            assert.equal(after.token_version, actor.token_version + 1);
            await assertRejectsCode(() => call(actor, "getProfile"), "TOKEN_REVOKED");
            await assertRejectsCode(() => call(actor, "updateProfile", { first_name: "Stale", last_name: null }), "TOKEN_REVOKED");
            const fresh = await identity(id);
            assert.equal((await call(fresh, "getProfile")).user.user_id, id);
        }
        pass("Current password verification, secure replacement and old-session revocation for all four roles");

        const activeCitizen = await identity(citizenId);
        await assertRejectsCode(() => call({ ...activeCitizen, role_code: "admin" }, "getProfile"), "TOKEN_REVOKED");
        await client.query("UPDATE auth.users SET active=false WHERE user_id=$1", [citizenId]);
        await assertRejectsCode(() => call(activeCitizen, "getProfile"), "TOKEN_REVOKED");
        const audit = (await client.query(`
            SELECT action, actor_user_id::text, entity_id, details
            FROM operations.audit_log
            WHERE actor_user_id=ANY($1::bigint[]) AND action IN ('SELF_PROFILE_UPDATED','SELF_PASSWORD_CHANGED')
        `, [users])).rows;
        assert.equal(audit.filter(row => row.action === "SELF_PROFILE_UPDATED").length, 5);
        assert.equal(audit.filter(row => row.action === "SELF_PASSWORD_CHANGED").length, 4);
        for (const row of audit) {
            assert.equal(row.actor_user_id, row.entity_id);
            const expected = row.action === "SELF_PROFILE_UPDATED" ? ["changed_fields","request_id"] : ["request_id","sessions_revoked"];
            assert.deepEqual(Object.keys(row.details).sort(), expected);
        }
        pass("Inactive and spoofed identities rejected; credential-free audit records verified");
        await client.query("ROLLBACK");
        assert.equal((await client.query("SELECT 1 FROM auth.users WHERE user_id=ANY($1::bigint[])", [users])).rowCount, 0);
        assert.equal((await client.query("SELECT 1 FROM operations.audit_log WHERE actor_user_id=ANY($1::bigint[])", [users])).rowCount, 0);
        pass("Rollback verified; no test accounts or audit records persisted");
    } catch (error) {
        try { await client.query("ROLLBACK"); } catch {}
        throw error;
    } finally { client.release(); }
    console.log("\nSUCCESS: " + passed + " account integration checks passed.");
    console.log("Identity sequences may advance during rollback-only tests.");
}
run().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());