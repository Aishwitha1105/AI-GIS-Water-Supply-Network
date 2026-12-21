
const assert = require("node:assert/strict");
const { once } = require("node:events");

const app = require("../src/app");
const pool = require("../src/config/db");

let server;
let baseUrl;
let passed = 0;
let token;

function pass(message) {
    passed++;
    console.log(`PASS ${passed}: ${message}`);
}

async function request(
    path,
    {
        query = {},
        method = "GET",
        accessToken = token,
        body
    } = {}
) {
    const url = new URL(path, baseUrl);

    for (const [key, value] of Object.entries(query)) {
        if (value !== undefined && value !== null) {
            url.searchParams.set(key, String(value));
        }
    }

    const headers = {
        Accept: "application/json"
    };

    if (accessToken) {
        headers.Authorization = `Bearer ${accessToken}`;
    }

    if (body !== undefined) {
        headers["Content-Type"] = "application/json";
    }

    const response = await fetch(url, {
        method,
        headers,
        body: body === undefined
            ? undefined
            : JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(30000)
    });

    const payload = await response.json();

    return {
        status: response.status,
        payload
    };
}

async function expectStatus(
    path,
    status,
    options = {}
) {
    const result = await request(path, options);

    assert.equal(
        result.status,
        status,
        `${options.method ?? "GET"} ${path}: expected ${status}, received ${result.status}`
    );

    if (status === 200) {
        assert.equal(result.payload.success, true);
        assert.ok(result.payload.data);

        return result.payload.data;
    }

    assert.equal(result.payload.success, false);

    return result.payload;
}

function checkMetadata(data) {
    assert.equal(data.metadata.is_synthetic, true);
    assert.equal(data.metadata.live_monitoring, false);
    assert.equal(data.metadata.real_world_validation, false);
    assert.equal(data.metadata.production_approved, false);
    assert.equal(data.metadata.physical_control_enabled, false);
}

function checkPage(data, limit) {
    assert.ok(Array.isArray(data.rows));
    assert.equal(data.count, data.rows.length);
    assert.ok(data.count <= limit);
    assert.ok(data.total >= data.count);
    assert.equal(
        data.has_more,
        data.offset + data.count < data.total
    );
}

async function login() {
    const email = process.env.WATER_TEST_EMAIL;
    const password = process.env.WATER_TEST_PASSWORD;

    if (!email || !password) {
        throw new Error(
            "Temporary test credentials are required."
        );
    }

    const result = await request("/api/auth/login", {
        method: "POST",
        accessToken: null,
        body: { email, password }
    });

    assert.equal(
        result.status,
        200,
        "Administrator login failed"
    );

    assert.equal(result.payload.success, true);

    const data = result.payload.data;

    token = data?.accessToken ??
        data?.access_token ??
        data?.token;

    assert.equal(
        typeof token,
        "string",
        "Login response did not contain an access token"
    );

    assert.ok(token.length > 0);

    assert.equal(
        data?.user?.role_code,
        "admin",
        "Use an administrator account for this test"
    );

    pass("Administrator authentication successful");
}

async function main() {
    server = app.listen(0, "127.0.0.1");

    await once(server, "listening");

    baseUrl = `http://127.0.0.1:${server.address().port}`;

    pass("Temporary local HTTP server started");

    const monitoring = "/api/monitoring";
    const analytics = "/api/analytics/pipelines";

    const endpoints = [
        `${monitoring}/runs`,
        `${monitoring}/scenarios`,
        `${monitoring}/overview`,
        `${monitoring}/sensors`,
        `${monitoring}/observations`,
        `${monitoring}/zones`,
        `${monitoring}/incidents`,
        `${analytics}/assessments`,
        `${analytics}/overview`,
        `${analytics}/risks`,
        `${analytics}/details`,
        `${analytics}/shortlist`
    ];

    for (const path of endpoints) {
        await expectStatus(path, 401, {
            accessToken: null
        });

        pass(`Unauthenticated access rejected: ${path}`);

        await expectStatus(path, 401, {
            accessToken: "invalid-test-token"
        });

        pass(`Invalid token rejected: ${path}`);
    }

    await login();

    // Monitoring APIs

    const runs = await expectStatus(
        `${monitoring}/runs`,
        200
    );

    checkMetadata(runs);
    assert.ok(runs.count > 0);

    const run = runs.runs[0];
    const runId = run.run_id;
    const networkId = run.network_id;

    pass("Monitoring runs retrieved through HTTP");

    const scenarios = await expectStatus(
        `${monitoring}/scenarios`,
        200,
        {
            query: { run_id: runId }
        }
    );

    checkMetadata(scenarios);
    assert.ok(scenarios.count > 0);

    const scenarioId = scenarios.scenarios[0].scenario_id;

    const selection = {
        run_id: runId,
        scenario_id: scenarioId
    };

    pass("Hierarchical run identifier encoded correctly");

    const overview = await expectStatus(
        `${monitoring}/overview`,
        200,
        { query: selection }
    );

    checkMetadata(overview);

    assert.ok(overview.summary.observation_count > 0);
    assert.ok(overview.sensor_count > 0);

    pass("Monitoring overview retrieved");

    const sensors = await expectStatus(
        `${monitoring}/sensors`,
        200,
        {
            query: {
                run_id: runId,
                sensor_type: "pressure",
                limit: 20,
                offset: 0
            }
        }
    );

    checkMetadata(sensors);
    checkPage(sensors, 20);

    assert.ok(sensors.count > 0);

    assert.ok(sensors.rows.every(
        row => row.sensor_type === "pressure"
    ));

    const sensorId = sensors.rows[0].sensor_id;

    pass("Sensor inventory filtering and pagination");

    const observations = await expectStatus(
        `${monitoring}/observations`,
        200,
        {
            query: {
                ...selection,
                sensor_id: sensorId,
                limit: 300
            }
        }
    );

    checkMetadata(observations);
    checkPage(observations, 300);

    assert.ok(observations.count > 0);

    for (const row of observations.rows) {
        assert.equal(
            row.observed_value === null,
            row.predicted_state === "unavailable"
        );
    }

    pass("Sensor timeline and missing values verified");

    const zoneId = overview.zones[0].zone_id;

    const zones = await expectStatus(
        `${monitoring}/zones`,
        200,
        {
            query: {
                ...selection,
                zone_id: zoneId,
                limit: 300
            }
        }
    );

    checkMetadata(zones);
    checkPage(zones, 300);

    assert.ok(zones.count > 0);

    pass("Zone monitoring timeline retrieved");

    const incidents = await expectStatus(
        `${monitoring}/incidents`,
        200,
        {
            query: {
                ...selection,
                limit: 20
            }
        }
    );

    checkMetadata(incidents);
    checkPage(incidents, 20);

    assert.equal(
        incidents.total,
        overview.incident_count
    );

    assert.ok(incidents.rows.every(
        row =>
            row.human_review_required === true &&
            row.confirmed_equipment_failure === false
    ));

    pass("Incident inventory and research safety verified");

    // Pipeline analytics APIs

    const network = {
        network_id: networkId
    };

    const assessments = await expectStatus(
        `${analytics}/assessments`,
        200,
        { query: network }
    );

    checkMetadata(assessments);
    assert.ok(assessments.count > 0);

    const assessment = {
        ...network,
        assessment_date: assessments.latest_assessment_date
    };

    pass("Pipeline assessment dates retrieved");

    const pipelineOverview = await expectStatus(
        `${analytics}/overview`,
        200,
        { query: assessment }
    );

    checkMetadata(pipelineOverview);

    assert.equal(
        pipelineOverview.categories.reduce(
            (sum, row) => sum + row.pipe_count,
            0
        ),
        pipelineOverview.summary.assessed_pipes
    );

    pass("Pipeline classification totals reconciled");

    const risks = await expectStatus(
        `${analytics}/risks`,
        200,
        {
            query: {
                ...assessment,
                limit: 250
            }
        }
    );

    checkMetadata(risks);
    checkPage(risks, 250);

    assert.equal(
        risks.total,
        pipelineOverview.summary.assessed_pipes
    );

    pass("Pipeline risk records retrieved");

    const details = await expectStatus(
        `${analytics}/details`,
        200,
        {
            query: {
                ...assessment,
                pipe_id: risks.rows[0].pipe_id
            }
        }
    );

    checkMetadata(details);

    assert.equal(
        details.pipeline.pipe_id,
        risks.rows[0].pipe_id
    );

    pass("Individual pipeline evidence retrieved");

    const shortlist = await expectStatus(
        `${analytics}/shortlist`,
        200,
        { query: assessment }
    );

    checkMetadata(shortlist);

    assert.equal(
        shortlist.count,
        pipelineOverview.summary.shortlisted_pipes
    );

    pass("Inspection shortlist retrieved");

    for (const category of pipelineOverview.categories) {
        const filtered = await expectStatus(
            `${analytics}/risks`,
            200,
            {
                query: {
                    ...assessment,
                    maintenance_category:
                        category.maintenance_category,
                    limit: 250
                }
            }
        );

        assert.equal(
            filtered.total,
            category.pipe_count
        );

        assert.ok(filtered.rows.every(
            row => row.maintenance_category ===
                category.maintenance_category
        ));

        pass(
            `Pipeline category filter: ${category.maintenance_category}`
        );
    }

    // Invalid monitoring queries

    const invalidMonitoring = [
        ["scenarios", {}],
        ["scenarios", { run_id: "../invalid" }],
        ["sensors", { run_id: runId, limit: 201 }],
        ["sensors", { run_id: runId, limit: "10\n" }],
        ["sensors", { run_id: runId, offset: -1 }],
        ["sensors", { run_id: runId, sensor_type: "unknown" }],
        ["sensors", { run_id: runId, unexpected: "value" }],
        ["observations", { ...selection, limit: 501 }],
        ["incidents", { ...selection, predicted_state: "unknown" }]
    ];

    for (const [endpoint, query] of invalidMonitoring) {
        await expectStatus(
            `${monitoring}/${endpoint}`,
            400,
            { query }
        );

        pass(`Invalid monitoring query rejected: ${endpoint}`);
    }

    await expectStatus(
        `${monitoring}/scenarios?run_id=a&run_id=b`,
        400
    );

    pass("Duplicate monitoring parameters rejected");

    await expectStatus(
        `${monitoring}/scenarios`,
        404,
        {
            query: {
                run_id: "nonexistent-monitoring-run"
            }
        }
    );

    pass("Unknown monitoring run rejected");

    // Invalid pipeline queries

    const invalidAnalytics = [
        {},
        { ...network, limit: 251 },
        { ...network, offset: -1 },
        { ...network, assessment_date: "2025-02-30" },
        { ...network, maintenance_category: "UNKNOWN" },
        { ...network, unexpected: "value" },
        { network_id: "../invalid" }
    ];

    for (const query of invalidAnalytics) {
        await expectStatus(
            `${analytics}/risks`,
            400,
            { query }
        );

        pass("Invalid pipeline analytics query rejected");
    }

    await expectStatus(
        `${analytics}/overview`,
        404,
        {
            query: {
                network_id: "nonexistent-network"
            }
        }
    );

    pass("Unknown pipeline network rejected");

    // Read-only route protection

    for (const method of [
        "POST", "PUT", "PATCH", "DELETE"
    ]) {
        for (const path of [
            `${monitoring}/runs`,
            `${analytics}/overview`
        ]) {
            await expectStatus(path, 404, {
                method,
                body: {}
            });

            pass(`${method} rejected: ${path}`);
        }
    }

    console.log("\n=== VERIFIED API DATA ===");
    console.log("Monitoring scenarios:", scenarios.count);
    console.log("Sensors:", overview.sensor_count);
    console.log(
        "Assessed pipelines:",
        pipelineOverview.summary.assessed_pipes
    );
    console.log("Inspection shortlist:", shortlist.count);

    console.log(
        `\nSUCCESS: ${passed} combined HTTP checks passed.`
    );
}

main()
    .catch(error => {
        console.error(
            "Combined HTTP verification failed:",
            error.message
        );

        process.exitCode = 1;
    })
    .finally(async () => {
        delete process.env.WATER_TEST_PASSWORD;
        delete process.env.WATER_TEST_EMAIL;

        token = undefined;

        if (server) {
            await new Promise(resolve => {
                server.close(resolve);
            });
        }

        await pool.end();
    });
