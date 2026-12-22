-- Frozen historical research; independent of the existing selected forecasts.
-- No operational or existing analytics records are modified.

CREATE TABLE analytics.climate_research_snapshots (
    snapshot_id text PRIMARY KEY CHECK (char_length(snapshot_id) BETWEEN 1 AND 80),
    source_sha256 text NOT NULL CHECK (source_sha256 ~ '^[0-9a-f]{64}$'),
    source_manifest jsonb NOT NULL CHECK (jsonb_typeof(source_manifest) = 'object'),
    imported_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE analytics.climate_research_enso (
    snapshot_id text NOT NULL REFERENCES analytics.climate_research_snapshots(snapshot_id),
    month date NOT NULL CHECK (EXTRACT(DAY FROM month) = 1),
    season text NOT NULL CHECK (season IN ('DJF','JFM','FMA','MAM','AMJ','MJJ','JJA','JAS','ASO','SON','OND','NDJ')),
    oni_c double precision CHECK (oni_c > '-Infinity'::double precision AND oni_c < 'Infinity'::double precision),
    oni_condition text NOT NULL CHECK (oni_condition IN ('Warm','Cool','Neutral','Missing')),
    oni_lag_3m double precision CHECK (oni_lag_3m > '-Infinity'::double precision AND oni_lag_3m < 'Infinity'::double precision),
    oni_lag_6m double precision CHECK (oni_lag_6m > '-Infinity'::double precision AND oni_lag_6m < 'Infinity'::double precision),
    oni_lag_12m double precision CHECK (oni_lag_12m > '-Infinity'::double precision AND oni_lag_12m < 'Infinity'::double precision),
    PRIMARY KEY (snapshot_id, month),
    CHECK (oni_condition = CASE WHEN oni_c IS NULL THEN 'Missing'
          WHEN oni_c >= 0.5 THEN 'Warm' WHEN oni_c <= -0.5 THEN 'Cool' ELSE 'Neutral' END)
);

CREATE TABLE analytics.climate_research_experiments (
    snapshot_id text NOT NULL REFERENCES analytics.climate_research_snapshots(snapshot_id),
    experiment_id text NOT NULL CHECK (experiment_id IN ('climate_ablation_32','enso_comparison_33')),
    district_count integer NOT NULL CHECK (district_count > 0),
    model_count integer NOT NULL CHECK (model_count > 0),
    PRIMARY KEY (snapshot_id, experiment_id),
    CHECK ((experiment_id = 'climate_ablation_32' AND district_count = 32 AND model_count = 6)
        OR (experiment_id = 'enso_comparison_33' AND district_count = 33 AND model_count = 4))
);

CREATE TABLE analytics.climate_research_models (
    snapshot_id text NOT NULL,
    experiment_id text NOT NULL,
    model_key text NOT NULL CHECK (model_key IN ('seasonal_naive','persistence','xgboost_historical',
        'xgboost_enso','xgboost_climate','xgboost_climate_enso')),
    model_family text NOT NULL CHECK (model_family IN ('statistical_baseline','XGBoost')),
    feature_names jsonb,
    artifact_sha256 text,
    PRIMARY KEY (snapshot_id, experiment_id, model_key),
    FOREIGN KEY (snapshot_id, experiment_id)
        REFERENCES analytics.climate_research_experiments(snapshot_id, experiment_id),
    CHECK ((model_family = 'statistical_baseline' AND model_key IN ('seasonal_naive','persistence')
                AND feature_names IS NULL AND artifact_sha256 IS NULL)
        OR (model_family = 'XGBoost' AND model_key LIKE 'xgboost_%'
                AND feature_names IS NOT NULL AND jsonb_typeof(feature_names) = 'array'
                AND artifact_sha256 IS NOT NULL AND artifact_sha256 ~ '^[0-9a-f]{64}$')),
    CHECK (experiment_id <> 'enso_comparison_33'
           OR model_key NOT IN ('xgboost_climate','xgboost_climate_enso'))
);

CREATE TABLE analytics.climate_research_samples (
    snapshot_id text NOT NULL,
    experiment_id text NOT NULL,
    district_name text NOT NULL REFERENCES regional.district_catalogue(district_name),
    month date NOT NULL CHECK (EXTRACT(DAY FROM month) = 1),
    split text NOT NULL CHECK (split IN ('validation','test')),
    actual_depth_m double precision NOT NULL CHECK (
        actual_depth_m > '-Infinity'::double precision AND actual_depth_m < 'Infinity'::double precision),
    PRIMARY KEY (snapshot_id, experiment_id, district_name, month),
    FOREIGN KEY (snapshot_id, experiment_id)
        REFERENCES analytics.climate_research_experiments(snapshot_id, experiment_id),
    CHECK ((split = 'validation' AND month >= DATE '2023-01-01' AND month < DATE '2024-01-01')
        OR (split = 'test' AND month >= DATE '2024-01-01' AND month < DATE '2026-01-01'))
);

CREATE TABLE analytics.climate_research_predictions (
    snapshot_id text NOT NULL,
    experiment_id text NOT NULL,
    district_name text NOT NULL,
    month date NOT NULL,
    model_key text NOT NULL,
    predicted_depth_m double precision NOT NULL CHECK (
        predicted_depth_m > '-Infinity'::double precision AND predicted_depth_m < 'Infinity'::double precision),
    PRIMARY KEY (snapshot_id, experiment_id, district_name, month, model_key),
    FOREIGN KEY (snapshot_id, experiment_id, district_name, month)
        REFERENCES analytics.climate_research_samples(snapshot_id, experiment_id, district_name, month),
    FOREIGN KEY (snapshot_id, experiment_id, model_key)
        REFERENCES analytics.climate_research_models(snapshot_id, experiment_id, model_key)
);

CREATE INDEX climate_research_predictions_model_idx
    ON analytics.climate_research_predictions(snapshot_id, experiment_id, model_key, month);

CREATE TABLE analytics.climate_research_feature_importance (
    snapshot_id text NOT NULL,
    experiment_id text NOT NULL CHECK (experiment_id = 'climate_ablation_32'),
    model_key text NOT NULL CHECK (model_key LIKE 'xgboost_%'),
    feature_name text NOT NULL CHECK (char_length(feature_name) BETWEEN 1 AND 200),
    importance double precision NOT NULL CHECK (importance >= 0 AND importance <= 1),
    PRIMARY KEY (snapshot_id, experiment_id, model_key, feature_name),
    FOREIGN KEY (snapshot_id, experiment_id, model_key)
        REFERENCES analytics.climate_research_models(snapshot_id, experiment_id, model_key)
);

-- Recompute errors directly from stored pairs. Pooled scores and per-district
-- scores are separate; no pooling across experiments or evaluation splits.
CREATE VIEW analytics.climate_research_metrics AS
SELECT p.snapshot_id, p.experiment_id, p.model_key, s.split,
       CASE WHEN GROUPING(s.district_name) = 1 THEN 'pooled' ELSE 'district' END AS scope,
       s.district_name,
       COUNT(*)::integer AS sample_count,
       AVG(ABS(s.actual_depth_m - p.predicted_depth_m)) AS mae_m,
       SQRT(AVG(POWER(s.actual_depth_m - p.predicted_depth_m, 2))) AS rmse_m,
       CASE WHEN VAR_POP(s.actual_depth_m) > 0 THEN
           1 - SUM(POWER(s.actual_depth_m - p.predicted_depth_m, 2)) /
                (COUNT(*) * VAR_POP(s.actual_depth_m))
       ELSE NULL END AS r2
FROM analytics.climate_research_predictions p
JOIN analytics.climate_research_samples s
  USING (snapshot_id, experiment_id, district_name, month)
GROUP BY GROUPING SETS (
    (p.snapshot_id, p.experiment_id, p.model_key, s.split),
    (p.snapshot_id, p.experiment_id, p.model_key, s.split, s.district_name)
);