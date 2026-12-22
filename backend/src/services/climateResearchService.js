"use strict";
const pool = require("../config/db");
const AppError = require("../utils/AppError");

const SNAPSHOT = "climate_research_v1";
const ABLATION = "climate_ablation_32";
const ENSO = "enso_comparison_33";
const BASE = ["seasonal_naive", "persistence", "xgboost_historical", "xgboost_enso"];
const SPECS = Object.freeze({
    [ABLATION]: {districts:32, models:[...BASE,"xgboost_climate","xgboost_climate_enso"]},
    [ENSO]: {districts:33, models:BASE},
});
const FEATURES = Object.freeze({xgboost_historical:11,xgboost_enso:14,xgboost_climate:25,xgboost_climate_enso:28});
const SPLITS = ["validation","test"];
const QUERIES = Object.freeze({
    catalogue: [], enso: [], comparison: ["experiment_id"],
    districts: ["experiment_id","split","model_key"],
    series: ["experiment_id","split","district_name"],
    "feature-importance": ["experiment_id","model_key"]
});
const CONDITIONS = ["Warm","Cool","Neutral","Missing"];
const SEASONS = ["DJF","JFM","FMA","MAM","AMJ","MJJ","JJA","JAS","ASO","SON","OND","NDJ"];
const fail = (message,status,code) => { throw new AppError(message,status,code); };
const bad = () => fail("Invalid climate research query",400,"INVALID_CLIMATE_RESEARCH_QUERY");
const missing = message => fail(message,404,"CLIMATE_RESEARCH_NOT_FOUND");
const invalid = () => fail("Stored climate research data is inconsistent",500,"CLIMATE_RESEARCH_DATA_INCONSISTENT");
function requireData(ok) { if (!ok) invalid(); }

const flags = Object.freeze({
    data_mode:"RETROSPECTIVE_FORECAST_EVALUATION",
    is_synthetic:false, live_forecast:false, real_world_validation:false,
    production_approved:false, physical_control_enabled:false, human_review_required:true
});
const dateMonths = (year, count) => Array.from({length:count},(_,i)=>
    new Date(Date.UTC(year, i, 1)).toISOString().slice(0,10));
const calendar = split => split==="validation" ? dateMonths(2023,12) : dateMonths(2024,24);
function districtName(s) {
    return typeof s==="string" && s.length>0 && s.length<=150 && /^[A-Za-z]+(?:[ -][A-Za-z]+)*$/.test(s);
}
function plain(v) {
    return v!==null && typeof v==="object" && !Array.isArray(v) &&
        [Object.prototype,null].includes(Object.getPrototypeOf(v));
}
function validateClimateResearchQuery(action, query) {
    if (!Object.hasOwn(QUERIES,action) || !plain(query)) bad();
    const required=QUERIES[action];
    const keys=Reflect.ownKeys(query);
    if (keys.length!==required.length || !keys.every(k=>required.includes(k))) bad();
    const result={};
    for (const k of required) {
        if (!Object.hasOwn(query,k) || typeof query[k]!=="string") bad();
        result[k]=query[k];
    }
    if (Object.hasOwn(result,"experiment_id") && !Object.hasOwn(SPECS,result.experiment_id)) bad();
    if (Object.hasOwn(result,"split") && !SPLITS.includes(result.split)) bad();
    if (Object.hasOwn(result,"district_name") && !districtName(result.district_name)) bad();
    if (Object.hasOwn(result,"model_key") && !SPECS[result.experiment_id].models.includes(result.model_key)) bad();
    if (action==="feature-importance" &&
        (result.experiment_id!==ABLATION || !Object.hasOwn(FEATURES,result.model_key))) bad();
    return Object.freeze(result);
}

async function readOnly(work) {
    const client=await pool.connect();
    try {
        await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
        await client.query("SET LOCAL statement_timeout = '10000ms'");
        const snapshot=await client.query("SELECT snapshot_id FROM analytics.climate_research_snapshots WHERE snapshot_id=$1",[SNAPSHOT]);
        if (!snapshot.rowCount) missing("Climate research snapshot not imported");
        requireData(snapshot.rowCount===1);
        const result=await work(client);
        await client.query("COMMIT");
        return result;
    } catch (error) {
        try { await client.query("ROLLBACK"); } catch {}
        throw error;
    } finally { client.release(); }
}
function response(data, mode=flags.data_mode) {
    const horizon = mode==="HISTORICAL_OBSERVATIONS" ? {live_monitoring:false} : {forecast_horizon_months:1};
    return {metadata:{...flags,data_mode:mode,snapshot_id:SNAPSHOT,...horizon},...data};
}
async function experiment(client, id) {
    const spec=SPECS[id];
    const found=await client.query(`SELECT experiment_id,district_count,model_count
        FROM analytics.climate_research_experiments WHERE snapshot_id=$1 AND experiment_id=$2`,[SNAPSHOT,id]);
    if (!found.rowCount) missing("Climate research experiment not found");
    const row=found.rows[0];
    requireData(found.rowCount===1 && row.district_count===spec.districts && row.model_count===spec.models.length);
    const models=(await client.query(`SELECT model_key,model_family,
        jsonb_array_length(feature_names) AS feature_count
        FROM analytics.climate_research_models WHERE snapshot_id=$1 AND experiment_id=$2
        ORDER BY model_key LIMIT 7`,[SNAPSHOT,id])).rows;
    const keys=new Set(models.map(m=>m.model_key));
    requireData(models.length===spec.models.length && keys.size===models.length &&
        spec.models.every(m=>keys.has(m)));
    for (const model of models) {
        const xgb=Object.hasOwn(FEATURES,model.model_key);
        requireData(model.model_family===(xgb?"XGBoost":"statistical_baseline") &&
            model.feature_count===(xgb?FEATURES[model.model_key]:null));
    }
    const districts=(await client.query(`SELECT DISTINCT district_name
        FROM analytics.climate_research_samples WHERE snapshot_id=$1 AND experiment_id=$2
        ORDER BY district_name LIMIT 34`,[SNAPSHOT,id])).rows.map(r=>r.district_name);
    requireData(districts.length===spec.districts && new Set(districts).size===districts.length && districts.every(districtName));
    return {experiment_id:id,district_count:row.district_count,model_count:row.model_count,models,districts};
}
async function listCatalogue() {
    return readOnly(async client => {
        const experiments=[];
        for (const id of Object.keys(SPECS)) experiments.push(await experiment(client,id));
        const all=experiments.find(e=>e.experiment_id===ENSO).districts;
        for (const e of experiments) {
            requireData(e.districts.every(d=>all.includes(d)));
            e.excluded_districts=all.filter(d=>!e.districts.includes(d));
        }
        return response({experiments});
    });
}
function validOni(row) {
    const nums=[row.oni_c,row.oni_lag_3m,row.oni_lag_6m,row.oni_lag_12m];
    requireData(nums.every(n=>n===null || Number.isFinite(n)));
    const expected=row.oni_c===null?"Missing":row.oni_c>=0.5?"Warm":row.oni_c<=-0.5?"Cool":"Neutral";
    requireData(row.oni_condition===expected);
}
async function getEnso() {
    return readOnly(async client => {
        const rows=(await client.query(`SELECT month::text, season, oni_c, oni_condition,
            oni_lag_3m,oni_lag_6m,oni_lag_12m FROM analytics.climate_research_enso
            WHERE snapshot_id=$1 ORDER BY month LIMIT 421`,[SNAPSHOT])).rows;
        const dates=dateMonths(1991,420);
        requireData(rows.length===dates.length);
        const condition_counts=Object.fromEntries(CONDITIONS.map(x=>[x,0]));
        rows.forEach((r,i)=>{
            requireData(r.month===dates[i] && r.season===SEASONS[i%12]);
            validOni(r);
            condition_counts[r.oni_condition]++;
        });
        return response({source:"NOAA CPC / PSL",index:"Oceanic Niño Index (ONI)",unit:"°C",
            threshold_conditions_not_official_episodes:true, count:rows.length,condition_counts,rows},"HISTORICAL_OBSERVATIONS");
    });
}
function metric(row, count, allowNullR2=false) {
    requireData(row.sample_count===count && Number.isFinite(row.mae_m) && row.mae_m>=0 &&
        Number.isFinite(row.rmse_m) && row.rmse_m+1e-9>=row.mae_m &&
        ((allowNullR2 && row.r2===null)||(Number.isFinite(row.r2) && row.r2<=1+1e-9)));
}
async function getComparison({experiment_id}) {
    return readOnly(async client => {
        const exp=await experiment(client,experiment_id);
        const rows=(await client.query(`SELECT model_key,split,sample_count,mae_m,rmse_m,r2
            FROM analytics.climate_research_metrics WHERE snapshot_id=$1 AND experiment_id=$2 AND scope='pooled'
            ORDER BY split,mae_m,model_key LIMIT 13`,[SNAPSHOT,experiment_id])).rows;
        requireData(rows.length===exp.model_count*2);
        const bySplit={validation:[],test:[]}, seen=new Set(), models=exp.models.map(m=>m.model_key);
        for (const r of rows) {
            const key=r.split+"|"+r.model_key;
            requireData(SPLITS.includes(r.split) && models.includes(r.model_key) && !seen.has(key));
            seen.add(key);
            metric(r,exp.district_count*calendar(r.split).length);
            bySplit[r.split].push(r);
        }
        for (const split of SPLITS) {
            requireData(bySplit[split].length===exp.model_count);
            bySplit[split].sort((a,b)=>a.mae_m-b.mae_m||a.model_key.localeCompare(b.model_key));
        }
        return response({experiment_id,district_count:exp.district_count,
            validation:bySplit.validation,test:bySplit.test,
            validation_selected_model:bySplit.validation[0].model_key,
            lowest_test_mae_model:bySplit.test[0].model_key});
    });
}
async function getDistrictMetrics({experiment_id,split,model_key}) {
    return readOnly(async client => {
        const exp=await experiment(client,experiment_id);
        const rows=(await client.query(`SELECT district_name,sample_count,mae_m,rmse_m,r2
            FROM analytics.climate_research_metrics WHERE snapshot_id=$1 AND experiment_id=$2
            AND scope='district' AND split=$3 AND model_key=$4
            ORDER BY district_name LIMIT 34`,[SNAPSHOT,experiment_id,split,model_key])).rows;
        requireData(rows.length===exp.district_count &&
            new Set(rows.map(r=>r.district_name)).size===rows.length &&
            rows.every(r=>exp.districts.includes(r.district_name)));
        rows.forEach(r=>metric(r,calendar(split).length,true));
        return response({experiment_id,split,model_key,count:rows.length,rows});
    });
}
async function getSeries({experiment_id,split,district_name}) {
    return readOnly(async client => {
        const exp=await experiment(client,experiment_id);
        if (!exp.districts.includes(district_name)) missing("District not covered by this experiment");
        const flat=(await client.query(`SELECT s.month::text,s.actual_depth_m,p.model_key,p.predicted_depth_m,
            e.oni_c,e.oni_condition,e.oni_lag_3m,e.oni_lag_6m,e.oni_lag_12m
            FROM analytics.climate_research_samples s
            JOIN analytics.climate_research_predictions p USING(snapshot_id,experiment_id,district_name,month)
            JOIN analytics.climate_research_enso e USING(snapshot_id,month)
            WHERE s.snapshot_id=$1 AND s.experiment_id=$2 AND s.split=$3 AND s.district_name=$4
            ORDER BY s.month,p.model_key LIMIT 145`,[SNAPSHOT,experiment_id,split,district_name])).rows;
        const dates=calendar(split), models=exp.models.map(m=>m.model_key);
        requireData(flat.length===dates.length*models.length);
        const grouped=new Map();
        for (const r of flat) {
            requireData(dates.includes(r.month) && models.includes(r.model_key) &&
                Number.isFinite(r.actual_depth_m) && Number.isFinite(r.predicted_depth_m));
            validOni(r);
            const keys=["actual_depth_m","oni_c","oni_condition","oni_lag_3m","oni_lag_6m","oni_lag_12m"];
            if (!grouped.has(r.month)) {
                grouped.set(r.month,{month:r.month,...Object.fromEntries(keys.map(k=>[k,r[k]])),predictions:{}});
            }
            const item=grouped.get(r.month);
            requireData(keys.every(k=>item[k]===r[k]) && !Object.hasOwn(item.predictions,r.model_key));
            item.predictions[r.model_key]=r.predicted_depth_m;
        }
        const rows=dates.map(d=>{
            const row=grouped.get(d);
            requireData(row && Object.keys(row.predictions).length===models.length);
            return row;
        });
        return response({experiment_id,split,district_name,unit:"m below ground level",count:rows.length,
            model_keys:models,oni_c_is_historical_context_not_advance_input:true,rows});
    });
}
async function getFeatureImportance({experiment_id,model_key}) {
    return readOnly(async client => {
        const exp=await experiment(client,experiment_id);
        const model=exp.models.find(m=>m.model_key===model_key);
        requireData(model && model.feature_count!==null);
        const rows=(await client.query(`SELECT feature_name,importance FROM analytics.climate_research_feature_importance
            WHERE snapshot_id=$1 AND experiment_id=$2 AND model_key=$3
            ORDER BY importance DESC,feature_name LIMIT 61`,[SNAPSHOT,experiment_id,model_key])).rows;
        requireData(rows.length===model.feature_count-1+exp.district_count &&
            new Set(rows.map(r=>r.feature_name)).size===rows.length &&
            rows.every(r=>typeof r.feature_name==="string"&&r.feature_name.length>0&&r.feature_name.length<=200 &&
                Number.isFinite(r.importance)&&r.importance>=0&&r.importance<=1));
        return response({experiment_id,model_key,method:"XGBoost stored feature_importances_",causal_explanation:false,count:rows.length,rows});
    });
}

const handlers={catalogue:listCatalogue,enso:getEnso,comparison:getComparison,districts:getDistrictMetrics,
    series:getSeries,"feature-importance":getFeatureImportance};
async function execute(action, query) {
    const validated=validateClimateResearchQuery(action,query);
    return handlers[action](validated);
}
module.exports={execute,validateClimateResearchQuery};