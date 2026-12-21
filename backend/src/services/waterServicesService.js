const pool = require("../config/db");
const AppError = require("../utils/AppError");

const ROLES = ["citizen", "admin", "municipality_officer"];
const MANAGERS = ["admin", "municipality_officer"];
const CATEGORIES = ["maintenance","service_update","conservation","general"];
const ACTIONS = ["districts","information","notices","publish","withdraw"];
const MUTATIONS = ["publish","withdraw"];
const id = value => typeof value === "string" && /^[1-9]\d{0,18}$/.test(value) &&
    BigInt(value) <= 9223372036854775807n;
const fail = (message,status,code) => { throw new AppError(message,status,code); };
const invalid = message => fail(message,400,"INVALID_WATER_SERVICE_REQUEST");
function object(value,allowed,required=[]) {
    if (!value || typeof value !== "object" || Array.isArray(value) ||
        ![null,Object.prototype].includes(Object.getPrototypeOf(value)) ||
        Reflect.ownKeys(value).some(key=>!allowed.includes(key)) ||
        required.some(key=>!Object.hasOwn(value,key))) invalid("Unexpected or missing request fields");
}
function text(value,label,max,multiline=false) {
    if (typeof value!=="string" || value.length>max || !value.trim() ||
        Array.from(value).some(c=>{const n=c.charCodeAt(0);return (n<32 && !(multiline&&[9,10,13].includes(n)))||(n>=127&&n<=159);}))
        invalid("Invalid "+label);
    return value.trim();
}
function validate(action,raw={}) {
    if (!ACTIONS.includes(action)) throw new Error("Unknown water service action");
    object(raw,["query","body","id"]);
    const q=raw.query===undefined?{}:raw.query, b=raw.body===undefined?{}:raw.body;
    if (action==="withdraw" ? !id(raw.id) : Object.hasOwn(raw,"id")) invalid("Invalid notice identifier");
    if (action==="information" || action==="notices") {
        object(q,action==="notices"?["district_name","limit","before_id"]:["district_name"],["district_name"]);
        object(b,[]);
        const district=text(q.district_name,"district",120);
        const limit=q.limit===undefined?20:Number(q.limit);
        if (q.limit!==undefined&&(typeof q.limit!=="string"||!/^[1-9][0-9]?$/.test(q.limit)||limit>50)) invalid("Invalid page size");
        if (q.before_id!==undefined&&!id(q.before_id)) invalid("Invalid notice cursor");
        return {district,limit,beforeId:q.before_id??null};
    }
    object(q,[]);
    if (action==="publish") {
        object(b,["district_name","category","title","message","duration_hours"],["district_name","category","title","message","duration_hours"]);
        if (!CATEGORIES.includes(b.category)) invalid("Invalid notice category");
        if (!Number.isInteger(b.duration_hours)||b.duration_hours<1||b.duration_hours>720) invalid("Invalid notice duration");
        return {district:text(b.district_name,"district",120),category:b.category,title:text(b.title,"title",120),
            message:text(b.message,"message",1000,true),duration:b.duration_hours};
    }
    if (action==="withdraw") {
        object(b,["reason"],["reason"]);
        return {id:raw.id,reason:text(b.reason,"withdrawal reason",500,true)};
    }
    object(b,[]);
    return {};
}
const COLUMNS = `n.notice_id::text,n.district_name,n.category,n.title,n.message,
    n.published_at,n.expires_at,
    CASE WHEN n.withdrawn_at IS NOT NULL THEN 'withdrawn'
         WHEN n.expires_at<=now() THEN 'expired' ELSE 'active' END AS status`;

async function actorFor(client,identity,action) {
    if (!identity || !id(String(identity.user_id)) || !Number.isSafeInteger(identity.token_version))
        fail("Authentication required",401,"AUTHENTICATION_REQUIRED");
    const write=MUTATIONS.includes(action);
    const {rows}=await client.query(`SELECT user_id::text,role_code,token_version
        FROM auth.users WHERE user_id=$1 AND active IS TRUE ${write?"FOR SHARE":""}`,[String(identity.user_id)]);
    const actor=rows[0];
    if (!actor || actor.role_code!==identity.role_code || actor.token_version!==identity.token_version)
        fail("Session is no longer valid",401,"TOKEN_REVOKED");
    if (!ROLES.includes(actor.role_code)||(write&&!MANAGERS.includes(actor.role_code)))
        fail("Access denied",403,"FORBIDDEN");
    if (actor.role_code==="municipality_officer") {
        const result=await client.query(`SELECT district_name FROM auth.staff_jurisdictions
            WHERE user_id=$1 AND role_code='municipality_officer' ${write?"FOR SHARE":""}`,[actor.user_id]);
        actor.district=result.rows[0]?.district_name??null;
    }
    return actor;
}
async function permittedDistrict(client,actor,district) {
    if (actor.role_code==="municipality_officer" && actor.district!==district)
        fail("Choose your confirmed service district",403,"DISTRICT_ACCESS_DENIED");
    const {rowCount}=await client.query("SELECT 1 FROM regional.district_catalogue WHERE district_name=$1",[district]);
    if (!rowCount) fail("District not found",404,"DISTRICT_NOT_FOUND");
}
async function audit(client,actor,action,noticeId,district,requestId) {
    await client.query(`INSERT INTO operations.audit_log(actor_user_id,action,entity_type,entity_id,details)
        VALUES($1,$2,'water_notice',$3,$4::jsonb)`,[actor.user_id,action,noticeId,
        JSON.stringify({district_name:district,request_id:typeof requestId==="string"?requestId:null})]);
}
async function readNotice(client,noticeId) {
    const {rows}=await client.query(`SELECT ${COLUMNS} FROM citizen.water_notices n WHERE n.notice_id=$1`,[noticeId]);
    return rows[0];
}
async function executeInTransaction(client,identity,action,raw,requestId) {
    const input=validate(action,raw),actor=await actorFor(client,identity,action);
    if (action==="districts") {
        const officer=actor.role_code==="municipality_officer";
        const {rows}=await client.query(`SELECT district_name FROM regional.district_catalogue
            WHERE ($1::boolean IS FALSE OR district_name=$2) ORDER BY district_name`,[officer,actor.district??null]);
        return {districts:rows.map(r=>r.district_name)};
    }
    if (action==="withdraw") {
        const {rows}=await client.query(`SELECT district_name,withdrawn_at,expires_at>now() AS unexpired
            FROM citizen.water_notices WHERE notice_id=$1 FOR UPDATE`,[input.id]);
        const row=rows[0];
        if (!row || (actor.role_code==="municipality_officer"&&actor.district!==row.district_name))
            fail("Notice not found",404,"NOTICE_NOT_FOUND");
        if (row.withdrawn_at!==null||!row.unexpired) fail("Only active notices may be withdrawn",409,"NOTICE_NOT_ACTIVE");
        await client.query(`UPDATE citizen.water_notices SET withdrawn_by=$2,withdrawn_at=GREATEST(now(),published_at),
            withdrawal_reason=$3 WHERE notice_id=$1`,[input.id,actor.user_id,input.reason]);
        await audit(client,actor,"WATER_NOTICE_WITHDRAWN",input.id,row.district_name,requestId);
        return readNotice(client,input.id);
    }
    await permittedDistrict(client,actor,input.district);
    if (action==="information") {
        // Latest available month per dataset source, never mapped to a household or network zone.
        const groundwater=await client.query(`SELECT DISTINCT ON (source) source,month::text AS month,
            CASE WHEN mean_groundwater_depth_m BETWEEN -1e308 AND 1e308 THEN mean_groundwater_depth_m::double precision END AS mean_groundwater_depth_m,
            well_count::int,observation_count::int
            FROM regional.groundwater_monthly WHERE district_name=$1
            ORDER BY source,month DESC LIMIT 21`,[input.district]);
        const rainfall=await client.query(`SELECT DISTINCT ON (source) source,month::text AS month,
            CASE WHEN precipitation_total_mm BETWEEN 0 AND 1e308 THEN precipitation_total_mm::double precision END AS precipitation_total_mm,
            CASE WHEN coverage_pct BETWEEN 0 AND 100 THEN coverage_pct::double precision END AS coverage_pct
            FROM regional.climate_monthly WHERE district_name=$1
            ORDER BY source,month DESC LIMIT 21`,[input.district]);
        if (groundwater.rows.length>20||rainfall.rows.length>20) fail("Too many source records",500,"WATER_SOURCE_LIMIT");
        return {district_name:input.district,data_mode:"HISTORICAL_REGIONAL_DATA",live_supply_available:false,
            groundwater:groundwater.rows,rainfall:rainfall.rows};
    }
    if (action==="notices") {
        const citizen=actor.role_code==="citizen";
        const {rows}=await client.query(`SELECT ${COLUMNS} FROM citizen.water_notices n
            WHERE n.district_name=$1 AND ($2::bigint IS NULL OR n.notice_id<$2)
            AND (NOT $3::boolean OR (n.withdrawn_at IS NULL AND n.expires_at>now()))
            ORDER BY n.notice_id DESC LIMIT $4`,[input.district,input.beforeId,citizen,input.limit+1]);
        const items=rows.slice(0,input.limit);
        return {district_name:input.district,items,next_before_id:rows.length>input.limit?items.at(-1).notice_id:null};
    }
    const {rows}=await client.query(`INSERT INTO citizen.water_notices
        (district_name,category,title,message,published_by,expires_at)
        VALUES($1,$2,$3,$4,$5,now()+make_interval(hours=>$6::int)) RETURNING notice_id::text`,
        [input.district,input.category,input.title,input.message,actor.user_id,input.duration]);
    const noticeId=rows[0].notice_id;
    await audit(client,actor,"WATER_NOTICE_PUBLISHED",noticeId,input.district,requestId);
    return readNotice(client,noticeId);
}

async function execute(identity,action,raw,requestId) {
    const client=await pool.connect();
    try {
        await client.query(MUTATIONS.includes(action)?"BEGIN":"BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
        await client.query("SET LOCAL statement_timeout='10000ms'");
        await client.query("SET LOCAL lock_timeout='5000ms'");
        const result=await executeInTransaction(client,identity,action,raw,requestId);
        await client.query("COMMIT"); return result;
    } catch(e) {try{await client.query("ROLLBACK");}catch{} throw e;}
    finally{client.release();}
}
module.exports={execute,executeInTransaction,validate};