
const AppError = require("./AppError");

function invalid(message) {
    return new AppError(
        message,
        400,
        "INVALID_REGIONAL_QUERY"
    );
}

function validateDistrictName(value) {
    if (
        typeof value !== "string" ||
        value.length < 1 ||
        value.length > 100 ||
        value !== value.trim() ||
        !/^[A-Za-z]+(?:[ -][A-Za-z]+)*$/.test(value)
    ) {
        throw invalid("Invalid district name");
    }

    return value;
}

function validateQuery(query = {}, options = {}) {
    const {
        allowDistrict = false,
        requireDistrict = false
    } = options;

    if (
        query === null ||
        typeof query !== "object" ||
        Array.isArray(query)
    ) {
        throw invalid("Invalid query parameters");
    }

    for (const key of Object.keys(query)) {
        if (key !== "district_name" || !allowDistrict) {
            throw invalid("Unsupported query parameter");
        }
    }

    if (Object.hasOwn(query, "district_name")) {
        return {
            district_name: validateDistrictName(
                query.district_name
            )
        };
    }

    if (requireDistrict) {
        throw invalid("District name is required");
    }

    return {};
}

module.exports = {
    validateDistrictName,
    validateQuery
};
