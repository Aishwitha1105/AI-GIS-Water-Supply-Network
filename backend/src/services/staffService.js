const pool = require("../config/db");
const AppError = require("../utils/AppError");
const { STAFF_ROLES, MUTATIONS, validateStaffRequest } = require("../utils/staffValidation");

const ALL_ROLES = ["admin", "citizen", ...STAFF_ROLES];
const PERMISSIONS = Object.freeze({
    districts: ALL_ROLES,
    me: ALL_ROLES,
    apply: ["citizen"],
    applications: ["admin"],
    directory: ["admin"],
    review: ["admin"],
    assignJurisdiction: ["admin"],
    removalPreview: ["admin"],
    removeAccess: ["admin"]
});

const APPLICATION_COLUMNS = `
    a.application_id::text, a.user_id::text, a.requested_role,
    a.district_name, a.municipality, a.department, a.designation,
    a.status, a.submitted_at, a.reviewed_at, a.review_remarks,
    u.first_name, u.last_name, u.email,
    u.role_code AS current_role, u.active AS account_active
`;
const JURISDICTION_COLUMNS = `
    j.user_id::text, j.role_code, j.district_name, j.municipality,
    j.department, j.designation, j.confirmed_at
`;

function fail(message, status, code) {
    throw new AppError(message, status, code);
}
function missing() {
    fail("Staff record not found", 404, "STAFF_RECORD_NOT_FOUND");
}
function conflict(message) {
    fail(message, 409, "STAFF_STATE_CONFLICT");
}

async function authenticateActor(client, identity, action) {
    if (!identity || (typeof identity.user_id !== "string" && !(typeof identity.user_id === "number" && Number.isSafeInteger(identity.user_id))) ||
        !/^[1-9]\d{0,18}$/.test(String(identity.user_id)) ||
        BigInt(identity.user_id) > 9223372036854775807n ||
        !ALL_ROLES.includes(identity.role_code) || !Number.isSafeInteger(identity.token_version)) {
        fail("Authentication is required", 401, "AUTHENTICATION_REQUIRED");
    }

    // Serialize applications for each citizen. Other write requests lock the
    // acting administrator against concurrent account changes.
    const lock = action === "apply" ? "FOR UPDATE" : MUTATIONS.includes(action) ? "FOR SHARE" : "";
    const { rows } = await client.query(`
        SELECT user_id::text, role_code, token_version FROM auth.users
        WHERE user_id = $1 AND active IS TRUE ${lock}
    `, [String(identity.user_id)]);
    const actor = rows[0];
    if (!actor || actor.token_version !== identity.token_version ||
        actor.role_code !== identity.role_code) {
        fail("Session is no longer valid. Please sign in again.", 401, "TOKEN_REVOKED");
    }
    if (!PERMISSIONS[action].includes(actor.role_code)) fail("Access denied", 403, "FORBIDDEN");
    return actor;
}

async function requireDistrict(client, district) {
    const { rowCount } = await client.query(
        "SELECT 1 FROM regional.district_catalogue WHERE district_name = $1", [district]
    );
    if (rowCount !== 1) fail("Unknown district", 400, "UNKNOWN_DISTRICT");
}

async function audit(client, actor, action, type, id, details, requestId) {
    await client.query(`
        INSERT INTO operations.audit_log(actor_user_id, action, entity_type, entity_id, details)
        VALUES ($1,$2,$3,$4,$5::jsonb)
    `, [actor.user_id, action, type, String(id),
        JSON.stringify({ ...details, request_id: typeof requestId === "string" ? requestId : null })]);
}

async function getApplication(client, id) {
    const { rows } = await client.query(`
        SELECT ${APPLICATION_COLUMNS}
        FROM auth.staff_applications a JOIN auth.users u USING(user_id)
        WHERE a.application_id = $1
    `, [id]);
    if (!rows.length) missing();
    return rows[0];
}

async function getJurisdiction(client, userId) {
    const { rows } = await client.query(`
        SELECT ${JURISDICTION_COLUMNS}
        FROM auth.staff_jurisdictions j
        JOIN auth.users u ON u.user_id = j.user_id AND u.role_code = j.role_code
        WHERE j.user_id = $1
    `, [userId]);
    return rows[0] ?? null;
}

async function myProfile(client, actor) {
    const { rows } = await client.query(`
        SELECT ${APPLICATION_COLUMNS}
        FROM auth.staff_applications a JOIN auth.users u USING(user_id)
        WHERE a.user_id = $1 ORDER BY a.application_id DESC LIMIT 1
    `, [actor.user_id]);
    return { application: rows[0] ?? null, jurisdiction: await getJurisdiction(client, actor.user_id) };
}

async function apply(client, actor, body, requestId) {
    await requireDistrict(client, body.district_name);
    const pending = await client.query(`
        SELECT 1 FROM auth.staff_applications WHERE user_id = $1 AND status = 'pending'
    `, [actor.user_id]);
    if (pending.rowCount) conflict("You already have a pending staff application");
    const { rows } = await client.query(`
        INSERT INTO auth.staff_applications
            (user_id, requested_role, district_name, municipality, department, designation)
        VALUES ($1,$2,$3,$4,$5,$6) RETURNING application_id::text
    `, [actor.user_id, body.requested_role, body.district_name, body.municipality,
        body.department, body.designation]);
    const id = rows[0].application_id;
    await audit(client, actor, "STAFF_APPLICATION_SUBMITTED", "staff_application", id,
        { requested_role: body.requested_role, district_name: body.district_name }, requestId);
    return { application: await getApplication(client, id) };
}

async function assign(client, administrator, target, body, requestId) {
    await requireDistrict(client, body.district_name);
    const previous = await getJurisdiction(client, target.user_id);
    await client.query(`
        INSERT INTO auth.staff_jurisdictions
            (user_id, role_code, district_name, municipality, department, designation, confirmed_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7)
        ON CONFLICT(user_id) DO UPDATE SET
            role_code = EXCLUDED.role_code,
            district_name = EXCLUDED.district_name,
            municipality = EXCLUDED.municipality,
            department = EXCLUDED.department,
            designation = EXCLUDED.designation,
            confirmed_by = EXCLUDED.confirmed_by,
            confirmed_at = clock_timestamp()
    `, [target.user_id, target.role_code, body.district_name, body.municipality,
        body.department, body.designation, administrator.user_id]);
    await audit(client, administrator, "STAFF_JURISDICTION_CONFIRMED", "user", target.user_id, {
        role_code: target.role_code,
        previous_district: previous?.district_name ?? null,
        district_name: body.district_name
    }, requestId);
    return getJurisdiction(client, target.user_id);
}

async function review(client, administrator, input, requestId) {
    const { rows } = await client.query(`
        SELECT application_id::text, user_id::text, requested_role, district_name,
            municipality, department, designation, status
        FROM auth.staff_applications WHERE application_id = $1 FOR UPDATE
    `, [input.id]);
    const application = rows[0];
    if (!application) missing();
    if (application.status !== "pending") conflict("Only pending applications can be reviewed");
    const { rows: targets } = await client.query(`
        SELECT user_id::text, role_code, active FROM auth.users WHERE user_id = $1 FOR UPDATE
    `, [application.user_id]);
    const target = targets[0];
    if (!target || target.user_id === administrator.user_id) conflict("Application is not reviewable");
    let jurisdiction = null;
    if (input.body.decision === "approve") {
        if (!target.active || target.role_code !== "citizen") {
            conflict("Approval requires an active citizen account");
        }
        // Existing auth token versioning trigger revokes the citizen session.
        // Privilege change, district confirmation, review and audits are atomic.
        await client.query("UPDATE auth.users SET role_code = $2 WHERE user_id = $1",
            [target.user_id, application.requested_role]);
        jurisdiction = await assign(client, administrator,
            { ...target, role_code: application.requested_role }, application, requestId);
    }
    const status = input.body.decision === "approve" ? "approved" : "rejected";
    await client.query(`
        UPDATE auth.staff_applications
        SET status = $2, reviewed_by = $3, reviewed_at = clock_timestamp(), review_remarks = $4
        WHERE application_id = $1
    `, [input.id, status, administrator.user_id, input.body.remarks]);
    await audit(client, administrator, "STAFF_APPLICATION_" + status.toUpperCase(),
        "staff_application", input.id, {
            target_user_id: application.user_id, requested_role: application.requested_role,
            district_name: application.district_name
        }, requestId);
    return { application: await getApplication(client, input.id), jurisdiction };
}

async function assignJurisdiction(client, actor, input, requestId) {
    const { rows } = await client.query(`
        SELECT user_id::text, role_code, active FROM auth.users WHERE user_id = $1 FOR UPDATE
    `, [input.id]);
    const target = rows[0];
    if (!target) missing();
    if (!STAFF_ROLES.includes(target.role_code) || !target.active) {
        conflict("Jurisdiction requires an active municipality officer or field engineer");
    }
    const prior = await getJurisdiction(client, target.user_id);
    if (prior && prior.district_name !== input.body.district_name) {
        const open = await removalState(client, target.user_id);
        if (open.duties.length) fail("Transfer or complete open duties before changing service district", 409, "STAFF_HANDOVER_REQUIRED");
    }
    return { jurisdiction: await assign(client, actor, target, input.body, requestId) };
}

// Staff offboarding preserves accounts, complaint history and assignment history.
// Mutations lock the target account; operations assignment checks already take
// a share lock on the intended assignee's account before committing a new duty.
async function removalState(client, id, forUpdate = false) {
    const { rows: users } = await client.query(`
        SELECT user_id::text, role_code, active FROM auth.users
        WHERE user_id = $1 ${forUpdate ? "FOR UPDATE" : ""}
    `, [id]);
    const user = users[0];
    if (!user) missing();
    if (!STAFF_ROLES.includes(user.role_code)) conflict("Only staff access can be removed");
    const { rows: complaints } = await client.query(`
        SELECT complaint_id::text, district_name, status FROM citizen.complaints
        WHERE assigned_officer_id = $1 AND status <> 'closed'
        ORDER BY complaint_id LIMIT 501 ${forUpdate ? "FOR UPDATE" : ""}
    `, [id]);
    const { rows: work } = await client.query(`
        SELECT w.work_order_id::text, w.district_name, w.status
        FROM operations.work_order_assignments a
        JOIN operations.work_orders w USING(work_order_id)
        WHERE a.engineer_id = $1 AND a.ended_at IS NULL AND w.status NOT IN ('completed','cancelled')
        ORDER BY w.work_order_id LIMIT 501 ${forUpdate ? "FOR UPDATE OF a, w" : ""}
    `, [id]);
    if (complaints.length > 500 || work.length > 500)
        conflict("Too many open duties for one handover; resolve duties separately first");
    const duties = [...complaints, ...work];
    const distinct = [...new Set(duties.map(row => row.district_name))];
    const matchingRole = user.role_code === "municipality_officer" ? work.length === 0 : complaints.length === 0;
    const district = matchingRole && distinct.length === 1 && distinct[0] !== null ? distinct[0] : null;
    return { user, complaints, work, duties, district };
}
async function removalPreview(client, id) {
    const state = await removalState(client, id);
    const candidates = state.district === null ? [] : (await client.query(`
        SELECT u.user_id::text, u.first_name, u.last_name, j.district_name
        FROM auth.users u JOIN auth.staff_jurisdictions j
            ON j.user_id = u.user_id AND j.role_code = u.role_code
        WHERE u.user_id <> $1 AND u.role_code = $2 AND u.active IS TRUE
            AND j.district_name = $3 ORDER BY u.user_id LIMIT 501
    `, [id, state.user.role_code, state.district])).rows;
    if (candidates.length > 500) conflict("Too many eligible replacements for one handover");
    return {
        user_id: id, role_code: state.user.role_code, active: state.user.active,
        open_complaints: state.complaints, open_work_orders: state.work,
        replacement_district: state.district, replacement_candidates: candidates
    };
}
async function removeAccess(client, admin, input, requestId) {
    const id = input.id;
    const { reason, replacement_id: replacement } = input.body;
    const state = await removalState(client, id, true);
    if (state.duties.length) {
        if (!state.district) fail("Resolve duties with missing or different districts before removal", 409, "STAFF_HANDOVER_REQUIRED");
        if (!replacement || replacement === id) fail("Select an eligible replacement before removing staff access", 409, "STAFF_HANDOVER_REQUIRED");
        const eligible = await client.query(`
            SELECT 1 FROM auth.users u JOIN auth.staff_jurisdictions j
                ON j.user_id = u.user_id AND j.role_code = u.role_code
            WHERE u.user_id = $1 AND u.role_code = $2 AND u.active IS TRUE AND j.district_name = $3
            FOR SHARE OF u, j
        `, [replacement, state.user.role_code, state.district]);
        if (!eligible.rowCount) fail("Replacement must be active, have the same staff role and confirmed matching district", 409, "STAFF_HANDOVER_REQUIRED");

        for (const row of state.complaints) {
            await client.query(`UPDATE citizen.complaints SET assigned_officer_id = $2,
                officer_assigned_at = clock_timestamp(), updated_at = clock_timestamp()
                WHERE complaint_id = $1`, [row.complaint_id, replacement]);
            await audit(client, admin, "complaint_officer_routed", "complaint", row.complaint_id,
                { previous_officer_id: id, officer_id: replacement, district_name: row.district_name, reason }, requestId);
        }
        for (const row of state.work) {
            const ended = await client.query(`UPDATE operations.work_order_assignments
                SET ended_at = clock_timestamp() WHERE work_order_id = $1 AND engineer_id = $2 AND ended_at IS NULL`,
                [row.work_order_id, id]);
            if (ended.rowCount !== 1) conflict("Work assignment changed; refresh and retry");
            await client.query(`INSERT INTO operations.work_order_assignments
                (work_order_id, engineer_id, assigned_by, assigned_at)
                VALUES ($1,$2,$3,clock_timestamp())`, [row.work_order_id, replacement, admin.user_id]);
            await client.query("UPDATE operations.work_orders SET updated_at = clock_timestamp() WHERE work_order_id = $1",
                [row.work_order_id]);
            await audit(client, admin, "work_order_reassigned", "work_order", row.work_order_id,
                { previous_engineer_id: id, engineer_id: replacement, district_name: row.district_name, reason }, requestId);
        }
    } else if (replacement !== null) conflict("No replacement is required when there are no open duties");
    // The existing token-version and jurisdiction triggers revoke the old
    // role's session and remove its current district. Active status is unchanged.
    const changed = await client.query(`UPDATE auth.users SET role_code = 'citizen'
        WHERE user_id = $1 RETURNING user_id::text, role_code, active`, [id]);
    const user = changed.rows[0];
    await audit(client, admin, "STAFF_ACCESS_REMOVED", "user", id, {
        previous_role: state.user.role_code, new_role: user.role_code, reason,
        replacement_id: replacement, complaints_transferred: state.complaints.length,
        work_orders_transferred: state.work.length
    }, requestId);
    return { user_id: user.user_id, role_code: user.role_code, active: user.active,
        replacement_id: replacement, complaints_transferred: state.complaints.length,
        work_orders_transferred: state.work.length };
}

async function listApplications(client, input) {
    const params = [input.status, input.district_name, input.role];
    const from = `FROM auth.staff_applications a JOIN auth.users u USING(user_id)
        WHERE ($1::text IS NULL OR a.status = $1)
          AND ($2::text IS NULL OR a.district_name = $2)
          AND ($3::text IS NULL OR a.requested_role = $3)`;
    const count = await client.query("SELECT COUNT(*)::text AS total " + from, params);
    const { rows } = await client.query(`SELECT ${APPLICATION_COLUMNS} ${from}
        ORDER BY a.application_id DESC LIMIT $4 OFFSET $5`, [...params, input.limit, input.offset]);
    return page(rows, count.rows[0].total, input);
}

async function directory(client, input) {
    const params = [input.role, input.district_name, input.assignment];
    const from = `FROM auth.users u LEFT JOIN auth.staff_jurisdictions j
            ON j.user_id = u.user_id AND j.role_code = u.role_code
        WHERE u.role_code IN ('municipality_officer', 'field_engineer')
        AND ($1::text IS NULL OR u.role_code = $1)
        AND ($2::text IS NULL OR j.district_name = $2)
        AND ($3::text IS NULL OR ($3 = 'assigned' AND j.user_id IS NOT NULL)
            OR ($3 = 'unassigned' AND j.user_id IS NULL))`;
    const count = await client.query("SELECT COUNT(*)::text AS total " + from, params);
    const { rows } = await client.query(`
        SELECT u.user_id::text, u.first_name, u.last_name, u.email, u.role_code, u.active,
            j.district_name, j.municipality, j.department, j.designation, j.confirmed_at,
            (u.active AND j.user_id IS NOT NULL) AS jurisdiction_confirmed
        ${from} ORDER BY u.user_id DESC LIMIT $4 OFFSET $5
    `, [...params, input.limit, input.offset]);
    return page(rows, count.rows[0].total, input);
}

function page(rows, rawTotal, input) {
    const total = Number(rawTotal);
    if (!Number.isSafeInteger(total) || total < 0) fail("Invalid record count", 500, "STAFF_COUNT_ERROR");
    return { rows, total, limit: input.limit, offset: input.offset };
}

async function executeInTransaction(client, identity, action, raw, requestId = null) {
    const input = validateStaffRequest(action, raw);
    const actor = await authenticateActor(client, identity, action);
    switch (action) {
        case "districts": {
            const { rows } = await client.query(
                "SELECT district_name FROM regional.district_catalogue ORDER BY district_name"
            );
            return { districts: rows.map(row => row.district_name) };
        }
        case "me": return myProfile(client, actor);
        case "apply": return apply(client, actor, input.body, requestId);
        case "review": return review(client, actor, input, requestId);
        case "assignJurisdiction": return assignJurisdiction(client, actor, input, requestId);
        case "applications": return listApplications(client, input);
        case "directory": return directory(client, input);
        case "removalPreview": return removalPreview(client, input.id);
        case "removeAccess": return removeAccess(client, actor, input, requestId);
        default: throw new Error("Unknown action");
    }
}

async function execute(identity, action, raw, requestId = null) {
    const client = await pool.connect();
    try {
        await client.query(MUTATIONS.includes(action) ?
            "BEGIN" : "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
        await client.query("SET LOCAL statement_timeout = '10000ms'");
        await client.query("SET LOCAL lock_timeout = '5000ms'");
        const result = await executeInTransaction(client, identity, action, raw, requestId);
        await client.query("COMMIT");
        return result;
    } catch (error) {
        try { await client.query("ROLLBACK"); } catch { /* preserve original error */ }
        throw error;
    } finally { client.release(); }
}

module.exports = { execute, executeInTransaction };