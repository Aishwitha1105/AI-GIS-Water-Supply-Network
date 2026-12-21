const AppError = require("./AppError");

const SPLITS = Object.freeze(["test", "validation"]);

const SCHEMAS = Object.freeze({
    demandCatalogue: [],
    groundwaterCatalogue: [],
    climateCatalogue: [],
    demandSeries: [
        "model_id", "network_id", "zone_id", "split",
        "start_date", "end_date"
    ],
    groundwaterSeries: [
        "model_id", "district_name", "split",
        "start_date", "end_date"
    ],
    climateMonthly: [
        "district_name", "source", "start_date", "end_date"
    ],
    climateDaily: [
        "district_name", "source", "start_date", "end_date"
    ],
    groundwaterObservations: [
        "district_name", "source", "start_date", "end_date"
    ],
    evaluations: ["model_id", "split"]
});

function invalid(message) {
    return new AppError(message, 400, "INVALID_FORECASTING_QUERY");
}

function validateText(value, key) {
    if (
        typeof value !== "string" ||
        value.length === 0 ||
        value.length > (key === "source" ? 300 : 150) ||
        value !== value.trim() ||
        /[\u0000-\u001f\u007f-\u009f]/.test(value)
    ) {
        throw invalid(`Invalid ${key}`);
    }

    if (key === "district_name" &&
        !/^[A-Za-z]+(?:[ -][A-Za-z]+)*$/.test(value)) {
        throw invalid("Invalid district name");
    }

    if (["model_id", "network_id", "zone_id"].includes(key)) {
        if (
            !/^[A-Za-z0-9_.:/-]+$/.test(value) ||
            value.split("/").some(part =>
                part === "" || part === "." || part === ".."
            )
        ) {
            throw invalid(`Invalid ${key}`);
        }
    }

    return value;
}

function validateDate(value, key) {
    if (
        typeof value !== "string" ||
        !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
        value.startsWith("0000")
    ) {
        throw invalid(`Invalid ${key}`);
    }

    const date = new Date(`${value}T00:00:00.000Z`);

    if (
        !Number.isFinite(date.getTime()) ||
        date.toISOString().slice(0, 10) !== value
    ) {
        throw invalid(`Invalid ${key}`);
    }

    return value;
}

function validateForecastingQuery(query, endpoint) {
    if (!Object.hasOwn(SCHEMAS, endpoint)) {
        throw new Error("Unknown forecasting endpoint");
    }

    if (
        query === null ||
        typeof query !== "object" ||
        Array.isArray(query) ||
        ![null, Object.prototype].includes(Object.getPrototypeOf(query))
    ) {
        throw invalid("Invalid query parameters");
    }

    const required = SCHEMAS[endpoint];
    const result = {};

    for (const key of Reflect.ownKeys(query)) {
        if (!required.includes(key)) {
            throw invalid("Unexpected query parameter");
        }

        const value = query[key];

        if (key === "start_date" || key === "end_date") {
            result[key] = validateDate(value, key);
        } else if (key === "split") {
            if (!SPLITS.includes(value)) {
                throw invalid("Unsupported evaluation split");
            }

            result.split = value;
        } else {
            result[key] = validateText(value, key);
        }
    }

    for (const key of required) {
        if (!Object.hasOwn(result, key)) {
            throw invalid(`Missing ${key}`);
        }
    }

    if (required.includes("start_date")) {
        const start = Date.parse(`${result.start_date}T00:00:00Z`);
        const end = Date.parse(`${result.end_date}T00:00:00Z`);
        const days = (end - start) / 86400000 + 1;

        const maximumDays = endpoint === "climateDaily"
            ? 366
            : endpoint === "demandSeries"
                ? 1096
                : 3660;

        if (days < 1 || days > maximumDays) {
            throw invalid("Date range exceeds the allowed coverage");
        }

        if (
            ["groundwaterSeries", "groundwaterObservations",
                "climateMonthly"].includes(endpoint) &&
            (
                !result.start_date.endsWith("-01") ||
                !result.end_date.endsWith("-01")
            )
        ) {
            throw invalid("Monthly range dates must be the first of a month");
        }
    }

    return Object.freeze(result);
}

module.exports = { validateForecastingQuery };