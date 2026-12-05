
const { isEmail } = require("validator");
const AppError = require("./AppError");

function normalizeEmail(email) {
    if (typeof email !== "string") {
        throw new AppError(
            "A valid email address is required",
            400,
            "INVALID_EMAIL"
        );
    }

    const normalized = email
        .trim()
        .toLowerCase();

    if (
        normalized.length > 254 ||
        !isEmail(normalized, {
            allow_utf8_local_part: false,
            require_tld: true
        })
    ) {
        throw new AppError(
            "A valid email address is required",
            400,
            "INVALID_EMAIL"
        );
    }

    return normalized;
}

module.exports = {
    normalizeEmail
};
