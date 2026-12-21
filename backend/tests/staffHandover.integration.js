const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const pool = require("../src/config/db");
const { executeInTransaction: staff } = require("../src/services/staffService");
const { executeInTransaction: operations } = require("../src/services/operationsService");
const call = (c, actor, action, input = {}) => staff(c, actor, action, input, "handover-rollback-test");
let passed = 0;
const pass = label => console.log("PASS " + ++passed + ": " + label);
async function rejects(c, callback, code) {
    await c.query("SAVEPOINT handover_failure");
    try { await assert.rejects(callback, e => e.code === code); }
    finally {
        await c.query("ROLLBACK TO SAVEPOINT handover_failure");
        await c.query("RELEASE SAVEPOINT handover_failure");
    }
}
async function run() {
    const c = await pool.connect();
    const ids = [], workIds = [], complaintIds = [];
    try {
        await c.query("BEGIN");
        await c.query("SET LOCAL statement_timeout = '10000ms'");
        await c.query("SET LOCAL lock_timeout = '5000ms'");
        async function fixture(role) {
            const { rows } = await c.query(`INSERT INTO auth.users
                (email,password_hash,role_code,active,first_name,last_name)
                VALUES ($1,$2,$3,TRUE,'Handover','Fixture')
                RETURNING user_id::text,role_code,token_version`,
                ["handover-" + randomUUID() + "@example.invalid", "$2b$12$" + "x".repeat(53), role]);
            ids.push(rows[0].user_id);
            return rows[0];
        }
        const admin = await fixture("admin"), citizen = await fixture("citizen");
        const officer = await fixture("municipality_officer"), nextOfficer = await fixture("municipality_officer");
        const engineer = await fixture("field_engineer"), nextEngineer = await fixture("field_engineer");
        const foreignEngineer = await fixture("field_engineer"), idle = await fixture("field_engineer");
        const [district, other] = (await call(c, admin, "districts")).districts;
        assert.ok(district && other);
        const location = { district_name: district, municipality: "Integration locality" };
        for (const user of [officer,nextOfficer,engineer,nextEngineer,foreignEngineer,idle]) {
            await call(c, admin, "assignJurisdiction", { id: user.user_id, body: {
                ...location, district_name: user === foreignEngineer ? other : district,
                department: "Water services", designation: "Integration fixture"
            }});
        }
        const catalogue = await operations(c, admin, "catalogue", {});
        const network = catalogue.networks[0];
        const zone = catalogue.zones.find(z => z.network_id === network.network_id);
        const pipe = catalogue.pipes.find(p => p.network_id === network.network_id);
        assert.ok(zone && pipe);
        const submitted = await operations(c,citizen,"submitComplaint",{body:{
            ...location, network_id:network.network_id,zone_id:zone.zone_id,
            category:"low_pressure",description:"Rollback-only handover test"
        }});
        const complaintId = submitted.complaint.complaint_id;
        complaintIds.push(complaintId);
        await operations(c,admin,"routeComplaint",{id:complaintId,body:{officer_id:officer.user_id}});
        await operations(c,officer,"reviewComplaint",{id:complaintId,body:{priority:"medium",remarks:"Test review"}});
        const assigned = await operations(c,officer,"assignComplaint",{id:complaintId,body:{
            pipe_id:pipe.pipe_id,title:"Rollback handover",description:"Test inspection",
            work_type:"inspection",priority:"medium",engineer_id:engineer.user_id
        }});
        const workId = assigned.linked_work_orders[0].work_order_id;
        workIds.push(workId);
        await operations(c,engineer,"startWorkOrder",{id:workId,body:{}});
        pass("Isolated district fixtures, open complaint and in-progress work created");
        const preview = target => call(c,admin,"removalPreview",{id:target.user_id});
        const remove = (target, replacement = null) => call(c,admin,"removeAccess",{
            id:target.user_id,body:{reason:"Rollback-only staff handover",replacement_id:replacement?.user_id ?? null}
        });
        const p = await preview(officer);
        assert.equal(p.replacement_district,district);
        assert.deepEqual(p.open_complaints.map(x=>x.complaint_id),[complaintId]);
        assert.ok(p.replacement_candidates.some(x=>x.user_id===nextOfficer.user_id));
        const ep = await preview(engineer);
        assert.deepEqual(ep.open_work_orders.map(x=>x.work_order_id),[workId]);
        assert.ok(ep.replacement_candidates.some(x=>x.user_id===nextEngineer.user_id));
        assert.ok(!ep.replacement_candidates.some(x=>x.user_id===foreignEngineer.user_id));
        await rejects(c,()=>call(c,citizen,"removalPreview",{id:engineer.user_id}),"FORBIDDEN");
        await rejects(c,()=>remove(citizen),"STAFF_STATE_CONFLICT");
        await rejects(c,()=>remove(engineer),"STAFF_HANDOVER_REQUIRED");
        await rejects(c,()=>remove(engineer,foreignEngineer),"STAFF_HANDOVER_REQUIRED");
        await rejects(c,()=>remove(engineer,nextOfficer),"STAFF_HANDOVER_REQUIRED");
        await rejects(c,()=>c.query("UPDATE auth.users SET active=false WHERE user_id=$1",[engineer.user_id]),"23514");
        await rejects(c,()=>c.query("UPDATE auth.users SET role_code='citizen' WHERE user_id=$1",[officer.user_id]),"23514");
        await rejects(c,()=>call(c,admin,"assignJurisdiction",{id:engineer.user_id,body:{
            ...location,district_name:other,department:"Water",designation:"Inspector"
        }}),"STAFF_HANDOVER_REQUIRED");
        pass("Replacement eligibility, access control and generic account mutation guard enforced");
        const op = await remove(officer,nextOfficer);
        assert.equal(op.complaints_transferred,1);
        assert.equal(op.work_orders_transferred,0);
        assert.equal(op.role_code,"citizen");
        const wp = await remove(engineer,nextEngineer);
        assert.equal(wp.work_orders_transferred,1);
        assert.equal(wp.complaints_transferred,0);
        assert.equal(wp.role_code,"citizen");
        const current = await operations(c,nextOfficer,"getComplaint",{id:complaintId});
        assert.equal(current.complaint.assigned_officer_id,nextOfficer.user_id);
        assert.equal(current.complaint.status,"in_progress");
        const work = await operations(c,nextEngineer,"getWorkOrder",{id:workId});
        assert.equal(work.work_order.status,"in_progress");
        const assignments = (await c.query(`SELECT engineer_id::text,ended_at FROM operations.work_order_assignments
            WHERE work_order_id=$1`,[workId])).rows;
        assert.equal(assignments.length,2);
        assert.ok(assignments.find(x=>x.engineer_id===engineer.user_id).ended_at);
        assert.equal(assignments.find(x=>x.engineer_id===nextEngineer.user_id).ended_at,null);
        for (const old of [officer,engineer]) {
            const {rows:[u]} = await c.query("SELECT role_code,active,token_version FROM auth.users WHERE user_id=$1",[old.user_id]);
            assert.equal(u.role_code,"citizen"); assert.equal(u.active,true); assert.ok(u.token_version>old.token_version);
            assert.equal((await c.query("SELECT 1 FROM auth.staff_jurisdictions WHERE user_id=$1",[old.user_id])).rowCount,0);
            await rejects(c,()=>call(c,old,"me"),"TOKEN_REVOKED");
        }
        pass("Atomic officer and engineer handovers preserve progress, history and revoke staff sessions");
        await c.query("SAVEPOINT legacy_fixture");
        const legacy = await operations(c, admin, "createWorkOrder", {body:{
            ...location, network_id:network.network_id,pipe_id:pipe.pipe_id,
            title:"Legacy fixture",description:"Rollback-only legacy work",work_type:"preventive",
            priority:"medium",engineer_id:idle.user_id
        }});
        const legacyId = legacy.work_order.work_order_id;
        workIds.push(legacyId);
        await c.query("UPDATE operations.work_orders SET district_name=NULL,municipality=NULL WHERE work_order_id=$1",[legacyId]);
        const lp = await preview(idle);
        assert.equal(lp.replacement_district,null);
        assert.equal(lp.replacement_candidates.length,0);
        await rejects(c,()=>remove(idle,nextEngineer),"STAFF_HANDOVER_REQUIRED");
        await c.query("ROLLBACK TO SAVEPOINT legacy_fixture");
        await c.query("RELEASE SAVEPOINT legacy_fixture");
        pass("Legacy duties with unknown location block unsafe transfer");
        const empty = await preview(idle);
        assert.equal(empty.open_work_orders.length + empty.open_complaints.length,0);
        assert.equal(empty.replacement_district,null);
        assert.equal((await remove(idle)).role_code,"citizen");
        const audit = (await c.query("SELECT action FROM operations.audit_log WHERE actor_user_id=$1",[admin.user_id])).rows;
        assert.equal(audit.filter(r=>r.action==="STAFF_ACCESS_REMOVED").length,3);
        assert.ok(audit.some(r=>r.action==="work_order_reassigned"));
        pass("Idle staff can be removed without deleting their account; audit recorded");
        await c.query("ROLLBACK");
        assert.equal((await c.query("SELECT 1 FROM auth.users WHERE user_id=ANY($1::bigint[])",[ids])).rowCount,0);
        assert.equal((await c.query("SELECT 1 FROM citizen.complaints WHERE complaint_id=ANY($1::bigint[])",[complaintIds])).rowCount,0);
        assert.equal((await c.query("SELECT 1 FROM operations.work_orders WHERE work_order_id=ANY($1::bigint[])",[workIds])).rowCount,0);
        assert.equal((await c.query("SELECT 1 FROM operations.audit_log WHERE actor_user_id=ANY($1::bigint[])",[ids])).rowCount,0);
        pass("Rollback verified; no test business records persisted");
    } catch (e) { try { await c.query("ROLLBACK"); } catch {} throw e; }
    finally { c.release(); }
    console.log("\nSUCCESS: " + passed + " staff handover checks passed.");
    console.log("Identity sequences may advance during rollback-only fixtures.");
}
run().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>pool.end());