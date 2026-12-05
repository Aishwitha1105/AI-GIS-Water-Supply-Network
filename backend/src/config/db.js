
const { Pool } = require("pg");
const config = require("./env");

const pool = new Pool({
    ...config.database,

    max: 10,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
    statement_timeout: 30000
});

pool.on("error", (error) => {
    console.error(
        "Unexpected database pool error:",
        error.code || "DATABASE_ERROR"
    );
});

module.exports = pool;
