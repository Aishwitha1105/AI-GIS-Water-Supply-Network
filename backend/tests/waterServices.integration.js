const assert=require("node:assert/strict");
const {randomUUID}=require("node:crypto");
const pool=require("../src/config/db");
const {executeInTransaction:service,validate}=require("../src/services/waterServicesService");
const {executeInTransaction:staff}=require("../src/services/staffService");
let passed=0;
const pass=s=>console.log("PASS "+ ++passed+": "+s);
async function rejects(c,fn,code){
    await c.query("SAVEPOINT expected_water_failure");
    try{await assert.rejects(fn,e=>e.code===code);}
    finally{await c.query("ROLLBACK TO SAVEPOINT expected_water_failure");await c.query("RELEASE SAVEPOINT expected_water_failure");}
}
async function run(){
    const body={district_name:"Test District",category:"maintenance",title:"Project notice",message:"Test only",duration_hours:24};
    for(const bad of [{...body,published_by:"1"},{...body,duration_hours:721},{...body,duration_hours:"24"},{...body,category:"unknown"}])
        assert.throws(()=>validate("publish",{body:bad}),/Invalid|Unexpected/);
    assert.throws(()=>validate("notices",{query:{district_name:"Test",limit:"51"}}),/Invalid/);
    assert.throws(()=>validate("withdraw",{id:"9223372036854775808",body:{reason:"test"}}),/Invalid/);
    pass("Strict notice validation, bigint bounds and spoofed publisher rejection");
    const c=await pool.connect(), users=[], noticeIds=[];
    try{
        await c.query("BEGIN");
        await c.query("SET LOCAL statement_timeout='10000ms'");
        await c.query("SET LOCAL lock_timeout='5000ms'");
        async function fixture(role){
            const {rows}=await c.query(`INSERT INTO auth.users(email,password_hash,role_code,active,first_name,last_name)
                VALUES($1,$2,$3,true,'Water','Fixture') RETURNING user_id::text,role_code,token_version`,
                ["water-"+randomUUID()+"@example.invalid","$2b$12$"+"x".repeat(53),role]);
            users.push(rows[0].user_id); return rows[0];
        }
        const admin=await fixture("admin"), citizen=await fixture("citizen"), local=await fixture("municipality_officer");
        const foreign=await fixture("municipality_officer"), unassigned=await fixture("municipality_officer");
        const engineer=await fixture("field_engineer");
        const call=(actor,action,raw={})=>service(c,actor,action,raw,"rollback-water-test");
        const districts=(await call(citizen,"districts")).districts;
        assert.ok(districts.length>=2);
        assert.deepEqual(districts,(await call(admin,"districts")).districts);
        const [district,other]=districts;
        for(const [actor,name] of [[local,district],[foreign,other]])await staff(c,admin,"assignJurisdiction",{
            id:actor.user_id,body:{district_name:name,municipality:"Test locality",department:"Water",designation:"Fixture"}
        },"water-test");
        assert.deepEqual((await call(local,"districts")).districts,[district]);
        assert.deepEqual((await call(unassigned,"districts")).districts,[]);
        await rejects(c,()=>call(engineer,"districts"),"FORBIDDEN");
        await rejects(c,()=>call(local,"information",{query:{district_name:other}}),"DISTRICT_ACCESS_DENIED");
        await rejects(c,()=>call(citizen,"information",{query:{district_name:"Not a district "+randomUUID()}}),"DISTRICT_NOT_FOUND");
        pass("District catalogue, confirmed officer scope and staff role boundaries");

        // Verify against source data without injecting or fabricating observations.
        const sourceDistrict=(await c.query(`SELECT district_name FROM regional.groundwater_monthly
            UNION SELECT district_name FROM regional.climate_monthly ORDER BY district_name LIMIT 1`)).rows[0]?.district_name??district;
        const data=await call(citizen,"information",{query:{district_name:sourceDistrict}});
        assert.equal(data.district_name,sourceDistrict);
        assert.equal(data.data_mode,"HISTORICAL_REGIONAL_DATA");
        assert.equal(data.live_supply_available,false);
        for(const [table,items] of [["groundwater_monthly",data.groundwater],["climate_monthly",data.rainfall]]){
            const expected=(await c.query(`SELECT source,MAX(month)::text AS month FROM regional.${table}
                WHERE district_name=$1 GROUP BY source ORDER BY source`,[sourceDistrict])).rows;
            assert.deepEqual(items.map(r=>({source:r.source,month:r.month})),expected);
            for(const item of items){
                const stored=(await c.query(`SELECT * FROM regional.${table}
                    WHERE district_name=$1 AND source=$2 AND month=$3::date`,[sourceDistrict,item.source,item.month])).rows[0];
                const key=table==="groundwater_monthly"?"mean_groundwater_depth_m":"precipitation_total_mm";
                const expectedValue=stored[key]===null?null:Number(stored[key]);
                assert.equal(item[key],Number.isFinite(expectedValue) && Math.abs(expectedValue)<=1e308 && (key!=="precipitation_total_mm"||expectedValue>=0)?expectedValue:null);
            }
        }
        pass("Historical groundwater and rainfall reconcile with latest stored source months");

        const publish=(actor,name,title)=>call(actor,"publish",{body:{...body,district_name:name,title}});
        await rejects(c,()=>publish(citizen,district,"Unauthorized"),"FORBIDDEN");
        await rejects(c,()=>publish(engineer,district,"Unauthorized"),"FORBIDDEN");
        await rejects(c,()=>publish(local,other,"Foreign district"),"DISTRICT_ACCESS_DENIED");
        await rejects(c,()=>publish(unassigned,district,"Unassigned"),"DISTRICT_ACCESS_DENIED");
        const first=await publish(local,district,"Fixture local");
        const second=await publish(admin,district,"Fixture admin");
        const distant=await publish(foreign,other,"Fixture foreign");
        noticeIds.push(first.notice_id,second.notice_id,distant.notice_id);
        assert.equal(first.status,"active");
        assert.equal(first.district_name,district);
        assert.equal(new Date(first.expires_at)-new Date(first.published_at),24*60*60*1000);
        const page=await call(citizen,"notices",{query:{district_name:district,limit:"1"}});
        assert.equal(page.items[0].notice_id,second.notice_id);
        assert.equal(page.next_before_id,second.notice_id);
        const older=await call(citizen,"notices",{query:{district_name:district,limit:"1",before_id:page.next_before_id}});
        assert.equal(older.items[0].notice_id,first.notice_id);
        assert.ok(!Object.hasOwn(first,"published_by")&&!Object.hasOwn(first,"withdrawal_reason"));
        assert.ok((await call(citizen,"notices",{query:{district_name:other}})).items.some(n=>n.notice_id===distant.notice_id));
        pass("Authorized publication, district-specific pagination and public-safe notice fields");

        await rejects(c,()=>call(foreign,"withdraw",{id:first.notice_id,body:{reason:"test"}}),"NOTICE_NOT_FOUND");
        await rejects(c,()=>call(citizen,"withdraw",{id:first.notice_id,body:{reason:"test"}}),"FORBIDDEN");
        const withdrawn=await call(local,"withdraw",{id:first.notice_id,body:{reason:"Fixture ended"}});
        assert.equal(withdrawn.status,"withdrawn");
        await rejects(c,()=>call(admin,"withdraw",{id:first.notice_id,body:{reason:"Repeated"}}),"NOTICE_NOT_ACTIVE");
        // Fixture simulates an already expired publication, within its schema time bounds.
        await c.query(`UPDATE citizen.water_notices SET published_at=now()-interval '2 hours',
            expires_at=now()-interval '1 hour' WHERE notice_id=$1`,[second.notice_id]);
        const citizenPage=await call(citizen,"notices",{query:{district_name:district,limit:"50"}});
        assert.ok(citizenPage.items.every(n=>n.status==="active"));
        assert.ok(!citizenPage.items.some(n=>noticeIds.includes(n.notice_id)));
        const managerPage=await call(local,"notices",{query:{district_name:district,limit:"50"}});
        assert.equal(managerPage.items.find(n=>n.notice_id===first.notice_id).status,"withdrawn");
        assert.equal(managerPage.items.find(n=>n.notice_id===second.notice_id).status,"expired");
        await rejects(c,()=>call(local,"withdraw",{id:second.notice_id,body:{reason:"Expired"}}),"NOTICE_NOT_ACTIVE");
        await c.query("UPDATE auth.users SET active=false WHERE user_id=$1",[local.user_id]);
        await rejects(c,()=>publish(local,district,"Inactive"),"TOKEN_REVOKED");
        pass("Expired and withdrawn notices hidden from citizens; history and revoked access enforced");

        const audit=(await c.query(`SELECT action FROM operations.audit_log WHERE entity_type='water_notice'
            AND entity_id=ANY($1::text[])`,[noticeIds])).rows;
        assert.equal(audit.filter(r=>r.action==="WATER_NOTICE_PUBLISHED").length,3);
        assert.equal(audit.filter(r=>r.action==="WATER_NOTICE_WITHDRAWN").length,1);
        await c.query("ROLLBACK");
        assert.equal((await c.query("SELECT 1 FROM citizen.water_notices WHERE notice_id=ANY($1::bigint[])",[noticeIds])).rowCount,0);
        assert.equal((await c.query("SELECT 1 FROM auth.users WHERE user_id=ANY($1::bigint[])",[users])).rowCount,0);
        assert.equal((await c.query("SELECT 1 FROM operations.audit_log WHERE entity_type='water_notice' AND entity_id=ANY($1::text[])",[noticeIds])).rowCount,0);
        pass("Publication and withdrawal audited; no fixture notices, users or audit records persisted");
    }catch(e){try{await c.query("ROLLBACK");}catch{}throw e;}
    finally{c.release();}
    console.log("\nSUCCESS: "+passed+" water service integration checks passed.");
    console.log("Identity sequences may advance during rollback-only tests.");
}
run().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>pool.end());