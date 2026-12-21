
const AppError = require("./AppError");

const MAINTENANCE_CATEGORIES = Object.freeze([
    "ROUTINE_MONITORING",
    "ENGINEERING_REVIEW_REQUIRED",
    "STRUCTURAL_DEPENDENCY",
    "SERVICE_CRITICAL"
]);

const SCHEMAS = Object.freeze({
    assessments: {
        required: ["network_id"],
        optional: []
    },
    overview: {
        required: ["network_id"],
        optional: ["assessment_date"]
    },
    risks: {
        required: ["network_id"],
        optional: [
            "assessment_date",
            "maintenance_category",
            "zone_id",
            "limit",
            "offset"
        ]
    },
    details: {
        required: ["network_id", "pipe_id"],
        optional: ["assessment_date"]
    },
    shortlist: {
        required: ["network_id"],
        optional: ["assessment_date"]
    }
});

function invalid(message) {
    throw new AppError(
        message,
        400,
        "INVALID_PIPELINE_ANALYTICS_QUERY"
    );
}

function validateIdentifier(value, name) {
    if (
        typeof value !== "string" ||
        value.length < 1 ||
        value.length > 150 ||
        value !== value.trim() ||
        value === "." ||
        value === ".." ||
        /[^A-Za-z0-9_.:-]/.test(value)
    ) {
        invalid(`Invalid ${name}`);
    }

    return value;
}

function validateDate(value) {
    if (
        typeof value !== "string" ||
        value.length !== 10 ||
        !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
        value.startsWith("0000")
    ) {
        invalid("Invalid assessment_date");
    }

    const date = new Date(
        `${value}T00:00:00.000Z`
    );

    if (
        !Number.isFinite(date.getTime()) ||
        date.toISOString().slice(0, 10) !== value
    ) {
        invalid("Invalid assessment_date");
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

function validatePipelineAnalyticsQuery(
    query,
    endpoint
) {
    if (!Object.hasOwn(SCHEMAS, endpoint)) {
        throw new Error(
            "Unknown pipeline analytics endpoint"
        );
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

        switch (key) {
            case "assessment_date":
                result[key] = validateDate(value);
                break;

            case "maintenance_category":
                if (
                    typeof value !== "string" ||
                    !MAINTENANCE_CATEGORIES.includes(value)
                ) {
                    invalid("Invalid maintenance_category");
                }

                result[key] = value;
                break;

            case "limit":
                result[key] = validateInteger(
                    value,
                    key,
                    1,
                    250
                );
                break;

            case "offset":
                result[key] = validateInteger(
                    value,
                    key,
                    0,
                    100000
                );
                break;

            default:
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

    if (endpoint === "risks") {
        result.limit ??= 50;
        result.offset ??= 0;
    }

    return Object.freeze(result);
}

module.exports = {
    MAINTENANCE_CATEGORIES,
    validatePipelineAnalyticsQuery
};
