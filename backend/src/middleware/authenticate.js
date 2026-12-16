
const pool = require("../config/db");
const AppError = require("../utils/AppError");

const {
    verifyAccessToken
} = require("../utils/token");

async function authenticate(req, res, next) {
    const authorization =
        req.get("Authorization");

    if (!authorization) {
        res.setHeader(
            "WWW-Authenticate",
            "Bearer"
        );

        throw new AppError(
            "Authentication is required",
            401,
            "AUTHENTICATION_REQUIRED"
        );
    }

    const match = /^Bearer ([^\s]+)$/i
        .exec(authorization);

    if (!match) {
        throw new AppError(
            "Invalid authorization header",
            401,
            "INVALID_AUTHORIZATION_HEADER"
        );
    }

    const identity = verifyAccessToken(
        match[1]
    );
    const result = await pool.query(`
        SELECT
            user_id,
            first_name,
            last_name,
            email,
            role_code,
            active,
            created_at,
            token_version
        FROM auth.users
        WHERE user_id = $1
    `, [
        identity.userId
    ]);

    if (
        result.rowCount !== 1 ||
        !result.rows[0].active
    ) {
        throw new AppError(
            "Account is unavailable",
            401,
            "ACCOUNT_UNAVAILABLE"
        );
    }

    const user = result.rows[0];

    if (
        user.token_version !==
        identity.tokenVersion
    ) {
        throw new AppError(
            "Session is no longer valid. Please log in again.",
            401,
            "TOKEN_REVOKED"
        );
    }

    req.user = Object.freeze(user);

    next();
}

module.exports = authenticate;
