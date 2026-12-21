const assert=require("node:assert/strict");
const {randomUUID}=require("node:crypto");
const pool=require("../src/config/db");
const {executeInTransaction: notify,validate}=require("../src/services/notificationService");
const {executeInTransaction: staff}=require("../src/services/staffService");
const {executeInTransaction: operations}=require("../src/services/operationsService");
let passed=0;
const pass=s=>console.log("PASS "+ ++passed+": "+s);
async function rejects(c,fn,code) {
    await c.query("SAVEPOINT notification_failure");
    try { await assert.rejects(fn,e=>e.code===code); }
    finally { await c.query("ROLLBACK TO SAVEPOINT notification_failure"); await c.query("RELEASE SAVEPOINT notification_failure"); }
}
async function run() {
    for (const raw of [{query:{user_id:"1"}},{query:{limit:"51"}},{query:{before_id:"0"}},{body:{recipient_user_id:"1"}}])
        assert.throws(()=>validate("list",raw),/Invalid|Unexpected/);
    assert.throws(()=>validate("markRead",{id:"9223372036854775808"}),/Invalid/);
    pass("Strict pagination, identity spoofing and bigint bounds");
    const c=await pool.connect(), ids=[], complaintIds=[], workIds=[], eventIds=[];
    try {
        await c.query("BEGIN");
        await c.query("SET LOCAL statement_timeout='10000ms'");
        await c.query("SET LOCAL lock_timeout='5000ms'");
        async function fixture(role) {
            const {rows}=await c.query(`INSERT INTO auth.users(email,password_hash,role_code,active,first_name,last_name)
                VALUES($1,$2,$3,true,'Notification','Fixture') RETURNING user_id::text,role_code,token_version`,
                ["notification-"+randomUUID()+"@example.invalid","$2b$12$"+"x".repeat(53),role]);
            ids.push(rows[0].user_id); return rows[0];
        }
        const admin=await fixture("admin"), citizen=await fixture("citizen"), stranger=await fixture("citizen");
        const applicant=await fixture("citizen");
        const officer=await fixture("municipality_officer"), engineer=await fixture("field_engineer");
        const foreign=await fixture("field_engineer"), replacement=await fixture("field_engineer");
        const list=async actor=> (await notify(c,actor,"list",{query:{limit:"50"}})).items;
        const has=async (actor,kind,ref)=> (await list(actor)).some(n=>n.kind===kind&&n.reference_id===ref);
        const districtList=(await staff(c,admin,"districts",{})).districts;
        assert.ok(districtList.length>=2);
        const [district,otherDistrict]=districtList;
        const location={district_name:district,municipality:"Notification fixture locality"};
        const details={...location,department:"Water services",designation:"Integration test"};
        for (const actor of [officer,engineer,foreign,replacement])
            await staff(c,admin,"assignJurisdiction",{id:actor.user_id,body:{
                ...details,district_name:actor===foreign?otherDistrict:district
            }},"notification-test");
        assert.ok(await has(officer,"staff_account_created",officer.user_id));
        assert.ok(await has(engineer,"district_confirmed",engineer.user_id));
        const application=(await staff(c,applicant,"apply",{body:{...details,requested_role:"field_engineer"}},"notification-test")).application;
        assert.ok(await has(admin,"staff_application_received",application.application_id));
        assert.ok(!await has(stranger,"staff_application_received",application.application_id));
        await staff(c,admin,"review",{id:application.application_id,body:{decision:"approve",remarks:"Rollback test approval"}},"notification-test");
        await rejects(c,()=>notify(c,applicant,"list",{}),"TOKEN_REVOKED");
        const approved=(await c.query("SELECT user_id::text,role_code,token_version FROM auth.users WHERE user_id=$1",[applicant.user_id])).rows[0];
        assert.ok(await has(approved,"staff_application_approved",application.application_id));
        pass("Staff account, district, application and approval events; old sessions rejected");

        const catalogue=await operations(c,admin,"catalogue",{});
        const network=catalogue.networks[0], zone=catalogue.zones.find(z=>z.network_id===network.network_id);
        const pipe=catalogue.pipes.find(p=>p.network_id===network.network_id);
        assert.ok(zone&&pipe);
        const submitted=await operations(c,citizen,"submitComplaint",{body:{
            ...location,network_id:network.network_id,zone_id:zone.zone_id,
            category:"low_pressure",description:"Rollback notification test"
        }});
        const cid=submitted.complaint.complaint_id; complaintIds.push(cid);
        assert.ok(await has(admin,"complaint_received",cid));
        await operations(c,admin,"routeComplaint",{id:cid,body:{officer_id:officer.user_id}});
        assert.ok(await has(officer,"complaint_routed",cid));
        await operations(c,admin,"routeComplaint",{id:cid,body:{officer_id:officer.user_id}});
        assert.equal((await list(officer)).filter(n=>n.kind==="complaint_routed"&&n.reference_id===cid).length,1);
        await operations(c,officer,"reviewComplaint",{id:cid,body:{priority:"medium",remarks:"Test review"}});
        assert.ok(await has(citizen,"complaint_under_review",cid));
        const assigned=await operations(c,officer,"assignComplaint",{id:cid,body:{
            pipe_id:pipe.pipe_id,title:"Notification test",description:"Test inspection",work_type:"inspection",
            priority:"medium",engineer_id:engineer.user_id
        }});
        const wid=assigned.linked_work_orders[0].work_order_id; workIds.push(wid);
        assert.ok(await has(engineer,"work_assigned",wid));
        assert.ok(await has(citizen,"complaint_assigned",cid));
        assert.ok(!await has(foreign,"work_assigned",wid));
        await operations(c,engineer,"startWorkOrder",{id:wid,body:{}});
        assert.ok(await has(citizen,"complaint_in_progress",cid));
        await operations(c,engineer,"completeWorkOrder",{id:wid,body:{
            findings:"Test only",condition_assessment:"fair",follow_up_required:false
        }});
        assert.ok(await has(admin,"inspection_completed",wid));
        assert.ok(await has(officer,"inspection_completed",wid));
        await operations(c,officer,"closeComplaint",{id:cid,body:{remarks:"Test closure"}});
        assert.ok(await has(citizen,"complaint_closed",cid));
        assert.deepEqual(await list(stranger),[]);
        pass("Complaint routing, inspection and owner-visible progress notifications; unrelated accounts isolated");

        const initial=await notify(c,citizen,"list",{query:{limit:"2"}});
        assert.equal(initial.items.length,2); assert.ok(initial.next_before_id); assert.equal(initial.unread_count,4);
        const page=await notify(c,citizen,"list",{query:{limit:"2",before_id:initial.next_before_id}});
        assert.equal(page.items.length,2); assert.equal(page.next_before_id,null);
        assert.ok(page.items.every(n=>!initial.items.some(m=>m.notification_id===n.notification_id)));
        const nid=initial.items[0].notification_id;
        await rejects(c,()=>notify(c,stranger,"markRead",{id:nid}),"NOTIFICATION_NOT_FOUND");
        const read=await notify(c,citizen,"markRead",{id:nid});
        assert.ok(read.read_at); assert.equal(read.notification_id,nid);
        const again=await notify(c,citizen,"markRead",{id:nid});
        assert.equal(new Date(again.read_at).valueOf(),new Date(read.read_at).valueOf());
        assert.equal((await notify(c,citizen,"list",{})).unread_count,3);
        assert.equal((await notify(c,citizen,"markAllRead",{})).updated_count,3);
        assert.equal((await notify(c,citizen,"markAllRead",{})).updated_count,0);
        assert.equal((await notify(c,citizen,"list",{})).unread_count,0);
        pass("Cursor pages, unread count, owner-only read mutations and repeat-safe marking");

        const standalone=await operations(c,officer,"createWorkOrder",{body:{
            ...location,network_id:network.network_id,pipe_id:pipe.pipe_id,title:"Transfer test",
            description:"Rollback only",work_type:"preventive",priority:"medium",engineer_id:engineer.user_id
        }});
        const transferId=standalone.work_order.work_order_id; workIds.push(transferId);
        assert.ok(await has(engineer,"work_assigned",transferId));
        await staff(c,admin,"removeAccess",{id:engineer.user_id,body:{reason:"Fixture transfer",replacement_id:replacement.user_id}},"notification-test");
        assert.ok(await has(replacement,"work_reassigned",transferId));
        const demoted=(await c.query("SELECT user_id::text,role_code,token_version FROM auth.users WHERE user_id=$1",[engineer.user_id])).rows[0];
        assert.ok(await has(demoted,"staff_access_changed",engineer.user_id));
        assert.ok(!await has(demoted,"work_assigned",transferId));
        assert.ok(!await has(demoted,"work_assigned",wid));
        pass("Handover notifications and removal of old role-scoped notification visibility");

        const before=(await list(admin)).length;
        await c.query("SAVEPOINT rolled_back_event");
        await operations(c,citizen,"submitComplaint",{body:{
            ...location,network_id:network.network_id,zone_id:zone.zone_id,
            category:"other",description:"This event must roll back"
        }});
        assert.equal((await list(admin)).length,before+1);
        await c.query("ROLLBACK TO SAVEPOINT rolled_back_event");
        await c.query("RELEASE SAVEPOINT rolled_back_event");
        assert.equal((await list(admin)).length,before);
        const rows=(await c.query("SELECT notification_id::text FROM auth.notifications WHERE recipient_user_id=ANY($1::bigint[])",[ids])).rows;
        eventIds.push(...rows.map(r=>r.notification_id));
        await c.query("ROLLBACK");
        assert.equal((await c.query("SELECT 1 FROM auth.notifications WHERE notification_id=ANY($1::bigint[])",[eventIds])).rowCount,0);
        assert.equal((await c.query("SELECT 1 FROM auth.users WHERE user_id=ANY($1::bigint[])",[ids])).rowCount,0);
        assert.equal((await c.query("SELECT 1 FROM citizen.complaints WHERE complaint_id=ANY($1::bigint[])",[complaintIds])).rowCount,0);
        assert.equal((await c.query("SELECT 1 FROM operations.work_orders WHERE work_order_id=ANY($1::bigint[])",[workIds])).rowCount,0);
        pass("Notification creation rolls back with business transactions; no fixture events persisted");
    } catch(e) { try { await c.query("ROLLBACK"); } catch {} throw e; }
    finally { c.release(); }
    console.log("\nSUCCESS: "+passed+" notification integration checks passed.");
    console.log("Identity sequences may advance during rollback-only tests.");
}
run().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>pool.end());