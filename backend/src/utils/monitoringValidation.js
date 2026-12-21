
const AppError = require("./AppError");

const SENSOR_TYPES = Object.freeze([
    "pressure",
    "pipe_flow",
    "tank_level",
    "pump_flow"
]);

const INCIDENT_STATES = Object.freeze([
    "spike",
    "drift",
    "stuck",
    "unavailable"
]);

function invalid(message) {
    throw new AppError(
        message,
        400,
        "INVALID_MONITORING_QUERY"
    );
}

function validateIdentifier(value, name) {
    if (
        typeof value !== "string" ||
        value.length < 1 ||
        value.length > (name === "run_id" ? 300 : 150) ||
        value !== value.trim()
    ) {
        invalid(`Invalid ${name}`);
    }

    const segments = name === "run_id"
        ? value.split("/")
        : [value];

    const valid = segments.every(segment =>
        segment.length > 0 &&
        segment !== "." &&
        segment !== ".." &&
        /^[A-Za-z0-9_.:-]+$/.test(segment) &&
        !/[\r\n]/.test(segment)
    );

    if (!valid) {
        invalid(`Invalid ${name}`);
    }

    return value;
}

function validateInteger(value, name, min, max) {
    if (
        typeof value !== "string" ||
        value.length === 0 ||
        /[^0-9]/.test(value) ||
        !/^(0|[1-9][0-9]*)$/.test(value)
    ) {
        invalid(`Invalid ${name}`);
    }

    const number = Number(value);

    if (
        !Number.isSafeInteger(number) ||
        number < min ||
        number > max
    ) {
        invalid(`Invalid ${name}`);
    }

    return number;
}

function validateEnum(value, name, allowed) {
    if (
        typeof value !== "string" ||
        !allowed.includes(value)
    ) {
        invalid(`Invalid ${name}`);
    }

    return value;
}

const SCHEMAS = Object.freeze({
    runs: {
        required: [],
        optional: ["network_id"]
    },

    scenarios: {
        required: ["run_id"],
        optional: []
    },

    overview: {
        required: ["run_id", "scenario_id"],
        optional: []
    },

    sensors: {
        required: ["run_id"],
        optional: [
            "sensor_type",
            "zone_id",
            "limit",
            "offset"
        ]
    },

    observations: {
        required: [
            "run_id",
            "scenario_id",
            "sensor_id"
        ],
        optional: ["limit", "offset"]
    },

    zones: {
        required: [
            "run_id",
            "scenario_id",
            "zone_id"
        ],
        optional: ["limit", "offset"]
    },

    incidents: {
        required: ["run_id", "scenario_id"],
        optional: [
            "sensor_type",
            "sensor_id",
            "zone_id",
            "predicted_state",
            "limit",
            "offset"
        ]
    }
});

function validateMonitoringQuery(query, endpoint) {
    if (!Object.hasOwn(SCHEMAS, endpoint)) {
        throw new Error("Unknown monitoring endpoint");
    }

    if (
        !query ||
        typeof query !== "object" ||
        Array.isArray(query)
    ) {
        invalid("Invalid query parameters");
    }

    const schema = SCHEMAS[endpoint];

    const allowed = [
        ...schema.required,
        ...schema.optional
    ];

    const result = {};

    for (const key of Object.keys(query)) {
        if (!allowed.includes(key)) {
            invalid("Unexpected query parameter");
        }

        const value = query[key];

        if (key === "limit") {
            result.limit = validateInteger(
                value,
                key,
                1,
                endpoint === "observations" ||
                endpoint === "zones"
                    ? 500
                    : 200
            );
        } else if (key === "offset") {
            result.offset = validateInteger(
                value,
                key,
                0,
                100000
            );
        } else if (key === "sensor_type") {
            result.sensor_type = validateEnum(
                value,
                key,
                SENSOR_TYPES
            );
        } else if (key === "predicted_state") {
            result.predicted_state = validateEnum(
                value,
                key,
                INCIDENT_STATES
            );
        } else {
            result[key] = validateIdentifier(
                value,
                key
            );
        }
    }

    for (const key of schema.required) {
        if (!Object.hasOwn(result, key)) {
            invalid(`Missing ${key}`);
        }
    }

    if (schema.optional.includes("limit")) {
        result.limit ??=
            endpoint === "observations" ||
            endpoint === "zones"
                ? 300
                : 50;

        result.offset ??= 0;
    }

    return Object.freeze(result);
}

module.exports = {
    SENSOR_TYPES,
    INCIDENT_STATES,
    validateMonitoringQuery
};
