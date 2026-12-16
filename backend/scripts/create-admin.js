
const readline = require("node:readline");
const { Writable } = require("node:stream");

const pool = require("../src/config/db");

const {
    normalizeEmail
} = require("../src/utils/email");

const {
    validatePassword,
    hashPassword
} = require("../src/utils/password");

const {
    validateFirstName,
    validateLastName
} = require("../src/utils/nameValidation");

let muted = false;

const output = new Writable({
    write(chunk, encoding, callback) {
        if (!muted) {
            process.stdout.write(chunk, encoding);
        }

        callback();
    }
});

function question(rl, prompt, hidden = false) {
    return new Promise(resolve => {
        if (hidden) {
            process.stdout.write(prompt);
            muted = true;

            rl.question("", answer => {
                muted = false;
                process.stdout.write("\n");
                resolve(answer);
            });

        } else {
            rl.question(prompt, resolve);
        }
    });
}

async function createAdmin() {
    if (
        !process.stdin.isTTY ||
        !process.stdout.isTTY
    ) {
        throw new Error(
            "Run this script directly in an interactive terminal"
        );
    }

    const rl = readline.createInterface({
        input: process.stdin,
        output,
        terminal: true,
        historySize: 0
    });

    rl.on("SIGINT", () => {
        muted = false;
        process.stdout.write("\nCancelled.\n");
        rl.close();
        process.exit(130);
    });

    let client;

    try {
        const database = await pool.query(
            "SELECT current_database() AS name"
        );

        if (
            database.rows[0].name !==
            "water_network_db"
        ) {
            throw new Error(
                "Unexpected target database"
            );
        }

        const existing = await pool.query(`
            SELECT count(*)::integer AS count
            FROM auth.users
            WHERE role_code = 'admin'
        `);

        if (existing.rows[0].count !== 0) {
            throw new Error(
                "An administrator already exists. Bootstrap refused."
            );
        }

        console.log(
            "\nINITIAL ADMINISTRATOR ACCOUNT SETUP"
        );

        console.log(
            "Passwords are hidden and will not be logged."
        );

        const firstName = validateFirstName(
            await question(
                rl,
                "Administrator first name: "
            )
        );

        const lastName = validateLastName(
            await question(
                rl,
                "Administrator last name (optional): "
            )
        );

        const email = normalizeEmail(
            await question(
                rl,
                "Administrator email: "
            )
        );

        const password = await question(
            rl,
            "Password (minimum 15 characters): ",
            true
        );

        validatePassword(password);

        const confirmation = await question(
            rl,
            "Confirm password: ",
            true
        );

        if (password !== confirmation) {
            throw new Error(
                "Passwords do not match"
            );
        }

        const approval = await question(
            rl,
            "Create administrator account? (yes/no): "
        );

        if (approval.trim().toLowerCase() !== "yes") {
            console.log(
                "Cancelled. No account created."
            );
            return;
        }

        const passwordHash = await hashPassword(
            password
        );

        client = await pool.connect();

        await client.query("BEGIN");

        await client.query(`
            LOCK TABLE auth.users
            IN SHARE ROW EXCLUSIVE MODE
        `);

        const check = await client.query(`
            SELECT count(*)::integer AS count
            FROM auth.users
            WHERE role_code = 'admin'
        `);

        if (check.rows[0].count !== 0) {
            throw new Error(
                "An administrator already exists"
            );
        }

        const result = await client.query(`
            INSERT INTO auth.users (
                first_name,
                last_name,
                email,
                password_hash,
                role_code,
                active
            )
            VALUES ($1, $2, $3, $4, 'admin', true)
            RETURNING
                user_id,
                role_code,
                active,
                created_at
        `, [
            firstName,
            lastName,
            email,
            passwordHash
        ]);

        await client.query("COMMIT");

        const user = result.rows[0];

        console.log(
            "\nPASS: administrator created successfully"
        );

        console.log("User ID:", user.user_id);
        console.log("Role:", user.role_code);
        console.log("Active:", user.active);

        console.log(
            "PASS: password stored as a bcrypt hash"
        );

    } catch (error) {
        if (client) {
            await client.query("ROLLBACK");
        }

        if (error.code === "23505") {
            console.error(
                "Administrator creation failed: email already exists"
            );

        } else if (
            error.name === "AppError" ||
            !error.code
        ) {
            console.error(
                "Administrator creation failed:",
                error.message
            );

        } else {
            console.error(
                "Administrator creation failed:",
                error.code
            );
        }

        process.exitCode = 1;

    } finally {
        muted = false;
        rl.close();

        if (client) {
            client.release();
        }
    }
}

async function main() {
    try {
        await createAdmin();

    } catch (error) {
        console.error(
            "Setup failed:",
            error.code || error.name
        );

        process.exitCode = 1;

    } finally {
        await pool.end();
    }
}

main();
