const path = require("node:path");

require("dotenv").config({
    path: path.resolve(
        __dirname,
        "../../.env"
    ),
    quiet: true
});
function required(name) {
    const value = process.env[name];

    if (
        typeof value !== "string" ||
        value.trim().length === 0
    ) {
        throw new Error(
            `Missing environment variable: ${name}`
        );
    }

    return value;
}

function integer(name, minimum, maximum) {
    const raw = required(name);

    if (!/^\d+$/.test(raw)) {
        throw new Error(
            `Invalid integer configuration: ${name}`
        );
    }

    const value = Number(raw);

    if (
        !Number.isSafeInteger(value) ||
        value < minimum ||
        value > maximum
    ) {
        throw new Error(
            `Configuration out of range: ${name}`
        );
    }

    return value;
}

const nodeEnv = required("NODE_ENV");

if (
    !["development", "test", "production"]
        .includes(nodeEnv)
) {
    throw new Error("Invalid NODE_ENV");
}

const databaseName = required("DB_NAME");

if (databaseName !== "water_network_db") {
    throw new Error(
        "Unexpected target database"
    );
}

const jwtSecret = required("JWT_SECRET");

if (!/^[a-f0-9]{128}$/i.test(jwtSecret)) {
    throw new Error(
        "JWT_SECRET must contain 128 hexadecimal characters"
    );
}

const jwtExpiresIn = required("JWT_EXPIRES_IN");

const expiryMatch = /^([1-9]\d*)(m|h)$/
    .exec(jwtExpiresIn);

if (!expiryMatch) {
    throw new Error("Invalid JWT_EXPIRES_IN");
}

const expiryMinutes =
    Number(expiryMatch[1]) *
    (expiryMatch[2] === "h" ? 60 : 1);

if (
    !Number.isSafeInteger(expiryMinutes) ||
    expiryMinutes < 5 ||
    expiryMinutes > 60
) {
    throw new Error(
        "JWT expiry must be between 5 and 60 minutes"
    );
}

const frontendOrigin = required("FRONTEND_ORIGIN");

let frontendUrl;

try {
    frontendUrl = new URL(frontendOrigin);
} catch {
    throw new Error("Invalid FRONTEND_ORIGIN");
}

if (
    !["http:", "https:"].includes(
        frontendUrl.protocol
    ) ||
    frontendUrl.origin !== frontendOrigin
) {
    throw new Error("Invalid frontend origin");
}

if (
    nodeEnv === "production" &&
    frontendUrl.protocol !== "https:"
) {
    throw new Error(
        "Production frontend must use HTTPS"
    );
}

const host = required("HOST");

if (host !== "127.0.0.1") {
    throw new Error(
        "Current application must remain locally bound"
    );
}

const config = Object.freeze({
    nodeEnv,

    server: Object.freeze({
        host,
        port: integer("PORT", 1, 65535),
        frontendOrigin
    }),

    database: Object.freeze({
        host: required("DB_HOST"),
        port: integer("DB_PORT", 1, 65535),
        database: databaseName,
        user: required("DB_USER"),
        password: required("DB_PASSWORD")
    }),

    auth: Object.freeze({
        jwtSecret,
        jwtExpiresIn,
        jwtIssuer: required("JWT_ISSUER"),
        jwtAudience: required("JWT_AUDIENCE"),
        jwtAlgorithm: "HS256",
        bcryptRounds: integer(
            "BCRYPT_ROUNDS", 10, 14
        )
    })
});

module.exports = config;
