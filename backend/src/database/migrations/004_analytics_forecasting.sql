
-- Forecasting model registry and retrospective evaluation records.

CREATE TABLE analytics.model_registry (
    model_id text PRIMARY KEY,
    model_name text NOT NULL,
    model_family text NOT NULL,
    task text NOT NULL,
    model_version text NOT NULL,
    artifact_path text,
    artifact_sha256 text,
    is_selected boolean NOT NULL DEFAULT false,
    is_synthetic boolean NOT NULL,
    real_world_validation boolean NOT NULL DEFAULT false,
    production_approved boolean NOT NULL DEFAULT false,
    evaluation_mode text NOT NULL,
    limitations text NOT NULL,
    provenance jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),

    CHECK (
        artifact_sha256 IS NULL
        OR artifact_sha256 ~ '^[a-f0-9]{64}$'
    ),
    CHECK (
        (artifact_path IS NULL) =
        (artifact_sha256 IS NULL)
    ),
    CHECK (production_approved IS FALSE),
    CHECK (jsonb_typeof(provenance) = 'object')
);

CREATE UNIQUE INDEX model_selected_task_idx
ON analytics.model_registry(task)
WHERE is_selected;

-- Preserve source file provenance for imported analytics.

CREATE TABLE analytics.import_sources (
    source_id text PRIMARY KEY,
    relative_path text NOT NULL,
    sha256 text NOT NULL
        CHECK (sha256 ~ '^[a-f0-9]{64}$'),
    record_count bigint NOT NULL CHECK (record_count > 0),
    is_synthetic boolean NOT NULL,
    metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
    imported_at timestamptz NOT NULL DEFAULT now(),
    CHECK (jsonb_typeof(metadata) = 'object')
);

-- Evaluation metrics support different tasks and units.
-- Negative R-squared values are valid and must be retained.

CREATE TABLE analytics.model_evaluations (
    evaluation_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    model_id text NOT NULL
        REFERENCES analytics.model_registry,
    source_id text NOT NULL
        REFERENCES analytics.import_sources,
    evaluation_run text NOT NULL,
    split text NOT NULL
        CHECK (split IN ('train', 'validation', 'test')),
    evaluation_scope text NOT NULL
        CHECK (
            evaluation_scope IN (
                'pooled', 'district', 'zone', 'system'
            )
        ),
    district_name text
        REFERENCES regional.district_catalogue,
    network_id text
        REFERENCES network.networks,
    zone_id text,
    metric_name text NOT NULL,
    metric_value double precision NOT NULL,
    metric_unit text NOT NULL,
    sample_count bigint CHECK (sample_count > 0),

    FOREIGN KEY (network_id, zone_id)
        REFERENCES network.zones,

    CHECK (
        metric_value > '-Infinity'::double precision
        AND metric_value < 'Infinity'::double precision
    ),

    CHECK (
        CASE evaluation_scope
            WHEN 'district' THEN
                district_name IS NOT NULL
                AND network_id IS NULL
                AND zone_id IS NULL
            WHEN 'zone' THEN
                district_name IS NULL
                AND network_id IS NOT NULL
                AND zone_id IS NOT NULL
            WHEN 'system' THEN
                district_name IS NULL
                AND network_id IS NOT NULL
                AND zone_id IS NULL
            WHEN 'pooled' THEN
                district_name IS NULL
                AND zone_id IS NULL
            ELSE false
        END
    )
);

CREATE UNIQUE INDEX model_evaluation_unique_idx
ON analytics.model_evaluations (
    model_id,
    evaluation_run,
    split,
    evaluation_scope,
    COALESCE(district_name, ''),
    COALESCE(network_id, ''),
    COALESCE(zone_id, ''),
    metric_name
);

-- Groundwater predictions use measured historical
-- groundwater depth, not available water volume.

CREATE TABLE analytics.groundwater_predictions (
    model_id text NOT NULL
        REFERENCES analytics.model_registry,
    source_id text NOT NULL
        REFERENCES analytics.import_sources,
    district_name text NOT NULL
        REFERENCES regional.district_catalogue,
    month date NOT NULL,
    actual_depth_m double precision NOT NULL,
    predicted_depth_m double precision NOT NULL,
    split text NOT NULL
        CHECK (split IN ('validation', 'test')),
    forecast_horizon_months integer NOT NULL DEFAULT 1
        CHECK (forecast_horizon_months = 1),
    is_synthetic boolean NOT NULL DEFAULT false
        CHECK (is_synthetic IS FALSE),
    assessment_mode text NOT NULL
        DEFAULT 'RETROSPECTIVE_FORECAST_EVALUATION'
        CHECK (
            assessment_mode =
            'RETROSPECTIVE_FORECAST_EVALUATION'
        ),

    PRIMARY KEY (model_id, district_name, month),

    CHECK (EXTRACT(DAY FROM month) = 1),

    CHECK (
        actual_depth_m > '-Infinity'::double precision
        AND actual_depth_m < 'Infinity'::double precision
    ),

    CHECK (
        predicted_depth_m > '-Infinity'::double precision
        AND predicted_depth_m < 'Infinity'::double precision
    )
);

CREATE INDEX groundwater_prediction_district_month_idx
ON analytics.groundwater_predictions(district_name, month);

-- Demand predictions are rolling one-day-ahead
-- evaluations against synthetic demand histories.

CREATE TABLE analytics.water_demand_predictions (
    model_id text NOT NULL
        REFERENCES analytics.model_registry,
    source_id text NOT NULL
        REFERENCES analytics.import_sources,
    network_id text NOT NULL,
    zone_id text NOT NULL,
    date date NOT NULL,
    required_volume_m3 double precision NOT NULL,
    prediction_m3 double precision NOT NULL,
    split text NOT NULL
        CHECK (split IN ('validation', 'test')),
    forecast_horizon_days integer NOT NULL DEFAULT 1
        CHECK (forecast_horizon_days = 1),
    is_synthetic boolean NOT NULL DEFAULT true
        CHECK (is_synthetic IS TRUE),
    assessment_mode text NOT NULL
        DEFAULT 'RETROSPECTIVE_FORECAST_EVALUATION'
        CHECK (
            assessment_mode =
            'RETROSPECTIVE_FORECAST_EVALUATION'
        ),

    PRIMARY KEY (model_id, network_id, zone_id, date),

    FOREIGN KEY (network_id, zone_id)
        REFERENCES network.zones,

    CHECK (
        required_volume_m3 >= 0
        AND required_volume_m3 < 'Infinity'::double precision
    ),

    CHECK (
        prediction_m3 >= 0
        AND prediction_m3 < 'Infinity'::double precision
    )
);

CREATE INDEX water_demand_zone_date_idx
ON analytics.water_demand_predictions(
    network_id, zone_id, date
);

-- Application-facing views use only selected models.

CREATE VIEW analytics.selected_groundwater_predictions AS
SELECT p.*
FROM analytics.groundwater_predictions p
JOIN analytics.model_registry m
    ON p.model_id = m.model_id
WHERE m.is_selected
  AND m.task = 'groundwater_forecasting';

CREATE VIEW analytics.selected_water_demand_predictions AS
SELECT p.*
FROM analytics.water_demand_predictions p
JOIN analytics.model_registry m
    ON p.model_id = m.model_id
WHERE m.is_selected
  AND m.task = 'water_demand_forecasting';
