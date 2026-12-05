
const AppError = require("../utils/AppError");

const VALID_ROLES = Object.freeze([
    "admin",
    "municipality_officer",
    "field_engineer",
    "citizen"
]);

function authorize(...allowedRoles) {
    if (
        allowedRoles.length === 0 ||
        allowedRoles.some(
            role => !VALID_ROLES.includes(role)
        )
    ) {
        throw new Error(
            "Invalid authorization configuration"
        );
    }

    const permissions = new Set(
        allowedRoles
    );

    return function roleAuthorization(
        req,
        res,
        next
    ) {
        if (!req.user) {
            throw new AppError(
                "Authentication is required",
                401,
                "AUTHENTICATION_REQUIRED"
            );
        }

        if (
            !permissions.has(
                req.user.role_code
            )
        ) {
            throw new AppError(
                "You do not have permission to perform this operation",
                403,
                "ACCESS_DENIED"
            );
        }

        next();
    };
}

module.exports = authorize;
