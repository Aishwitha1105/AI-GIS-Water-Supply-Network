
-- Migration 007: Sensor monitoring and operational evidence.
-- Synthetic historical replay only.
-- No live telemetry or automated physical control.

CREATE TABLE monitoring.monitoring_runs (
    run_id TEXT PRIMARY KEY,

    network_id TEXT NOT NULL
        REFERENCES network.networks(network_id),

    monitoring_version TEXT NOT NULL,
    source_directory TEXT NOT NULL,

    pressure_threshold_m DOUBLE PRECISION NOT NULL
        CHECK (pressure_threshold_m > 0),

    sampling_interval_seconds INTEGER NOT NULL
        CHECK (sampling_interval_seconds > 0),

    source_manifest JSONB NOT NULL,
    evaluation_summary JSONB NOT NULL,

    independent_fault_realization_tested BOOLEAN NOT NULL,
    is_synthetic BOOLEAN NOT NULL CHECK (is_synthetic),
    real_world_validation BOOLEAN NOT NULL
        CHECK (NOT real_world_validation),
    production_approved BOOLEAN NOT NULL
        CHECK (NOT production_approved),
    physical_control_executed BOOLEAN NOT NULL
        CHECK (NOT physical_control_executed),

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    UNIQUE (run_id, network_id),

    CHECK (jsonb_typeof(source_manifest) = 'object'),
    CHECK (jsonb_typeof(evaluation_summary) = 'object')
);


CREATE TABLE monitoring.sensor_inventory (
    run_id TEXT NOT NULL,
    network_id TEXT NOT NULL,

    sensor_id TEXT NOT NULL,
    asset_id TEXT NOT NULL,

    sensor_type TEXT NOT NULL CHECK (
        sensor_type IN (
            'pressure',
            'pipe_flow',
            'tank_level',
            'pump_flow'
        )
    ),

    unit TEXT NOT NULL,

    node_id TEXT,
    pipe_id TEXT,
    tank_id TEXT,
    pump_id TEXT,
    zone_id TEXT,

    is_synthetic BOOLEAN NOT NULL CHECK (is_synthetic),

    PRIMARY KEY (run_id, sensor_id),

    UNIQUE (run_id, sensor_type, asset_id),

    FOREIGN KEY (run_id, network_id)
        REFERENCES monitoring.monitoring_runs(
            run_id, network_id
        ),

    FOREIGN KEY (network_id, node_id)
        REFERENCES network.nodes(network_id, node_id),

    FOREIGN KEY (network_id, pipe_id)
        REFERENCES network.pipes(network_id, pipe_id),

    FOREIGN KEY (network_id, tank_id)
        REFERENCES network.tanks(network_id, tank_id),

    FOREIGN KEY (network_id, pump_id)
        REFERENCES network.pumps(network_id, pump_id),

    FOREIGN KEY (network_id, zone_id)
        REFERENCES network.zones(network_id, zone_id),

    CHECK (
        num_nonnulls(
            node_id, pipe_id, tank_id, pump_id
        ) = 1
    ),

    CHECK (
        (
            sensor_type = 'pressure'
            AND node_id IS NOT NULL
            AND node_id = asset_id
            AND zone_id IS NOT NULL
        )
        OR
        (
            sensor_type = 'pipe_flow'
            AND pipe_id IS NOT NULL
            AND pipe_id = asset_id
        )
        OR
        (
            sensor_type = 'tank_level'
            AND tank_id IS NOT NULL
            AND tank_id = asset_id
        )
        OR
        (
            sensor_type = 'pump_flow'
            AND pump_id IS NOT NULL
            AND pump_id = asset_id
        )
    )
);


CREATE TABLE monitoring.scenarios (
    run_id TEXT NOT NULL
        REFERENCES monitoring.monitoring_runs(run_id),

    scenario_id TEXT NOT NULL,
    scenario_family TEXT NOT NULL,
    original_case TEXT NOT NULL,
    scenario_date DATE NOT NULL,

    split TEXT NOT NULL CHECK (split = 'test'),

    required_m3 DOUBLE PRECISION NOT NULL
        CHECK (required_m3 >= 0),

    unmet_m3 DOUBLE PRECISION NOT NULL
        CHECK (unmet_m3 >= 0),

    is_synthetic BOOLEAN NOT NULL CHECK (is_synthetic),

    PRIMARY KEY (run_id, scenario_id),

    CHECK (unmet_m3 <= required_m3)
);


CREATE TABLE monitoring.sensor_observations (
    run_id TEXT NOT NULL,
    scenario_id TEXT NOT NULL,
    sensor_id TEXT NOT NULL,

    observed_at TIMESTAMPTZ NOT NULL,

    observed_value DOUBLE PRECISION,

    predicted_state TEXT NOT NULL CHECK (
        predicted_state IN (
            'none',
            'spike',
            'drift',
            'stuck',
            'unavailable'
        )
    ),

    sensor_alert BOOLEAN NOT NULL,

    observed_low BOOLEAN NOT NULL,
    screened_low BOOLEAN NOT NULL,
    uncertain_low BOOLEAN NOT NULL,

    pressure_state TEXT NOT NULL CHECK (
        pressure_state IN (
            'NOT_APPLICABLE',
            'LOW_PRESSURE_SUSPECTED',
            'NO_LOW_PRESSURE_INDICATION',
            'LOW_PRESSURE_SENSOR_UNCERTAIN',
            'UNAVAILABLE',
            'SENSOR_UNCERTAIN'
        )
    ),

    human_review_required BOOLEAN NOT NULL,
    recommended_action TEXT NOT NULL,

    is_synthetic BOOLEAN NOT NULL CHECK (is_synthetic),

    real_world_validation BOOLEAN NOT NULL
        CHECK (NOT real_world_validation),

    production_approved BOOLEAN NOT NULL
        CHECK (NOT production_approved),

    physical_control_executed BOOLEAN NOT NULL
        CHECK (NOT physical_control_executed),

    PRIMARY KEY (
        run_id,
        scenario_id,
        sensor_id,
        observed_at
    ),

    FOREIGN KEY (run_id, scenario_id)
        REFERENCES monitoring.scenarios(
            run_id, scenario_id
        ),

    FOREIGN KEY (run_id, sensor_id)
        REFERENCES monitoring.sensor_inventory(
            run_id, sensor_id
        ),

    CHECK (
        sensor_alert = (predicted_state <> 'none')
    ),

    CHECK (
        (observed_value IS NULL)
        = (predicted_state = 'unavailable')
    ),

    CHECK (
        observed_value IS NULL
        OR (
            observed_value > '-Infinity'::DOUBLE PRECISION
            AND observed_value < 'Infinity'::DOUBLE PRECISION
        )
    ),

    CHECK (
        NOT (screened_low AND uncertain_low)
    ),

    CHECK (
        observed_low = (screened_low OR uncertain_low)
    ),

    CHECK (
        NOT screened_low OR NOT sensor_alert
    ),

    CHECK (
        NOT uncertain_low OR sensor_alert
    ),

    CHECK (
        NOT observed_low OR observed_value IS NOT NULL
    ),

    CHECK (
        NOT (sensor_alert OR observed_low)
        OR human_review_required
    )
);


CREATE TABLE monitoring.zone_monitoring_status (
    run_id TEXT NOT NULL,
    network_id TEXT NOT NULL,

    scenario_id TEXT NOT NULL,
    zone_id TEXT NOT NULL,
    observed_at TIMESTAMPTZ NOT NULL,

    sensor_count INTEGER NOT NULL
        CHECK (sensor_count > 0),

    available_count INTEGER NOT NULL
        CHECK (available_count >= 0),

    unavailable_count INTEGER NOT NULL
        CHECK (unavailable_count >= 0),

    sensor_alert_count INTEGER NOT NULL
        CHECK (sensor_alert_count >= 0),

    observed_low_count INTEGER NOT NULL
        CHECK (observed_low_count >= 0),

    screened_low_count INTEGER NOT NULL
        CHECK (screened_low_count >= 0),

    uncertain_low_count INTEGER NOT NULL
        CHECK (uncertain_low_count >= 0),

    human_review_required BOOLEAN NOT NULL,

    is_synthetic BOOLEAN NOT NULL CHECK (is_synthetic),

    production_approved BOOLEAN NOT NULL
        CHECK (NOT production_approved),

    physical_control_executed BOOLEAN NOT NULL
        CHECK (NOT physical_control_executed),

    PRIMARY KEY (
        run_id, scenario_id, zone_id, observed_at
    ),

    FOREIGN KEY (run_id, scenario_id)
        REFERENCES monitoring.scenarios(
            run_id, scenario_id
        ),

    FOREIGN KEY (run_id, network_id)
        REFERENCES monitoring.monitoring_runs(
            run_id, network_id
        ),

    FOREIGN KEY (network_id, zone_id)
        REFERENCES network.zones(network_id, zone_id),

    CHECK (
        available_count + unavailable_count = sensor_count
    ),

    CHECK (
        observed_low_count =
            screened_low_count + uncertain_low_count
    ),

    CHECK (observed_low_count <= available_count),
    CHECK (sensor_alert_count <= sensor_count),
    CHECK (uncertain_low_count <= sensor_alert_count),

    CHECK (
        NOT (
            observed_low_count > 0
            OR sensor_alert_count > 0
            OR unavailable_count > 0
        )
        OR human_review_required
    )
);


CREATE TABLE monitoring.monitoring_incidents (
    incident_id BIGINT GENERATED ALWAYS AS IDENTITY
        PRIMARY KEY,

    run_id TEXT NOT NULL,
    scenario_id TEXT NOT NULL,
    sensor_id TEXT NOT NULL,

    source_incident_run INTEGER NOT NULL,

    predicted_state TEXT NOT NULL CHECK (
        predicted_state IN (
            'spike',
            'drift',
            'stuck',
            'unavailable'
        )
    ),

    started_at TIMESTAMPTZ NOT NULL,
    last_alert_at TIMESTAMPTZ NOT NULL,

    sample_count INTEGER NOT NULL
        CHECK (sample_count > 0),

    any_observed_low BOOLEAN NOT NULL,

    human_review_required BOOLEAN NOT NULL
        CHECK (human_review_required),

    is_synthetic BOOLEAN NOT NULL CHECK (is_synthetic),

    physical_control_executed BOOLEAN NOT NULL
        CHECK (NOT physical_control_executed),

    FOREIGN KEY (run_id, scenario_id)
        REFERENCES monitoring.scenarios(
            run_id, scenario_id
        ),

    FOREIGN KEY (run_id, sensor_id)
        REFERENCES monitoring.sensor_inventory(
            run_id, sensor_id
        ),

    UNIQUE (
        run_id,
        scenario_id,
        sensor_id,
        started_at
    ),

    CHECK (last_alert_at >= started_at),

    CHECK (
        EXTRACT(EPOCH FROM (last_alert_at - started_at))
        = (sample_count - 1) * 300
    )
);


-- Indexes for scenario replay and dashboard queries.

CREATE INDEX idx_monitoring_observations_timeline
ON monitoring.sensor_observations (
    run_id, scenario_id, observed_at
);

CREATE INDEX idx_monitoring_observations_alerts
ON monitoring.sensor_observations (
    run_id, scenario_id, observed_at
)
WHERE sensor_alert OR observed_low;

CREATE INDEX idx_monitoring_zone_timeline
ON monitoring.zone_monitoring_status (
    run_id, scenario_id, observed_at
);

CREATE INDEX idx_monitoring_incidents_timeline
ON monitoring.monitoring_incidents (
    run_id, scenario_id, started_at
);

CREATE INDEX idx_monitoring_sensor_asset
ON monitoring.sensor_inventory (
    network_id, sensor_type, asset_id
);


-- Application-facing observation view.
-- Asset information is normalized in sensor_inventory.

CREATE VIEW monitoring.sensor_observation_details AS
SELECT
    o.*,
    s.network_id,
    s.asset_id,
    s.sensor_type,
    s.unit,
    s.node_id,
    s.zone_id,
    r.monitoring_version,
    r.pressure_threshold_m,
    FALSE AS measurement_reliability_established,
    FALSE AS live_monitoring
FROM monitoring.sensor_observations o
JOIN monitoring.sensor_inventory s
    ON s.run_id = o.run_id
    AND s.sensor_id = o.sensor_id
JOIN monitoring.monitoring_runs r
    ON r.run_id = o.run_id;


-- Scenario-level monitoring summaries.

CREATE VIEW monitoring.scenario_monitoring_overview AS
SELECT
    s.run_id,
    s.scenario_id,
    s.scenario_family,
    s.scenario_date,

    COUNT(o.sensor_id) AS observation_count,

    COUNT(*) FILTER (
        WHERE o.sensor_alert
    ) AS sensor_alert_samples,

    COUNT(*) FILTER (
        WHERE o.observed_value IS NULL
          AND o.sensor_id IS NOT NULL
    ) AS unavailable_samples,

    COUNT(*) FILTER (
        WHERE o.observed_low
    ) AS observed_low_samples,

    COUNT(*) FILTER (
        WHERE o.screened_low
    ) AS screened_low_samples,

    COUNT(*) FILTER (
        WHERE o.uncertain_low
    ) AS uncertain_low_samples,

    TRUE AS is_synthetic,
    FALSE AS real_world_validation,
    FALSE AS production_approved,
    FALSE AS live_monitoring

FROM monitoring.scenarios s
LEFT JOIN monitoring.sensor_observations o
    ON o.run_id = s.run_id
    AND o.scenario_id = s.scenario_id

GROUP BY
    s.run_id,
    s.scenario_id,
    s.scenario_family,
    s.scenario_date;


-- Incident details for human review.

CREATE VIEW monitoring.incident_details AS
SELECT
    i.*,
    s.network_id,
    s.asset_id,
    s.sensor_type,
    s.unit,
    s.zone_id,
    FALSE AS confirmed_equipment_failure,
    FALSE AS production_approved,
    FALSE AS live_monitoring

FROM monitoring.monitoring_incidents i
JOIN monitoring.sensor_inventory s
    ON s.run_id = i.run_id
    AND s.sensor_id = i.sensor_id;
