const assert=require("node:assert/strict");
const {randomUUID}=require("node:crypto");
const sharp=require("sharp");
const pool=require("../src/config/db");
const jsonGate=require("../src/middleware/complaintPhotoJsonGate");
const {executeInTransaction:evidence,validate}=require("../src/services/complaintEvidenceService");
const {executeInTransaction:operations}=require("../src/services/operationsService");
let passed=0;
const pass=name=>console.log("PASS "+ ++passed+": "+name);
async function reject(client,fn,code){
    await client.query("SAVEPOINT expected_evidence_failure");
    try{await assert.rejects(fn,error=>error.code===code);}
    finally{await client.query("ROLLBACK TO SAVEPOINT expected_evidence_failure");await client.query("RELEASE SAVEPOINT expected_evidence_failure");}
}
async function run(){
    assert.throws(()=>validate("list",{complaintId:"9223372036854775808",query:{}}),e=>e.code==="INVALID_EVIDENCE_REQUEST");
    assert.throws(()=>validate("upload",{complaintId:"1",query:{},body:{image_base64:"YWJj",uploaded_by:"1"}}),e=>e.code==="INVALID_PHOTO");
    assert.throws(()=>validate("upload",{complaintId:"1",query:{},body:{image_base64:"a".repeat(3000000)}}),e=>e.code==="INVALID_PHOTO");
    let skipped=0,parsed=0;
    const gate=jsonGate(()=>{parsed++;});
    gate({method:"POST",path:"/api/complaint-evidence/complaints/123"},null,()=>{skipped++;});
    gate({method:"POST",path:"/api/operations/complaints"},null,()=>{skipped++;});
    gate({method:"GET",path:"/api/complaint-evidence/complaints/123"},null,()=>{skipped++;});
    assert.deepEqual({skipped,parsed},{skipped:1,parsed:2});
    pass("Strict IDs, size limits, ownership spoofing and exclusive photo parser verified");
    const c=await pool.connect(),users=[],photoIds=[];
    let complaintId;
    try{
        await c.query("BEGIN");
        await c.query("SET LOCAL statement_timeout='15000ms'");
        await c.query("SET LOCAL lock_timeout='5000ms'");
        const fixture=async role=>{
            const {rows}=await c.query(`INSERT INTO auth.users(email,password_hash,role_code,active,first_name,last_name)
                VALUES($1,$2,$3,true,'Evidence','Fixture') RETURNING user_id::text,role_code,token_version`,
                ["evidence-"+randomUUID()+"@example.invalid","$2b$12$"+"x".repeat(53),role]);
            users.push(rows[0].user_id);return rows[0];
        };
        const admin=await fixture("admin"),owner=await fixture("citizen"),stranger=await fixture("citizen"),
            officer=await fixture("municipality_officer"),foreign=await fixture("municipality_officer"),
            engineer=await fixture("field_engineer"),otherEngineer=await fixture("field_engineer");
        const points=(await c.query(`SELECT d.district_name,
            ST_Y(ST_PointOnSurface(ST_Transform(d.geom,4326))) AS latitude,
            ST_X(ST_PointOnSurface(ST_Transform(d.geom,4326))) AS longitude
            FROM regional.districts d JOIN regional.district_catalogue USING(district_name)
            WHERE d.geom IS NOT NULL AND ST_IsValid(d.geom) AND NOT ST_IsEmpty(d.geom)
            ORDER BY d.district_name LIMIT 2`)).rows;
        assert.equal(points.length,2);
        const [location,other]=points;
        for(const [who,district] of [[officer,location.district_name],[foreign,other.district_name],[engineer,location.district_name],[otherEngineer,other.district_name]]){
            await c.query(`INSERT INTO auth.staff_jurisdictions(user_id,role_code,district_name,municipality,department,designation,confirmed_by)
                VALUES($1,$2,$3,'Test locality','Water','Fixture',$4)`,[who.user_id,who.role_code,district,admin.user_id]);
        }
        const op=(actor,action,raw={})=>operations(c,actor,action,raw);
        const boundary=await evidence(c,owner,"boundary",{query:{district_name:location.district_name}});
        assert.equal(boundary.available,true);
        assert.ok(["Polygon","MultiPolygon"].includes(boundary.geometry.type));
        const model=await op(owner,"catalogue");
        const zone=model.zones[0];assert.ok(zone);
        const body={network_id:zone.network_id,zone_id:zone.zone_id,category:"visible_leakage",
            description:"Rollback-only photo evidence",municipality:"Fixture locality",...location};
        await reject(c,()=>op(owner,"submitComplaint",{body:{...body,latitude:0,longitude:0}}),"LOCATION_OUTSIDE_DISTRICT");
        const submitted=await op(owner,"submitComplaint",{body});
        complaintId=submitted.complaint.complaint_id;
        assert.equal(submitted.complaint.latitude,location.latitude);
        assert.equal(submitted.complaint.longitude,location.longitude);
        pass("Catalogue boundary loaded; exact district coverage enforced on complaint submission");
        const read=(actor,action,attachmentId)=>evidence(c,actor,action,{complaintId,query:{},...(attachmentId?{attachmentId}:{})});
        const upload=(actor,image)=>evidence(c,actor,"upload",{complaintId,query:{},body:{image_base64:image.toString("base64")}},"evidence-test");
        const photo=async color=>sharp({create:{width:32,height:24,channels:3,background:color}}).png().toBuffer();
        const first=await photo("#4385b0");
        await reject(c,()=>upload(owner,Buffer.from("not a photo")),"INVALID_PHOTO");
        await reject(c,()=>upload(owner,Buffer.from([255,216,255,1,2,3])),"INVALID_PHOTO");
        await reject(c,()=>upload(stranger,first),"OPERATIONS_NOT_FOUND");
        await reject(c,()=>upload(admin,first),"FORBIDDEN");
        await reject(c,()=>read(engineer,"list"),"OPERATIONS_NOT_FOUND");
        const item=(await upload(owner,first)).attachment;photoIds.push(item.attachment_id);
        assert.equal(item.mime_type,"image/jpeg");assert.equal(item.complaint_id,complaintId);
        assert.deepEqual(Object.keys(item).sort(),["attachment_id","complaint_id","mime_type","size_bytes","uploaded_at"]);
        await reject(c,()=>upload(owner,first),"DUPLICATE_PHOTO");
        for(const who of [owner,admin,officer]){
            const list=await read(who,"list");assert.equal(list.attachments[0].attachment_id,item.attachment_id);
            const image=await read(who,"get",item.attachment_id);
            const bytes=Buffer.from(image.image_base64,"base64");
            assert.equal(bytes.length,item.size_bytes);
            const meta=await sharp(bytes).metadata();assert.equal(meta.format,"jpeg");assert.equal(meta.exif,undefined);
        }
        for(const who of [stranger,foreign,otherEngineer]){
            await reject(c,()=>read(who,"list"),"OPERATIONS_NOT_FOUND");
            await reject(c,()=>read(who,"get",item.attachment_id),"OPERATIONS_NOT_FOUND");
        }
        pass("Photographs decoded and normalized; authorized access and private metadata enforced");
        const pipe=(await op(admin,"catalogue")).pipes.find(p=>p.network_id===zone.network_id);assert.ok(pipe);
        await op(admin,"routeComplaint",{id:complaintId,body:{officer_id:officer.user_id}});
        await op(officer,"reviewComplaint",{id:complaintId,body:{priority:"medium",remarks:"Fixture review"}});
        const assigned=await op(officer,"assignComplaint",{id:complaintId,body:{pipe_id:pipe.pipe_id,title:"Fixture photo inspection",
            description:"Fixture work",work_type:"inspection",priority:"medium",engineer_id:engineer.user_id}});
        const workId=assigned.linked_work_orders[0].work_order_id;
        assert.equal((await read(engineer,"get",item.attachment_id)).attachment.attachment_id,item.attachment_id);
        await reject(c,()=>read(otherEngineer,"get",item.attachment_id),"OPERATIONS_NOT_FOUND");
        for(const color of ["#a86248","#5b9673"])photoIds.push((await upload(owner,await photo(color))).attachment.attachment_id);
        await reject(c,async()=>upload(owner,await photo("#aaaa11")),"PHOTO_LIMIT");
        await op(engineer,"startWorkOrder",{id:workId,body:{}});
        await op(engineer,"completeWorkOrder",{id:workId,body:{findings:"Fixture",condition_assessment:"fair",follow_up_required:false}});
        await op(officer,"closeComplaint",{id:complaintId,body:{remarks:"Fixture closure"}});
        await reject(c,()=>upload(owner,first),"COMPLAINT_CLOSED");
        assert.equal((await read(owner,"list")).attachments.length,3);
        await reject(c,()=>read({...owner,token_version:owner.token_version+1},"list"),"TOKEN_REVOKED");
        pass("Engineer assignment access, photo limit, closure and session revocation checked");
        assert.equal((await c.query(`SELECT 1 FROM operations.audit_log WHERE entity_type='complaint'
            AND entity_id=$1 AND action='COMPLAINT_PHOTO_ADDED'`,[complaintId])).rowCount,3);
        await c.query("ROLLBACK");
        assert.equal((await c.query("SELECT 1 FROM citizen.complaint_attachments WHERE attachment_id=ANY($1::bigint[])",[photoIds])).rowCount,0);
        assert.equal((await c.query("SELECT 1 FROM citizen.complaints WHERE complaint_id=$1",[complaintId])).rowCount,0);
        assert.equal((await c.query("SELECT 1 FROM auth.users WHERE user_id=ANY($1::bigint[])",[users])).rowCount,0);
        pass("Photo audit and rollback verified; no fixture images or accounts persisted");
    }catch(error){try{await c.query("ROLLBACK");}catch{}throw error;}
    finally{c.release();}
    console.log("\nSUCCESS: "+passed+" complaint evidence integration checks passed.");
    console.log("Identity sequences may advance during rollback-only tests.");
}
run().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>pool.end());