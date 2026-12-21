const pool = require("../config/db");
const AppError = require("../utils/AppError");

const ROLES = ["admin","municipality_officer","field_engineer","citizen"];
const ACTIONS = ["list","markRead","markAllRead"];
const id = value => typeof value === "string" && /^[1-9]\d{0,18}$/.test(value) &&
    BigInt(value) <= 9223372036854775807n;
function invalid(message) { throw new AppError(message,400,"INVALID_NOTIFICATION_REQUEST"); }
function exact(value, allowed) {
    if (!value || typeof value !== "object" || Array.isArray(value) ||
        ![null,Object.prototype].includes(Object.getPrototypeOf(value)) ||
        Reflect.ownKeys(value).some(key=>!allowed.includes(key))) invalid("Unexpected notification parameters");
}
function validate(action, raw = {}) {
    if (!ACTIONS.includes(action)) throw new Error("Unknown notification action");
    exact(raw,["query","body","id"]);
    const query = raw.query === undefined ? {} : raw.query;
    exact(query,action === "list" ? ["limit","before_id"] : []);
    exact(raw.body === undefined ? {} : raw.body,[]);
    if (action === "markRead" ? !id(raw.id) : Object.hasOwn(raw,"id")) invalid("Invalid notification identifier");
    const limit = query.limit === undefined ? 20 : Number(query.limit);
    if (query.limit !== undefined && (typeof query.limit !== "string" ||
        !/^[1-9][0-9]?$/.test(query.limit) || limit > 50)) invalid("Invalid notification page size");
    if (query.before_id !== undefined && !id(query.before_id)) invalid("Invalid notification cursor");
    return { limit, beforeId: query.before_id ?? null, id:raw.id };
}
const COLUMNS = "n.notification_id::text,n.kind,n.reference_id::text,n.created_at,n.read_at";
// Owner-only access; scoped staff events become invisible when the role or district is lost.
const SCOPE = `n.recipient_user_id = $1 AND (
    n.audience_role IS NULL OR (n.audience_role = $2 AND
      (n.district_name IS NULL OR EXISTS (SELECT 1 FROM auth.staff_jurisdictions j
        WHERE j.user_id=$1 AND j.role_code=$2 AND j.district_name=n.district_name)))
)`;
async function executeInTransaction(client, identity, action, raw) {
    const input = validate(action,raw);
    if (!identity || !id(String(identity.user_id)) || !ROLES.includes(identity.role_code) ||
        !Number.isSafeInteger(identity.token_version)) throw new AppError("Authentication required",401,"AUTHENTICATION_REQUIRED");
    const result = await client.query(`SELECT user_id::text,role_code,token_version
        FROM auth.users WHERE user_id=$1 AND active IS TRUE ${action==="list"?"":"FOR SHARE"}`,
        [String(identity.user_id)]);
    const actor = result.rows[0];
    if (!actor || actor.role_code!==identity.role_code || actor.token_version!==identity.token_version)
        throw new AppError("Session is no longer valid",401,"TOKEN_REVOKED");
    const params=[actor.user_id,actor.role_code];
    if (action==="list") {
        const counts = await client.query(`SELECT COUNT(*) FILTER (WHERE n.read_at IS NULL)::text AS unread_count
            FROM auth.notifications n WHERE ${SCOPE}`,params);
        const unread = Number(counts.rows[0].unread_count);
        if (!Number.isSafeInteger(unread) || unread<0) throw new AppError("Invalid notification count",500,"NOTIFICATION_COUNT_ERROR");
        const {rows} = await client.query(`SELECT ${COLUMNS} FROM auth.notifications n
            WHERE ${SCOPE} AND ($3::bigint IS NULL OR n.notification_id < $3)
            ORDER BY n.notification_id DESC LIMIT $4`,[...params,input.beforeId,input.limit+1]);
        const hasMore=rows.length>input.limit;
        const items=rows.slice(0,input.limit);
        return { items, unread_count:unread, next_before_id:hasMore?items.at(-1).notification_id:null };
    }
    if (action==="markRead") {
        const {rows}=await client.query(`UPDATE auth.notifications n
            SET read_at=COALESCE(n.read_at,GREATEST(clock_timestamp(),n.created_at))
            WHERE ${SCOPE} AND n.notification_id=$3 RETURNING n.notification_id::text,n.read_at`,[...params,input.id]);
        if (!rows.length) throw new AppError("Notification not found",404,"NOTIFICATION_NOT_FOUND");
        return rows[0];
    }
    const changed=await client.query(`UPDATE auth.notifications n
        SET read_at=GREATEST(clock_timestamp(),n.created_at)
        WHERE ${SCOPE} AND n.read_at IS NULL`,params);
    return { updated_count:changed.rowCount };
}
async function execute(identity,action,raw) {
    const client=await pool.connect();
    try {
        await client.query(action==="list"?"BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY":"BEGIN");
        await client.query("SET LOCAL statement_timeout = '10000ms'");
        await client.query("SET LOCAL lock_timeout = '5000ms'");
        const result=await executeInTransaction(client,identity,action,raw);
        await client.query("COMMIT");
        return result;
    } catch(e) { try { await client.query("ROLLBACK"); } catch {} throw e; }
    finally { client.release(); }
}
module.exports={execute,executeInTransaction,validate};
