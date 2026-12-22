"use strict";
const assert=require("node:assert/strict");
const {once}=require("node:events");
const pool=require("../src/config/db");
const app=require("../src/app");
const {execute,validateClimateResearchQuery:validate}=require("../src/services/climateResearchService");
const A="climate_ablation_32", E="enso_comparison_33";
let passed=0;
const pass=message=>console.log("PASS "+(++passed)+": "+message);
function approx(a,b) { assert.ok(Math.abs(a-b)<1e-6,`Expected ${b}, got ${a}`); }
function flags(data) {
    assert.equal(data.metadata.snapshot_id,"climate_research_v1");
    for (const f of ["is_synthetic","live_forecast","real_world_validation","production_approved","physical_control_enabled"])
        assert.equal(data.metadata[f],false);
    assert.equal(data.metadata.human_review_required,true);
    assert.ok(!JSON.stringify(data).includes("artifact_path"));
    assert.ok(!JSON.stringify(data).includes("artifact_sha256"));
}
async function main() {
    const catalogue=await execute("catalogue",{});
    flags(catalogue);
    const a=catalogue.experiments.find(x=>x.experiment_id===A);
    const e=catalogue.experiments.find(x=>x.experiment_id===E);
    assert.equal(a.district_count,32);assert.equal(a.model_count,6);
    assert.equal(e.district_count,33);assert.equal(e.model_count,4);
    assert.deepEqual(a.excluded_districts,["Bhadradri Kothagudem"]);
    assert.deepEqual(e.excluded_districts,[]);
    pass("Separate experiment cohorts, model families and coverage verified");
    const oni=await execute("enso",{});
    flags(oni);assert.equal(oni.metadata.data_mode,"HISTORICAL_OBSERVATIONS");
    assert.equal(oni.count,420);assert.equal(oni.rows[0].month,"1991-01-01");
    assert.equal(oni.rows.at(-1).month,"2025-12-01");
    assert.deepEqual(oni.condition_counts,{Warm:110,Cool:111,Neutral:199,Missing:0});
    assert.equal(oni.threshold_conditions_not_official_episodes,true);
    pass("NOAA ONI timeline, date calendar and threshold condition counts verified");
    for(const exp of [a,e]){
        const cmp=await execute("comparison",{experiment_id:exp.experiment_id});
        flags(cmp);assert.equal(cmp.validation.length,exp.model_count);
        assert.equal(cmp.test.length,exp.model_count);
        assert.equal(cmp.validation_selected_model,"xgboost_enso");
        assert.equal(cmp.lowest_test_mae_model,"xgboost_historical");
        assert.ok(cmp.validation.every(r=>r.sample_count===exp.district_count*12));
        assert.ok(cmp.test.every(r=>r.sample_count===exp.district_count*24));
        approx(cmp.test[0].mae_m,exp.experiment_id===A?0.555957541101402:0.5503535884253904);
    }
    pass("Recomputed comparison reconciles; validation choice is separate from test ranking");
    for(const exp of [a,e]){
        for(const split of ["validation","test"]){
            const district=await execute("districts",{experiment_id:exp.experiment_id,split,model_key:"xgboost_historical"});
            flags(district);assert.equal(district.count,exp.district_count);
            assert.deepEqual(district.rows.map(r=>r.district_name).sort(),[...exp.districts].sort());
            assert.ok(district.rows.every(r=>r.sample_count===(split==="validation"?12:24)));
        }
    }
    pass("District metric grids match separate experiment cohorts");
    for(const exp of [a,e]){
        const s=await execute("series",{experiment_id:exp.experiment_id,split:"test",district_name:"Hyderabad"});
        flags(s);assert.equal(s.count,24);assert.equal(s.rows[0].month,"2024-01-01");
        assert.equal(s.rows.at(-1).month,"2025-12-01");
        assert.equal(s.oni_c_is_historical_context_not_advance_input,true);
        assert.ok(s.rows.every(r=>Object.keys(r.predictions).length===exp.model_count));
        for(const m of exp.models){
            const mae=s.rows.reduce((sum,r)=>sum+Math.abs(r.actual_depth_m-r.predictions[m.model_key]),0)/24;
            const d=await execute("districts",{experiment_id:exp.experiment_id,split:"test",model_key:m.model_key});
            approx(mae,d.rows.find(r=>r.district_name==="Hyderabad").mae_m);
        }
    }
    await assert.rejects(()=>execute("series",{experiment_id:A,split:"test",district_name:"Bhadradri Kothagudem"}),
        error=>error.code==="CLIMATE_RESEARCH_NOT_FOUND");
    const legacy=await execute("series",{experiment_id:E,split:"test",district_name:"Bhadradri Kothagudem"});
    assert.equal(legacy.count,24);
    pass("Paired model series reconcile with district MAE; excluded district remains unavailable");
    for(const [model_key,n] of [["xgboost_historical",42],["xgboost_enso",45],["xgboost_climate",56],["xgboost_climate_enso",59]]){
        const f=await execute("feature-importance",{experiment_id:A,model_key});
        flags(f);assert.equal(f.count,n);assert.equal(f.causal_explanation,false);
        assert.ok(f.rows.every((r,i)=>i===0||f.rows[i-1].importance>=r.importance));
    }
    pass("Stored encoded feature importance is ranked and never described as causal");
    for(const [action,query] of [
        ["catalogue",{user_id:"1"}],["enso",{start:"1991"}],["comparison",{experiment_id:[A,E]}],
        ["comparison",{experiment_id:"__proto__"}],["comparison",null],
        ["districts",{experiment_id:E,split:"test",model_key:"xgboost_climate"}],
        ["districts",{experiment_id:A,split:"future",model_key:"xgboost_historical"}],
        ["series",{experiment_id:A,split:"test",district_name:"' OR 1=1"}],
        ["series",{experiment_id:A,split:"test",district_name:"Hyderabad",user_id:"1"}],
        ["feature-importance",{experiment_id:E,model_key:"xgboost_enso"}],
        ["feature-importance",{experiment_id:A,model_key:"persistence"}]
    ]) assert.throws(()=>validate(action,query),e=>e.code==="INVALID_CLIMATE_RESEARCH_QUERY");
    pass("Unexpected query fields, unsupported models, duplicate selectors and malformed filters rejected");
    const server=app.listen(0,"127.0.0.1");
    try{
        await once(server,"listening");
        for(const path of ["catalogue","enso","comparison","districts","series","feature-importance"]){
            const r=await fetch("http://127.0.0.1:"+server.address().port+"/api/climate-research/"+path,
                {signal:AbortSignal.timeout(10000)});
            assert.equal(r.status,401,path);
            const body=await r.json();assert.equal(body.success,false);
            assert.equal(body.error.code,"AUTHENTICATION_REQUIRED");
        }
    }finally{
        if(server.listening)await new Promise((resolve,reject)=>{server.close(err=>err?reject(err):resolve());server.closeAllConnections();});
    }
    pass("All six mounted HTTP routes reject anonymous requests");
    console.log("\nSUCCESS: "+passed+" climate research integration checks passed.");
    console.log("No data or user accounts were modified.");
}
main().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>pool.end());