const pool = require("../config/db");
const AppError = require("../utils/AppError");
const COMPLAINT_STATES = ["submitted","under_review","assigned","in_progress","closed"];
const WORK_STATES = ["pending","assigned","in_progress","completed","cancelled"];
const CATEGORIES = ["no_water","low_pressure","water_quality","irregular_supply","visible_leakage","other"];
const WORK_TYPES = ["inspection","preventive","corrective"];
const MODEL_STATES = ["routine_monitoring","engineering_review_required","structural_dependency","service_critical"];
const fail = (m,s,c) => { throw new AppError(m,s,c); };
const bad = () => fail("Invalid report filters",400,"INVALID_REPORT_FILTERS");
const invalidData = () => fail("Report totals could not be reconciled",500,"REPORT_DATA_ERROR");
const fields = (v,allowed) => v && typeof v==="object" && !Array.isArray(v) &&
    [null,Object.prototype].includes(Object.getPrototypeOf(v)) && Reflect.ownKeys(v).every(k=>allowed.includes(k));
const clean = v => typeof v==="string" && v.length>0 && v.length<=120 && v===v.trim() &&
    !Array.from(v).some(c=>c.charCodeAt(0)<32||c.charCodeAt(0)===127);
const id = v => typeof v==="string" && /^[1-9]\d{0,18}$/.test(v) && BigInt(v)<=9223372036854775807n;
const day = v => typeof v==="string" && /^20\d{2}-\d{2}-\d{2}$/.test(v) &&
    Number.isFinite(Date.parse(v+"T00:00:00Z")) && new Date(v+"T00:00:00Z").toISOString().slice(0,10)===v;
function validate(action,raw={}){
    if(!["catalogue","summary"].includes(action)||!fields(raw,["query","body"])||
        (raw.body!==undefined&&!fields(raw.body,[])))bad();
    const q=raw.query===undefined?{}:raw.query;
    if(!fields(q,action==="catalogue"?[]:["start_date","end_date","district_name"]))bad();
    if(action==="catalogue")return {};
    if(!day(q.start_date)||!day(q.end_date))bad();
    const days=(Date.parse(q.end_date)-Date.parse(q.start_date))/86400000+1;
    if(days<1||days>366||(q.district_name!==undefined&&!clean(q.district_name)))bad();
    return {start_date:q.start_date,end_date:q.end_date,district_name:q.district_name??null};
}
function count(v){
    if(typeof v!=="string"||!/^\d+$/.test(v))invalidData();
    const n=Number(v);
    if(!Number.isSafeInteger(n)||n<0)invalidData();
    return n;
}
function add(a,b){
    const n=a+b;
    if(!Number.isSafeInteger(n)||n<0)invalidData();
    return n;
}
const zeros=keys=>Object.fromEntries(keys.map(k=>[k,0]));
function monthsBetween(start,end){
    const result=[],d=new Date(start.slice(0,7)+"-01T00:00:00Z");
    while(d.toISOString().slice(0,7)<=end.slice(0,7)){
        result.push(d.toISOString().slice(0,7));
        d.setUTCMonth(d.getUTCMonth()+1);
    }
    return result;
}
async function actorFor(client,identity){
    if(!identity||!id(String(identity.user_id))||!Number.isSafeInteger(identity.token_version))
        fail("Authentication required",401,"AUTHENTICATION_REQUIRED");
    const actor=(await client.query(`SELECT user_id::text,role_code,token_version FROM auth.users
        WHERE user_id=$1 AND active IS TRUE`,[String(identity.user_id)])).rows[0];
    if(!actor||actor.role_code!==identity.role_code||actor.token_version!==identity.token_version)
        fail("Session is no longer valid",401,"TOKEN_REVOKED");
    if(!["admin","municipality_officer"].includes(actor.role_code))fail("Reporting access is restricted",403,"ACCESS_DENIED");
    const district=actor.role_code==="municipality_officer"?(await client.query(
        `SELECT district_name FROM auth.staff_jurisdictions WHERE user_id=$1 AND role_code=$2`,
        [actor.user_id,actor.role_code])).rows[0]?.district_name??null:null;
    return {...actor,district};
}
async function catalogue(client,actor){
    const districts=(await client.query(`SELECT district_name FROM regional.district_catalogue
        WHERE ($1::boolean IS TRUE OR district_name=$2::text) ORDER BY district_name LIMIT 101`,
        [actor.role_code==="admin",actor.district])).rows.map(r=>r.district_name);
    if(districts.length>100||!districts.every(clean))invalidData();
    return {role_code:actor.role_code,confirmed_district:actor.district,districts};
}
async function records(client,kind,period){
    // Identifiers and grouping fields are static server constants.
    const spec=kind==="complaints"
        ?{table:"citizen.complaints",type:"category",states:COMPLAINT_STATES,types:CATEGORIES}
        :{table:"operations.work_orders",type:"work_type",states:WORK_STATES,types:WORK_TYPES};
    const {rows}=await client.query(`SELECT district_name,to_char(created_at AT TIME ZONE 'Asia/Kolkata','YYYY-MM') AS month,
        status,${spec.type} AS record_type,COUNT(*)::text AS n FROM ${spec.table}
        WHERE is_demonstration IS TRUE
          AND created_at >= ($1::date::timestamp AT TIME ZONE 'Asia/Kolkata')
          AND created_at < (($2::date+1)::timestamp AT TIME ZONE 'Asia/Kolkata')
          AND ($3::text IS NULL OR district_name=$3)
        GROUP BY district_name,month,status,record_type ORDER BY district_name NULLS LAST,month,status,record_type`,
        [period.start_date,period.end_date,period.district_name]);
    const statuses=zeros(spec.states),types=zeros(spec.types);
    const monthly=new Map(monthsBetween(period.start_date,period.end_date).map(m=>[m,0])),districts=new Map();
    let total=0;
    for(const r of rows){
        if(!Object.hasOwn(statuses,r.status)||!Object.hasOwn(types,r.record_type)||!monthly.has(r.month)||
            (r.district_name!==null&&!clean(r.district_name)))invalidData();
        const n=count(r.n);
        total=add(total,n);statuses[r.status]=add(statuses[r.status],n);types[r.record_type]=add(types[r.record_type],n);
        monthly.set(r.month,add(monthly.get(r.month),n));
        districts.set(r.district_name,add(districts.get(r.district_name)??0,n));
    }
    return {total,statuses,types,monthly:[...monthly].map(([month,count])=>({month,count})),districts};
}
async function modelSummary(client){
    const {rows}=await client.query(`WITH latest AS (
        SELECT r.network_id,MAX(r.assessment_date) AS assessment_date
        FROM analytics.pipeline_risk r JOIN network.networks n USING(network_id)
        WHERE n.is_synthetic IS TRUE GROUP BY r.network_id
    )
    SELECT r.network_id,r.assessment_date::text AS assessment_date,COUNT(*)::text AS assessed_pipes,
        COUNT(*) FILTER(WHERE r.maintenance_category='ROUTINE_MONITORING')::text AS routine_monitoring,
        COUNT(*) FILTER(WHERE r.maintenance_category='ENGINEERING_REVIEW_REQUIRED')::text AS engineering_review_required,
        COUNT(*) FILTER(WHERE r.maintenance_category='STRUCTURAL_DEPENDENCY')::text AS structural_dependency,
        COUNT(*) FILTER(WHERE r.maintenance_category='SERVICE_CRITICAL')::text AS service_critical
    FROM analytics.pipeline_risk r JOIN latest l USING(network_id,assessment_date)
    GROUP BY r.network_id,r.assessment_date ORDER BY r.network_id LIMIT 101`);
    if(rows.length>100)invalidData();
    return rows.map(({network_id,assessment_date,...vals})=>{
        const result=Object.fromEntries(Object.entries(vals).map(([k,v])=>[k,count(v)]));
        if(!clean(network_id)||!day(assessment_date)||
          MODEL_STATES.reduce((a,k)=>add(a,result[k]),0)!==result.assessed_pipes)invalidData();
        return {network_id,assessment_date,...result};
    });
}
async function executeInTransaction(client,identity,action,raw={}){
    const filters=validate(action,raw),actor=await actorFor(client,identity),cat=await catalogue(client,actor);
    if(action==="catalogue")return cat;
    if(actor.role_code==="municipality_officer"){
        if(!actor.district)fail("A confirmed service district is required",403,"DISTRICT_NOT_CONFIRMED");
        if(filters.district_name!==null&&filters.district_name!==actor.district)
            fail("Reports are restricted to your service district",403,"DISTRICT_ACCESS_DENIED");
        filters.district_name=actor.district;
    }
    if(filters.district_name!==null&&!cat.districts.includes(filters.district_name))
        fail("District was not found",400,"INVALID_DISTRICT");
    const c=await records(client,"complaints",filters),w=await records(client,"work_orders",filters);
    const names=[...new Set([...c.districts.keys(),...w.districts.keys()])];
    if(names.length>101||names.some(n=>n!==null&&!cat.districts.includes(n)))invalidData();
    return {
        role_code:actor.role_code,as_of:(await client.query("SELECT now() AS as_of")).rows[0].as_of,
        scope:{district_name:filters.district_name,timezone:"Asia/Kolkata"},
        period:{start_date:filters.start_date,end_date:filters.end_date},
        complaints:{total:c.total,statuses:c.statuses,categories:c.types},
        work_orders:{total:w.total,statuses:w.statuses,work_types:w.types},
        monthly:c.monthly.map((r,i)=>({month:r.month,complaints:r.count,work_orders:w.monthly[i].count})),
        by_district:names.sort((a,b)=>a===null?1:b===null?-1:a.localeCompare(b,"en")).map(district_name=>({
            district_name,complaints:c.districts.get(district_name)??0,work_orders:w.districts.get(district_name)??0
        })),
        pipeline_assessments:actor.role_code==="admin"?await modelSummary(client):null
    };
}
async function execute(identity,action,raw={}){
    validate(action,raw);
    const client=await pool.connect();
    try{
        await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
        await client.query("SET LOCAL statement_timeout='10000ms'");
        await client.query("SET LOCAL lock_timeout='5000ms'");
        const result=await executeInTransaction(client,identity,action,raw);
        await client.query("COMMIT");
        return result;
    }catch(e){try{await client.query("ROLLBACK");}catch{}throw e;}
    finally{client.release();}
}
module.exports={execute,executeInTransaction,validate};