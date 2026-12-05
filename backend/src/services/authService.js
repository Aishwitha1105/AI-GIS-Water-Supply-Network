
const crypto = require("node:crypto");
const pool = require("../config/db");
const AppError = require("../utils/AppError");

const {
    normalizeEmail
} = require("../utils/email");

const {
    validatePassword,
    hashPassword,
    verifyPassword
} = require("../utils/password");

const {
    createAccessToken
} = require("../utils/token");

let dummyHashPromise;

function getDummyHash() {
    if (!dummyHashPromise) {
        const password = crypto
            .randomBytes(32)
            .toString("hex");

        dummyHashPromise = hashPassword(password)
            .catch(error => {
                dummyHashPromise = undefined;
                throw error;
            });
    }

    return dummyHashPromise;
}

function publicUser(user) {
    return {
        user_id: String(user.user_id),
        email: user.email,
        role_code: user.role_code,
        active: user.active,
        created_at: user.created_at
    };
}

function validateCredentialsBody(body) {
    if (
        !body ||
        typeof body !== "object" ||
        Array.isArray(body)
    ) {
        throw new AppError(
            "A valid request body is required",
            400,
            "INVALID_REQUEST_BODY"
        );
    }

    const allowedFields = new Set([
        "email",
        "password"
    ]);

    if (
        Object.keys(body).some(
            key => !allowedFields.has(key)
        )
    ) {
        throw new AppError(
            "Only email and password are accepted",
            400,
            "UNEXPECTED_FIELDS"
        );
    }
}

async function registerCitizen(body) {
    validateCredentialsBody(body);

    const email = normalizeEmail(body.email);
    const password = validatePassword(body.password);

    const passwordHash = await hashPassword(
        password
    );

    try {
        const result = await pool.query(`
            INSERT INTO auth.users (
                email,
                password_hash,
                role_code,
                active
            )
            VALUES ($1, $2, 'citizen', true)
            RETURNING
                user_id,
                email,
                role_code,
                active,
                created_at
        `, [
            email,
            passwordHash
        ]);

        return publicUser(result.rows[0]);

    } catch (error) {
        if (error.code === "23505") {
            throw new AppError(
                "Registration could not be completed with this email",
                409,
                "REGISTRATION_CONFLICT"
            );
        }

        throw error;
    }
}

async function login(body) {
    validateCredentialsBody(body);

    const email = normalizeEmail(body.email);
    const password = body.password;

    if (
        typeof password !== "string" ||
        password.length === 0 ||
        Buffer.byteLength(password, "utf8") > 72 ||
        /[\u0000-\u001F\u007F]/.test(password)
    ) {
        throw new AppError(
            "Invalid email or password",
            401,
            "INVALID_CREDENTIALS"
        );
    }

    const dummyHash = await getDummyHash();

    const result = await pool.query(`
        SELECT
            user_id,
            email,
            password_hash,
            role_code,
            active,
            created_at
        FROM auth.users
        WHERE email = $1
    `, [
        email
    ]);

    const user = result.rows[0];

    const hash = user
        ? user.password_hash
        : dummyHash;

    const passwordMatches = await verifyPassword(
        password,
        hash
    );

    if (
        !user ||
        !passwordMatches ||
        !user.active
    ) {
        throw new AppError(
            "Invalid email or password",
            401,
            "INVALID_CREDENTIALS"
        );
    }

    return {
        access_token: createAccessToken(user),
        token_type: "Bearer",
        user: publicUser(user)
    };
}

module.exports = {
    registerCitizen,
    login,
    publicUser
};
