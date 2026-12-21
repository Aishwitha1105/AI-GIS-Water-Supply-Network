const pool = require("../config/db");
const AppError = require("../utils/AppError");

const RETROSPECTIVE = "RETROSPECTIVE_FORECAST_EVALUATION";

const RESEARCH_FLAGS = Object.freeze({
    live_forecast: false,
    real_world_validation: false,
    production_approved: false,
    physical_control_enabled: false,
    human_review_required: true
});

function predictionMetadata(synthetic) {
    return {
        data_mode: RETROSPECTIVE,
        is_synthetic: synthetic,
        ...RESEARCH_FLAGS
    };
}

const HISTORICAL_METADATA = Object.freeze({
    data_mode: "HISTORICAL_OBSERVATIONS",
    is_synthetic: false,
    live_monitoring: false,
    ...RESEARCH_FLAGS
});

const MODEL_COLUMNS = `
    model_id, model_name, model_family, task,
    model_version, is_selected, is_synthetic,
    real_world_validation, production_approved,
    evaluation_mode, limitations
`;

// Only the verified one-step historical model families are exposed.
// This excludes later live or production models until their contracts are reviewed.
const MODEL_COMPATIBILITY = `
    m.is_selected IS TRUE
    AND m.real_world_validation IS FALSE
    AND m.production_approved IS FALSE
    AND (
        (m.task = 'water_demand_forecasting'
         AND m.evaluation_mode = 'rolling_one_day_ahead'
         AND m.is_synthetic IS TRUE)
        OR
        (m.task = 'groundwater_forecasting'
         AND m.evaluation_mode = 'rolling_one_month_ahead'
         AND m.is_synthetic IS FALSE)
    )
`;

function missing(message) {
    return new AppError(message, 404, "FORECASTING_DATA_NOT_FOUND");
}

function inconsistent() {
    return new AppError(
        "Stored forecasting data is inconsistent or exceeds supported coverage",
        500,
        "FORECASTING_DATA_INCONSISTENT"
    );
}

async function readOnly(work) {
    const client = await pool.connect();

    try {
        await client.query(
            "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY"
        );
        await client.query("SET LOCAL statement_timeout = '10000ms'");

        const result = await work(client);

        await client.query("COMMIT");
        return result;
    } catch (error) {
        try {
            await client.query("ROLLBACK");
        } catch {
            // Keep the original error.
        }
        throw error;
    } finally {
        client.release();
    }
}

function bounded(rows, maximum) {
    if (rows.length > maximum) {
        throw inconsistent();
    }
    return rows;
}

function uniqueSeries(rows, maximum, timeKey) {
    bounded(rows, maximum);
    const dates = new Set();

    for (const row of rows) {
        if (dates.has(row[timeKey])) {
            throw inconsistent();
        }
        dates.add(row[timeKey]);
    }

    return rows;
}

async function selectedModels(client, task) {
    const { rows } = await client.query(`
        SELECT ${MODEL_COLUMNS}
        FROM analytics.model_registry m
        WHERE m.task = $1 AND ${MODEL_COMPATIBILITY}
        ORDER BY model_id
        LIMIT 101
    `, [task]);

    return bounded(rows, 100);
}

async function requireModel(client, modelId, task = null) {
    const { rows } = await client.query(`
        SELECT ${MODEL_COLUMNS}
        FROM analytics.model_registry m
        WHERE m.model_id = $1
          AND ${MODEL_COMPATIBILITY}
          AND ($2::text IS NULL OR m.task = $2)
    `, [modelId, task]);

    if (!rows.length) {
        throw missing("Selected forecasting model not found");
    }

    if (rows.length !== 1) {
        throw inconsistent();
    }

    return rows[0];
}

async function listDemandCatalogue() {
    return readOnly(async client => {
        const models = await selectedModels(client, "water_demand_forecasting");
        const { rows } = await client.query(`
            SELECT p.model_id, p.network_id, p.zone_id, p.split,
                   p.forecast_horizon_days, p.assessment_mode,
                   p.is_synthetic, COUNT(*)::integer AS record_count,
                   MIN(p.date)::text AS start_date,
                   MAX(p.date)::text AS end_date
            FROM analytics.selected_water_demand_predictions p
            JOIN analytics.model_registry m ON m.model_id = p.model_id
            WHERE ${MODEL_COMPATIBILITY}
              AND m.task = 'water_demand_forecasting'
              AND p.is_synthetic IS TRUE
              AND p.assessment_mode = $1
              AND p.forecast_horizon_days = 1
              AND p.split IN ('test', 'validation')
            GROUP BY p.model_id, p.network_id, p.zone_id, p.split,
                     p.forecast_horizon_days, p.assessment_mode, p.is_synthetic
            ORDER BY p.model_id, p.network_id, p.zone_id, p.split
            LIMIT 1001
        `, [RETROSPECTIVE]);

        const periods = bounded(rows, 1000);

        return {
            metadata: predictionMetadata(true),
            models,
            count: periods.length,
            periods
        };
    });
}

async function getDemandSeries(query) {
    return readOnly(async client => {
        const model = await requireModel(client, query.model_id, "water_demand_forecasting");
        const { rows } = await client.query(`
            SELECT date::text AS date, required_volume_m3, prediction_m3,
                   source_id
            FROM analytics.selected_water_demand_predictions
            WHERE model_id = $1 AND network_id = $2 AND zone_id = $3
              AND split = $4 AND date BETWEEN $5::date AND $6::date
              AND assessment_mode = $7
              AND forecast_horizon_days = 1
              AND is_synthetic IS TRUE
            ORDER BY date
            LIMIT 1097
        `, [
            query.model_id, query.network_id, query.zone_id, query.split,
            query.start_date, query.end_date, RETROSPECTIVE
        ]);

        uniqueSeries(rows, 1096, "date");

        return {
            metadata: predictionMetadata(true),
            model,
            selection: query,
            forecast_horizon_days: 1,
            count: rows.length,
            rows
        };
    });
}

async function listGroundwaterCatalogue() {
    return readOnly(async client => {
        const models = await selectedModels(client, "groundwater_forecasting");
        const predictions = await client.query(`
            SELECT p.model_id, p.district_name, p.split,
                   p.forecast_horizon_months, p.assessment_mode,
                   p.is_synthetic, COUNT(*)::integer AS record_count,
                   MIN(p.month)::text AS start_date,
                   MAX(p.month)::text AS end_date
            FROM analytics.selected_groundwater_predictions p
            JOIN analytics.model_registry m ON m.model_id = p.model_id
            WHERE ${MODEL_COMPATIBILITY}
              AND m.task = 'groundwater_forecasting'
              AND p.is_synthetic IS FALSE
              AND p.assessment_mode = $1
              AND p.forecast_horizon_months = 1
              AND p.split IN ('test', 'validation')
            GROUP BY p.model_id, p.district_name, p.split,
                     p.forecast_horizon_months, p.assessment_mode, p.is_synthetic
            ORDER BY p.model_id, p.district_name, p.split
            LIMIT 1001
        `, [RETROSPECTIVE]);

        const observed = await client.query(`
            SELECT district_name, source,
                   COUNT(*)::integer AS record_count,
                   MIN(month)::text AS start_date,
                   MAX(month)::text AS end_date
            FROM regional.groundwater_monthly
            GROUP BY district_name, source
            ORDER BY district_name, source
            LIMIT 1001
        `);

        const periods = bounded(predictions.rows, 1000);

        return {
            metadata: predictionMetadata(false),
            models,
            count: periods.length,
            periods,
            observation_periods: bounded(observed.rows, 1000)
        };
    });
}

async function getGroundwaterSeries(query) {
    return readOnly(async client => {
        const model = await requireModel(client, query.model_id, "groundwater_forecasting");
        const { rows } = await client.query(`
            SELECT month::text AS month, actual_depth_m, predicted_depth_m,
                   source_id
            FROM analytics.selected_groundwater_predictions
            WHERE model_id = $1 AND district_name = $2 AND split = $3
              AND month BETWEEN $4::date AND $5::date
              AND assessment_mode = $6
              AND forecast_horizon_months = 1
              AND is_synthetic IS FALSE
            ORDER BY month
            LIMIT 123
        `, [
            query.model_id, query.district_name, query.split,
            query.start_date, query.end_date, RETROSPECTIVE
        ]);

        uniqueSeries(rows, 122, "month");

        return {
            metadata: predictionMetadata(false),
            model,
            selection: query,
            forecast_horizon_months: 1,
            count: rows.length,
            rows
        };
    });
}

async function getGroundwaterObservations(query) {
    return readOnly(async client => {
        const { rows } = await client.query(`
            SELECT month::text AS month, mean_groundwater_depth_m,
                   median_groundwater_depth_m, min_groundwater_depth_m,
                   max_groundwater_depth_m, std_groundwater_depth_m,
                   well_count, observation_count, source
            FROM regional.groundwater_monthly
            WHERE district_name = $1 AND source = $2
              AND month BETWEEN $3::date AND $4::date
            ORDER BY month
            LIMIT 123
        `, [query.district_name, query.source, query.start_date, query.end_date]);

        uniqueSeries(rows, 122, "month");

        return {
            metadata: HISTORICAL_METADATA,
            selection: query,
            count: rows.length,
            rows
        };
    });
}

async function listClimateCatalogue() {
    return readOnly(async client => {
        const { rows } = await client.query(`
            SELECT 'monthly' AS frequency, district_name, source,
                   COUNT(*)::integer AS record_count,
                   MIN(month)::text AS start_date,
                   MAX(month)::text AS end_date
            FROM regional.climate_monthly
            GROUP BY district_name, source
            UNION ALL
            SELECT 'daily' AS frequency, district_name, source,
                   COUNT(*)::integer AS record_count,
                   MIN(date)::text AS start_date,
                   MAX(date)::text AS end_date
            FROM regional.climate_daily
            GROUP BY district_name, source
            ORDER BY district_name, frequency, source
            LIMIT 1001
        `);

        const periods = bounded(rows, 1000);

        return {
            metadata: HISTORICAL_METADATA,
            count: periods.length,
            periods
        };
    });
}

async function getClimateMonthly(query) {
    return readOnly(async client => {
        const { rows } = await client.query(`
            SELECT month::text AS month, temperature_mean_c,
                   temperature_max_c, temperature_min_c,
                   relative_humidity_pct, precipitation_total_mm,
                   rainy_days, observed_days, expected_days, coverage_pct,
                   climate_grid_latitude, climate_grid_longitude, source
            FROM regional.climate_monthly
            WHERE district_name = $1 AND source = $2
              AND month BETWEEN $3::date AND $4::date
            ORDER BY month
            LIMIT 123
        `, [query.district_name, query.source, query.start_date, query.end_date]);

        uniqueSeries(rows, 122, "month");

        return {
            metadata: HISTORICAL_METADATA,
            selection: query,
            frequency: "monthly",
            count: rows.length,
            rows
        };
    });
}

async function getClimateDaily(query) {
    return readOnly(async client => {
        const { rows } = await client.query(`
            SELECT date::text AS date, temperature_mean_c,
                   temperature_max_c, temperature_min_c, relative_humidity_pct,
                   precipitation_mm, source, time_standard,
                   climate_grid_latitude, climate_grid_longitude, spatial_method
            FROM regional.climate_daily
            WHERE district_name = $1 AND source = $2
              AND date BETWEEN $3::date AND $4::date
            ORDER BY date
            LIMIT 367
        `, [query.district_name, query.source, query.start_date, query.end_date]);

        uniqueSeries(rows, 366, "date");

        return {
            metadata: HISTORICAL_METADATA,
            selection: query,
            frequency: "daily",
            count: rows.length,
            rows
        };
    });
}

async function getEvaluations(query) {
    return readOnly(async client => {
        const model = await requireModel(client, query.model_id);
        const { rows } = await client.query(`
            SELECT evaluation_id::text AS evaluation_id, model_id,
                   source_id, evaluation_run, split, evaluation_scope,
                   district_name, network_id, zone_id, metric_name,
                   metric_value, metric_unit, sample_count::text AS sample_count
            FROM analytics.model_evaluations
            WHERE model_id = $1 AND split = $2
            ORDER BY evaluation_run, evaluation_scope, network_id,
                     district_name, zone_id, metric_name, evaluation_id
            LIMIT 5001
        `, [query.model_id, query.split]);

        bounded(rows, 5000);

        return {
            metadata: predictionMetadata(model.is_synthetic),
            model,
            selection: query,
            count: rows.length,
            rows
        };
    });
}

module.exports = {
    listDemandCatalogue,
    getDemandSeries,
    listGroundwaterCatalogue,
    getGroundwaterSeries,
    getGroundwaterObservations,
    listClimateCatalogue,
    getClimateMonthly,
    getClimateDaily,
    getEvaluations
};