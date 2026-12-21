const pool = require("../config/db");
const AppError = require("../utils/AppError");
const { verifyComplaintLocation } = require("../utils/complaintLocation");
const { validateOperation, MUTATIONS } = require("../utils/operationsValidation");

const REVIEWERS = ["admin", "municipality_officer"];
const STAFF = [...REVIEWERS, "field_engineer"];
const ALL = [...STAFF, "citizen"];
const PERMISSIONS = Object.freeze({
    catalogue: ALL, listComplaints: ALL, getComplaint: ALL,
    submitComplaint: ["citizen"], routeComplaint: ["admin"], reviewComplaint: REVIEWERS,
    assignComplaint: REVIEWERS, closeComplaint: REVIEWERS,
    listWorkOrders: STAFF, getWorkOrder: STAFF,
    createWorkOrder: REVIEWERS, startWorkOrder: ["field_engineer"],
    completeWorkOrder: ["field_engineer"]
});
const META = Object.freeze({
    is_demonstration: true, physical_control_enabled: false,
    real_world_validation: false, production_approved: false
});
const COMPLAINT_COLUMNS = `
    c.complaint_id::text AS complaint_id, c.network_id, c.zone_id, c.node_id,
    c.category, c.description, c.priority, c.status,
    c.created_at, c.updated_at, c.closed_at, c.is_demonstration, c.district_name, c.municipality
`;
const WORK_COLUMNS = `
    w.work_order_id::text AS work_order_id, w.network_id, w.pipe_id, w.title,
    w.description, w.work_type, w.priority, w.status, w.scheduled_at,
    w.completed_at, w.created_at, w.updated_at, w.is_demonstration, w.district_name, w.municipality
`;
function error(message, status, code) {
    throw new AppError(message, status, code);
}
function missing() { error("Record not found or not accessible", 404, "OPERATIONS_NOT_FOUND"); }
function invalid(message) { error(message, 400, "INVALID_OPERATIONS_REQUEST"); }
function conflict(message) { error(message, 409, "OPERATIONS_STATE_CONFLICT"); }

async function transaction(work, readOnly) {
    const client = await pool.connect();
    try {
        await client.query(readOnly ? "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY" : "BEGIN");
        await client.query("SET LOCAL statement_timeout = '10000ms'");
        await client.query("SET LOCAL lock_timeout = '5000ms'");
        const result = await work(client);
        await client.query("COMMIT");
        return result;
    } catch (e) {
        try { await client.query("ROLLBACK"); } catch { /* preserve original error */ }
        throw e;
    } finally { client.release(); }
}

async function authenticateActor(client, identity, action) {
    if (!identity || !/^[1-9]\d{0,18}$/.test(String(identity.user_id)) ||
        BigInt(identity.user_id) > 9223372036854775807n ||
        !ALL.includes(identity.role_code) || !Number.isSafeInteger(identity.token_version)) {
        error("Authentication is required", 401, "AUTHENTICATION_REQUIRED");
    }
    const { rows } = await client.query(`
        SELECT user_id::text, role_code, token_version FROM auth.users
        WHERE user_id = $1 AND active IS TRUE
        ${MUTATIONS.includes(action) ? "FOR SHARE" : ""}
    `, [String(identity.user_id)]);
    const actor = rows[0];
    if (!actor || actor.token_version !== identity.token_version ||
        actor.role_code !== identity.role_code) {
        error("Session is no longer valid", 401, "TOKEN_REVOKED");
    }
    if (!PERMISSIONS[action].includes(actor.role_code)) {
        error("Access denied", 403, "FORBIDDEN");
    }
    return actor;
}

// SQL predicates are fixed strings. Identity is always a bound parameter.
function complaintScope(actor, parameter) {
    if (actor.role_code === "admin") return "TRUE";
    if (actor.role_code === "municipality_officer") return districtScope("c", parameter);
    if (actor.role_code === "citizen") return `c.user_id = $${parameter}`;
    return `EXISTS (
        SELECT 1 FROM citizen.complaint_work_orders l
        JOIN operations.work_order_assignments a USING (work_order_id)
        WHERE l.complaint_id = c.complaint_id AND a.engineer_id = $${parameter}
    )`;
}
function workScope(actor, parameter) {
    if (actor.role_code === "admin") return "TRUE";
    if (actor.role_code === "municipality_officer") return districtScope("w", parameter);
    return `EXISTS (
        SELECT 1 FROM operations.work_order_assignments a
        WHERE a.work_order_id = w.work_order_id AND a.engineer_id = $${parameter}
    )`;
}
function districtScope(alias, parameter) {
    return `EXISTS (SELECT 1 FROM auth.staff_jurisdictions j
        WHERE j.user_id = $${parameter} AND j.role_code = 'municipality_officer'
        AND j.district_name = ${alias}.district_name)`;
}
function scopedParams(actor, parameters) {
    return actor.role_code === "admin" ? parameters : [...parameters, actor.user_id];
}

async function catalogue(client, actor) {
    const { rows: networks } = await client.query(`
        SELECT network_id FROM network.networks WHERE is_synthetic IS TRUE
        ORDER BY network_id LIMIT 101
    `);
    const { rows: zones } = await client.query(`
        SELECT z.network_id, z.zone_id FROM network.zones z
        JOIN network.networks n USING(network_id) WHERE n.is_synthetic IS TRUE
        ORDER BY z.network_id, z.zone_id LIMIT 1001
    `);
    const { rows: nodes } = await client.query(`
        SELECT x.network_id, x.zone_id, x.node_id FROM network.nodes x
        JOIN network.networks n USING(network_id)
        WHERE n.is_synthetic IS TRUE AND x.zone_id IS NOT NULL
        ORDER BY x.network_id, x.zone_id, x.node_id LIMIT 10001
    `);
    const pipes = REVIEWERS.includes(actor.role_code) ? (await client.query(`
        SELECT p.network_id, p.pipe_id FROM network.pipes p
        JOIN network.networks n USING(network_id) WHERE n.is_synthetic IS TRUE
        ORDER BY p.network_id, p.pipe_id LIMIT 10001
    `)).rows : [];
    const districts = (await client.query(
        "SELECT district_name FROM regional.district_catalogue ORDER BY district_name"
    )).rows;
    const serviceDistrict = actor.role_code === "municipality_officer" ?
        (await client.query(`SELECT district_name FROM auth.staff_jurisdictions
            WHERE user_id = $1 AND role_code = 'municipality_officer'`, [actor.user_id])).rows[0]?.district_name ?? null : null;
    const eligibleStaff = REVIEWERS.includes(actor.role_code) ? (await client.query(`
        SELECT u.user_id::text, u.first_name, u.last_name, u.role_code, j.district_name
        FROM auth.users u JOIN auth.staff_jurisdictions j
          ON j.user_id = u.user_id AND j.role_code = u.role_code
        WHERE u.active IS TRUE
          AND u.role_code IN ('field_engineer','municipality_officer')
          AND ($1::boolean OR (j.district_name = $2 AND u.role_code = 'field_engineer'))
        ORDER BY j.district_name, u.last_name, u.first_name, u.user_id LIMIT 2001
    `, [actor.role_code === "admin", serviceDistrict])).rows : [];
    const engineers = eligibleStaff.filter(u => u.role_code === "field_engineer");
    const officers = eligibleStaff.filter(u => u.role_code === "municipality_officer");
    if (networks.length > 100 || zones.length > 1000 || nodes.length > 10000 ||
        pipes.length > 10000 || eligibleStaff.length > 2000) {
        error("Operations catalogue exceeds supported coverage", 500, "OPERATIONS_LIMIT");
    }
    return { networks, zones, nodes, pipes, engineers, officers, districts,
        service_district: serviceDistrict };

}

async function listRecords(client, actor, input, complaints) {
    const table = complaints ? "citizen.complaints c" : "operations.work_orders w";
    const alias = complaints ? "c" : "w";
    const columns = complaints ? COMPLAINT_COLUMNS + (REVIEWERS.includes(actor.role_code)
        ? ", c.assigned_officer_id::text, c.officer_assigned_at"
        : ", NULL::text AS assigned_officer_id, NULL::timestamptz AS officer_assigned_at") : WORK_COLUMNS;
    const idColumn = complaints ? "complaint_id" : "work_order_id";
    const scope = (complaints ? complaintScope : workScope)(actor, 4);
    const params = scopedParams(actor, [input.status, input.limit, input.offset]);
    const { rows } = await client.query(`
        SELECT ${columns} FROM ${table}
        WHERE ${alias}.is_demonstration IS TRUE
        AND ($1::text IS NULL OR ${alias}.status = $1)
        AND ${scope}
        ORDER BY ${alias}.created_at DESC, ${alias}.${idColumn} DESC
        LIMIT $2 OFFSET $3
    `, params);
    const countScope = (complaints ? complaintScope : workScope)(actor, 2);
    const count = await client.query(`
        SELECT COUNT(*)::int AS total FROM ${table}
        WHERE ${alias}.is_demonstration IS TRUE
        AND ($1::text IS NULL OR ${alias}.status = $1)
        AND ${countScope}
    `, scopedParams(actor, [input.status]));
    return { rows, total: count.rows[0].total, limit: input.limit, offset: input.offset };
}

async function getComplaint(client, actor, id) {
    const { rows } = await client.query(`
        SELECT ${COMPLAINT_COLUMNS}, c.latitude, c.longitude,
        ${REVIEWERS.includes(actor.role_code) ? "c.assigned_officer_id::text, c.officer_assigned_at" :
            "NULL::text AS assigned_officer_id, NULL::timestamptz AS officer_assigned_at"}
        FROM citizen.complaints c WHERE c.complaint_id = $1
        AND c.is_demonstration IS TRUE AND ${complaintScope(actor, 2)}
    `, scopedParams(actor, [id]));
    if (!rows.length) missing();
    const history = (await client.query(`
        SELECT previous_status, new_status, changed_at
        ${actor.role_code === "citizen" ? "" : ", changed_by::text, remarks"}
        FROM citizen.complaint_status_history WHERE complaint_id = $1
        ORDER BY history_id LIMIT 1001
    `, [id])).rows;
    // Citizens receive progress only, not staff identities or internal work instructions.
    const linkedWork = actor.role_code === "citizen" ? [] : (await client.query(`
        SELECT w.work_order_id::text, w.title, w.status, w.pipe_id
        FROM citizen.complaint_work_orders l
        JOIN operations.work_orders w USING (work_order_id)
        WHERE l.complaint_id = $1 AND w.is_demonstration IS TRUE AND ${workScope(actor, 2)}
        ORDER BY w.work_order_id LIMIT 101
    `, scopedParams(actor, [id]))).rows;
    if (history.length > 1000 || linkedWork.length > 100) error("History exceeds supported coverage", 500, "OPERATIONS_LIMIT");
    return { complaint: rows[0], history, linked_work_orders: linkedWork };
}

async function getWorkOrder(client, actor, id) {
    const { rows } = await client.query(`
        SELECT ${WORK_COLUMNS} FROM operations.work_orders w
        WHERE w.work_order_id = $1 AND w.is_demonstration IS TRUE AND ${workScope(actor, 2)}
    `, scopedParams(actor, [id]));
    if (!rows.length) missing();
    const assignments = (await client.query(`
        SELECT a.engineer_id::text, u.first_name, u.last_name, a.assigned_at, a.ended_at
        FROM operations.work_order_assignments a JOIN auth.users u ON u.user_id = a.engineer_id
        WHERE a.work_order_id = $1
        ${REVIEWERS.includes(actor.role_code) ? "" : "AND a.engineer_id = $2"}
        ORDER BY a.assignment_id LIMIT 101
    `, REVIEWERS.includes(actor.role_code) ? [id] : [id, actor.user_id])).rows;
    const history = (await client.query(`
        SELECT previous_status, new_status, remarks, changed_at
        FROM operations.work_order_history WHERE work_order_id = $1
        ORDER BY history_id LIMIT 1001
    `, [id])).rows;
    const inspections = (await client.query(`
        SELECT inspection_id::text, findings, condition_assessment, follow_up_required, inspected_at
        FROM operations.inspections WHERE work_order_id = $1 ORDER BY inspection_id LIMIT 1001
    `, [id])).rows;
    const links = (await client.query(`
        SELECT complaint_id::text FROM citizen.complaint_work_orders
        WHERE work_order_id = $1 ORDER BY complaint_id LIMIT 101
    `, [id])).rows;
    if (assignments.length > 100 || history.length > 1000 || inspections.length > 1000 ||
        links.length > 100) error("Work history exceeds supported coverage", 500, "OPERATIONS_LIMIT");
    return { work_order: rows[0], assignments, history, inspections, linked_complaints: links };
}

async function audit(client, actor, action, type, id, details = {}) {
    await client.query(`
        INSERT INTO operations.audit_log(actor_user_id, action, entity_type, entity_id, details)
        VALUES ($1, $2, $3, $4, $5::jsonb)
    `, [actor.user_id, action, type, id, JSON.stringify(details)]);
}
async function complaintHistory(client, actor, id, previous, next, remarks) {
    await client.query(`
        INSERT INTO citizen.complaint_status_history
        (complaint_id, previous_status, new_status, changed_by, remarks)
        VALUES ($1, $2, $3, $4, $5)
    `, [id, previous, next, actor.user_id, remarks]);
    await audit(client, actor, "complaint_status_changed", "complaint", id, { previous, next });
}
async function workHistory(client, actor, id, previous, next, remarks) {
    await client.query(`
        INSERT INTO operations.work_order_history
        (work_order_id, previous_status, new_status, changed_by, remarks)
        VALUES ($1, $2, $3, $4, $5)
    `, [id, previous, next, actor.user_id, remarks]);
    await audit(client, actor, "work_order_status_changed", "work_order", id, { previous, next });
}
async function requireDistrict(client, district) {
    if (!(await client.query("SELECT 1 FROM regional.district_catalogue WHERE district_name = $1", [district])).rowCount)
        invalid("Unknown service district");
}
// Mutations hold a share lock on the actor's user row; jurisdiction changes
// through staffService take an exclusive lock on that same row.
async function requireReviewerDistrict(client, actor, district, assignedOfficer = null, requireAssignment = false) {
    if (actor.role_code === "admin") return;
    const confirmed = await client.query(`
        SELECT 1 FROM auth.staff_jurisdictions
        WHERE user_id = $1 AND role_code = 'municipality_officer' AND district_name = $2
        FOR SHARE
    `, [actor.user_id, district]);
    if (!confirmed.rowCount) missing();
    if (requireAssignment && assignedOfficer !== actor.user_id)
        error("Administrator must route this complaint to you before review or assignment", 403, "OFFICER_NOT_ASSIGNED");
}
async function requireEligibleStaff(client, userId, role, district) {
    if (!district) conflict("A confirmed service district is required for new assignments");
    const staff = await client.query(`
        SELECT 1 FROM auth.users u JOIN auth.staff_jurisdictions j
          ON j.user_id = u.user_id AND j.role_code = u.role_code
        WHERE u.user_id = $1 AND u.role_code = $2 AND u.active IS TRUE
          AND j.district_name = $3
        FOR SHARE OF u, j
    `, [userId, role, district]);
    if (!staff.rowCount) invalid(role === "field_engineer" ?
        "Select an active field engineer with a confirmed matching district" :
        "Select an active municipality officer with a confirmed matching district");
}
async function submitComplaint(client, actor, body) {
    await requireDistrict(client, body.district_name);
    await verifyComplaintLocation(client, body.district_name, body.latitude, body.longitude);
    const zone = await client.query(`
        SELECT 1 FROM network.zones z JOIN network.networks n USING(network_id)
        WHERE z.network_id = $1 AND z.zone_id = $2 AND n.is_synthetic IS TRUE
    `, [body.network_id, body.zone_id]);
    if (!zone.rowCount) invalid("Unknown demonstration network or zone");
    if (body.node_id !== null) {
        const node = await client.query(`
            SELECT 1 FROM network.nodes WHERE network_id = $1 AND zone_id = $2 AND node_id = $3
        `, [body.network_id, body.zone_id, body.node_id]);
        if (!node.rowCount) invalid("Node does not belong to the selected zone");
    }
    const { rows } = await client.query(`
        INSERT INTO citizen.complaints
        (user_id, network_id, zone_id, node_id, category, description, latitude, longitude, district_name, municipality)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING complaint_id::text
    `, [actor.user_id, body.network_id, body.zone_id, body.node_id, body.category,
        body.description, body.latitude, body.longitude, body.district_name, body.municipality]);
    const complaintId = rows[0].complaint_id;
    await complaintHistory(client, actor, complaintId, null, "submitted", null);
    return getComplaint(client, actor, complaintId);
}
async function lockComplaint(client, id) {
    const { rows } = await client.query(`
        SELECT complaint_id::text, network_id, zone_id, status, district_name, municipality, assigned_officer_id::text
        FROM citizen.complaints WHERE complaint_id = $1 AND is_demonstration IS TRUE FOR UPDATE
    `, [id]);
    if (!rows.length) missing();
    return rows[0];
}
async function routeComplaint(client, actor, id, body) {
    const complaint = await lockComplaint(client, id);
    if (complaint.status === "closed") conflict("Closed complaints cannot be routed");
    await requireEligibleStaff(client, body.officer_id, "municipality_officer", complaint.district_name);
    if (complaint.assigned_officer_id !== body.officer_id) {
        await client.query(`
            UPDATE citizen.complaints
            SET assigned_officer_id = $2, officer_assigned_at = now(), updated_at = now()
            WHERE complaint_id = $1
        `, [id, body.officer_id]);
        await audit(client, actor, "complaint_officer_routed", "complaint", id, {
            previous_officer_id: complaint.assigned_officer_id, officer_id: body.officer_id,
            district_name: complaint.district_name
        });
    }
    return getComplaint(client, actor, id);
}
async function reviewComplaint(client, actor, id, body) {
    const complaint = await lockComplaint(client, id);
    await requireReviewerDistrict(client, actor, complaint.district_name, complaint.assigned_officer_id, true);
    if (complaint.status !== "submitted") conflict("Only submitted complaints can be reviewed");
    await client.query(`
        UPDATE citizen.complaints SET status = 'under_review', priority = $2, updated_at = now()
        WHERE complaint_id = $1
    `, [id, body.priority]);
    await complaintHistory(client, actor, id, complaint.status, "under_review", body.remarks);
    return getComplaint(client, actor, id);
}
async function createAssignedWork(client, actor, networkId, body, district, municipality) {
    if (!district || !municipality) conflict("A service district is required for new work orders");
    await requireDistrict(client, district);
    await requireReviewerDistrict(client, actor, district);
    const pipe = await client.query(`
        SELECT 1 FROM network.pipes p JOIN network.networks n USING(network_id)
        WHERE p.network_id = $1 AND p.pipe_id = $2 AND n.is_synthetic IS TRUE
    `, [networkId, body.pipe_id]);
    if (!pipe.rowCount) invalid("Unknown demonstration pipeline");
    await requireEligibleStaff(client, body.engineer_id, "field_engineer", district);
    const { rows } = await client.query(`
        INSERT INTO operations.work_orders
        (network_id, pipe_id, title, description, work_type, priority, status, created_by, scheduled_at, district_name, municipality)
        VALUES ($1,$2,$3,$4,$5,$6,'assigned',$7,$8,$9,$10)
        RETURNING work_order_id::text
    `, [networkId, body.pipe_id, body.title, body.description, body.work_type,
        body.priority, actor.user_id, body.scheduled_at, district, municipality]);
    const id = rows[0].work_order_id;
    await client.query(`
        INSERT INTO operations.work_order_assignments(work_order_id, engineer_id, assigned_by)
        VALUES ($1,$2,$3)
    `, [id, body.engineer_id, actor.user_id]);
    await workHistory(client, actor, id, null, "assigned", null);
    await audit(client, actor, "work_order_assigned", "work_order", id, { engineer_id: body.engineer_id });
    return id;
}
async function assignComplaint(client, actor, id, body) {
    const complaint = await lockComplaint(client, id);
    await requireReviewerDistrict(client, actor, complaint.district_name, complaint.assigned_officer_id, true);
    if (complaint.status !== "under_review") conflict("Review the complaint before assigning");
    const existing = await client.query("SELECT 1 FROM citizen.complaint_work_orders WHERE complaint_id = $1", [id]);
    if (existing.rowCount) conflict("Complaint already has a work order");
    // Human selects the pipe; no model-derived or physical-control action occurs.
    const work = await createAssignedWork(client, actor, complaint.network_id, body, complaint.district_name, complaint.municipality);
    await client.query(`
        INSERT INTO citizen.complaint_work_orders(complaint_id, work_order_id, linked_by)
        VALUES ($1,$2,$3)
    `, [id, work, actor.user_id]);
    await client.query(`
        UPDATE citizen.complaints SET status = 'assigned', updated_at = now() WHERE complaint_id = $1
    `, [id]);
    await complaintHistory(client, actor, id, "under_review", "assigned", "Demonstration work order assigned");
    await audit(client, actor, "complaint_work_linked", "complaint", id, { work_order_id: work });
    return getComplaint(client, actor, id);
}
async function closeComplaint(client, actor, id, body) {
    const complaint = await lockComplaint(client, id);
    await requireReviewerDistrict(client, actor, complaint.district_name, complaint.assigned_officer_id, true);
    const { rows } = await client.query(`
        SELECT w.status FROM citizen.complaint_work_orders l
        JOIN operations.work_orders w USING(work_order_id) WHERE l.complaint_id = $1
    `, [id]);
    const closable = (complaint.status === "under_review" && rows.length === 0) ||
        (complaint.status === "in_progress" && rows.length > 0 && rows.every(w => w.status === "completed"));
    if (!closable) conflict("Complaint requires review or completion of linked work before closure");
    await client.query(`
        UPDATE citizen.complaints SET status = 'closed', closed_at = now(), updated_at = now()
        WHERE complaint_id = $1
    `, [id]);
    await complaintHistory(client, actor, id, complaint.status, "closed", body.remarks);
    return getComplaint(client, actor, id);
}
async function lockAssignedWork(client, actor, id) {
    const { rows } = await client.query(`
        SELECT w.work_order_id::text, w.status FROM operations.work_orders w
        JOIN operations.work_order_assignments a USING(work_order_id)
        WHERE w.work_order_id = $1 AND w.is_demonstration IS TRUE
        AND a.engineer_id = $2 AND a.ended_at IS NULL
        FOR UPDATE OF w, a
    `, [id, actor.user_id]);
    if (!rows.length) missing();
    return rows[0];
}
async function startWorkOrder(client, actor, id, body) {
    const work = await lockAssignedWork(client, actor, id);
    if (work.status !== "assigned") conflict("Only assigned work can be started");
    await client.query(`
        UPDATE operations.work_orders SET status = 'in_progress', updated_at = now()
        WHERE work_order_id = $1
    `, [id]);
    await workHistory(client, actor, id, "assigned", "in_progress", body.remarks);
    const { rows } = await client.query(`
        SELECT complaint_id::text FROM citizen.complaint_work_orders WHERE work_order_id = $1
    `, [id]);
    for (const linked of rows) {
        const changed = await client.query(`
            UPDATE citizen.complaints SET status = 'in_progress', updated_at = now()
            WHERE complaint_id = $1 AND status = 'assigned' AND is_demonstration IS TRUE
        `, [linked.complaint_id]);
        if (changed.rowCount !== 1) conflict("Linked complaint is in an inconsistent state");
        await complaintHistory(client, actor, linked.complaint_id, "assigned", "in_progress", null);
    }
    return getWorkOrder(client, actor, id);
}
async function completeWorkOrder(client, actor, id, body) {
    const work = await lockAssignedWork(client, actor, id);
    if (work.status !== "in_progress") conflict("Start the work before completing it");
    await client.query(`
        INSERT INTO operations.inspections
        (work_order_id, inspected_by, findings, condition_assessment, follow_up_required)
        VALUES ($1,$2,$3,$4,$5)
    `, [id, actor.user_id, body.findings, body.condition_assessment, body.follow_up_required]);
    await client.query(`
        UPDATE operations.work_orders SET status = 'completed', completed_at = now(), updated_at = now()
        WHERE work_order_id = $1
    `, [id]);
    await client.query(`
        UPDATE operations.work_order_assignments SET ended_at = now()
        WHERE work_order_id = $1 AND engineer_id = $2 AND ended_at IS NULL
    `, [id, actor.user_id]);
    await workHistory(client, actor, id, "in_progress", "completed", body.remarks);
    await audit(client, actor, "inspection_recorded", "work_order", id,
        { condition_assessment: body.condition_assessment, follow_up_required: body.follow_up_required });
    // Complaint remains in_progress until an authorized reviewer explicitly closes it.
    return getWorkOrder(client, actor, id);
}

// Caller must own an open database transaction. Exported for rollback-only integration tests.
async function executeInTransaction(client, identity, action, rawInput) {
    const input = validateOperation(action, rawInput);
    const actor = await authenticateActor(client, identity, action);
    let data;
    switch (action) {
        case "catalogue": data = await catalogue(client, actor); break;
        case "listComplaints": data = await listRecords(client, actor, input, true); break;
        case "getComplaint": data = await getComplaint(client, actor, input.id); break;
        case "submitComplaint": data = await submitComplaint(client, actor, input.body); break;
        case "routeComplaint": data = await routeComplaint(client, actor, input.id, input.body); break;
        case "reviewComplaint": data = await reviewComplaint(client, actor, input.id, input.body); break;
        case "assignComplaint": data = await assignComplaint(client, actor, input.id, input.body); break;
        case "closeComplaint": data = await closeComplaint(client, actor, input.id, input.body); break;
        case "listWorkOrders": data = await listRecords(client, actor, input, false); break;
        case "getWorkOrder": data = await getWorkOrder(client, actor, input.id); break;
        case "createWorkOrder": {
            const id = await createAssignedWork(client, actor, input.body.network_id, input.body, input.body.district_name, input.body.municipality);
            data = await getWorkOrder(client, actor, id);
            break;
        }
        case "startWorkOrder": data = await startWorkOrder(client, actor, input.id, input.body); break;
        case "completeWorkOrder": data = await completeWorkOrder(client, actor, input.id, input.body); break;
        default: throw new Error("Unknown operations action");
    }
    return { metadata: META, ...data };
}
async function execute(identity, action, input) {
    return transaction(client => executeInTransaction(client, identity, action, input), !MUTATIONS.includes(action));
}

module.exports = { execute, executeInTransaction };