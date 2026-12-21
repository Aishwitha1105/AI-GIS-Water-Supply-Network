const assert = require("node:assert/strict");
const { randomBytes, randomUUID } = require("node:crypto");
const pool = require("../src/config/db");
const { executeInTransaction: execute } = require("../src/services/staffService");
const { validateStaffRequest: validate } = require("../src/utils/staffValidation");

let passed = 0;
const pass = name => console.log("PASS " + ++passed + ": " + name);
const call = (client, actor, action, input = {}) => execute(client, actor, action, input, "rollback-only-test");

async function rejects(client, operation, code) {
    await client.query("SAVEPOINT expected_failure");
    try {
        await assert.rejects(operation, error => error.code === code);
    } finally {
        await client.query("ROLLBACK TO SAVEPOINT expected_failure");
        await client.query("RELEASE SAVEPOINT expected_failure");
    }
}

async function run() {
    const sample = {
        requested_role: "field_engineer", district_name: "Test District",
        municipality: "Test municipality", department: "Water services",
        designation: "Field inspection"
    };
    assert.throws(() => validate("apply", { body: { ...sample, requested_role: "admin" } }), /Invalid requested_role/);
    assert.throws(() => validate("apply", { body: { ...sample, user_id: "1" } }), /Unexpected parameter/);
    assert.throws(() => validate("apply", { body: { ...sample, district_name: "bad\nname" } }), /Invalid district_name/);
    assert.throws(() => validate("review", { id: "9223372036854775808", body: { decision: "approve", remarks: "ok" } }), /Invalid identifier/);
    assert.throws(() => validate("directory", { query: { limit: "101" } }), /Invalid limit/);
    pass("Strict validation: no administrator application, spoofed identity, malformed district or unbounded query");

    const client = await pool.connect();
    const fixtureIds = [];
    const applicationIds = [];
    try {
        await client.query("BEGIN");
        await client.query("SET LOCAL statement_timeout = '10000ms'");
        await client.query("SET LOCAL lock_timeout = '5000ms'");

        async function fixture(role) {
            const email = "staff-it-" + randomUUID() + "@example.invalid";
            const opaqueHash = "$2b$12$" + randomBytes(40).toString("base64")
                .replace(/\+/g, ".").replace(/=/g, "").slice(0, 53);
            const { rows } = await client.query(`
                INSERT INTO auth.users(email, password_hash, role_code, active, first_name, last_name)
                VALUES ($1,$2,$3,TRUE,'Integration','Fixture')
                RETURNING user_id::text, role_code, token_version
            `, [email, opaqueHash, role]);
            fixtureIds.push(rows[0].user_id);
            return rows[0];
        }
        async function identity(userId) {
            return (await client.query(
                "SELECT user_id::text, role_code, token_version FROM auth.users WHERE user_id=$1", [userId]
            )).rows[0];
        }

        const admin = await fixture("admin");
        const citizen = await fixture("citizen");
        const other = await fixture("citizen");
        const existing = await fixture("municipality_officer");
        const districts = (await call(client, citizen, "districts")).districts;
        assert.ok(districts.length >= 2);
        const first = districts[0];
        const second = districts[1];
        const applicationData = { ...sample, district_name: first };
        const location = {
            district_name: second, municipality: "Demonstration municipality",
            department: "Water services", designation: "Officer"
        };
        pass("District catalogue read and isolated role fixtures created");

        await rejects(client, () => call(client, citizen, "applications"), "FORBIDDEN");
        await rejects(client, () => call(client, existing, "directory"), "FORBIDDEN");
        await rejects(client, () => call(client, existing, "apply", { body: applicationData }), "FORBIDDEN");
        await rejects(client, () => call(client, citizen, "apply", {
            body: { ...applicationData, district_name: "Not-a-real-catalogue-value-" + randomUUID() }
        }), "UNKNOWN_DISTRICT");
        assert.equal((await call(client, citizen, "me")).application, null);
        pass("Role boundaries and district membership enforced");

        const requested = (await call(client, citizen, "apply", { body: applicationData })).application;
        applicationIds.push(requested.application_id);
        assert.equal(requested.status, "pending");
        assert.equal(requested.current_role, "citizen");
        assert.equal(requested.user_id, citizen.user_id);
        assert.equal((await identity(citizen.user_id)).role_code, "citizen");
        assert.equal((await call(client, citizen, "me")).application.application_id, requested.application_id);
        assert.equal((await call(client, citizen, "me")).jurisdiction, null);
        assert.equal((await call(client, other, "me")).application, null);
        await rejects(client, () => call(client, citizen, "apply", { body: applicationData }), "STAFF_STATE_CONFLICT");
        await rejects(client, () => call(client, citizen, "review", {
            id: requested.application_id, body: { decision: "approve", remarks: "test" }
        }), "FORBIDDEN");
        const pending = await call(client, admin, "applications", {
            query: { status: "pending", district_name: first, role: "field_engineer", limit: "100" }
        });
        assert.ok(pending.rows.some(row => row.application_id === requested.application_id));
        assert.ok(!Object.hasOwn(requested, "password_hash"));
        assert.ok(!Object.hasOwn(requested, "token_version"));
        pass("Citizen application stays pending; own-status and duplicate/application review restrictions");

        const approved = await call(client, admin, "review", {
            id: requested.application_id,
            body: { decision: "approve", remarks: "Demonstration approval after manual review." }
        });
        assert.equal(approved.application.status, "approved");
        assert.equal(approved.application.current_role, "field_engineer");
        assert.equal(approved.jurisdiction.district_name, first);
        const engineer = await identity(citizen.user_id);
        assert.equal(engineer.role_code, "field_engineer");
        assert.ok(engineer.token_version > citizen.token_version);
        await rejects(client, () => call(client, citizen, "me"), "TOKEN_REVOKED");
        assert.equal((await call(client, engineer, "me")).jurisdiction.role_code, "field_engineer");
        await rejects(client, () => call(client, admin, "review", {
            id: requested.application_id, body: { decision: "approve", remarks: "Duplicate" }
        }), "STAFF_STATE_CONFLICT");
        pass("Administrator approval atomically sets role and district and revokes old session");

        const denied = (await call(client, other, "apply", { body: {
            ...applicationData, requested_role: "municipality_officer"
        } })).application;
        applicationIds.push(denied.application_id);
        const rejected = await call(client, admin, "review", {
            id: denied.application_id, body: { decision: "reject", remarks: "Eligibility not verified." }
        });
        assert.equal(rejected.application.status, "rejected");
        assert.equal(rejected.jurisdiction, null);
        assert.equal((await identity(other.user_id)).role_code, "citizen");
        assert.equal((await call(client, other, "me")).application.status, "rejected");
        const resubmitted = (await call(client, other, "apply", { body: applicationData })).application;
        applicationIds.push(resubmitted.application_id);
        assert.equal(resubmitted.status, "pending");
        pass("Rejected applications do not grant staff privileges; applicant can reapply");

        const unassigned = await call(client, admin, "directory", {
            query: { role: "municipality_officer", assignment: "unassigned", limit: "100" }
        });
        assert.ok(unassigned.rows.some(row => row.user_id === existing.user_id &&
            row.district_name === null && row.jurisdiction_confirmed === false));
        await rejects(client, () => call(client, admin, "assignJurisdiction", {
            id: other.user_id, body: location
        }), "STAFF_STATE_CONFLICT");
        const assigned = await call(client, admin, "assignJurisdiction", {
            id: existing.user_id, body: location
        });
        assert.equal(assigned.jurisdiction.district_name, second);
        const local = await call(client, admin, "directory", { query: { district_name: second, role: "municipality_officer" } });
        assert.ok(local.rows.some(row => row.user_id === existing.user_id && row.jurisdiction_confirmed));
        assert.ok(!local.rows.some(row => row.user_id === engineer.user_id));
        assert.equal((await call(client, existing, "me")).jurisdiction.district_name, second);
        pass("Existing staff can receive a confirmed district; directory filters exclude other districts");

        await client.query("UPDATE auth.users SET active = FALSE WHERE user_id = $1", [existing.user_id]);
        const inactive = await call(client, admin, "directory", { query: { district_name: second, role: "municipality_officer" } });
        assert.ok(inactive.rows.some(row => row.user_id === existing.user_id &&
            row.active === false && row.jurisdiction_confirmed === false));
        await client.query("UPDATE auth.users SET role_code = 'field_engineer' WHERE user_id = $1", [existing.user_id]);
        const stale = await client.query("SELECT 1 FROM auth.staff_jurisdictions WHERE user_id=$1", [existing.user_id]);
        assert.equal(stale.rowCount, 0);
        pass("Inactive accounts are not eligible; role changes clear stale jurisdiction");

        const audits = await client.query(`
            SELECT action FROM operations.audit_log
            WHERE actor_user_id = ANY($1::bigint[]) AND action LIKE 'STAFF_%'
        `, [fixtureIds]);
        for (const name of ["STAFF_APPLICATION_SUBMITTED", "STAFF_APPLICATION_APPROVED",
            "STAFF_APPLICATION_REJECTED", "STAFF_JURISDICTION_CONFIRMED"]) {
            assert.ok(audits.rows.some(row => row.action === name));
        }
        pass("Staff application, review and jurisdiction audits recorded");

        await client.query("ROLLBACK");
        const users = await client.query("SELECT 1 FROM auth.users WHERE user_id=ANY($1::bigint[])", [fixtureIds]);
        const apps = await client.query("SELECT 1 FROM auth.staff_applications WHERE application_id=ANY($1::bigint[])", [applicationIds]);
        const jurisdictions = await client.query("SELECT 1 FROM auth.staff_jurisdictions WHERE user_id=ANY($1::bigint[])", [fixtureIds]);
        const auditAfter = await client.query("SELECT 1 FROM operations.audit_log WHERE actor_user_id=ANY($1::bigint[])", [fixtureIds]);
        assert.equal(users.rowCount + apps.rowCount + jurisdictions.rowCount + auditAfter.rowCount, 0);
        pass("Rollback verified; no test accounts, applications, jurisdiction or audit rows persisted");
    } catch (error) {
        try { await client.query("ROLLBACK"); } catch { /* preserve error */ }
        throw error;
    } finally { client.release(); }
    console.log("\nSUCCESS: " + passed + " staff jurisdiction checks passed.");
    console.log("Identity sequence numbers may advance during the rollback-only test.");
}

run().catch(error => {
    console.error(error);
    process.exitCode = 1;
}).finally(() => pool.end());