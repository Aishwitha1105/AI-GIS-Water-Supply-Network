
-- Pipeline analytics for the synthetic distribution network.
-- Numerical acceptance does not imply real-world validation.

CREATE TABLE analytics.pipeline_criticality (
    network_id text NOT NULL,
    pipe_id text NOT NULL,

    source_id text NOT NULL
        REFERENCES analytics.import_sources,

    is_structural_bridge boolean NOT NULL,
    alternative_path_exists boolean NOT NULL,

    consumers_without_source_path integer NOT NULL
        CHECK (consumers_without_source_path >= 0),

    population_without_source_path integer NOT NULL
        CHECK (population_without_source_path >= 0),

    consumers_without_any_supply_path integer NOT NULL
        CHECK (consumers_without_any_supply_path >= 0),

    population_without_any_supply_path integer NOT NULL
        CHECK (population_without_any_supply_path >= 0),

    hydraulic_screening_accepted boolean NOT NULL,

    hydraulic_validation_status text NOT NULL
        CHECK (
            hydraulic_validation_status IN (
                'ACCEPTED_300S',
                'ACCEPTED_60S',
                'NUMERICALLY_UNVERIFIED'
            )
        ),

    hydraulic_consequence_verified boolean NOT NULL,

    hydraulic_required_volume_m3 double precision,
    hydraulic_delivered_volume_m3 double precision,
    hydraulic_unmet_volume_m3 double precision,
    hydraulic_additional_unmet_volume_m3 double precision,
    hydraulic_satisfaction_pct double precision,
    hydraulic_minimum_consumer_pressure_m double precision,
    hydraulic_maximum_consumer_pressure_m double precision,

    hydraulic_affected_population integer
        CHECK (hydraulic_affected_population >= 0),

    hydraulic_population_hours_of_shortage double precision,

    topology_details jsonb NOT NULL,
    hydraulic_details jsonb NOT NULL,
    diagnostic_details jsonb NOT NULL,

    is_synthetic boolean NOT NULL DEFAULT true
        CHECK (is_synthetic IS TRUE),

    real_world_validation boolean NOT NULL DEFAULT false
        CHECK (real_world_validation IS FALSE),

    source_storage_accounting_fully_verified boolean
        NOT NULL DEFAULT false
        CHECK (
            source_storage_accounting_fully_verified IS FALSE
        ),

    physical_control_executed boolean NOT NULL DEFAULT false
        CHECK (physical_control_executed IS FALSE),

    PRIMARY KEY (network_id, pipe_id),

    FOREIGN KEY (network_id, pipe_id)
        REFERENCES network.pipes,

    CHECK (
        hydraulic_screening_accepted =
        (
            hydraulic_validation_status IN (
                'ACCEPTED_300S',
                'ACCEPTED_60S'
            )
        )
    ),

    CHECK (
        hydraulic_consequence_verified =
        hydraulic_screening_accepted
    ),

    CHECK (
        hydraulic_screening_accepted
        OR (
            hydraulic_required_volume_m3 IS NULL
            AND hydraulic_delivered_volume_m3 IS NULL
            AND hydraulic_unmet_volume_m3 IS NULL
            AND hydraulic_additional_unmet_volume_m3 IS NULL
            AND hydraulic_satisfaction_pct IS NULL
            AND hydraulic_minimum_consumer_pressure_m IS NULL
            AND hydraulic_maximum_consumer_pressure_m IS NULL
            AND hydraulic_affected_population IS NULL
            AND hydraulic_population_hours_of_shortage IS NULL
        )
    ),

    CHECK (
        NOT hydraulic_screening_accepted
        OR (
            hydraulic_required_volume_m3 IS NOT NULL
            AND hydraulic_delivered_volume_m3 IS NOT NULL
            AND hydraulic_unmet_volume_m3 IS NOT NULL
            AND hydraulic_additional_unmet_volume_m3 IS NOT NULL
            AND hydraulic_satisfaction_pct IS NOT NULL
            AND hydraulic_minimum_consumer_pressure_m IS NOT NULL
            AND hydraulic_maximum_consumer_pressure_m IS NOT NULL
            AND hydraulic_affected_population IS NOT NULL
            AND hydraulic_population_hours_of_shortage IS NOT NULL
        )
    ),

    CHECK (hydraulic_required_volume_m3 >= 0),
    CHECK (hydraulic_delivered_volume_m3 >= 0),
    CHECK (hydraulic_unmet_volume_m3 >= 0),

    CHECK (
        hydraulic_satisfaction_pct BETWEEN 0 AND 100.000001
    ),

    CHECK (
        hydraulic_minimum_consumer_pressure_m
        <= hydraulic_maximum_consumer_pressure_m
    ),

    CHECK (
        hydraulic_population_hours_of_shortage >= 0
    ),

    CHECK (jsonb_typeof(topology_details) = 'object'),
    CHECK (jsonb_typeof(hydraulic_details) = 'object'),
    CHECK (jsonb_typeof(diagnostic_details) = 'object'),

    CHECK (
        hydraulic_screening_accepted
        OR hydraulic_details = '{}'::jsonb
    )
);


-- Experimental susceptibility snapshots.
-- Asset rates are historical synthetic event indicators.
-- AI scores are not calibrated failure probabilities.

CREATE TABLE analytics.pipeline_susceptibility (
    network_id text NOT NULL,
    pipe_id text NOT NULL,
    assessment_date date NOT NULL,

    source_id text NOT NULL
        REFERENCES analytics.import_sources,

    snapshot_eligible boolean NOT NULL,
    hydraulic_exposure_available boolean,

    asset_rate_1d double precision,
    asset_rank_1d integer,

    experimental_ai_score_1d double precision,

    asset_rate_7d double precision,
    asset_rank_7d integer,

    experimental_ai_score_7d double precision,

    asset_rate_30d double precision,
    asset_rank_30d integer,

    supplementary_inspection_flag boolean NOT NULL,
    susceptibility_status text NOT NULL,

    primary_ranking text NOT NULL
        DEFAULT 'frozen_30d_asset_rate'
        CHECK (
            primary_ranking = 'frozen_30d_asset_rate'
        ),

    asset_attributes jsonb NOT NULL,

    is_synthetic boolean NOT NULL DEFAULT true
        CHECK (is_synthetic IS TRUE),

    real_world_validation boolean NOT NULL DEFAULT false
        CHECK (real_world_validation IS FALSE),

    production_approved boolean NOT NULL DEFAULT false
        CHECK (production_approved IS FALSE),

    PRIMARY KEY (
        network_id,
        pipe_id,
        assessment_date
    ),

    FOREIGN KEY (network_id, pipe_id)
        REFERENCES network.pipes,

    CHECK (asset_rate_1d BETWEEN 0 AND 1),
    CHECK (asset_rate_7d BETWEEN 0 AND 1),
    CHECK (asset_rate_30d BETWEEN 0 AND 1),

    CHECK (asset_rank_1d > 0),
    CHECK (asset_rank_7d > 0),
    CHECK (asset_rank_30d > 0),

    CHECK (
        experimental_ai_score_1d BETWEEN 0 AND 1
    ),

    CHECK (
        experimental_ai_score_7d BETWEEN 0 AND 1
    ),

    CHECK (
        snapshot_eligible
        OR (
            hydraulic_exposure_available IS NULL
            AND asset_rate_1d IS NULL
            AND asset_rank_1d IS NULL
            AND experimental_ai_score_1d IS NULL
            AND asset_rate_7d IS NULL
            AND asset_rank_7d IS NULL
            AND experimental_ai_score_7d IS NULL
            AND asset_rate_30d IS NULL
            AND asset_rank_30d IS NULL
        )
    ),

    CHECK (
        NOT snapshot_eligible
        OR (
            asset_rate_1d IS NOT NULL
            AND asset_rank_1d IS NOT NULL
            AND asset_rate_7d IS NOT NULL
            AND asset_rank_7d IS NOT NULL
            AND asset_rate_30d IS NOT NULL
            AND asset_rank_30d IS NOT NULL
        )
    ),

    CHECK (jsonb_typeof(asset_attributes) = 'object')
);


-- Integrated evidence-aware maintenance recommendations.
-- No probability multiplied by hydraulic consequence.

CREATE TABLE analytics.pipeline_risk (
    network_id text NOT NULL,
    pipe_id text NOT NULL,
    assessment_date date NOT NULL,

    source_id text NOT NULL
        REFERENCES analytics.import_sources,

    structural_dependency_flag boolean NOT NULL,
    observed_shortage_flag boolean,

    maintenance_category text NOT NULL
        CHECK (
            maintenance_category IN (
                'ROUTINE_MONITORING',
                'ENGINEERING_REVIEW_REQUIRED',
                'STRUCTURAL_DEPENDENCY',
                'SERVICE_CRITICAL'
            )
        ),

    recommended_action text NOT NULL,
    recommendation_reason text NOT NULL,

    susceptibility_model_applicability text,

    is_synthetic boolean NOT NULL DEFAULT true
        CHECK (is_synthetic IS TRUE),

    real_world_validation boolean NOT NULL DEFAULT false
        CHECK (real_world_validation IS FALSE),

    production_approved boolean NOT NULL DEFAULT false
        CHECK (production_approved IS FALSE),

    live_monitoring boolean NOT NULL DEFAULT false
        CHECK (live_monitoring IS FALSE),

    human_approval_required boolean NOT NULL DEFAULT true
        CHECK (human_approval_required IS TRUE),

    physical_control_executed boolean NOT NULL DEFAULT false
        CHECK (physical_control_executed IS FALSE),

    PRIMARY KEY (
        network_id,
        pipe_id,
        assessment_date
    ),

    FOREIGN KEY (network_id, pipe_id)
        REFERENCES analytics.pipeline_criticality,

    FOREIGN KEY (
        network_id,
        pipe_id,
        assessment_date
    )
        REFERENCES analytics.pipeline_susceptibility
);


-- Preserve the original experimental inspection shortlist.
-- This is not a maintenance work order.

CREATE TABLE analytics.pipeline_inspection_shortlist (
    network_id text NOT NULL,
    pipe_id text NOT NULL,
    assessment_date date NOT NULL,

    source_id text NOT NULL
        REFERENCES analytics.import_sources,

    shortlist_position integer NOT NULL
        CHECK (shortlist_position > 0),

    human_approval_required boolean NOT NULL DEFAULT true
        CHECK (human_approval_required IS TRUE),

    physical_control_executed boolean NOT NULL DEFAULT false
        CHECK (physical_control_executed IS FALSE),

    PRIMARY KEY (
        network_id,
        pipe_id,
        assessment_date
    ),

    UNIQUE (
        network_id,
        assessment_date,
        shortlist_position
    ),

    FOREIGN KEY (
        network_id,
        pipe_id,
        assessment_date
    )
        REFERENCES analytics.pipeline_risk
);


CREATE INDEX pipeline_risk_category_idx
ON analytics.pipeline_risk (
    network_id,
    assessment_date,
    maintenance_category
);

CREATE INDEX pipeline_susceptibility_rank_idx
ON analytics.pipeline_susceptibility (
    network_id,
    assessment_date,
    asset_rank_30d
);

CREATE INDEX pipeline_criticality_status_idx
ON analytics.pipeline_criticality (
    network_id,
    hydraulic_validation_status
);


-- Application-facing integrated pipeline evidence.

CREATE VIEW analytics.pipeline_risk_overview AS
SELECT
    r.network_id,
    r.pipe_id,
    r.assessment_date,

    c.is_structural_bridge,
    c.alternative_path_exists,
    c.hydraulic_screening_accepted,
    c.hydraulic_validation_status,
    c.hydraulic_additional_unmet_volume_m3,
    c.hydraulic_minimum_consumer_pressure_m,
    c.hydraulic_affected_population,

    s.snapshot_eligible,
    s.hydraulic_exposure_available,
    s.asset_rate_30d,
    s.asset_rank_30d,
    s.experimental_ai_score_1d,
    s.experimental_ai_score_7d,
    s.supplementary_inspection_flag,
    s.susceptibility_status,
    s.primary_ranking,

    r.structural_dependency_flag,
    r.observed_shortage_flag,
    r.maintenance_category,
    r.recommended_action,
    r.recommendation_reason,
    r.susceptibility_model_applicability,

    i.shortlist_position,

    r.is_synthetic,
    r.real_world_validation,
    r.production_approved,
    r.live_monitoring,
    r.human_approval_required,
    r.physical_control_executed

FROM analytics.pipeline_risk r

JOIN analytics.pipeline_criticality c
    ON c.network_id = r.network_id
    AND c.pipe_id = r.pipe_id

JOIN analytics.pipeline_susceptibility s
    ON s.network_id = r.network_id
    AND s.pipe_id = r.pipe_id
    AND s.assessment_date = r.assessment_date

LEFT JOIN analytics.pipeline_inspection_shortlist i
    ON i.network_id = r.network_id
    AND i.pipe_id = r.pipe_id
    AND i.assessment_date = r.assessment_date;
