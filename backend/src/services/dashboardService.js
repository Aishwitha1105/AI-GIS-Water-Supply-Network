const pool = require("../config/db");
const AppError = require("../utils/AppError");

const ROLES=["admin","municipality_officer","field_engineer","citizen"];
const COMPLAINT_STATES=["submitted","under_review","assigned","in_progress","closed"];
const WORK_STATES=["pending","assigned","in_progress","completed","cancelled"];
const id=value=>typeof value==="string"&&/^[1-9]\d{0,18}$/.test(value)&&BigInt(value)<=9223372036854775807n;
const fail=(message,status,code)=>{throw new AppError(message,status,code);};
function validate(raw={}){
    if(!raw||typeof raw!=="object"||Array.isArray(raw)||
        ![null,Object.prototype].includes(Object.getPrototypeOf(raw))||
        Reflect.ownKeys(raw).some(key=>!["query","body"].includes(key)))
        fail("Unexpected dashboard parameters",400,"INVALID_DASHBOARD_REQUEST");
    for(const key of ["query","body"]){
        const value=raw[key];
        if(value!==undefined&&(!value||typeof value!=="object"||Array.isArray(value)||
            ![null,Object.prototype].includes(Object.getPrototypeOf(value))||Reflect.ownKeys(value).length!==0))
            fail("Dashboard selection is determined by the signed-in account",400,"INVALID_DASHBOARD_REQUEST");
    }
}
function count(value){
    const n=Number(value);
    if(!Number.isSafeInteger(n)||n<0)fail("Invalid dashboard count",500,"DASHBOARD_COUNT_ERROR");
    return n;
}
function counts(row){return Object.fromEntries(Object.entries(row).map(([key,value])=>[key,count(value)]));}
async function identityFor(client,identity){
    if(!identity||!id(String(identity.user_id))||!ROLES.includes(identity.role_code)||!Number.isSafeInteger(identity.token_version))
        fail("Authentication required",401,"AUTHENTICATION_REQUIRED");
    const {rows}=await client.query(`SELECT user_id::text,role_code,token_version FROM auth.users
        WHERE user_id=$1 AND active IS TRUE`,[String(identity.user_id)]);
    const actor=rows[0];
    if(!actor||actor.role_code!==identity.role_code||actor.token_version!==identity.token_version)
        fail("Session is no longer valid",401,"TOKEN_REVOKED");
    const staff=["municipality_officer","field_engineer"].includes(actor.role_code);
    const district=staff?(await client.query(`SELECT district_name FROM auth.staff_jurisdictions
        WHERE user_id=$1 AND role_code=$2`,[actor.user_id,actor.role_code])).rows[0]?.district_name??null:null;
    return {...actor,district};
}
function scopes(actor){
    switch(actor.role_code){
        case "admin":return {kind:"all_project_records",complaint:"TRUE",work:"TRUE",params:[]};
        case "municipality_officer":return {kind:"service_district",complaint:"c.district_name=$1",work:"w.district_name=$1",params:[actor.district]};
        case "field_engineer":return {
            kind:"assignment_history",params:[actor.user_id],
            complaint:`EXISTS (SELECT 1 FROM citizen.complaint_work_orders l
                JOIN operations.work_order_assignments a USING(work_order_id)
                WHERE l.complaint_id=c.complaint_id AND a.engineer_id=$1)`,
            work:`EXISTS (SELECT 1 FROM operations.work_order_assignments a
                WHERE a.work_order_id=w.work_order_id AND a.engineer_id=$1)`
        };
        default:return {kind:"own_complaints",complaint:"c.user_id=$1",work:null,params:[actor.user_id]};
    }
}
async function statusSummary(client,table,alias,predicate,params,states){
    // Table, alias, predicate and state strings are internal static constants only.
    const columns=states.map(state=>`COUNT(*) FILTER (WHERE ${alias}.status='${state}')::text AS ${state}`).join(",");
    const {rows}=await client.query(`SELECT COUNT(*)::text AS total,${columns}
        FROM ${table} ${alias} WHERE ${alias}.is_demonstration IS TRUE AND ${predicate}`,params);
    const result=counts(rows[0]);
    if(states.reduce((sum,state)=>sum+result[state],0)!==result.total)
        fail("Dashboard status totals do not reconcile",500,"DASHBOARD_COUNT_ERROR");
    return result;
}
async function networkSummary(client){
    const {rows}=await client.query(`SELECT
        (SELECT COUNT(*) FROM network.networks WHERE is_synthetic IS TRUE)::text AS networks,
        (SELECT COUNT(*) FROM network.zones x JOIN network.networks n USING(network_id) WHERE n.is_synthetic IS TRUE)::text AS zones,
        (SELECT COUNT(*) FROM network.nodes x JOIN network.networks n USING(network_id) WHERE n.is_synthetic IS TRUE)::text AS nodes,
        (SELECT COUNT(*) FROM network.pipes x JOIN network.networks n USING(network_id) WHERE n.is_synthetic IS TRUE)::text AS pipes,
        (SELECT COUNT(*) FROM network.tanks x JOIN network.networks n USING(network_id) WHERE n.is_synthetic IS TRUE)::text AS tanks,
        (SELECT COUNT(*) FROM network.pumps x JOIN network.networks n USING(network_id) WHERE n.is_synthetic IS TRUE)::text AS pumps`);
    return counts(rows[0]);
}
async function pipelineSummary(client){
    const {rows}=await client.query(`WITH latest AS (
        SELECT r.network_id,MAX(r.assessment_date) AS assessment_date
        FROM analytics.pipeline_risk r JOIN network.networks n USING(network_id)
        WHERE n.is_synthetic IS TRUE GROUP BY r.network_id
    )
    SELECT r.network_id,r.assessment_date::text,COUNT(*)::text AS assessed_pipes,
        COUNT(*) FILTER(WHERE r.maintenance_category='ROUTINE_MONITORING')::text AS routine_monitoring,
        COUNT(*) FILTER(WHERE r.maintenance_category='ENGINEERING_REVIEW_REQUIRED')::text AS engineering_review_required,
        COUNT(*) FILTER(WHERE r.maintenance_category='STRUCTURAL_DEPENDENCY')::text AS structural_dependency,
        COUNT(*) FILTER(WHERE r.maintenance_category='SERVICE_CRITICAL')::text AS service_critical
    FROM analytics.pipeline_risk r JOIN latest l USING(network_id,assessment_date)
    GROUP BY r.network_id,r.assessment_date ORDER BY r.network_id LIMIT 101`);
    if(rows.length>100)fail("Dashboard network limit exceeded",500,"DASHBOARD_COUNT_ERROR");
    return rows.map(({network_id,assessment_date,...rest})=>{
        const data=counts(rest);
        if(data.assessed_pipes!==data.routine_monitoring+data.engineering_review_required+data.structural_dependency+data.service_critical)
            fail("Pipeline assessment categories do not reconcile",500,"DASHBOARD_COUNT_ERROR");
        return {network_id,assessment_date,...data};
    });
}
async function accountsSummary(client){
    const {rows}=await client.query(`SELECT
        COUNT(*) FILTER(WHERE active AND role_code='citizen')::text AS active_citizens,
        COUNT(*) FILTER(WHERE active AND role_code IN ('municipality_officer','field_engineer'))::text AS active_staff,
        COUNT(*) FILTER(WHERE active AND role_code IN ('municipality_officer','field_engineer')
            AND NOT EXISTS(SELECT 1 FROM auth.staff_jurisdictions j WHERE j.user_id=u.user_id AND j.role_code=u.role_code))::text AS unassigned_staff,
        (SELECT COUNT(*) FROM auth.staff_applications WHERE status='pending')::text AS pending_applications
        FROM auth.users u`);
    return counts(rows[0]);
}
async function engineerSummary(client,actor){
    const {rows}=await client.query(`SELECT
        COUNT(*) FILTER(WHERE w.status='pending')::text AS pending,
        COUNT(*) FILTER(WHERE w.status='assigned')::text AS assigned,
        COUNT(*) FILTER(WHERE w.status='in_progress')::text AS in_progress,
        (SELECT COUNT(*) FROM operations.inspections i JOIN operations.work_orders x USING(work_order_id)
          WHERE i.inspected_by=$1 AND x.is_demonstration IS TRUE)::text AS inspections_recorded
        FROM operations.work_orders w JOIN operations.work_order_assignments a USING(work_order_id)
        WHERE a.engineer_id=$1 AND a.ended_at IS NULL AND w.is_demonstration IS TRUE
        AND w.status IN ('pending','assigned','in_progress')`,[actor.user_id]);
    return counts(rows[0]);
}
async function executeInTransaction(client,identity,raw){
    validate(raw);
    const actor=await identityFor(client,identity);
    const scope=scopes(actor);
    const officer=actor.role_code==="municipality_officer";
    const admin=actor.role_code==="admin";
    const engineer=actor.role_code==="field_engineer";
    const citizen=actor.role_code==="citizen";
    const available=!officer||actor.district!==null;
    const result={
        role_code:actor.role_code,
        as_of:(await client.query("SELECT now() AS as_of")).rows[0].as_of,
        scope:{kind:scope.kind,district_name:actor.district},
        complaints:null,work_orders:null,my_routed_open:null,
        current_assignments:null,accounts:null,active_notices:null,
        staff_application_status:null,network:null,pipeline_assessments:null,
        recent_complaints:[],recent_work_orders:[]
    };
    if(available){
        result.complaints=await statusSummary(client,"citizen.complaints","c",scope.complaint,scope.params,COMPLAINT_STATES);
        if(scope.work)result.work_orders=await statusSummary(client,"operations.work_orders","w",scope.work,scope.params,WORK_STATES);
        result.recent_complaints=(await client.query(`SELECT c.complaint_id::text,c.category,c.status,c.priority,c.updated_at
            FROM citizen.complaints c WHERE c.is_demonstration IS TRUE AND ${scope.complaint}
            ORDER BY c.updated_at DESC,c.complaint_id DESC LIMIT 5`,scope.params)).rows;
        if(scope.work)result.recent_work_orders=(await client.query(`SELECT w.work_order_id::text,w.work_type,w.status,w.updated_at
            FROM operations.work_orders w WHERE w.is_demonstration IS TRUE AND ${scope.work}
            ORDER BY w.updated_at DESC,w.work_order_id DESC LIMIT 5`,scope.params)).rows;
    }
    if(admin||officer&&available){
        const {rows}=await client.query(`SELECT COUNT(*)::text AS total FROM citizen.water_notices
            WHERE withdrawn_at IS NULL AND expires_at>now() AND ($1::text IS NULL OR district_name=$1)`,[actor.district]);
        result.active_notices=count(rows[0].total);
    }
    if(officer&&available){
        const {rows}=await client.query(`SELECT COUNT(*)::text AS total FROM citizen.complaints
            WHERE assigned_officer_id=$1 AND district_name=$2 AND status<>'closed' AND is_demonstration IS TRUE`,[actor.user_id,actor.district]);
        result.my_routed_open=count(rows[0].total);
    }
    if(admin)result.accounts=await accountsSummary(client);
    if(engineer)result.current_assignments=await engineerSummary(client,actor);
    if(!citizen)result.network=await networkSummary(client);
    if(admin||engineer)result.pipeline_assessments=await pipelineSummary(client);
    if(citizen){
        const {rows}=await client.query(`SELECT status FROM auth.staff_applications WHERE user_id=$1
            ORDER BY submitted_at DESC,application_id DESC LIMIT 1`,[actor.user_id]);
        result.staff_application_status=rows[0]?.status??null;
    }
    return result;
}
async function execute(identity,raw={}){
    const client=await pool.connect();
    try{
        await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
        await client.query("SET LOCAL statement_timeout='10000ms'");
        await client.query("SET LOCAL lock_timeout='5000ms'");
        const data=await executeInTransaction(client,identity,raw);
        await client.query("COMMIT");
        return data;
    }catch(e){try{await client.query("ROLLBACK");}catch{}throw e;}
    finally{client.release();}
}
module.exports={execute,executeInTransaction,validate};