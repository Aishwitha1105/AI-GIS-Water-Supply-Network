"use strict";
const assert=require("node:assert/strict");
const {once}=require("node:events");
const {validateQuery,summarize,score,category,getDistrictStress}=require("../src/services/districtStressService");
const dates=Array.from({length:36},(_,i)=>new Date(Date.UTC(2023,i,1)).toISOString().slice(0,10));
function pureChecks(){
    assert.equal(category(score(12,{count:7,mean_m:10,stddev_m:2})),"higher_stress");
    assert.equal(category(score(8,{count:7,mean_m:10,stddev_m:2})),"lower_stress");
    assert.equal(category(score(9,{count:7,mean_m:10,stddev_m:2})),"typical");
    assert.equal(score(12,{count:2,mean_m:10,stddev_m:2}),null);
    assert.equal(score(12,{count:7,mean_m:10,stddev_m:0}),null);
    for(const q of [{month:"2026-01-01",lag_months:"3"},{month:"2025-02-30",lag_months:"3"},{month:"2025-12-01",lag_months:"4"},{month:"2025-12-01",lag_months:"3",user_id:"1"},null])
        assert.throws(()=>validateQuery(q),e=>e.code==="INVALID_DISTRICT_STRESS_QUERY");
    const rows=Array.from({length:33},(_,i)=>dates.map((month,j)=>({
        district_name:"District "+i,month,actual_depth_m:j%3===0?12:j%3===1?10:8,historical_depth_m:10,enso_depth_m:12,
        oni_c:0.5,oni_lag_3m:j%3===0?.7:j%3===1?0:-.6,oni_lag_6m:0,oni_lag_12m:null,
        baseline_count:i===0?2:7,baseline_mean_m:10,baseline_sd_m:2
    }))).flat();
    const d=summarize(rows,"2025-12-01",3);
    assert.equal(d.districts.length,33);
    const valid=d.districts.find(x=>x.district_name==="District 1");
    assert.equal(valid.enso.category,"higher_stress");
    assert.equal(valid.observed.category,"lower_stress");
    assert.equal(valid.association.groups.Warm.count,12);
    assert.equal(valid.association.warm_minus_neutral_z,1);
    assert.equal(d.districts.find(x=>x.district_name==="District 0").enso.category,"unavailable");
    const insufficient=summarize(rows,"2025-12-01",6).districts.find(x=>x.district_name==="District 1");
    assert.equal(insufficient.association.warm_minus_neutral_z,null);
    assert.throws(()=>summarize(rows.slice(1),"2025-12-01",3));
    console.log("PASS 1: Query validation, seasonal categories, sparse baselines and ENSO groups");
}
async function main(){
    pureChecks();
    if(process.argv.includes("--unit-only"))return;
    const pool=require("../src/config/db");
    try{
        const result=await getDistrictStress({month:"2025-12-01",lag_months:"3"});
        assert.equal(result.districts.length,33);
        assert.equal(result.month,"2025-12-01");
        const covered=result.districts.filter(d=>d.enso.z!==null).length;
        console.log("PASS 2: Actual database assessment has 33 districts; "+covered+" with sufficient baseline");
        assert.ok(covered>0,"No district has a sufficient seasonal baseline");
        assert.ok(result.geometry.length>0,"No district boundary available");
        console.log("PASS 3: GIS coverage",result.geometry.length,"district boundaries");
        console.table(result.districts.map(r=>({district:r.district_name,baseline:r.baseline.count,category:r.enso.category,z:r.enso.z})));
        const app=require("../src/app"),server=app.listen(0,"127.0.0.1");
        try{
            await once(server,"listening");
            const response=await fetch("http://127.0.0.1:"+server.address().port+"/api/climate-research/stress?month=2025-12-01&lag_months=3");
            assert.equal(response.status,401);
            console.log("PASS 4: District stress HTTP endpoint requires authentication");
        }finally{await new Promise(resolve=>server.close(resolve));}
        console.log("SUCCESS: District assessment verified. No business records modified.");
    }finally{await pool.end();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
