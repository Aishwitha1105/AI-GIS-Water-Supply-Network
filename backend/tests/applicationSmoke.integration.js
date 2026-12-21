// HTTP-level smoke checks against the actual Express app.
// No user credentials, fixture records, database writes or existing server required.
const assert = require("node:assert/strict");
const { once } = require("node:events");
const app = require("../src/app");
const pool = require("../src/config/db");
const config = require("../src/config/env");

let passed = 0;
const pass = (message) => console.log("PASS " + ++passed + ": " + message);

// Each path comes from an implemented module's route contract.
// This checks the anonymous HTTP boundary; authenticated handler behavior is
// covered by the separate module integration and browser tests.
const protectedPaths = [
    "/api/auth/me",
    "/api/admin/users",
    "/api/dashboard/overview",
    "/api/account/profile",
    "/api/staff/districts",
    "/api/operations/catalogue",
    "/api/operations/complaints",
    "/api/operations/work-orders",
    "/api/complaint-evidence/boundary",
    "/api/complaint-evidence/complaints/1",
    "/api/notifications",
    "/api/water-services/districts",
    "/api/forecasting/demand/catalogue",
    "/api/planning/catalogue",
    "/api/reports/catalogue",
    "/api/reports/summary"
];

async function run() {
    const server = app.listen(0, "127.0.0.1");
    try {
        await once(server, "listening");
        const base = "http://127.0.0.1:" + server.address().port;
        const request = (path, options = {}) => fetch(base + path, {
            ...options,
            redirect: "manual",
            signal: AbortSignal.timeout(15000)
        });
        async function errorResponse(path, status, options) {
            const response = await request(path, options);
            assert.equal(response.status, status, path + " expected " + status + ", received " + response.status);
            assert.match(response.headers.get("content-type") || "", /application\/json/i);
            const body = await response.json();
            assert.equal(body.success, false, path);
            assert.equal(typeof body.error?.code, "string", path);
            const id = response.headers.get("x-request-id");
            assert.ok(id, path + " missing request ID");
            assert.equal(body.requestId, id, path + " request ID mismatch");
            assert.ok(!Object.hasOwn(body, "data"), path + " unexpected response data");
            return { response, body };
        }

        // Ensure the configured frontend can perform an authenticated CORS request.
        const allowedOrigin = config.server.frontendOrigin;
        assert.ok(typeof allowedOrigin === "string" && allowedOrigin.length > 0);
        const preflight = await request("/api/reports/summary", {
            method: "OPTIONS",
            headers: {
                Origin: allowedOrigin,
                "Access-Control-Request-Method": "GET",
                "Access-Control-Request-Headers": "authorization"
            }
        });
        assert.equal(preflight.status, 204);
        assert.equal(preflight.headers.get("access-control-allow-origin"), allowedOrigin);
        assert.match(preflight.headers.get("access-control-allow-headers") || "", /authorization/i);
        pass("Configured frontend CORS preflight accepted");

        const otherOrigin = allowedOrigin === "https://unapproved.example.invalid"
            ? "https://another-origin.example.invalid" : "https://unapproved.example.invalid";
        const denied = await errorResponse("/api/reports/catalogue", 403, {
            headers: { Origin: otherOrigin }
        });
        assert.equal(denied.body.error.code, "ORIGIN_NOT_ALLOWED");
        assert.equal(denied.response.headers.get("access-control-allow-origin"), null);
        pass("Unapproved frontend origin rejected");

        for (const path of protectedPaths) {
            const { response, body } = await errorResponse(path, 401);
            assert.match(response.headers.get("www-authenticate") || "", /^Bearer/i, path);
            assert.equal(body.error.code, "AUTHENTICATION_REQUIRED", path);
        }
        pass(protectedPaths.length + " protected API paths reject missing authentication over HTTP");

        // This is deliberately larger than the ordinary 100 kB JSON limit.
        // No real image or credentials are involved.
        const largeJson = JSON.stringify({ image_base64: "A".repeat(130 * 1024) });
        const options = {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: largeJson
        };
        await errorResponse("/api/operations/complaints", 413, options);
        const photo = await errorResponse("/api/complaint-evidence/complaints/1", 401, options);
        assert.equal(photo.body.error.code, "AUTHENTICATION_REQUIRED");
        pass("Ordinary JSON limit retained; photo route authenticates before its dedicated parser");

        const missing = await errorResponse("/api/__smoke_test_unknown_route__", 404);
        assert.equal(missing.body.error.code, "ROUTE_NOT_FOUND");
        pass("Final API not-found middleware returns a structured error");
        console.log("\nSUCCESS: " + passed + " application HTTP smoke checks passed.");
        console.log("No accounts or business records were created by this test.");
    } finally {
        if (server.listening) {
            await new Promise((resolve, reject) => {
                server.close(error => error ? reject(error) : resolve());
                server.closeAllConnections();
            });
        }
    }
}

run().catch(error => {
    console.error(error);
    process.exitCode = 1;
}).finally(() => pool.end());