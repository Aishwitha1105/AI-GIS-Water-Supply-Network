
const pool = require('../config/db');
const readline = require('node:readline');

const columns = {
    model_registry: [
        'model_id', 'model_name', 'model_family',
        'task', 'model_version', 'artifact_path',
        'artifact_sha256', 'is_selected',
        'is_synthetic', 'real_world_validation',
        'production_approved', 'evaluation_mode',
        'limitations', 'provenance'
    ],

    import_sources: [
        'source_id', 'relative_path', 'sha256',
        'record_count', 'is_synthetic', 'metadata'
    ],

    groundwater_predictions: [
        'model_id', 'source_id', 'district_name',
        'month', 'actual_depth_m', 'predicted_depth_m',
        'split'
    ],

    water_demand_predictions: [
        'model_id', 'source_id', 'network_id',
        'zone_id', 'date', 'required_volume_m3',
        'prediction_m3', 'split'
    ],

    model_evaluations: [
        'model_id', 'source_id', 'evaluation_run',
        'split', 'evaluation_scope', 'district_name',
        'network_id', 'zone_id', 'metric_name',
        'metric_value', 'metric_unit', 'sample_count'
    ]
};

const expected = {
    model_registry: 7,
    import_sources: 7,
    groundwater_predictions: 3564,
    water_demand_predictions: 21920,
    model_evaluations: 836
};

function requireCondition(ok, message) {
    if (!ok) throw new Error(message);
}

async function main() {
    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        const db = await client.query(
            'SELECT current_database() AS name'
        );

        requireCondition(
            db.rows[0].name === 'water_network_db',
            'Unexpected database'
        );

        await client.query(
            'SELECT pg_advisory_xact_lock(218343)'
        );

        const counts = {};

        for (const table of Object.keys(columns)) {
            const result = await client.query(
                `SELECT EXISTS(
                    SELECT 1 FROM analytics.${table}
                ) AS occupied`
            );

            requireCondition(
                !result.rows[0].occupied,
                'Existing analytics records: ' + table
            );

            counts[table] = 0;
        }

        let complete = false;

        const input = readline.createInterface({
            input: process.stdin,
            crlfDelay: Infinity
        });

        for await (const line of input) {
            requireCondition(
                !complete,
                'Unexpected input after completion'
            );

            const msg = JSON.parse(line);

            if (msg.complete === true) {
                complete = true;
                continue;
            }

            const table = msg.table;

            requireCondition(
                Object.hasOwn(columns, table),
                'Unknown analytics table'
            );

            requireCondition(
                Array.isArray(msg.rows),
                'Invalid row collection'
            );

            const cols = columns[table];
            const values = [];

            const tuples = msg.rows.map(row => {
                requireCondition(
                    Array.isArray(row) &&
                    row.length === cols.length,
                    'Invalid row width: ' + table
                );

                return '(' + row.map(value => {
                    values.push(value);
                    return '$' + values.length;
                }).join(',') + ')';
            });

            if (tuples.length) {
                await client.query(
                    `INSERT INTO analytics.${table}
                    (${cols.map(c => '"' + c + '"').join(',')})
                    VALUES ${tuples.join(',')}`,
                    values
                );
            }

            counts[table] += msg.rows.length;
        }

        requireCondition(complete, 'Incomplete input');

        for (const [table, count] of Object.entries(counts)) {
            const result = await client.query(
                `SELECT count(*) FROM analytics.${table}`
            );

            requireCondition(
                count === expected[table] &&
                Number(result.rows[0].count) === count,
                'Record count mismatch: ' + table
            );
        }

        const selected = await client.query(`
            SELECT
                (SELECT count(*)
                 FROM analytics.selected_groundwater_predictions)
                    AS groundwater,

                (SELECT count(*)
                 FROM analytics.selected_water_demand_predictions)
                    AS demand,

                (SELECT count(*)
                 FROM analytics.model_registry
                 WHERE is_selected)
                    AS selected_models
        `);

        const s = selected.rows[0];

        requireCondition(
            Number(s.groundwater) === 1188 &&
            Number(s.demand) === 5480 &&
            Number(s.selected_models) === 2,
            'Selected model coverage mismatch'
        );

        console.table(counts);
        console.table(selected.rows);

        await client.query('COMMIT');

        console.log(
            'PASS: forecasting analytics import committed'
        );

    } catch (error) {
        await client.query('ROLLBACK');
        throw error;

    } finally {
        client.release();
    }
}

main()
    .catch(error => {
        console.error(
            'Forecasting import failed:', error.message
        );

        process.exitCode = 1;
        process.stdin.destroy();
    })
    .finally(() => pool.end());
