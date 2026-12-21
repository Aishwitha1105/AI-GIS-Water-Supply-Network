const assert=require("node:assert/strict");
const {randomUUID}=require("node:crypto");
const pool=require("../src/config/db");
const {executeInTransaction:report,validate}=require("../src/services/reportsService");
let passed=0;
const pass=s=>console.log("PASS "+ ++passed+": "+s);
async function run(){
    const period={start_date:"2026-01-31",end_date:"2026-02-01"};
    const query={query:period};
    for(const q of [{...period,user_id:"1"},{...period,role_code:"admin"},{...period,start_date:"2026-02-30"},
        {...period,end_date:"2027-12-31"},{...period,end_date:"2026-01-30"},{...period,district_name:["A"]},{...period,district_name:""}])
        assert.throws(()=>validate("summary",{query:q}),e=>e.code==="INVALID_REPORT_FILTERS");
    assert.throws(()=>validate("catalogue",{query:{district_name:"A"}}),e=>e.code==="INVALID_REPORT_FILTERS");
    assert.throws(()=>validate("summary",{query:period,body:{user_id:"1"}}),e=>e.code==="INVALID_REPORT_FILTERS");
    pass("Strict dates, bounded periods, filters and identity spoofing");
    const c=await pool.connect(),users=[],complaints=[],works=[];
    try{
        await c.query("BEGIN");
        await c.query("SET LOCAL statement_timeout='10000ms'");
        await c.query("SET LOCAL lock_timeout='5000ms'");
        async function fixture(role){
            const row=(await c.query(`INSERT INTO auth.users(email,password_hash,role_code,active,first_name,last_name)
                VALUES($1,$2,$3,true,'Report','Fixture') RETURNING user_id::text,role_code,token_version`,
                ["report-"+randomUUID()+"@example.invalid","$2b$12$"+"x".repeat(53),role])).rows[0];
            users.push(row.user_id);return row;
        }
        const admin=await fixture("admin"),local=await fixture("municipality_officer"),foreign=await fixture("municipality_officer");
        const unconfirmed=await fixture("municipality_officer"),citizen=await fixture("citizen"),engineer=await fixture("field_engineer");
        const cat=actor=>report(c,actor,"catalogue");
        const summary=(actor,district)=>report(c,actor,"summary",{query:{...period,...(district?{district_name:district}:{})}});
        const districts=(await cat(admin)).districts;
        assert.ok(districts.length>=2);
        const [district,other]=districts;
        for(const [actor,name] of [[local,district],[foreign,other]]){
            await c.query(`INSERT INTO auth.staff_jurisdictions
                (user_id,role_code,district_name,municipality,department,designation,confirmed_by)
                VALUES($1,$2,$3,'Fixture locality','Water','Fixture',$4)`,[actor.user_id,actor.role_code,name,admin.user_id]);
        }
        assert.deepEqual((await cat(local)).districts,[district]);
        assert.deepEqual((await cat(unconfirmed)).districts,[]);
        await assert.rejects(()=>summary(unconfirmed),e=>e.code==="DISTRICT_NOT_CONFIRMED");
        await assert.rejects(()=>summary(local,other),e=>e.code==="DISTRICT_ACCESS_DENIED");
        await assert.rejects(()=>summary(admin,"Missing-"+randomUUID()),e=>e.code==="INVALID_DISTRICT");
        for(const actor of [citizen,engineer]){
            await assert.rejects(()=>cat(actor),e=>e.code==="ACCESS_DENIED");
            await assert.rejects(()=>summary(actor),e=>e.code==="ACCESS_DENIED");
        }
        pass("Role restrictions, confirmed district catalogue and foreign district denial verified");
        const all0=await summary(admin),local0=await summary(local),foreign0=await summary(foreign);
        const n=(await c.query(`SELECT z.network_id,z.zone_id FROM network.zones z JOIN network.networks n USING(network_id)
            WHERE n.is_synthetic IS TRUE ORDER BY z.network_id,z.zone_id LIMIT 1`)).rows[0];
        assert.ok(n);
        const pipe=(await c.query("SELECT pipe_id FROM network.pipes WHERE network_id=$1 ORDER BY pipe_id LIMIT 1",[n.network_id])).rows[0];
        assert.ok(pipe);
        async function complaint(name,when,status="submitted"){
            const row=(await c.query(`INSERT INTO citizen.complaints(user_id,network_id,zone_id,category,description,priority,status,
                district_name,municipality,created_at,updated_at,closed_at,is_demonstration)
                VALUES($1,$2,$3,'low_pressure','Rollback report fixture','medium',$4,$5,$6,$7,$7,
                    CASE WHEN $4='closed' THEN $7::timestamptz ELSE NULL END,true)
                RETURNING complaint_id::text`,[citizen.user_id,n.network_id,n.zone_id,status,name,name?"Fixture locality":null,when])).rows[0];
            complaints.push(row.complaint_id);
        }
        async function work(name,when,status="pending"){
            const row=(await c.query(`INSERT INTO operations.work_orders(network_id,pipe_id,title,description,work_type,priority,
                status,created_by,district_name,municipality,created_at,updated_at,completed_at,is_demonstration)
                VALUES($1,$2,'Report fixture','Rollback report fixture','inspection','medium',$3,$4,$5,$6,$7,$7,
                    CASE WHEN $3='completed' THEN $7::timestamptz ELSE NULL END,true)
                RETURNING work_order_id::text`,
                [n.network_id,pipe.pipe_id,status,admin.user_id,name,name?"Fixture locality":null,when])).rows[0];
            works.push(row.work_order_id);
        }
        // IST inclusive start and exclusive end, with January/February boundary.
        for(const [name,when,status] of [
            [district,"2026-01-30T18:29:59Z","submitted"], // excluded
            [district,"2026-01-30T18:30:00Z","closed"],
            [district,"2026-01-31T18:30:00Z","submitted"],
            [other,"2026-02-01T12:00:00Z","submitted"],
            [null,"2026-02-01T18:29:59Z","submitted"],
            [district,"2026-02-01T18:30:00Z","submitted"] // excluded
        ])await complaint(name,when,status);
        await work(district,"2026-01-31T08:00:00Z","completed");
        await work(other,"2026-02-01T08:00:00Z");
        await work(null,"2026-02-01T08:00:00Z");
        await work(district,"2026-02-01T18:30:00Z");
        const all=await summary(admin),localData=await summary(local),foreignData=await summary(foreign);
        assert.equal(all.complaints.total,all0.complaints.total+4);
        assert.equal(all.work_orders.total,all0.work_orders.total+3);
        assert.equal(localData.complaints.total,local0.complaints.total+2);
        assert.equal(localData.work_orders.total,local0.work_orders.total+1);
        assert.equal(foreignData.complaints.total,foreign0.complaints.total+1);
        assert.equal(foreignData.work_orders.total,foreign0.work_orders.total+1);
        assert.deepEqual((await summary(admin,district)).complaints,localData.complaints);
        assert.deepEqual((await summary(admin,district)).work_orders,localData.work_orders);
        assert.ok(localData.by_district.every(r=>r.district_name===district));
        assert.equal(localData.pipeline_assessments,null);
        assert.deepEqual(all.monthly.map(r=>r.month),["2026-01","2026-02"]);
        assert.equal(all.monthly[0].complaints,all0.monthly[0].complaints+1);
        assert.equal(all.monthly[1].complaints,all0.monthly[1].complaints+3);
        pass("IST date boundaries, month totals, district filtering and legacy location handling");
        assert.equal(all.complaints.statuses.closed,all0.complaints.statuses.closed+1);
        assert.equal(all.complaints.categories.low_pressure,all0.complaints.categories.low_pressure+4);
        assert.equal(all.work_orders.statuses.completed,all0.work_orders.statuses.completed+1);
        assert.equal(all.work_orders.work_types.inspection,all0.work_orders.work_types.inspection+3);
        const legacy=r=>r.by_district.find(x=>x.district_name===null)??{complaints:0,work_orders:0};
        assert.equal(legacy(all).complaints,legacy(all0).complaints+1);
        assert.equal(legacy(all).work_orders,legacy(all0).work_orders+1);
        for(const data of [all,localData,foreignData]){
            for(const k of ["complaints","work_orders"]){
                assert.equal(Object.values(data[k].statuses).reduce((a,b)=>a+b,0),data[k].total);
                assert.equal(data.monthly.reduce((a,b)=>a+b[k],0),data[k].total);
                assert.equal(data.by_district.reduce((a,b)=>a+b[k],0),data[k].total);
            }
            for(const privateText of ["password_hash","user_id","email","description","Fixture locality"])
                assert.ok(!JSON.stringify(data).includes('"'+privateText+'"'));
        }
        pass("Current status, category, work type and district counts reconcile without personal details");
        assert.deepEqual(all.pipeline_assessments,all0.pipeline_assessments);
        for(const row of all.pipeline_assessments){
            const stored=(await c.query(`SELECT maintenance_category,COUNT(*)::int AS n FROM analytics.pipeline_risk
                WHERE network_id=$1 AND assessment_date=$2 GROUP BY maintenance_category`,[row.network_id,row.assessment_date])).rows;
            assert.equal(row.assessed_pipes,stored.reduce((a,r)=>a+r.n,0));
            for(const r of stored)assert.equal(row[r.maintenance_category.toLowerCase()],r.n);
        }
        await assert.rejects(()=>summary({...local,role_code:"admin"}),e=>e.code==="TOKEN_REVOKED");
        await assert.rejects(()=>summary({...local,token_version:local.token_version+1}),e=>e.code==="TOKEN_REVOKED");
        await c.query("UPDATE auth.users SET active=false WHERE user_id=$1",[foreign.user_id]);
        await assert.rejects(()=>summary(foreign),e=>e.code==="TOKEN_REVOKED");
        pass("Stored model results kept separate; stale and inactive identities rejected");
        await c.query("ROLLBACK");
        for(const [table,key,ids] of [["auth.users","user_id",users],["citizen.complaints","complaint_id",complaints],["operations.work_orders","work_order_id",works]])
            assert.equal((await c.query(`SELECT 1 FROM ${table} WHERE ${key}=ANY($1::bigint[])`,[ids])).rowCount,0);
        pass("Rollback verified; no report fixture accounts or business records persisted");
    }catch(e){try{await c.query("ROLLBACK");}catch{}throw e;}
    finally{c.release();}
    console.log("\nSUCCESS: "+passed+" reports integration checks passed.");
    console.log("Identity sequences may advance during rollback-only tests.");
}
run().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>pool.end());