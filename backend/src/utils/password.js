
const bcrypt = require("bcrypt");
const config = require("../config/env");
const AppError = require("./AppError");

function validatePassword(password) {
    if (typeof password !== "string") {
        throw new AppError(
            "Password must be a string",
            400,
            "INVALID_PASSWORD"
        );
    }

    if (Array.from(password).length < 15) {
        throw new AppError(
            "Password must contain at least 15 characters",
            400,
            "INVALID_PASSWORD"
        );
    }

    if (Buffer.byteLength(password, "utf8") > 72) {
        throw new AppError(
            "Password must not exceed 72 UTF-8 bytes",
            400,
            "INVALID_PASSWORD"
        );
    }

    if (/^\s*$/.test(password)) {
        throw new AppError(
            "Password cannot contain only whitespace",
            400,
            "INVALID_PASSWORD"
        );
    }

    if (/[\u0000-\u001F\u007F]/.test(password)) {
        throw new AppError(
            "Password contains unsupported control characters",
            400,
            "INVALID_PASSWORD"
        );
    }

    return password;
}

async function hashPassword(password) {
    validatePassword(password);

    return bcrypt.hash(
        password,
        config.auth.bcryptRounds
    );
}

async function verifyPassword(password, passwordHash) {
    if (
        typeof password !== "string" ||
        typeof passwordHash !== "string" ||
        Buffer.byteLength(password, "utf8") > 72
    ) {
        return false;
    }

    return bcrypt.compare(
        password,
        passwordHash
    );
}

module.exports = {
    validatePassword,
    hashPassword,
    verifyPassword
};
