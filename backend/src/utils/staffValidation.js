const AppError = require("./AppError");

const STAFF_ROLES = Object.freeze(["municipality_officer", "field_engineer"]);
const STATUS = Object.freeze(["pending", "approved", "rejected"]);
const MAX_ID = 9223372036854775807n;

function invalid(message) {
    throw new AppError(message, 400, "INVALID_STAFF_REQUEST");
}

function object(value, allowed, required = []) {
    if (!value || typeof value !== "object" || Array.isArray(value)) invalid("Expected an object");
    if (Object.keys(value).some(key => !allowed.includes(key))) invalid("Unexpected parameter");
    for (const key of required) {
        if (!Object.hasOwn(value, key)) invalid("Missing " + key);
    }
}

function identifier(value) {
    if (typeof value !== "string" || value !== value.trim() ||
        !/^[1-9]\d{0,18}$/.test(value) || BigInt(value) > MAX_ID) invalid("Invalid identifier");
    return value;
}

function text(value, key, max = 120) {
    if (typeof value !== "string" || value.length > max || !value.trim() ||
        [...value].some(char => {
            const code = char.charCodeAt(0);
            return code <= 31 || (code >= 127 && code <= 159);
        })) invalid("Invalid " + key);
    return value.trim();
}

function option(value, list, field) {
    if (!list.includes(value)) invalid("Invalid " + field);
    return value;
}

function number(value, min, max, fallback, field) {
    if (value === undefined) return fallback;
    if (typeof value !== "string" || !/^(0|[1-9]\d{0,6})$/.test(value) ||
        value !== value.trim()) invalid("Invalid " + field);
    const result = Number(value);
    if (result < min || result > max) invalid("Invalid " + field);
    return result;
}

const locationFields = ["district_name", "municipality", "department", "designation"];
function location(body) {
    return Object.fromEntries(locationFields.map(key => [key, text(body[key], key)]));
}

const MUTATIONS = Object.freeze(["apply", "review", "assignJurisdiction", "removeAccess"]);
const ACTIONS = Object.freeze(["districts", "me", "applications", "directory", "removalPreview", ...MUTATIONS]);
const ID_ACTIONS = ["review", "assignJurisdiction", "removalPreview", "removeAccess"];

function validateStaffRequest(action, input = {}) {
    if (!ACTIONS.includes(action)) throw new Error("Unknown staff action");
    object(input, ["query", "body", "id"]);
    const q = input.query === undefined ? {} : input.query;
    const body = input.body === undefined ? {} : input.body;
    const result = {};
    if (ID_ACTIONS.includes(action)) result.id = identifier(input.id);
    else if (Object.hasOwn(input, "id")) invalid("Unexpected identifier");

    if (action === "applications" || action === "directory") {
        const fields = action === "applications" ? ["limit", "offset", "status", "district_name", "role"] :
            ["limit", "offset", "district_name", "role", "assignment"];
        object(q, fields);
        result.limit = number(q.limit, 1, 100, 25, "limit");
        result.offset = number(q.offset, 0, 100000, 0, "offset");
        result.district_name = q.district_name === undefined ? null : text(q.district_name, "district_name");
        result.role = q.role === undefined ? null : option(q.role, STAFF_ROLES, "role");
        if (action === "applications") {
            result.status = q.status === undefined ? null : option(q.status, STATUS, "status");
        } else {
            result.assignment = q.assignment === undefined ? null :
                option(q.assignment, ["assigned", "unassigned"], "assignment");
        }
    } else object(q, []);

    if (action === "apply") {
        const fields = ["requested_role", ...locationFields];
        object(body, fields, fields);
        result.body = {
            ...location(body),
            requested_role: option(body.requested_role, STAFF_ROLES, "requested_role")
        };
    } else if (action === "review") {
        object(body, ["decision", "remarks"], ["decision", "remarks"]);
        result.body = {
            decision: option(body.decision, ["approve", "reject"], "decision"),
            remarks: text(body.remarks, "remarks", 1000)
        };
    } else if (action === "assignJurisdiction") {
        object(body, locationFields, locationFields);
        result.body = location(body);
    } else if (action === "removeAccess") {
        object(body, ["reason", "replacement_id"], ["reason"]);
        result.body = {
            reason: text(body.reason, "reason", 1000),
            replacement_id: body.replacement_id == null ? null : identifier(body.replacement_id)
        };
        if (result.body.replacement_id === result.id) invalid("Replacement must be another staff member");
    } else object(body, []);

    return result;
}

module.exports = { STAFF_ROLES, STATUS, MUTATIONS, ID_ACTIONS, validateStaffRequest };