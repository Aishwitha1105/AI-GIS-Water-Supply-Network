"use strict";
const AppError = require("../utils/AppError");
const SNAPSHOT = "climate_research_v1";
const EXPERIMENT = "enso_comparison_33";
const MONTHS = Array.from({length:36},(_,i)=>new Date(Date.UTC(2023,i,1)).toISOString().slice(0,10));
const MIN_BASELINE=4, MIN_GROUP=3;
function fail(message,status,code){throw new AppError(message,status,code);}
function requireData(ok){if(!ok)fail("District water-stress data is inconsistent",500,"DISTRICT_STRESS_DATA_INCONSISTENT");}
function validateQuery(q){
    if(!q||typeof q!=="object"||Array.isArray(q)||Reflect.ownKeys(q).length!==2||
        !Object.hasOwn(q,"month")||!Object.hasOwn(q,"lag_months")||!MONTHS.includes(q.month)||
        !["3","6","12"].includes(q.lag_months)){
        fail("Select a month in 2023–2025 and an ENSO lag of 3, 6 or 12 months",400,"INVALID_DISTRICT_STRESS_QUERY");
    }
    return {month:q.month,lag_months:Number(q.lag_months)};
}
function score(value,baseline){
    if(baseline.count<MIN_BASELINE||!Number.isFinite(baseline.mean_m)||
        !Number.isFinite(baseline.stddev_m)||baseline.stddev_m<=1e-9)return null;
    return (value-baseline.mean_m)/baseline.stddev_m;
}
function category(z){
    return z===null?"unavailable":z>=1?"higher_stress":z<=-1?"lower_stress":"typical";
}
function phase(v){return v===null?"Missing":v>=0.5?"Warm":v<=-0.5?"Cool":"Neutral";}
function groupSummary(rows,lag){
    const groups={Warm:[],Neutral:[],Cool:[]};
    for(const r of rows){
        const z=score(r.actual_depth_m,r.baseline);
        const p=phase(r["oni_lag_"+lag+"m"]);
        if(z!==null&&p!=="Missing")groups[p].push(z);
    }
    return Object.fromEntries(Object.entries(groups).map(([p,values])=>[p,{
        count:values.length,
        mean_z:values.length>=MIN_GROUP?values.reduce((a,b)=>a+b,0)/values.length:null
    }]));
}
function summarize(rows,month,lag){
    const groups=new Map();
    for(const row of rows){
        requireData(typeof row.district_name==="string"&&MONTHS.includes(row.month)&&
            [row.actual_depth_m,row.historical_depth_m,row.enso_depth_m].every(Number.isFinite)&&
            ["oni_c","oni_lag_3m","oni_lag_6m","oni_lag_12m"].every(k=>row[k]===null||Number.isFinite(row[k]))&&
            Number.isSafeInteger(row.baseline_count)&&row.baseline_count>=0&&row.baseline_count<=7&&
            [row.baseline_mean_m,row.baseline_sd_m].every(v=>v===null||Number.isFinite(v))&&
            (row.baseline_sd_m===null||row.baseline_sd_m>=0));
        if(!groups.has(row.district_name))groups.set(row.district_name,[]);
        groups.get(row.district_name).push({...row,baseline:{count:row.baseline_count,mean_m:row.baseline_mean_m,stddev_m:row.baseline_sd_m}});
    }
    requireData(groups.size===33);
    const result=[];
    for(const [district_name,items] of groups){
        requireData(items.length===36&&new Set(items.map(x=>x.month)).size===36);
        const r=items.find(x=>x.month===month),obs=score(r.actual_depth_m,r.baseline),historical=score(r.historical_depth_m,r.baseline),enso=score(r.enso_depth_m,r.baseline);
        const groupsByCondition=groupSummary(items,lag);
        const warm=groupsByCondition.Warm.mean_z,neutral=groupsByCondition.Neutral.mean_z;
        result.push({
            district_name,baseline:r.baseline,
            observed:{depth_m:r.actual_depth_m,z:obs,category:category(obs)},
            historical:{depth_m:r.historical_depth_m,z:historical,category:category(historical)},
            enso:{depth_m:r.enso_depth_m,z:enso,category:category(enso)},
            enso_minus_historical_m:r.enso_depth_m-r.historical_depth_m,
            association:{groups:groupsByCondition,warm_minus_neutral_z:warm===null||neutral===null?null:warm-neutral}
        });
    }
    const monthRows=rows.filter(r=>r.month===month),sample=monthRows[0];
    requireData(monthRows.length===33&&monthRows.every(r=>["oni_c","oni_lag_3m","oni_lag_6m","oni_lag_12m"].every(k=>r[k]===sample[k])));
    const lagged=sample["oni_lag_"+lag+"m"];
    result.sort((a,b)=>a.district_name.localeCompare(b.district_name));
    return {month,lag_months:lag,baseline_period:"2016–2022",association_period:"2023–2025",min_baseline_years:MIN_BASELINE,min_condition_months:MIN_GROUP,
        oni:{target_c:sample.oni_c,lagged_c:lagged,lagged_condition:phase(lagged)},districts:result};
}
async function getDistrictStress(query){
    const {month,lag_months}=validateQuery(query);
    const pool=require("../config/db");
    const client=await pool.connect();
    try{
        await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
        await client.query("SET LOCAL statement_timeout = '15000ms'");
        const {rows}=await client.query(`
            WITH baseline AS (
                SELECT district_name, EXTRACT(MONTH FROM month)::int AS calendar_month,
                    COUNT(*)::int AS n, AVG(groundwater_depth_m::double precision)::double precision AS mean_m,
                    STDDEV_SAMP(groundwater_depth_m::double precision)::double precision AS sd_m
                FROM regional.groundwater_model_monthly
                WHERE month >= DATE '2016-01-01' AND month < DATE '2023-01-01'
                    AND groundwater_depth_m IS NOT NULL
                    AND groundwater_depth_m::double precision > '-Infinity'::double precision
                    AND groundwater_depth_m::double precision < 'Infinity'::double precision
                GROUP BY district_name,EXTRACT(MONTH FROM month)
            )
            SELECT s.district_name,s.month::text,s.actual_depth_m,
                h.predicted_depth_m AS historical_depth_m,p.predicted_depth_m AS enso_depth_m,
                e.oni_c,e.oni_lag_3m,e.oni_lag_6m,e.oni_lag_12m,
                COALESCE(b.n,0)::int AS baseline_count,b.mean_m AS baseline_mean_m,b.sd_m AS baseline_sd_m
            FROM analytics.climate_research_samples s
            JOIN analytics.climate_research_predictions h USING(snapshot_id,experiment_id,district_name,month)
            JOIN analytics.climate_research_predictions p USING(snapshot_id,experiment_id,district_name,month)
            JOIN analytics.climate_research_enso e USING(snapshot_id,month)
            LEFT JOIN baseline b ON b.district_name=s.district_name AND b.calendar_month=EXTRACT(MONTH FROM s.month)::int
            WHERE s.snapshot_id=$1 AND s.experiment_id=$2
                AND h.model_key='xgboost_historical' AND p.model_key='xgboost_enso'
            ORDER BY s.district_name,s.month LIMIT 1189
        `,[SNAPSHOT,EXPERIMENT]);
        requireData(rows.length===1188);
        const data=summarize(rows,month,lag_months);
        const {rows:geo}=await client.query(`
            SELECT district_name,latitude::double precision,longitude::double precision,source,boundary_license,boundary_reference_year,
                ST_AsGeoJSON(ST_ForcePolygonCCW(ST_SimplifyPreserveTopology(geom,0.001)),6,0)::json AS geometry
            FROM regional.districts ORDER BY district_name LIMIT 34
        `);
        requireData(geo.length<=33&&new Set(geo.map(r=>r.district_name)).size===geo.length&&
            geo.every(r=>data.districts.some(d=>d.district_name===r.district_name)&&
                r.geometry&&["Polygon","MultiPolygon"].includes(r.geometry.type)&&Array.isArray(r.geometry.coordinates)));
        await client.query("COMMIT");
        return {metadata:{data_mode:"RETROSPECTIVE_GROUNDWATER_SCREENING",forecast_horizon_months:1,
            available_supply_estimated:false,causal_effect_estimated:false,physical_control_enabled:false},
            ...data,geometry:geo.map(({district_name,geometry,latitude,longitude,source,boundary_license,boundary_reference_year})=>({
                type:"Feature",geometry,properties:{district_name,latitude,longitude,source,boundary_license,boundary_reference_year}
            }))};
    }catch(e){try{await client.query("ROLLBACK");}catch{}throw e;}finally{client.release();}
}
module.exports={getDistrictStress,validateQuery,summarize,score,category,phase};
