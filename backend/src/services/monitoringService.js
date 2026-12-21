
const pool = require("../config/db");
const AppError = require("../utils/AppError");

const METADATA = Object.freeze({
    data_mode: "SYNTHETIC_HISTORICAL_REPLAY",
    is_synthetic: true,
    live_monitoring: false,
    real_world_validation: false,
    production_approved: false,
    physical_control_enabled: false,
    human_review_required: true
});

async function readOnly(work) {
    const client = await pool.connect();

    try {
        await client.query(
            "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY"
        );

        await client.query(
            "SET LOCAL statement_timeout = '10000ms'"
        );

        const result = await work(client);

        await client.query("COMMIT");

        return result;
    } catch (error) {
        try {
            await client.query("ROLLBACK");
        } catch {
            // Preserve the original error.
        }

        throw error;
    } finally {
        client.release();
    }
}

function missing(message) {
    throw new AppError(
        message,
        404,
        "MONITORING_RESOURCE_NOT_FOUND"
    );
}

async function requireRun(client, runId) {
    const result = await client.query(`
        SELECT
            run_id,
            network_id,
            monitoring_version,
            pressure_threshold_m,
            sampling_interval_seconds,
            independent_fault_realization_tested,
            is_synthetic,
            real_world_validation,
            production_approved,
            physical_control_executed
        FROM monitoring.monitoring_runs
        WHERE run_id = $1
    `, [runId]);

    if (!result.rowCount) {
        missing("Monitoring run not found");
    }

    return result.rows[0];
}

async function requireScenario(client, query) {
    const result = await client.query(`
        SELECT
            run_id,
            scenario_id,
            scenario_family,
            original_case,
            scenario_date::text,
            split,
            required_m3,
            unmet_m3,
            is_synthetic
        FROM monitoring.scenarios
        WHERE run_id = $1
          AND scenario_id = $2
    `, [
        query.run_id,
        query.scenario_id
    ]);

    if (!result.rowCount) {
        missing("Monitoring scenario not found");
    }

    return result.rows[0];
}

async function requireSensor(client, query) {
    const result = await client.query(`
        SELECT
            run_id,
            network_id,
            sensor_id,
            asset_id,
            sensor_type,
            unit,
            node_id,
            pipe_id,
            tank_id,
            pump_id,
            zone_id,
            is_synthetic
        FROM monitoring.sensor_inventory
        WHERE run_id = $1
          AND sensor_id = $2
    `, [
        query.run_id,
        query.sensor_id
    ]);

    if (!result.rowCount) {
        missing("Monitoring sensor not found");
    }

    return result.rows[0];
}

function createFilters(base, values) {
    const conditions = [...base];
    const parameters = [...values];

    return {
        add(column, value) {
            if (value !== undefined) {
                parameters.push(value);

                conditions.push(
                    `${column} = $${parameters.length}`
                );
            }
        },

        get where() {
            return conditions.join(" AND ");
        },

        get values() {
            return [...parameters];
        }
    };
}

async function paginate(
    client,
    select,
    from,
    filters,
    order,
    query
) {
    const values = filters.values;

    const count = await client.query(`
        SELECT COUNT(*)::integer AS total
        FROM ${from}
        WHERE ${filters.where}
    `, values);

    const result = await client.query(`
        SELECT ${select}
        FROM ${from}
        WHERE ${filters.where}
        ORDER BY ${order}
        LIMIT $${values.length + 1}
        OFFSET $${values.length + 2}
    `, [
        ...values,
        query.limit,
        query.offset
    ]);

    const total = count.rows[0].total;

    return {
        count: result.rowCount,
        total,
        limit: query.limit,
        offset: query.offset,
        has_more:
            query.offset + result.rowCount < total,
        rows: result.rows
    };
}

async function listRuns(query) {
    return readOnly(async client => {
        const result = await client.query(`
            SELECT
                run_id,
                network_id,
                monitoring_version,
                pressure_threshold_m,
                sampling_interval_seconds,
                independent_fault_realization_tested,
                is_synthetic,
                real_world_validation,
                production_approved,
                physical_control_executed
            FROM monitoring.monitoring_runs
            WHERE (
                $1::text IS NULL
                OR network_id = $1
            )
            ORDER BY run_id
            LIMIT 200
        `, [query.network_id ?? null]);

        return {
            metadata: METADATA,
            count: result.rowCount,
            runs: result.rows
        };
    });
}

async function listScenarios(query) {
    return readOnly(async client => {
        const run = await requireRun(
            client,
            query.run_id
        );

        const result = await client.query(`
            SELECT
                scenario_id,
                scenario_family,
                original_case,
                scenario_date::text,
                split,
                required_m3,
                unmet_m3,
                is_synthetic
            FROM monitoring.scenarios
            WHERE run_id = $1
            ORDER BY scenario_date, scenario_id
            LIMIT 200
        `, [query.run_id]);

        return {
            metadata: METADATA,
            run,
            count: result.rowCount,
            scenarios: result.rows
        };
    });
}

async function getOverview(query) {
    return readOnly(async client => {
        const run = await requireRun(
            client,
            query.run_id
        );

        const scenario = await requireScenario(
            client,
            query
        );

        const summary = await client.query(`
            SELECT
                observation_count::integer,
                sensor_alert_samples::integer,
                unavailable_samples::integer,
                observed_low_samples::integer,
                screened_low_samples::integer,
                uncertain_low_samples::integer
            FROM monitoring.scenario_monitoring_overview
            WHERE run_id = $1
              AND scenario_id = $2
        `, [
            query.run_id,
            query.scenario_id
        ]);

        const inventory = await client.query(`
            SELECT
                sensor_type,
                COUNT(*)::integer AS sensor_count
            FROM monitoring.sensor_inventory
            WHERE run_id = $1
            GROUP BY sensor_type
            ORDER BY sensor_type
        `, [query.run_id]);

        const incidents = await client.query(`
            SELECT
                predicted_state,
                COUNT(*)::integer AS incident_count
            FROM monitoring.monitoring_incidents
            WHERE run_id = $1
              AND scenario_id = $2
            GROUP BY predicted_state
            ORDER BY predicted_state
        `, [
            query.run_id,
            query.scenario_id
        ]);

        const timeline = await client.query(`
            SELECT
                MIN(observed_at) AS start_at,
                MAX(observed_at) AS end_at
            FROM monitoring.sensor_observations
            WHERE run_id = $1
              AND scenario_id = $2
        `, [
            query.run_id,
            query.scenario_id
        ]);

        const zones = await client.query(`
            SELECT
                zone_id,
                COUNT(*)::integer AS time_steps,
                COUNT(*) FILTER (
                    WHERE human_review_required
                )::integer AS review_time_steps,
                MAX(sensor_count) AS sensor_count,
                MAX(screened_low_count)
                    AS peak_screened_low_count,
                MAX(uncertain_low_count)
                    AS peak_uncertain_low_count
            FROM monitoring.zone_monitoring_status
            WHERE run_id = $1
              AND scenario_id = $2
            GROUP BY zone_id
            ORDER BY zone_id
        `, [
            query.run_id,
            query.scenario_id
        ]);

        return {
            metadata: METADATA,
            run,
            scenario,
            summary: summary.rows[0] ?? null,
            timeline: timeline.rows[0],

            sensor_count: inventory.rows.reduce(
                (sum, row) => sum + row.sensor_count,
                0
            ),

            incident_count: incidents.rows.reduce(
                (sum, row) => sum + row.incident_count,
                0
            ),

            sensor_types: inventory.rows,
            incident_types: incidents.rows,
            zones: zones.rows
        };
    });
}

async function getSensors(query) {
    return readOnly(async client => {
        const run = await requireRun(
            client,
            query.run_id
        );

        const filters = createFilters(
            ["run_id = $1"],
            [query.run_id]
        );

        filters.add(
            "sensor_type",
            query.sensor_type
        );

        filters.add(
            "zone_id",
            query.zone_id
        );

        const page = await paginate(
            client,
            `sensor_id, asset_id, network_id,
             sensor_type, unit, node_id, pipe_id,
             tank_id, pump_id, zone_id, is_synthetic`,
            "monitoring.sensor_inventory",
            filters,
            "sensor_type, sensor_id",
            query
        );

        return {
            metadata: METADATA,
            run_id: run.run_id,
            ...page
        };
    });
}

async function getObservations(query) {
    return readOnly(async client => {
        const run = await requireRun(
            client,
            query.run_id
        );

        await requireScenario(client, query);

        const sensor = await requireSensor(
            client,
            query
        );

        const filters = createFilters(
            [
                "run_id = $1",
                "scenario_id = $2",
                "sensor_id = $3"
            ],
            [
                query.run_id,
                query.scenario_id,
                query.sensor_id
            ]
        );

        const page = await paginate(
            client,
            `observed_at, observed_value,
             predicted_state, sensor_alert,
             observed_low, screened_low,
             uncertain_low, pressure_state,
             human_review_required,
             recommended_action`,
            "monitoring.sensor_observations",
            filters,
            "observed_at",
            query
        );

        return {
            metadata: METADATA,
            run_id: query.run_id,
            scenario_id: query.scenario_id,
            sensor,
            pressure_threshold_m:
                sensor.sensor_type === "pressure"
                    ? run.pressure_threshold_m
                    : null,
            ...page
        };
    });
}

async function getZones(query) {
    return readOnly(async client => {
        const run = await requireRun(
            client,
            query.run_id
        );

        await requireScenario(client, query);

        const zone = await client.query(`
            SELECT zone_id
            FROM network.zones
            WHERE network_id = $1
              AND zone_id = $2
        `, [
            run.network_id,
            query.zone_id
        ]);

        if (!zone.rowCount) {
            missing("Monitoring zone not found");
        }

        const filters = createFilters(
            [
                "run_id = $1",
                "scenario_id = $2",
                "zone_id = $3"
            ],
            [
                query.run_id,
                query.scenario_id,
                query.zone_id
            ]
        );

        const page = await paginate(
            client,
            `observed_at, sensor_count,
             available_count, unavailable_count,
             sensor_alert_count, observed_low_count,
             screened_low_count, uncertain_low_count,
             human_review_required`,
            "monitoring.zone_monitoring_status",
            filters,
            "observed_at",
            query
        );

        return {
            metadata: METADATA,
            run_id: query.run_id,
            scenario_id: query.scenario_id,
            zone_id: query.zone_id,
            ...page
        };
    });
}

async function getIncidents(query) {
    return readOnly(async client => {
        await requireRun(
            client,
            query.run_id
        );

        await requireScenario(client, query);

        const filters = createFilters(
            [
                "run_id = $1",
                "scenario_id = $2"
            ],
            [
                query.run_id,
                query.scenario_id
            ]
        );

        filters.add(
            "sensor_type",
            query.sensor_type
        );

        filters.add(
            "sensor_id",
            query.sensor_id
        );

        filters.add(
            "zone_id",
            query.zone_id
        );

        filters.add(
            "predicted_state",
            query.predicted_state
        );

        const page = await paginate(
            client,
            `incident_id::text, sensor_id,
             asset_id, network_id, sensor_type,
             unit, zone_id, predicted_state,
             started_at, last_alert_at,
             sample_count, any_observed_low,
             human_review_required,
             confirmed_equipment_failure`,
            "monitoring.incident_details",
            filters,
            "started_at DESC, incident_id DESC",
            query
        );

        return {
            metadata: METADATA,
            run_id: query.run_id,
            scenario_id: query.scenario_id,
            ...page
        };
    });
}

module.exports = {
    listRuns,
    listScenarios,
    getOverview,
    getSensors,
    getObservations,
    getZones,
    getIncidents
};
