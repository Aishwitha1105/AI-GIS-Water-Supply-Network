
const assert = require("node:assert/strict");

const pool = require("../src/config/db");

const service = require(
    "../src/services/monitoringService"
);

const {
    validateMonitoringQuery
} = require(
    "../src/utils/monitoringValidation"
);

let passed = 0;

function pass(message) {
    passed += 1;
    console.log(`PASS ${passed}: ${message}`);
}

function checkMetadata(data) {
    assert.equal(
        data.metadata.is_synthetic,
        true
    );

    assert.equal(
        data.metadata.live_monitoring,
        false
    );

    assert.equal(
        data.metadata.production_approved,
        false
    );

    assert.equal(
        data.metadata.real_world_validation,
        false
    );

    assert.equal(
        data.metadata.physical_control_enabled,
        false
    );
}

async function main() {
    const runs = await service.listRuns({});

    assert.ok(runs.count > 0);
    checkMetadata(runs);

    pass("Monitoring runs retrieved");

    const run = runs.runs[0];

    assert.ok(run.run_id);
    assert.ok(run.network_id);
    assert.ok(run.pressure_threshold_m > 0);

    pass("Monitoring run metadata verified");

    const scenarios = await service.listScenarios({
        run_id: run.run_id
    });

    assert.ok(scenarios.count > 0);
    checkMetadata(scenarios);

    pass("Monitoring scenarios retrieved");

    console.log(
        "Run ID:",
        run.run_id
    );

    console.log(
        "Scenario count:",
        scenarios.count
    );

    const sensorPage = await service.getSensors({
        run_id: run.run_id,
        limit: 200,
        offset: 0
    });

    assert.ok(sensorPage.total > 0);
    assert.ok(sensorPage.count <= 200);
    checkMetadata(sensorPage);

    pass("Sensor inventory and pagination verified");

    console.log(
        "Sensor count:",
        sensorPage.total
    );

    const pressureSensors = await service.getSensors({
        run_id: run.run_id,
        sensor_type: "pressure",
        limit: 50,
        offset: 0
    });

    assert.ok(pressureSensors.count > 0);

    assert.ok(
        pressureSensors.rows.every(
            row => row.sensor_type === "pressure"
        )
    );

    pass("Pressure sensor filtering verified");

    let totalObservations = 0;
    let totalIncidents = 0;

    for (const scenario of scenarios.scenarios) {
        const query = {
            run_id: run.run_id,
            scenario_id: scenario.scenario_id
        };

        const overview =
            await service.getOverview(query);

        checkMetadata(overview);

        assert.ok(
            overview.summary.observation_count > 0
        );

        assert.equal(
            overview.summary.observed_low_samples,
            overview.summary.screened_low_samples +
            overview.summary.uncertain_low_samples
        );

        assert.equal(
            overview.sensor_count,
            sensorPage.total
        );

        assert.ok(overview.timeline.start_at);
        assert.ok(overview.timeline.end_at);

        totalObservations +=
            overview.summary.observation_count;

        totalIncidents +=
            overview.incident_count;

        pass(
            `Scenario overview: ${scenario.scenario_id}`
        );

        const observations =
            await service.getObservations({
                ...query,
                sensor_id:
                    pressureSensors.rows[0].sensor_id,
                limit: 300,
                offset: 0
            });

        checkMetadata(observations);

        assert.ok(observations.count > 0);
        assert.ok(observations.count <= 300);

        for (const row of observations.rows) {
            assert.equal(
                row.observed_value === null,
                row.predicted_state === "unavailable"
            );

            assert.equal(
                row.sensor_alert,
                row.predicted_state !== "none"
            );

            assert.equal(
                row.observed_low,
                row.screened_low || row.uncertain_low
            );
        }

        pass(
            `Sensor timeline: ${scenario.scenario_id}`
        );

        const incidents =
            await service.getIncidents({
                ...query,
                limit: 20,
                offset: 0
            });

        checkMetadata(incidents);

        assert.equal(
            incidents.total,
            overview.incident_count
        );

        assert.ok(
            incidents.rows.every(
                row =>
                    row.human_review_required === true &&
                    row.confirmed_equipment_failure === false
            )
        );

        pass(
            `Incident records: ${scenario.scenario_id}`
        );

        if (overview.zones.length > 0) {
            const zones = await service.getZones({
                ...query,
                zone_id: overview.zones[0].zone_id,
                limit: 300,
                offset: 0
            });

            checkMetadata(zones);

            assert.ok(zones.count > 0);

            for (const row of zones.rows) {
                assert.equal(
                    row.available_count +
                    row.unavailable_count,
                    row.sensor_count
                );
            }

            pass(
                `Zone timeline: ${scenario.scenario_id}`
            );
        }
    }

    console.log(
        "Total scenario observations:",
        totalObservations
    );

    console.log(
        "Total scenario incidents:",
        totalIncidents
    );

    const valid = validateMonitoringQuery({
        run_id: run.run_id,
        sensor_type: "pressure",
        limit: "100",
        offset: "0"
    }, "sensors");

    assert.equal(valid.limit, 100);

    pass("Valid query accepted");

    const invalidQueries = [
                { run_id: "../invalid" },
        { run_id: "monitoring/../invalid" },
        { run_id: "/monitoring" },
        { run_id: "monitoring/" },
        { run_id: "monitoring//invalid" },
        { run_id: "monitoring\\invalid" },
        { run_id: "monitoring\n/invalid" },
        { run_id: "a".repeat(301) },
        { run_id: "valid", zone_id: "zone/A" },
        { run_id: ["a", "b"] },
        { run_id: "a", limit: "10000" },
        { run_id: "a", offset: "-1" },
        { run_id: "a", sensor_type: "unknown" },
        { run_id: "a", unexpected: "value" },
        { run_id: "a' OR '1'='1" },
        {}
    ];

    for (const query of invalidQueries) {
        assert.throws(
            () => validateMonitoringQuery(
                query,
                "sensors"
            )
        );
    }

    pass("Invalid queries rejected");

    await assert.rejects(
        () => service.listScenarios({
            run_id: "nonexistent-monitoring-run"
        })
    );

    pass("Unknown monitoring run rejected");

    console.log(
        `\nSUCCESS: ${passed} monitoring checks passed.`
    );

    console.log(
        "All service queries were read-only."
    );
}

main()
    .catch(error => {
        console.error(
            "Monitoring verification failed:",
            error.message
        );

        process.exitCode = 1;
    })
    .finally(async () => {
        await pool.end();
    });
