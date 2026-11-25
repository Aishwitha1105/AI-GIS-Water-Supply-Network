
require("dotenv").config();

const express = require("express");
const cors = require("cors");
const pool = require("./config/db");

const app = express();

app.use(cors({
    origin: "http://localhost:5173"
}));

app.use(express.json());

const PORT = process.env.PORT || 5000;

async function startServer() {
    try {
        await pool.query("SELECT PostGIS_Version()");

        console.log("PostgreSQL connected successfully");
        console.log("PostGIS is available");

        app.listen(PORT, () => {
            console.log(`Server running on port ${PORT}`);
        });

    } catch (error) {
        console.error("Startup failed:", error.message);
        await pool.end();
        process.exitCode = 1;
    }
}

startServer();
