
const pool = require("../config/db");
const AppError = require("../utils/AppError");

const {
    MAINTENANCE_CATEGORIES
} = require("../utils/pipelineAnalyticsValidation");

const METADATA = Object.freeze({
    data_mode: "EXPERIMENTAL_PIPELINE_ASSESSMENT",
    is_synthetic: true,
    real_world_validation: false,
    production_approved: false,
    live_monitoring: false,
    human_approval_required: true,
    physical_control_enabled: false,
    ai_scores_are_failure_probabilities: false,
    shortlist_is_work_order: false,
    primary_ranking: "frozen_30d_asset_rate"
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
        "PIPELINE_ANALYTICS_NOT_FOUND"
    );
}

async function requireNetwork(client, networkId) {
    const result = await client.query(`
        SELECT network_id, is_synthetic
        FROM network.networks
        WHERE network_id = $1
    `, [networkId]);

    if (!result.rowCount) {
        missing("Network not found");
    }

    if (result.rows[0].is_synthetic !== true) {
        missing("Experimental network not available");
    }

    return result.rows[0];
}

async function resolveAssessment(client, query) {
    await requireNetwork(
        client,
        query.network_id
    );

    const result = await client.query(`
        SELECT MAX(assessment_date)::text
            AS assessment_date
        FROM analytics.pipeline_risk
        WHERE network_id = $1
          AND (
              $2::date IS NULL
              OR assessment_date = $2::date
          )
    `, [
        query.network_id,
        query.assessment_date ?? null
    ]);

    const date = result.rows[0].assessment_date;

    if (!date) {
        missing("Pipeline assessment not found");
    }

    return date;
}

async function listAssessments(query) {
    return readOnly(async client => {
        await requireNetwork(
            client,
            query.network_id
        );

        const result = await client.query(`
            SELECT
                assessment_date::text,
                COUNT(*)::integer AS pipe_count
            FROM analytics.pipeline_risk
            WHERE network_id = $1
            GROUP BY assessment_date
            ORDER BY assessment_date DESC
            LIMIT 200
        `, [query.network_id]);

        return {
            metadata: METADATA,
            network_id: query.network_id,
            count: result.rowCount,
            latest_assessment_date:
                result.rows[0]?.assessment_date ?? null,
            assessments: result.rows
        };
    });
}

async function getOverview(query) {
    return readOnly(async client => {
        const date = await resolveAssessment(
            client,
            query
        );

        const values = [
            query.network_id,
            date
        ];

        const summary = await client.query(`
            SELECT
                COUNT(*)::integer AS assessed_pipes,

                COUNT(*) FILTER (
                    WHERE hydraulic_screening_accepted
                )::integer AS hydraulic_screening_accepted,

                COUNT(*) FILTER (
                    WHERE NOT hydraulic_screening_accepted
                )::integer AS hydraulic_screening_unverified,

                COUNT(*) FILTER (
                    WHERE snapshot_eligible
                )::integer AS snapshot_eligible,

                COUNT(*) FILTER (
                    WHERE NOT snapshot_eligible
                )::integer AS snapshot_ineligible,

                COUNT(*) FILTER (
                    WHERE structural_dependency_flag
                )::integer AS structural_dependencies,

                COUNT(*) FILTER (
                    WHERE observed_shortage_flag IS TRUE
                )::integer AS observed_shortage_pipes,

                COUNT(*) FILTER (
                    WHERE observed_shortage_flag IS NULL
                )::integer AS shortage_evidence_unavailable,

                COUNT(*) FILTER (
                    WHERE shortlist_position IS NOT NULL
                )::integer AS shortlisted_pipes

            FROM analytics.pipeline_risk_overview
            WHERE network_id = $1
              AND assessment_date = $2::date
        `, values);

        const categories = await client.query(`
            SELECT
                maintenance_category,
                COUNT(*)::integer AS pipe_count
            FROM analytics.pipeline_risk
            WHERE network_id = $1
              AND assessment_date = $2::date
            GROUP BY maintenance_category
        `, values);

        const zones = await client.query(`
            SELECT
                p.zone_id,
                r.maintenance_category,
                COUNT(*)::integer AS pipe_count
            FROM analytics.pipeline_risk r
            JOIN network.pipes p
              ON p.network_id = r.network_id
             AND p.pipe_id = r.pipe_id
            WHERE r.network_id = $1
              AND r.assessment_date = $2::date
            GROUP BY
                p.zone_id,
                r.maintenance_category
            ORDER BY
                p.zone_id,
                r.maintenance_category
        `, values);

        const totals = summary.rows[0];

        const categoryCounts = new Map(
            categories.rows.map(row => [
                row.maintenance_category,
                row.pipe_count
            ])
        );

        return {
            metadata: METADATA,
            network_id: query.network_id,
            assessment_date: date,
            summary: totals,

            categories: MAINTENANCE_CATEGORIES.map(
                category => {
                    const count =
                        categoryCounts.get(category) ?? 0;

                    return {
                        maintenance_category: category,
                        pipe_count: count,
                        percentage:
                            totals.assessed_pipes > 0
                                ? Number(
                                    (
                                        count /
                                        totals.assessed_pipes *
                                        100
                                    ).toFixed(2)
                                )
                                : 0
                    };
                }
            ),

            zones: zones.rows
        };
    });
}

async function getRisks(query) {
    return readOnly(async client => {
        const date = await resolveAssessment(
            client,
            query
        );

        const conditions = [
            "r.network_id = $1",
            "r.assessment_date = $2::date"
        ];

        const values = [
            query.network_id,
            date
        ];

        if (query.maintenance_category !== undefined) {
            values.push(query.maintenance_category);

            conditions.push(
                `r.maintenance_category = $${values.length}`
            );
        }

        if (query.zone_id !== undefined) {
            values.push(query.zone_id);

            conditions.push(
                `p.zone_id = $${values.length}`
            );
        }

        const from = `
            FROM analytics.pipeline_risk_overview r
            JOIN network.pipes p
              ON p.network_id = r.network_id
             AND p.pipe_id = r.pipe_id
            WHERE ${conditions.join(" AND ")}
        `;

        const count = await client.query(`
            SELECT COUNT(*)::integer AS total
            ${from}
        `, values);

        const result = await client.query(`
            SELECT
                r.*,
                p.zone_id,
                r.assessment_date::text
                    AS assessment_date
            ${from}
            ORDER BY
                CASE r.maintenance_category
                    WHEN 'SERVICE_CRITICAL' THEN 1
                    WHEN 'STRUCTURAL_DEPENDENCY' THEN 2
                    WHEN 'ENGINEERING_REVIEW_REQUIRED' THEN 3
                    ELSE 4
                END,
                r.pipe_id
            LIMIT $${values.length + 1}
            OFFSET $${values.length + 2}
        `, [
            ...values,
            query.limit,
            query.offset
        ]);

        const total = count.rows[0].total;

        return {
            metadata: METADATA,
            network_id: query.network_id,
            assessment_date: date,
            total,
            count: result.rowCount,
            limit: query.limit,
            offset: query.offset,
            has_more:
                query.offset + result.rowCount < total,
            rows: result.rows
        };
    });
}

async function getDetails(query) {
    return readOnly(async client => {
        const date = await resolveAssessment(
            client,
            query
        );

        const result = await client.query(`
            SELECT
                r.*,
                r.assessment_date::text
                    AS assessment_date,
                p.zone_id,
                p.start_node_id,
                p.end_node_id,

                c.consumers_without_source_path,
                c.population_without_source_path,
                c.consumers_without_any_supply_path,
                c.population_without_any_supply_path,

                c.hydraulic_consequence_verified,
                c.hydraulic_required_volume_m3,
                c.hydraulic_delivered_volume_m3,
                c.hydraulic_unmet_volume_m3,
                c.hydraulic_satisfaction_pct,
                c.hydraulic_maximum_consumer_pressure_m,
                c.hydraulic_population_hours_of_shortage,

                c.source_storage_accounting_fully_verified,

                s.asset_rate_1d,
                s.asset_rank_1d,
                s.asset_rate_7d,
                s.asset_rank_7d

            FROM analytics.pipeline_risk_overview r

            JOIN network.pipes p
              ON p.network_id = r.network_id
             AND p.pipe_id = r.pipe_id

            JOIN analytics.pipeline_criticality c
              ON c.network_id = r.network_id
             AND c.pipe_id = r.pipe_id

            JOIN analytics.pipeline_susceptibility s
              ON s.network_id = r.network_id
             AND s.pipe_id = r.pipe_id
             AND s.assessment_date = r.assessment_date

            WHERE r.network_id = $1
              AND r.assessment_date = $2::date
              AND r.pipe_id = $3
        `, [
            query.network_id,
            date,
            query.pipe_id
        ]);

        if (!result.rowCount) {
            missing("Pipeline assessment not found");
        }

        return {
            metadata: METADATA,
            network_id: query.network_id,
            assessment_date: date,
            pipeline: result.rows[0]
        };
    });
}

async function getShortlist(query) {
    return readOnly(async client => {
        const date = await resolveAssessment(
            client,
            query
        );

        const result = await client.query(`
            SELECT
                r.pipe_id,
                p.zone_id,
                r.shortlist_position,
                r.maintenance_category,
                r.asset_rate_30d,
                r.asset_rank_30d,
                r.snapshot_eligible,
                r.hydraulic_screening_accepted,
                r.recommended_action,
                r.recommendation_reason,
                r.human_approval_required,
                r.physical_control_executed

            FROM analytics.pipeline_risk_overview r

            JOIN network.pipes p
              ON p.network_id = r.network_id
             AND p.pipe_id = r.pipe_id

            WHERE r.network_id = $1
              AND r.assessment_date = $2::date
              AND r.shortlist_position IS NOT NULL

            ORDER BY r.shortlist_position
            LIMIT 250
        `, [
            query.network_id,
            date
        ]);

        return {
            metadata: METADATA,
            network_id: query.network_id,
            assessment_date: date,
            count: result.rowCount,
            shortlist: result.rows
        };
    });
}

module.exports = {
    listAssessments,
    getOverview,
    getRisks,
    getDetails,
    getShortlist
};
