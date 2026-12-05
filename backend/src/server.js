
const config = require("./config/env");
const pool = require("./config/db");
const app = require("./app");

let server;
let shuttingDown = false;

async function verifyDatabase() {
    const result = await pool.query(`
        SELECT
            current_database() AS database_name,
            public.PostGIS_Version() AS postgis_version
    `);

    const database = result.rows[0];

    if (
        database.database_name !==
        config.database.database
    ) {
        throw new Error(
            "Unexpected database connection"
        );
    }

    const rolesResult = await pool.query(`
        SELECT role_code
        FROM auth.roles
        ORDER BY role_code
    `);

    const expectedRoles = [
        "admin",
        "citizen",
        "field_engineer",
        "municipality_officer"
    ];

    const actualRoles = rolesResult.rows.map(
        row => row.role_code
    );

    if (
        JSON.stringify(actualRoles) !==
        JSON.stringify(expectedRoles)
    ) {
        throw new Error(
            "Authentication role inventory mismatch"
        );
    }

    console.log("PostgreSQL connected successfully");
    console.log("Database identity verified");
    console.log("PostGIS is available");
    console.log("Authentication roles verified: 4");
}

async function shutdown(signal) {
    if (shuttingDown) {
        return;
    }

    shuttingDown = true;

    console.log(
        `Graceful shutdown requested: ${signal}`
    );

    const timeout = setTimeout(() => {
        console.error("Graceful shutdown timed out");
        process.exit(1);
    }, 10000);

    timeout.unref();

    try {
        if (server && server.listening) {
            await new Promise((resolve, reject) => {
                server.close(error => {
                    if (error) {
                        reject(error);
                    } else {
                        resolve();
                    }
                });
            });
        }

        await pool.end();

        console.log("Database connections closed");
        console.log("Server stopped successfully");

    } catch (error) {
        console.error(
            "Shutdown failed:",
            error.code || error.name
        );

        process.exitCode = 1;

    } finally {
        clearTimeout(timeout);
    }
}

async function startServer() {
    try {
        await verifyDatabase();

        server = app.listen(
            config.server.port,
            config.server.host
        );

        await new Promise((resolve, reject) => {
            server.once("listening", resolve);
            server.once("error", reject);
        });

        server.requestTimeout = 30000;
        server.headersTimeout = 15000;
        server.keepAliveTimeout = 5000;

        server.on("error", error => {
            console.error(
                "Server error:",
                error.code || error.name
            );

            process.exitCode = 1;
            void shutdown("SERVER_ERROR");
        });

        console.log("Environment configuration verified");
        console.log(
            `Server running at http://${config.server.host}:${config.server.port}`
        );

        process.once("SIGINT", () => {
            void shutdown("SIGINT");
        });

        process.once("SIGTERM", () => {
            void shutdown("SIGTERM");
        });

    } catch (error) {
        console.error(
            "Startup failed:",
            error.code || error.name
        );

        process.exitCode = 1;

        await shutdown("STARTUP_FAILURE");
    }
}

startServer();
