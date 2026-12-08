const AppError = require("./AppError");

const NODE_TYPES = Object.freeze(["consumer", "supply", "reservoir", "tank"]);
const PIPE_CLASSES = Object.freeze(["interzone", "local", "primary", "secondary", "tank_connection", "transmission"]);

function fail(message, code) {
    throw new AppError(message, 400, code);
}

function validateId(value, field = "networkId") {
    if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$(?![\s\S])/.test(value)) {
        fail(`Invalid ${field}`, "INVALID_NETWORK_IDENTIFIER");
    }
    return value;
}

function validateQuery(query, allowed = []) {
    if (!query || typeof query !== "object" || Array.isArray(query)) {
        fail("Invalid query parameters", "INVALID_QUERY");
    }
    for (const key of Object.keys(query)) {
        if (!allowed.includes(key)) fail("Unexpected query parameter", "UNEXPECTED_FIELDS");
    }
    const result = {};
    for (const key of allowed) {
        if (!Object.hasOwn(query, key)) continue;
        const value = query[key];
        if (key === "zone_id") result[key] = validateId(value, key);
        else if (key === "node_type" || key === "pipe_class") {
            const values = key === "node_type" ? NODE_TYPES : PIPE_CLASSES;
            if (!values.includes(value)) fail(`Invalid ${key}`, "INVALID_NETWORK_FILTER");
            result[key] = value;
        } else {
            throw new Error("Unsupported network query configuration");
        }
    }
    return result;
}

module.exports = { validateId, validateQuery, NODE_TYPES, PIPE_CLASSES };
