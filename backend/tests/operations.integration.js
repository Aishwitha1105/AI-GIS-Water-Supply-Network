const assert = require("node:assert/strict");
const { randomBytes, randomUUID } = require("node:crypto");
const pool = require("../src/config/db");
const { executeInTransaction: execute } = require("../src/services/operationsService");
const { validateOperation: validate } = require("../src/utils/operationsValidation");

let passed = 0;
const pass = name => console.log("PASS " + ++passed + ": " + name);
const states = ["submitted", "under_review", "assigned", "in_progress", "closed"];
const call = (client, actor, action, input = {}) => execute(client, actor, action, input);

// A savepoint keeps the outer rollback-only test transaction usable after any rejected operation.
async function reject(client, action, message) {
    await client.query("SAVEPOINT expected_rejection");
    try {
        await assert.rejects(action, message);
    } finally {
        await client.query("ROLLBACK TO SAVEPOINT expected_rejection");
        await client.query("RELEASE SAVEPOINT expected_rejection");
    }
}

async function run() {
    assert.throws(() => validate("submitComplaint", { body: {
        network_id: "demo", zone_id: "A", category: "no_water",
        description: "test", district_name: "Example", municipality: "Test", latitude: 17
    }}), /coordinates/i);
    assert.throws(() => validate("getComplaint", { id: "9223372036854775808" }), /Invalid id/i);
    assert.throws(() => validate("listComplaints", { query: { limit: ["1", "2"] } }), /Invalid limit/i);
    assert.throws(() => validate("submitComplaint", { body: {
        network_id: "demo", zone_id: "A", category: "no_water", description: "test", user_id: "1"
    }}), /Unexpected parameter/i);
    assert.throws(() => validate("completeWorkOrder", { id: "1", body: {
        findings: "test", condition_assessment: "good", follow_up_required: "false"
    }}), /Invalid follow_up_required/i);
    assert.throws(() => validate("submitComplaint", { body: {
        network_id: "demo", zone_id: "A", category: "other", description: "test"
    }}), /Missing district_name/i);
    assert.throws(() => validate("routeComplaint", { id: "1", body: { officer_id: "2", district_name: "Other" } }), /Unexpected parameter/i);
    pass("Strict input validation, ID bounds, location pairs and spoofed ownership");

    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        await client.query("SET LOCAL statement_timeout = '10000ms'");
        await client.query("SET LOCAL lock_timeout = '5000ms'");
        // Test users remain invisible outside this transaction and are rolled back.
        // Their randomized bcrypt-shaped values are not linked to a usable password.
        const fixtureIds = [];
        async function fixture(role) {
            const email = "ops-it-" + randomUUID() + "@example.invalid";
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
        const admin = await fixture("admin");
        const reviewer = await fixture("municipality_officer");
        const otherOfficer = await fixture("municipality_officer");
        const localOfficer = await fixture("municipality_officer");
        const unconfirmed = await fixture("field_engineer");
        const citizen = await fixture("citizen");
        const otherCitizen = await fixture("citizen");
        const engineer = await fixture("field_engineer");
        const otherEngineer = await fixture("field_engineer");
        const districts = (await client.query(
            "SELECT district_name FROM regional.district_catalogue ORDER BY district_name LIMIT 2"
        )).rows.map(row => row.district_name);
        assert.equal(districts.length, 2, "At least two districts required");
        const [district, otherDistrict] = districts;
        const location = { district_name: district, municipality: "Integration locality" };
        async function confirm(user, name) {
            await client.query(`INSERT INTO auth.staff_jurisdictions
                (user_id, role_code, district_name, municipality, department, designation, confirmed_by)
                VALUES ($1,$2,$3,'Test locality','Test department','Test designation',$4)`,
                [user.user_id, user.role_code, name, admin.user_id]);
        }
        await confirm(reviewer, district);
        await confirm(localOfficer, district);
        await confirm(otherOfficer, otherDistrict);
        await confirm(engineer, district);
        await confirm(otherEngineer, otherDistrict);
        pass("Isolated staff, citizen and district fixtures created within rollback-only transaction");

        const catalog = await call(client, reviewer, "catalogue");
        const network = catalog.networks.find(n => n.network_id === "custom_network_v1") || catalog.networks[0];
        assert.ok(network, "No demonstration network");
        const zone = catalog.zones.find(z => z.network_id === network.network_id);
        const pipe = catalog.pipes.find(p => p.network_id === network.network_id);
        assert.ok(zone && pipe);
        const citizenCatalog = await call(client, citizen, "catalogue");
        assert.equal(citizenCatalog.pipes.length, 0);
        assert.equal(citizenCatalog.engineers.length, 0);
        assert.equal(catalog.service_district, district);
        assert.ok(catalog.engineers.some(u => u.user_id === engineer.user_id));
        assert.ok(catalog.engineers.every(u => u.district_name === district));
        assert.ok(!catalog.engineers.some(u => u.user_id === otherEngineer.user_id || u.user_id === unconfirmed.user_id));
        assert.equal(catalog.officers.length, 0);
        assert.ok((await call(client, admin, "catalogue")).officers.some(u => u.user_id === reviewer.user_id));
        assert.ok(citizenCatalog.districts.some(d => d.district_name === district));
        pass("Catalogue limits staff eligibility by confirmed district and role");

        await reject(client, () => call(client, citizen, "submitComplaint", {
            body: { network_id: network.network_id, zone_id: "unknown_zone", category: "other", description: "test", ...location }
        }), /Unknown demonstration network or zone/i);

        await reject(client, () => call(client, citizen, "submitComplaint", {
            body: { network_id: network.network_id, zone_id: zone.zone_id, category: "other",
                description: "test", district_name: "NONEXISTENT-" + randomUUID(), municipality: "test" }
        }), /Unknown service district/i);
        const submitted = await call(client, citizen, "submitComplaint", {
            body: { network_id: network.network_id, zone_id: zone.zone_id,
                category: "low_pressure", description: "ROLLBACK-ONLY INTEGRATION TEST", ...location }
        });
        const complaintId = submitted.complaint.complaint_id;
        assert.equal(submitted.complaint.status, "submitted");
        assert.equal(submitted.complaint.priority, "medium");
        assert.equal(submitted.complaint.is_demonstration, true);
        assert.equal(submitted.history.length, 1);
        assert.equal(submitted.history[0].previous_status, null);
        assert.equal(submitted.history[0].new_status, "submitted");
        await reject(client, () => call(client, otherCitizen, "getComplaint", { id: complaintId }), /not found|not accessible/i);
        await reject(client, () => call(client, engineer, "getComplaint", { id: complaintId }), /not found|not accessible/i);
        await reject(client, () => call(client, citizen, "reviewComplaint", {
            id: complaintId, body: { priority: "high", remarks: "test" }
        }), /Access denied/i);
        const notMine = await call(client, otherCitizen, "listComplaints", { query: { limit: "100" } });
        assert.ok(!notMine.rows.some(row => row.complaint_id === complaintId));
        assert.equal(submitted.complaint.district_name, district);
        assert.equal(submitted.complaint.assigned_officer_id, null);
        await reject(client, () => call(client, otherOfficer, "getComplaint", { id: complaintId }), /not found|not accessible/i);
        const foreignQueue = await call(client, otherOfficer, "listComplaints", { query: { limit: "100" } });
        assert.ok(foreignQueue.rows.every(row => row.district_name === otherDistrict));
        await reject(client, () => call(client, otherOfficer, "reviewComplaint", {
            id: complaintId, body: { priority: "high", remarks: "test" }
        }), /not found|not accessible/i);
        await reject(client, () => call(client, reviewer, "reviewComplaint", {
            id: complaintId, body: { priority: "high", remarks: "test" }
        }), /route this complaint/i);
        await reject(client, () => call(client, reviewer, "routeComplaint", {
            id: complaintId, body: { officer_id: reviewer.user_id }
        }), /Access denied/i);
        await reject(client, () => call(client, admin, "routeComplaint", {
            id: complaintId, body: { officer_id: otherOfficer.user_id }
        }), /matching district/i);
        const routed = await call(client, admin, "routeComplaint", {
            id: complaintId, body: { officer_id: reviewer.user_id }
        });
        assert.equal(routed.complaint.assigned_officer_id, reviewer.user_id);
        assert.ok(routed.complaint.officer_assigned_at);
        assert.equal(routed.complaint.status, "submitted");
        await reject(client, () => call(client, localOfficer, "reviewComplaint", {
            id: complaintId, body: { priority: "high", remarks: "test" }
        }), /route this complaint/i);
        pass("Complaint owner, district isolation and explicit local officer routing verified");

        const assignment = {
            pipe_id: pipe.pipe_id, title: "ROLLBACK-ONLY TEST", description: "Test inspection",
            work_type: "inspection", priority: "medium", engineer_id: engineer.user_id
        };
        await reject(client, () => call(client, reviewer, "assignComplaint", {
            id: complaintId, body: assignment
        }), /Review the complaint/i);
        const reviewed = await call(client, reviewer, "reviewComplaint", {
            id: complaintId, body: { priority: "high", remarks: "Test review" }
        });
        assert.equal(reviewed.complaint.status, "under_review");
        assert.equal(reviewed.complaint.priority, "high");
        await reject(client, () => call(client, reviewer, "reviewComplaint", {
            id: complaintId, body: { priority: "low", remarks: "Duplicate review" }
        }), /Only submitted/i);
        await reject(client, () => call(client, reviewer, "assignComplaint", {
            id: complaintId, body: { ...assignment, engineer_id: citizen.user_id }
        }), /active field engineer/i);
        for (const forbiddenEngineer of [otherEngineer, unconfirmed]) {
            await reject(client, () => call(client, reviewer, "assignComplaint", {
                id: complaintId, body: { ...assignment, engineer_id: forbiddenEngineer.user_id }
            }), /matching district/i);
        }
        const assigned = await call(client, reviewer, "assignComplaint", {
            id: complaintId, body: assignment
        });
        assert.equal(assigned.complaint.status, "assigned");
        assert.equal(assigned.linked_work_orders.length, 1);
        const workId = assigned.linked_work_orders[0].work_order_id;
        await reject(client, () => call(client, reviewer, "assignComplaint", {
            id: complaintId, body: assignment
        }), /Review the complaint/i);
        const work = await call(client, engineer, "getWorkOrder", { id: workId });
        assert.equal(work.work_order.district_name, district);
        assert.equal(work.work_order.municipality, location.municipality);
        await reject(client, () => call(client, otherOfficer, "getWorkOrder", { id: workId }), /not found|not accessible/i);
        const localWork = await call(client, reviewer, "getWorkOrder", { id: workId });
        assert.equal(localWork.assignments[0].engineer_id, engineer.user_id);
        assert.equal(work.work_order.status, "assigned");
        assert.equal(work.assignments[0].engineer_id, engineer.user_id);
        const assignedComplaint = await call(client, engineer, "getComplaint", { id: complaintId });
        assert.equal(assignedComplaint.complaint.status, "assigned");
        await reject(client, () => call(client, otherEngineer, "getWorkOrder", { id: workId }), /not found|not accessible/i);
        await reject(client, () => call(client, otherEngineer, "startWorkOrder", { id: workId, body: {} }), /not found|not accessible/i);
        await reject(client, () => call(client, citizen, "listWorkOrders"), /Access denied/i);
        pass("Reviewer assignment is atomic and visible only to assigned engineer and staff reviewers");

        const completion = { findings: "Simulated inspection test", condition_assessment: "fair", follow_up_required: false };
        await reject(client, () => call(client, engineer, "completeWorkOrder", { id: workId, body: completion }), /Start the work/i);
        const started = await call(client, engineer, "startWorkOrder", { id: workId, body: { remarks: "Test start" } });
        assert.equal(started.work_order.status, "in_progress");
        const tracked = await call(client, citizen, "getComplaint", { id: complaintId });
        assert.equal(tracked.complaint.status, "in_progress");
        assert.equal(tracked.linked_work_orders.length, 0);
        assert.ok(tracked.history.every(row => !Object.hasOwn(row, "remarks") && !Object.hasOwn(row, "changed_by")));
        await reject(client, () => call(client, reviewer, "closeComplaint", { id: complaintId, body: { remarks: "Too early" } }), /completion/i);
        pass("Work start synchronizes complaint tracking; early closure and private notes protected");

        const completed = await call(client, engineer, "completeWorkOrder", { id: workId, body: completion });
        assert.equal(completed.work_order.status, "completed");
        assert.ok(completed.work_order.completed_at);
        assert.ok(completed.assignments[0].ended_at);
        assert.equal(completed.inspections.length, 1);
        assert.equal(completed.inspections[0].follow_up_required, false);
        await reject(client, () => call(client, engineer, "completeWorkOrder", { id: workId, body: completion }), /not found|not accessible/i);
        const stillOpen = await call(client, citizen, "getComplaint", { id: complaintId });
        assert.equal(stillOpen.complaint.status, "in_progress");
        const closed = await call(client, reviewer, "closeComplaint", { id: complaintId, body: { remarks: "Test closure approved" } });
        assert.equal(closed.complaint.status, "closed");
        assert.ok(closed.complaint.closed_at);
        assert.deepEqual(closed.history.map(row => row.new_status), states);
        const audit = await client.query(`
            SELECT action FROM operations.audit_log WHERE
            (entity_type = 'complaint' AND entity_id = $1) OR
            (entity_type = 'work_order' AND entity_id = $2)
        `, [complaintId, workId]);
        assert.ok(audit.rows.some(row => row.action === "complaint_officer_routed"));
        assert.ok(audit.rows.some(row => row.action === "complaint_work_linked"));
        assert.ok(audit.rows.some(row => row.action === "inspection_recorded"));
        assert.equal(closed.metadata.physical_control_enabled, false);
        pass("Inspection completion, explicit reviewer closure, full status histories and audit log");

        await reject(client, () => call(client, reviewer, "createWorkOrder", {
            body: { ...assignment, network_id: network.network_id, district_name: otherDistrict,
                municipality: "Other", work_type: "preventive" }
        }), /not found|not accessible/i);
        await client.query("UPDATE auth.users SET active = FALSE WHERE user_id = $1", [engineer.user_id]);
        await reject(client, () => call(client, reviewer, "createWorkOrder", {
            body: { ...assignment, network_id: network.network_id, work_type: "preventive", ...location }
        }), /matching district/i);
        await client.query("UPDATE auth.users SET active = TRUE WHERE user_id = $1", [engineer.user_id]);
        const standalone = await call(client, reviewer, "createWorkOrder", {
            body: { ...assignment, network_id: network.network_id, work_type: "preventive", ...location }
        });
        assert.equal(standalone.work_order.status, "assigned");
        assert.equal(standalone.linked_complaints.length, 0);
        await reject(client, () => call(client, { ...reviewer, token_version: reviewer.token_version + 1 }, "catalogue"), /Session is no longer valid/i);
        pass("Standalone preventive work creation and revoked session rejection");

        await client.query("ROLLBACK");
        const remaining = await client.query(`
            SELECT (SELECT COUNT(*) FROM citizen.complaints WHERE complaint_id = $1::bigint)::int AS count,
                (SELECT COUNT(*) FROM operations.work_orders WHERE work_order_id IN ($2::bigint,$3::bigint))::int AS work_count,
                (SELECT COUNT(*) FROM operations.audit_log WHERE
                  (entity_type = 'complaint' AND entity_id = ($1::bigint)::text) OR
                  (entity_type = 'work_order' AND entity_id IN (($2::bigint)::text,($3::bigint)::text)))::int AS audit_count
        `, [complaintId, workId, standalone.work_order.work_order_id]);
        assert.equal(remaining.rows[0].count, 0);
        assert.equal(remaining.rows[0].work_count, 0);
        assert.equal(remaining.rows[0].audit_count, 0);
        const users = await client.query(
            "SELECT COUNT(*)::int AS count FROM auth.users WHERE user_id = ANY($1::bigint[])",
            [fixtureIds]
        );
        assert.equal(users.rows[0].count, 0);
        pass("Rollback verified; no test users, complaints, work orders or audit records persisted");
        console.log("\nSUCCESS: " + passed + " operations integration checks passed.");
        console.log("All test business records rolled back; identity sequence numbers may advance.");
    } catch (e) {
        try { await client.query("ROLLBACK"); } catch { /* keep failure */ }
        throw e;
    } finally {
        client.release();
    }
}
run().catch(error => {
    console.error(error);
    process.exitCode = 1;
}).finally(() => pool.end());