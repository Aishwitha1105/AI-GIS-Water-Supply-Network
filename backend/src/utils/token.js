
const jwt = require("jsonwebtoken");
const crypto = require("node:crypto");

const config = require("../config/env");
const AppError = require("./AppError");

function validUserId(value) {
    return (
        typeof value === "string" &&
        /^[1-9]\d{0,18}$/.test(value) &&
        BigInt(value) <= 9223372036854775807n
    );
}

function validTokenVersion(value) {
    return (
        Number.isInteger(value) &&
        value >= 1 &&
        value <= 2147483647
    );
}

function createAccessToken(user) {
    const userId = String(user.user_id);

    if (!validUserId(userId)) {
        throw new Error("Invalid user identity");
    }

    if (!validTokenVersion(user.token_version)) {
        throw new Error("Invalid account token version");
    }

    return jwt.sign(
        {
            token_type: "access",
            token_version: user.token_version
        },
        config.auth.jwtSecret,
        {
            algorithm: config.auth.jwtAlgorithm,
            subject: userId,
            issuer: config.auth.jwtIssuer,
            audience: config.auth.jwtAudience,
            expiresIn: config.auth.jwtExpiresIn,
            jwtid: crypto.randomUUID()
        }
    );
}

function verifyAccessToken(token) {
    if (
        typeof token !== "string" ||
        token.length > 4096
    ) {
        throw new AppError(
            "Invalid access token",
            401,
            "INVALID_TOKEN"
        );
    }

    try {
        const payload = jwt.verify(
            token,
            config.auth.jwtSecret,
            {
                algorithms: [
                    config.auth.jwtAlgorithm
                ],
                issuer: config.auth.jwtIssuer,
                audience: config.auth.jwtAudience,
                maxAge: config.auth.jwtExpiresIn
            }
        );

        if (
            typeof payload !== "object" ||
            payload === null ||
            payload.token_type !== "access" ||
            !validUserId(payload.sub) ||
            !validTokenVersion(payload.token_version) ||
            !Number.isInteger(payload.exp) ||
            !Number.isInteger(payload.iat) ||
            payload.exp <= payload.iat ||
            typeof payload.jti !== "string"
        ) {
            throw new Error(
                "Invalid token claims"
            );
        }

        return {
            userId: payload.sub,
            tokenId: payload.jti,
            tokenVersion: payload.token_version
        };

    } catch (error) {
        if (error.name === "TokenExpiredError") {
            throw new AppError(
                "Access token has expired",
                401,
                "TOKEN_EXPIRED"
            );
        }

        throw new AppError(
            "Invalid access token",
            401,
            "INVALID_TOKEN"
        );
    }
}

module.exports = {
    createAccessToken,
    verifyAccessToken
};
