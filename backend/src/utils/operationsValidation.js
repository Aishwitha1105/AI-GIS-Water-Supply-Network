const AppError = require("./AppError");

const CATEGORIES = ["no_water", "low_pressure", "water_quality", "irregular_supply", "visible_leakage", "other"];
const PRIORITIES = ["low", "medium", "high", "critical"];
const COMPLAINT_STATES = ["submitted", "under_review", "assigned", "in_progress", "closed"];
const WORK_STATES = ["pending", "assigned", "in_progress", "completed", "cancelled"];
const WORK_TYPES = ["inspection", "preventive", "corrective"];
const CONDITIONS = ["good", "fair", "poor", "critical", "unknown"];

function invalid(message) {
    throw new AppError(message, 400, "INVALID_OPERATIONS_REQUEST");
}
function object(value, required, optional = []) {
    if (!value || typeof value !== "object" || Array.isArray(value) ||
        ![null, Object.prototype].includes(Object.getPrototypeOf(value))) invalid("Expected an object");
    for (const key of Reflect.ownKeys(value)) {
        if (!required.includes(key) && !optional.includes(key)) invalid("Unexpected parameter");
    }
    for (const key of required) {
        if (!Object.hasOwn(value, key)) invalid("Missing " + key);
    }
    return value;
}
function id(value, name = "id") {
    if (typeof value !== "string" || !/^[1-9]\d{0,18}$/.test(value) ||
        BigInt(value) > 9223372036854775807n) invalid("Invalid " + name);
    return value;
}
function key(value, name) {
    if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,149}$/.test(value)) invalid("Invalid " + name);
    return value;
}
function text(value, name, max) {
    if (typeof value !== "string" || value.length > max ||
        /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/.test(value) ||
        !value.trim()) invalid("Invalid " + name);
    return value.trim();
}
function enumValue(value, allowed, name) {
    if (!allowed.includes(value)) invalid("Invalid " + name);
    return value;
}
function optionalText(value, name, max) {
    return value === undefined || value === null ? null : text(value, name, max);
}
function scalar(value, min, max, name) {
    if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) invalid("Invalid " + name);
    return value;
}
function queryInteger(value, max, name, fallback, min) {
    if (value === undefined) return fallback;
    if (typeof value !== "string" || !/^(0|[1-9]\d{0,6})$/.test(value)) invalid("Invalid " + name);
    const n = Number(value);
    if (n < min || n > max) invalid("Invalid " + name);
    return n;
}
function time(value) {
    if (value === undefined || value === null) return null;
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(value) ||
        value.startsWith("0000") || !Number.isFinite(Date.parse(value))) invalid("Invalid scheduled_at");
    const iso = new Date(value).toISOString();
    if (iso !== (value.length === 20 ? value.replace(/Z$/, ".000Z") : value)) invalid("Invalid scheduled_at");
    return iso;
}
function workInput(body, complaint) {
    const required = ["pipe_id", "title", "description", "work_type", "priority", "engineer_id"];
    if (!complaint) required.push("network_id", "district_name", "municipality");
    object(body, required, ["scheduled_at"]);
    return {
        ...(complaint ? {} : { network_id: key(body.network_id, "network_id"), district_name: text(body.district_name, "district_name", 120), municipality: text(body.municipality, "municipality", 120) }),
        pipe_id: key(body.pipe_id, "pipe_id"),
        title: text(body.title, "title", 150),
        description: text(body.description, "description", 2000),
        work_type: enumValue(body.work_type, WORK_TYPES, "work_type"),
        priority: enumValue(body.priority, PRIORITIES, "priority"),
        engineer_id: id(body.engineer_id, "engineer_id"),
        scheduled_at: time(body.scheduled_at)
    };
}
function validateBody(action, body) {
    switch (action) {
        case "submitComplaint": {
            object(body, ["network_id", "zone_id", "category", "description", "district_name", "municipality"], ["node_id", "latitude", "longitude"]);
            const latitude = body.latitude ?? null;
            const longitude = body.longitude ?? null;
            if ((latitude === null) !== (longitude === null)) invalid("Provide both coordinates or neither");
            return {
                network_id: key(body.network_id, "network_id"),
                zone_id: key(body.zone_id, "zone_id"),
                district_name: text(body.district_name, "district_name", 120),
                municipality: text(body.municipality, "municipality", 120),
                node_id: body.node_id == null ? null : key(body.node_id, "node_id"),
                category: enumValue(body.category, CATEGORIES, "category"),
                description: text(body.description, "description", 2000),
                latitude: latitude === null ? null : scalar(latitude, -90, 90, "latitude"),
                longitude: longitude === null ? null : scalar(longitude, -180, 180, "longitude")
            };
        }
        case "routeComplaint":
            object(body, ["officer_id"]);
            return { officer_id: id(body.officer_id, "officer_id") };
        case "reviewComplaint":
            object(body, ["priority", "remarks"]);
            return { priority: enumValue(body.priority, PRIORITIES, "priority"),
                remarks: text(body.remarks, "remarks", 1000) };
        case "closeComplaint":
            object(body, ["remarks"]);
            return { remarks: text(body.remarks, "remarks", 1000) };
        case "assignComplaint":
            return workInput(body, true);
        case "createWorkOrder":
            return workInput(body, false);
        case "startWorkOrder":
            object(body, [], ["remarks"]);
            return { remarks: optionalText(body.remarks, "remarks", 1000) };
        case "completeWorkOrder":
            object(body, ["findings", "condition_assessment", "follow_up_required"], ["remarks"]);
            if (typeof body.follow_up_required !== "boolean") invalid("Invalid follow_up_required");
            return {
                findings: text(body.findings, "findings", 2000),
                condition_assessment: enumValue(body.condition_assessment, CONDITIONS, "condition_assessment"),
                follow_up_required: body.follow_up_required,
                remarks: optionalText(body.remarks, "remarks", 1000)
            };
        default:
            object(body, []);
            return {};
    }
}
const MUTATIONS = [
    "submitComplaint", "routeComplaint", "reviewComplaint", "assignComplaint", "closeComplaint",
    "createWorkOrder", "startWorkOrder", "completeWorkOrder"
];
const ID_ACTIONS = [
    "getComplaint", "routeComplaint", "reviewComplaint", "assignComplaint", "closeComplaint",
    "getWorkOrder", "startWorkOrder", "completeWorkOrder"
];
const ACTIONS = ["catalogue", "listComplaints", "getComplaint", "listWorkOrders", "getWorkOrder", ...MUTATIONS];

function validateOperation(action, input = {}) {
    if (!ACTIONS.includes(action)) throw new Error("Unknown operations action");
    object(input, [], ["id", "query", "body"]);
    const query = input.query === undefined ? {} : input.query;
    const list = action === "listComplaints" || action === "listWorkOrders";
    object(query, [], list ? ["limit", "offset", "status"] : []);
    const result = { body: validateBody(action, input.body === undefined ? {} : input.body) };
    if (ID_ACTIONS.includes(action)) result.id = id(input.id);
    else if (Object.hasOwn(input, "id")) invalid("Unexpected id");
    if (list) {
        result.limit = queryInteger(query.limit, 100, "limit", 25, 1);
        result.offset = queryInteger(query.offset, 100000, "offset", 0, 0);
        result.status = query.status === undefined ? null : enumValue(query.status,
            action === "listComplaints" ? COMPLAINT_STATES : WORK_STATES, "status");
    }
    return result;
}

module.exports = { validateOperation, MUTATIONS, ID_ACTIONS };