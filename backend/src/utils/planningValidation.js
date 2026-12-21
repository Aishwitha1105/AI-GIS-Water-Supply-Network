const AppError = require("./AppError");

function invalid(message) {
    return new AppError(message, 400, "INVALID_PLANNING_QUERY");
}

function validatePlanningQuery(query, endpoint) {
    const keys = endpoint === "catalogue" ? [] :
        ["allocation", "hydraulic"].includes(endpoint) ? ["network_id"] : null;
    if (!keys) throw new Error("Unknown planning endpoint");
    if (!query || typeof query !== "object" || Array.isArray(query) ||
        ![null, Object.prototype].includes(Object.getPrototypeOf(query))) {
        throw invalid("Invalid query parameters");
    }

    if (Reflect.ownKeys(query).length !== keys.length ||
        Reflect.ownKeys(query).some(key => !keys.includes(key))) {
        throw invalid("Unexpected or missing query parameter");
    }

    if (!keys.length) return Object.freeze({});
    const id = query.network_id;
    if (typeof id !== "string" || id.length > 150 ||
        !/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/.test(id)) {
        throw invalid("Invalid network_id");
    }
    return Object.freeze({ network_id: id });
}

module.exports = { validatePlanningQuery };