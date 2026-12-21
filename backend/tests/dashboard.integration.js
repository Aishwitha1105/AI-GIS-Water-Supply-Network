const assert=require("node:assert/strict");
const {randomUUID}=require("node:crypto");
const pool=require("../src/config/db");
const {executeInTransaction:overview,validate}=require("../src/services/dashboardService");
const {executeInTransaction:operations}=require("../src/services/operationsService");
const {executeInTransaction:staff}=require("../src/services/staffService");
const {executeInTransaction:water}=require("../src/services/waterServicesService");
let passed=0;
const pass=s=>console.log("PASS "+ ++passed+": "+s);
async function run(){
    for(const bad of [{query:{role_code:"admin"}},{body:{user_id:"1"}},{district_name:"Test"},{query:[]}])
        assert.throws(()=>validate(bad),e=>e.code==="INVALID_DASHBOARD_REQUEST");
    pass("No client-selected role, account or district allowed");
    const c=await pool.connect(),users=[],complaints=[],works=[],notices=[];
    try{
        await c.query("BEGIN");
        await c.query("SET LOCAL statement_timeout='10000ms'");
        await c.query("SET LOCAL lock_timeout='5000ms'");
        async function fixture(role){
            const {rows}=await c.query(`INSERT INTO auth.users(email,password_hash,role_code,active,first_name,last_name)
                VALUES($1,$2,$3,true,'Overview','Fixture') RETURNING user_id::text,role_code,token_version`,
                ["overview-"+randomUUID()+"@example.invalid","$2b$12$"+"x".repeat(53),role]);
            users.push(rows[0].user_id);return rows[0];
        }
        const admin=await fixture("admin"),citizen=await fixture("citizen"),stranger=await fixture("citizen");
        const local=await fixture("municipality_officer"),foreign=await fixture("municipality_officer"),unconfirmed=await fixture("municipality_officer");
        const engineer=await fixture("field_engineer"),otherEngineer=await fixture("field_engineer");
        const districts=(await c.query("SELECT district_name FROM regional.district_catalogue ORDER BY district_name LIMIT 2")).rows.map(r=>r.district_name);
        assert.equal(districts.length,2);
        const [district,other]=districts;
        const location={district_name:district,municipality:"Fixture locality"};
        for(const [actor,name] of [[local,district],[foreign,other],[engineer,district],[otherEngineer,other]]){
            await c.query(`INSERT INTO auth.staff_jurisdictions
                (user_id,role_code,district_name,municipality,department,designation,confirmed_by)
                VALUES($1,$2,$3,'Fixture locality','Water','Fixture',$4)`,[actor.user_id,actor.role_code,name,admin.user_id]);
        }
        const get=actor=>overview(c,actor,{});
        const op=(actor,action,raw={})=>operations(c,actor,action,raw);
        const before=await get(admin),localBefore=await get(local),foreignBefore=await get(foreign);
        const unassigned=await get(unconfirmed);
        assert.equal(unassigned.scope.district_name,null);
        for(const key of ["complaints","work_orders","my_routed_open","active_notices"])assert.equal(unassigned[key],null);
        assert.deepEqual(unassigned.recent_complaints,[]);
        assert.deepEqual(unassigned.recent_work_orders,[]);
        assert.ok(unassigned.network);
        pass("Confirmed and unconfirmed district scope distinguished");
        const catalog=await op(admin,"catalogue");
        const network=catalog.networks.find(n=>n.network_id==="custom_network_v1")||catalog.networks[0];
        const zone=catalog.zones.find(z=>z.network_id===network.network_id);
        const pipe=catalog.pipes.find(p=>p.network_id===network.network_id);
        const submit=(actor,name)=>op(actor,"submitComplaint",{body:{network_id:network.network_id,zone_id:zone.zone_id,
            category:"low_pressure",description:"Rollback-only overview test",...location,district_name:name}});
        const first=(await submit(citizen,district)).complaint.complaint_id;
        const second=(await submit(stranger,other)).complaint.complaint_id;
        complaints.push(first,second);
        const own=await get(citizen);
        assert.equal(own.complaints.total,1);
        assert.equal(own.complaints.submitted,1);
        assert.deepEqual(own.recent_complaints.map(r=>r.complaint_id),[first]);
        for(const key of ["network","accounts","work_orders","current_assignments","pipeline_assessments","active_notices","my_routed_open"])
            assert.equal(own[key],null);
        assert.equal((await get(stranger)).recent_complaints[0].complaint_id,second);
        assert.equal((await get(local)).complaints.total,localBefore.complaints.total+1);
        assert.equal((await get(foreign)).complaints.total,foreignBefore.complaints.total+1);
        assert.ok(!(await get(foreign)).recent_complaints.some(r=>r.complaint_id===first));
        assert.equal((await get(admin)).complaints.total,before.complaints.total+2);
        pass("Citizen ownership, district isolation and administrator totals verified");
        await op(admin,"routeComplaint",{id:first,body:{officer_id:local.user_id}});
        assert.equal((await get(local)).my_routed_open,1);
        await op(local,"reviewComplaint",{id:first,body:{priority:"medium",remarks:"Test review"}});
        const assigned=await op(local,"assignComplaint",{id:first,body:{pipe_id:pipe.pipe_id,title:"Fixture inspection",
            description:"Rollback-only test",work_type:"inspection",priority:"medium",engineer_id:engineer.user_id}});
        const workId=assigned.linked_work_orders[0].work_order_id;works.push(workId);
        let e=await get(engineer);
        assert.equal(e.current_assignments.assigned,1);
        assert.equal(e.work_orders.total,1);
        assert.equal(e.complaints.total,1);
        assert.deepEqual(e.recent_work_orders.map(r=>r.work_order_id),[workId]);
        const noWork=await get(otherEngineer);
        assert.equal(noWork.work_orders.total,0);assert.equal(noWork.complaints.total,0);
        await op(engineer,"startWorkOrder",{id:workId,body:{}});
        assert.equal((await get(engineer)).current_assignments.in_progress,1);
        assert.equal((await get(citizen)).complaints.in_progress,1);
        await op(engineer,"completeWorkOrder",{id:workId,body:{findings:"Fixture inspection results",condition_assessment:"fair",follow_up_required:false}});
        e=await get(engineer);
        assert.deepEqual(e.current_assignments,{pending:0,assigned:0,in_progress:0,inspections_recorded:1});
        assert.equal(e.work_orders.completed,1);
        assert.equal((await get(local)).work_orders.completed,localBefore.work_orders.completed+1);
        pass("Current assignments, completed history and officer/citizen progress reconcile");
        await staff(c,stranger,"apply",{body:{requested_role:"field_engineer",...location,department:"Water",designation:"Fixture"}},"overview-test");
        assert.equal((await get(stranger)).staff_application_status,"pending");
        assert.equal((await get(admin)).accounts.pending_applications,before.accounts.pending_applications+1);
        for(const [actor,name] of [[local,district],[foreign,other]]){
            const notice=await water(c,actor,"publish",{body:{district_name:name,category:"general",title:"Fixture notice",message:"Test only",duration_hours:24}},"overview-test");
            notices.push(notice.notice_id);
        }
        assert.equal((await get(admin)).active_notices,before.active_notices+2);
        assert.equal((await get(local)).active_notices,localBefore.active_notices+1);
        assert.equal((await get(foreign)).active_notices,foreignBefore.active_notices+1);
        pass("Pending applications and district notice totals verified");
        const data=await get(admin);
        for(const table of ["zones","nodes","pipes","pumps","tanks"]){
            const count=(await c.query(`SELECT COUNT(*)::int AS n FROM network.${table} x JOIN network.networks n USING(network_id) WHERE n.is_synthetic`)).rows[0].n;
            assert.equal(data.network[table],count);
        }
        assert.deepEqual(e.pipeline_assessments,data.pipeline_assessments);
        for(const row of data.pipeline_assessments){
            const stored=(await c.query(`SELECT maintenance_category,COUNT(*)::int AS n
                FROM analytics.pipeline_risk WHERE network_id=$1 AND assessment_date=$2
                GROUP BY maintenance_category`,[row.network_id,row.assessment_date])).rows;
            for(const item of stored)assert.equal(row[item.maintenance_category.toLowerCase()],item.n);
            assert.equal(row.assessed_pipes,stored.reduce((n,r)=>n+r.n,0));
        }
        await assert.rejects(()=>get({...citizen,role_code:"admin"}),x=>x.code==="TOKEN_REVOKED");
        await assert.rejects(()=>get({...citizen,token_version:citizen.token_version+1}),x=>x.code==="TOKEN_REVOKED");
        await c.query("UPDATE auth.users SET active=false WHERE user_id=$1",[stranger.user_id]);
        await assert.rejects(()=>get(stranger),x=>x.code==="TOKEN_REVOKED");
        pass("Model totals, latest assessment categories and revoked identities verified");
        await c.query("ROLLBACK");
        for(const [table,column,ids] of [["auth.users","user_id",users],["citizen.complaints","complaint_id",complaints],
            ["operations.work_orders","work_order_id",works],["citizen.water_notices","notice_id",notices]]){
            assert.equal((await c.query(`SELECT 1 FROM ${table} WHERE ${column}=ANY($1::bigint[])`,[ids])).rowCount,0);
        }
        pass("Rollback verified; no fixture business records persisted");
    }catch(e){try{await c.query("ROLLBACK");}catch{}throw e;}
    finally{c.release();}
    console.log("\nSUCCESS: "+passed+" dashboard overview integration checks passed.");
    console.log("Identity sequences may advance during rollback-only tests.");
}
run().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>pool.end());