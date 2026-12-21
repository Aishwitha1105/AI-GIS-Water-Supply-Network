const pool = require("../config/db");
const AppError = require("../utils/AppError");

const metadata = Object.freeze({
    is_synthetic: true,
    live_monitoring: false,
    live_forecast: false,
    real_world_validation: false,
    production_approved: false,
    human_review_required: true,
    physical_control_enabled: false
});

function inconsistent() {
    return new AppError("Stored planning data is inconsistent or exceeds supported coverage",
        500, "PLANNING_DATA_INCONSISTENT");
}

async function readOnly(work) {
    const client = await pool.connect();
    try {
        await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
        await client.query("SET LOCAL statement_timeout = '10000ms'");
        const result = await work(client);
        await client.query("COMMIT");
        return result;
    } catch (error) {
        try { await client.query("ROLLBACK"); } catch { /* retain original error */ }
        throw error;
    } finally {
        client.release();
    }
}

function checked(rows, max, keys, predicate = () => true) {
    const seen = new Set();
    if (rows.length > max) throw inconsistent();
    for (const row of rows) {
        if (keys.some(key => typeof row[key] !== "string" || !row[key]) ||
            !predicate(row)) throw inconsistent();
        const key = JSON.stringify(keys.map(name => row[name]));
        if (seen.has(key)) throw inconsistent();
        seen.add(key);
    }
    return rows;
}

function synthetic(row, approval) {
    return row.is_synthetic === true &&
        row.physical_control_executed === false &&
        row[approval] === true;
}

async function networkCatalogue(client) {
    const { rows } = await client.query(`
        WITH daily AS (
            SELECT network_id, COUNT(*)::int AS daily_count,
                   MIN(date)::text AS start_date, MAX(date)::text AS end_date
            FROM analytics.daily_resource_assessments GROUP BY network_id
        ), zones AS (
            SELECT network_id, COUNT(*)::int AS zone_record_count,
                   COUNT(DISTINCT scenario_id)::int AS scenario_count,
                   COUNT(DISTINCT zone_id)::int AS zone_count
            FROM analytics.zone_decision_support GROUP BY network_id
        ), candidates AS (
            SELECT network_id, COUNT(*)::int AS candidate_count
            FROM analytics.transfer_candidates GROUP BY network_id
        ), strategies AS (
            SELECT network_id, COUNT(*)::int AS strategy_count,
                   COUNT(*) FILTER (WHERE verified_donor_transfer IS TRUE)::int AS verified_strategy_count
            FROM analytics.redistribution_strategies GROUP BY network_id
        ), networks AS (
            SELECT network_id FROM daily UNION SELECT network_id FROM zones
            UNION SELECT network_id FROM candidates UNION SELECT network_id FROM strategies
        )
        SELECT n.network_id, COALESCE(d.daily_count,0) AS daily_count,
            d.start_date, d.end_date,
            COALESCE(z.zone_record_count,0) AS zone_record_count,
            COALESCE(z.scenario_count,0) AS scenario_count,
            COALESCE(z.zone_count,0) AS zone_count,
            COALESCE(c.candidate_count,0) AS candidate_count,
            COALESCE(s.strategy_count,0) AS strategy_count,
            COALESCE(s.verified_strategy_count,0) AS verified_strategy_count
        FROM networks n LEFT JOIN daily d USING(network_id)
        LEFT JOIN zones z USING(network_id)
        LEFT JOIN candidates c USING(network_id)
        LEFT JOIN strategies s USING(network_id)
        ORDER BY n.network_id LIMIT 101
    `);
    return checked(rows, 100, ["network_id"]);
}

async function listCatalogue() {
    return readOnly(async client => {
        const networks = await networkCatalogue(client);
        return { metadata, count: networks.length, networks };
    });
}

async function knownNetwork(client, networkId) {
    const networks = await networkCatalogue(client);
    const network = networks.find(item => item.network_id === networkId);
    if (!network) throw new AppError("Planning network not found", 404, "PLANNING_DATA_NOT_FOUND");
    return network;
}

async function getAllocation({ network_id }) {
    return readOnly(async client => {
        const network = await knownNetwork(client, network_id);
        const { rows: daily } = await client.query(`
            SELECT network_id, date::text AS date, source_id, split,
                forecast_demand_m3, available_volume_m3, max_withdrawal_lps,
                withdrawal_upper_bound_m3, forecast_source_balance_m3,
                potential_source_deficit_m3, potential_source_surplus_m3,
                resource_state, is_synthetic, hydraulic_delivery_verified,
                source_availability_assumed_known, human_review_required,
                physical_control_executed, assessment_mode
            FROM analytics.daily_resource_assessments
            WHERE network_id = $1 ORDER BY date, source_id, split LIMIT 2001
        `, [network_id]);
        const { rows: zones } = await client.query(`
            SELECT network_id, scenario_id, zone_id, source_id, scenario_family,
                date::text AS date, required_m3, delivered_m3, unmet_m3,
                service_satisfaction_pct, minimum_pressure_m, shortage_minutes,
                affected_population, initial_storage_m3, final_storage_m3,
                minimum_storage_m3, usable_capacity_m3, final_storage_pct,
                is_synthetic, real_world_validation, transferable_surplus_verified,
                physical_control_executed, direct_candidate_count, decision,
                monitoring_intervals, pressure_sensor_samples, observed_low_samples,
                screened_low_samples, uncertain_low_samples, unavailable_pressure_samples,
                pressure_sensor_alert_samples, monitoring_review_required,
                monitoring_available, monitoring_version,
                monitoring_reliability_established, human_approval_required,
                daily_transfer_verified, production_approved, assessment_mode,
                recommended_action, monitoring_action
            FROM analytics.zone_decision_support
            WHERE network_id = $1 ORDER BY date, scenario_id, zone_id LIMIT 1001
        `, [network_id]);
        checked(daily, 2000, ["date", "source_id", "split"], row =>
            synthetic(row, "human_review_required") &&
            row.assessment_mode === "CONDITIONAL_SOURCE_BUDGET_SCREENING" &&
            row.hydraulic_delivery_verified === false);
        checked(zones, 1000, ["scenario_id", "zone_id"], row =>
            synthetic(row, "human_approval_required") &&
            row.real_world_validation === false && row.production_approved === false &&
            row.assessment_mode === "RETROSPECTIVE_SIMULATION_REPLAY");
        if (daily.length !== network.daily_count || zones.length !== network.zone_record_count) {
            throw inconsistent();
        }
        return { metadata, network_id, daily, zones };
    });
}

async function getHydraulic({ network_id }) {
    return readOnly(async client => {
        const network = await knownNetwork(client, network_id);
        const { rows: candidates } = await client.query(`
            SELECT network_id, scenario_id, donor, receiver, connection_id, source_id,
                open_minutes, receiver_unmet_m3, donor_minimum_storage_m3,
                donor_final_storage_m3, screening_state, verified_transfer,
                transferable_volume_m3, is_synthetic, human_approval_required,
                physical_control_executed
            FROM analytics.transfer_candidates WHERE network_id = $1
            ORDER BY scenario_id, connection_id, donor, receiver LIMIT 501
        `, [network_id]);
        const { rows: strategies } = await client.query(`
            SELECT network_id, case_id, source_id, receiver_zones, baseline_unmet_m3,
                verified_donor_transfer, decision, verification_status,
                verification_baseline_unmet_m3, selected_connection_id,
                selected_donor, selected_receiver, net_transfer_m3,
                shortage_reduction_m3, strategy_unmet_m3, energy_kwh,
                simulation_horizon_hours, applicable_to_daily_replay,
                CASE WHEN jsonb_typeof(strategy_details->'selected'->'checks') = 'object'
                     THEN strategy_details->'selected'->'checks' ELSE NULL END AS verification_checks,
                is_synthetic, human_approval_required, physical_control_executed
            FROM analytics.redistribution_strategies WHERE network_id = $1
            ORDER BY case_id LIMIT 101
        `, [network_id]);
        checked(candidates, 500, ["scenario_id", "connection_id", "donor", "receiver"],
            row => synthetic(row, "human_approval_required"));
        checked(strategies, 100, ["case_id"], row =>
            synthetic(row, "human_approval_required") &&
            row.applicable_to_daily_replay === false);
        if (candidates.length !== network.candidate_count ||
            strategies.length !== network.strategy_count ||
            strategies.filter(row => row.verified_donor_transfer === true).length !==
                network.verified_strategy_count) throw inconsistent();
        return { metadata, network_id, candidates, strategies };
    });
}

module.exports = { listCatalogue, getAllocation, getHydraulic };