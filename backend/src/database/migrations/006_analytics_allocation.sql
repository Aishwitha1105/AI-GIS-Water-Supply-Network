
-- Allocation V2: retrospective resource assessments,
-- hydraulic shortage scenarios and engineering recommendations.
-- No physical control or live operational approval.


CREATE TABLE analytics.daily_resource_assessments (
    network_id text NOT NULL
        REFERENCES network.networks,

    date date NOT NULL,

    source_id text NOT NULL
        REFERENCES analytics.import_sources,

    split text NOT NULL
        CHECK (split IN ('validation', 'test')),

    forecast_demand_m3 double precision NOT NULL
        CHECK (forecast_demand_m3 >= 0),

    available_volume_m3 double precision NOT NULL
        CHECK (available_volume_m3 >= 0),

    max_withdrawal_lps double precision NOT NULL
        CHECK (max_withdrawal_lps >= 0),

    withdrawal_upper_bound_m3 double precision NOT NULL
        CHECK (withdrawal_upper_bound_m3 >= 0),

    forecast_source_balance_m3 double precision NOT NULL,

    potential_source_deficit_m3 double precision NOT NULL
        CHECK (potential_source_deficit_m3 >= 0),

    potential_source_surplus_m3 double precision NOT NULL
        CHECK (potential_source_surplus_m3 >= 0),

    resource_state text NOT NULL,

    is_synthetic boolean NOT NULL
        CHECK (is_synthetic IS TRUE),

    hydraulic_delivery_verified boolean NOT NULL
        CHECK (hydraulic_delivery_verified IS FALSE),

    source_availability_assumed_known boolean NOT NULL
        CHECK (source_availability_assumed_known IS TRUE),

    human_review_required boolean NOT NULL
        CHECK (human_review_required IS TRUE),

    physical_control_executed boolean NOT NULL
        CHECK (physical_control_executed IS FALSE),

    assessment_mode text NOT NULL,

    PRIMARY KEY (network_id, date),

    CHECK (
        potential_source_deficit_m3 = 0
        OR potential_source_surplus_m3 = 0
    ),

    CHECK (
        abs(
            forecast_source_balance_m3
            - (
                potential_source_surplus_m3
                - potential_source_deficit_m3
            )
        ) <= 0.000001
    )
);


-- Selected retrospective zone demand forecasts.

CREATE TABLE analytics.zone_demand_forecasts (
    network_id text NOT NULL,
    zone_id text NOT NULL,
    date date NOT NULL,

    source_id text NOT NULL
        REFERENCES analytics.import_sources,

    model_id text NOT NULL
        REFERENCES analytics.model_registry,

    split text NOT NULL
        CHECK (split IN ('validation', 'test')),

    prediction_m3 double precision NOT NULL
        CHECK (
            prediction_m3 >= 0
            AND prediction_m3 < 'Infinity'::double precision
        ),

    is_synthetic boolean NOT NULL
        CHECK (is_synthetic IS TRUE),

    PRIMARY KEY (network_id, zone_id, date),

    FOREIGN KEY (network_id, zone_id)
        REFERENCES network.zones,

    FOREIGN KEY (network_id, date)
        REFERENCES analytics.daily_resource_assessments,

    FOREIGN KEY (model_id, network_id, zone_id, date)
        REFERENCES analytics.water_demand_predictions
);


-- Hydraulic scenario results combined with monitoring V2.
-- Missing monitoring evidence remains NULL.

CREATE TABLE analytics.zone_decision_support (
    network_id text NOT NULL,
    scenario_id text NOT NULL,
    zone_id text NOT NULL,

    source_id text NOT NULL
        REFERENCES analytics.import_sources,

    scenario_family text NOT NULL,
    date date NOT NULL,

    required_m3 double precision NOT NULL
        CHECK (required_m3 >= 0),

    delivered_m3 double precision NOT NULL
        CHECK (delivered_m3 >= 0),

    unmet_m3 double precision NOT NULL
        CHECK (unmet_m3 >= 0),

    service_satisfaction_pct double precision NOT NULL
        CHECK (
            service_satisfaction_pct
            BETWEEN 0 AND 100.000001
        ),

    minimum_pressure_m double precision NOT NULL,

    shortage_minutes integer NOT NULL
        CHECK (shortage_minutes BETWEEN 0 AND 1440),

    affected_population integer NOT NULL
        CHECK (affected_population >= 0),

    initial_storage_m3 double precision NOT NULL,
    final_storage_m3 double precision NOT NULL,
    minimum_storage_m3 double precision NOT NULL,

    usable_capacity_m3 double precision NOT NULL
        CHECK (usable_capacity_m3 > 0),

    final_storage_pct double precision NOT NULL,

    is_synthetic boolean NOT NULL
        CHECK (is_synthetic IS TRUE),

    real_world_validation boolean NOT NULL
        CHECK (real_world_validation IS FALSE),

    transferable_surplus_verified boolean NOT NULL
        CHECK (transferable_surplus_verified IS FALSE),

    physical_control_executed boolean NOT NULL
        CHECK (physical_control_executed IS FALSE),

    direct_candidate_count integer NOT NULL
        CHECK (direct_candidate_count >= 0),

    decision text NOT NULL
        CHECK (
            decision IN (
                'NO_MEANINGFUL_SHORTAGE',
                'NO_DIRECT_CANDIDATE_IDENTIFIED',
                'ENGINEERING_FEASIBILITY_REVIEW'
            )
        ),

    monitoring_intervals integer,
    pressure_sensor_samples integer,
    observed_low_samples integer,
    screened_low_samples integer,
    uncertain_low_samples integer,
    unavailable_pressure_samples integer,
    pressure_sensor_alert_samples integer,

    monitoring_review_required boolean,
    monitoring_available boolean NOT NULL,
    monitoring_version text,
    monitoring_run text,

    monitoring_reliability_established boolean NOT NULL
        CHECK (
            monitoring_reliability_established IS FALSE
        ),

    human_approval_required boolean NOT NULL
        CHECK (human_approval_required IS TRUE),

    daily_transfer_verified boolean NOT NULL
        CHECK (daily_transfer_verified IS FALSE),

    production_approved boolean NOT NULL
        CHECK (production_approved IS FALSE),

    assessment_mode text NOT NULL,
    recommended_action text NOT NULL,
    monitoring_action text NOT NULL,

    PRIMARY KEY (network_id, scenario_id, zone_id),

    FOREIGN KEY (network_id, zone_id)
        REFERENCES network.zones,

    CHECK (
        abs(required_m3 - delivered_m3 - unmet_m3)
        <= 0.001
    ),

    CHECK (
        (
            monitoring_available
            AND monitoring_intervals IS NOT NULL
            AND monitoring_intervals = 288
            AND pressure_sensor_samples IS NOT NULL
            AND pressure_sensor_samples = 7200
            AND observed_low_samples IS NOT NULL
            AND screened_low_samples IS NOT NULL
            AND uncertain_low_samples IS NOT NULL
            AND unavailable_pressure_samples IS NOT NULL
            AND pressure_sensor_alert_samples IS NOT NULL
            AND monitoring_review_required IS NOT NULL
            AND monitoring_version IS NOT NULL
            AND monitoring_version = 'V2'
            AND monitoring_run IS NOT NULL
        )
        OR (
            NOT monitoring_available
            AND monitoring_intervals IS NULL
            AND pressure_sensor_samples IS NULL
            AND observed_low_samples IS NULL
            AND screened_low_samples IS NULL
            AND uncertain_low_samples IS NULL
            AND unavailable_pressure_samples IS NULL
            AND pressure_sensor_alert_samples IS NULL
            AND monitoring_review_required IS NULL
            AND monitoring_version IS NULL
            AND monitoring_run IS NULL
        )
    ),

    CHECK (
        observed_low_samples =
        screened_low_samples + uncertain_low_samples
    ),

    CHECK (
        observed_low_samples >= 0
        AND screened_low_samples >= 0
        AND uncertain_low_samples >= 0
        AND unavailable_pressure_samples >= 0
        AND pressure_sensor_alert_samples >= 0
    ),

    CHECK (
        observed_low_samples
        + unavailable_pressure_samples
        <= pressure_sensor_samples
    ),

    CHECK (
        pressure_sensor_alert_samples
        <= pressure_sensor_samples
    )
);


-- Candidate connections are engineering screening results.
-- A candidate does not establish transferable water volume.

CREATE TABLE analytics.transfer_candidates (
    network_id text NOT NULL,
    scenario_id text NOT NULL,
    donor text NOT NULL,
    receiver text NOT NULL,
    connection_id text NOT NULL,

    source_id text NOT NULL
        REFERENCES analytics.import_sources,

    open_minutes integer NOT NULL
        CHECK (open_minutes BETWEEN 0 AND 1440),

    receiver_unmet_m3 double precision NOT NULL
        CHECK (receiver_unmet_m3 >= 0),

    donor_minimum_storage_m3 double precision NOT NULL,
    donor_final_storage_m3 double precision NOT NULL,

    screening_state text NOT NULL,

    verified_transfer boolean NOT NULL
        CHECK (verified_transfer IS FALSE),

    transferable_volume_m3 double precision
        CHECK (transferable_volume_m3 IS NULL),

    is_synthetic boolean NOT NULL
        CHECK (is_synthetic IS TRUE),

    human_approval_required boolean NOT NULL
        CHECK (human_approval_required IS TRUE),

    physical_control_executed boolean NOT NULL
        CHECK (physical_control_executed IS FALSE),

    PRIMARY KEY (
        network_id,
        scenario_id,
        donor,
        receiver,
        connection_id
    ),

    FOREIGN KEY (network_id, donor)
        REFERENCES network.zones,

    FOREIGN KEY (network_id, receiver)
        REFERENCES network.zones,

    FOREIGN KEY (network_id, connection_id)
        REFERENCES network.interzone_connections,

    FOREIGN KEY (network_id, scenario_id, donor)
        REFERENCES analytics.zone_decision_support,

    FOREIGN KEY (network_id, scenario_id, receiver)
        REFERENCES analytics.zone_decision_support,

    CHECK (donor <> receiver)
);


-- Separate seven-day experimental strategy catalogue.
-- Verified strategies are specific to their original scenarios.

CREATE TABLE analytics.redistribution_strategies (
    network_id text NOT NULL
        REFERENCES network.networks,

    case_id text NOT NULL,

    source_id text NOT NULL
        REFERENCES analytics.import_sources,

    receiver_zones text[] NOT NULL,

    baseline_unmet_m3 double precision NOT NULL
        CHECK (baseline_unmet_m3 >= 0),

    verified_donor_transfer boolean NOT NULL,
    decision text NOT NULL,

    verification_status text,

    verification_baseline_unmet_m3 double precision,

    selected_connection_id text,
    selected_donor text,
    selected_receiver text,

    net_transfer_m3 double precision,
    shortage_reduction_m3 double precision,
    strategy_unmet_m3 double precision,
    energy_kwh double precision,

    simulation_horizon_hours integer NOT NULL
        CHECK (simulation_horizon_hours = 168),

    applicable_to_daily_replay boolean NOT NULL
        CHECK (applicable_to_daily_replay IS FALSE),

    strategy_details jsonb NOT NULL,

    is_synthetic boolean NOT NULL
        CHECK (is_synthetic IS TRUE),

    human_approval_required boolean NOT NULL
        CHECK (human_approval_required IS TRUE),

    physical_control_executed boolean NOT NULL
        CHECK (physical_control_executed IS FALSE),

    PRIMARY KEY (network_id, case_id),

    FOREIGN KEY (network_id, selected_connection_id)
        REFERENCES network.interzone_connections,

    FOREIGN KEY (network_id, selected_donor)
        REFERENCES network.zones,

    FOREIGN KEY (network_id, selected_receiver)
        REFERENCES network.zones,

    CHECK (jsonb_typeof(strategy_details) = 'object'),

    CHECK (
        (
            verified_donor_transfer
            AND verification_status IS NOT NULL
            AND verification_status = 'VERIFIED_AT_ONE_MINUTE'
            AND verification_baseline_unmet_m3 IS NOT NULL
            AND selected_connection_id IS NOT NULL
            AND selected_donor IS NOT NULL
            AND selected_receiver IS NOT NULL
            AND selected_donor <> selected_receiver
            AND net_transfer_m3 IS NOT NULL
            AND net_transfer_m3 > 0
            AND shortage_reduction_m3 IS NOT NULL
            AND shortage_reduction_m3 > 0
            AND strategy_unmet_m3 IS NOT NULL
            AND strategy_unmet_m3 >= 0
            AND energy_kwh IS NOT NULL
            AND energy_kwh >= 0
        )
        OR (
            NOT verified_donor_transfer
            AND selected_connection_id IS NULL
            AND selected_donor IS NULL
            AND selected_receiver IS NULL
            AND net_transfer_m3 IS NULL
            AND shortage_reduction_m3 IS NULL
            AND strategy_unmet_m3 IS NULL
            AND energy_kwh IS NULL
        )
    )
);


CREATE INDEX allocation_resource_state_idx
ON analytics.daily_resource_assessments (
    network_id,
    resource_state,
    date
);

CREATE INDEX allocation_zone_date_idx
ON analytics.zone_decision_support (
    network_id,
    zone_id,
    date
);

CREATE INDEX allocation_zone_decision_idx
ON analytics.zone_decision_support (
    network_id,
    decision
);

CREATE INDEX allocation_transfer_receiver_idx
ON analytics.transfer_candidates (
    network_id,
    scenario_id,
    receiver
);


-- Application-facing shortage review.

CREATE VIEW analytics.zone_shortage_overview AS
SELECT
    z.*,

    CASE
        WHEN NOT z.monitoring_available
            THEN 'MONITORING_UNAVAILABLE'

        WHEN z.monitoring_review_required
            THEN 'MONITORING_REVIEW_REQUIRED'

        ELSE 'NO_MONITORING_REVIEW_FLAG'
    END AS monitoring_evidence_state

FROM analytics.zone_decision_support z

WHERE z.unmet_m3 > 1.0;


-- Only scenario-specific verified catalogue strategies.
-- Never join these automatically to daily recommendations.

CREATE VIEW analytics.verified_redistribution_strategies AS
SELECT *
FROM analytics.redistribution_strategies
WHERE verified_donor_transfer
  AND verification_status = 'VERIFIED_AT_ONE_MINUTE'
  AND NOT applicable_to_daily_replay;
