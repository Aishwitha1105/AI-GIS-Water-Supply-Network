
"""Validate and import frozen forecasting analytics into PostgreSQL."""

import hashlib
import json
import math
import subprocess
from pathlib import Path

import pandas as pd


ROOT = Path(__file__).resolve().parents[2]
BACKEND = ROOT / "backend"
FORECAST = ROOT / "data" / "processed" / "forecasting"
DEMAND = FORECAST / "water_demand"

NETWORK_ID = "custom_network_v1"
RUN = "historical_evaluation_2016_2025"
CHUNK_SIZE = 1000

GW_MODELS = (
    "xgboost_historical",
    "seasonal_naive",
    "persistence",
)

DEMAND_MODELS = (
    "climate_xgb",
    "historical_xgb",
    "seasonal_naive",
    "persistence",
)

SPLITS = {"validation", "test"}

EXPECTED = {
    "model_registry": 7,
    "import_sources": 7,
    "groundwater_predictions": 3564,
    "water_demand_predictions": 21920,
    "model_evaluations": 836,
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def sha256_file(path):
    require(path.is_file(), f"Missing file: {path}")

    digest = hashlib.sha256()

    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)

    return digest.hexdigest()


def relative_path(path):
    return path.relative_to(ROOT).as_posix()


def read_csv(path, columns, expected_rows):
    require(path.is_file(), f"Missing CSV: {path}")

    frame = pd.read_csv(path)

    require(
        set(columns).issubset(frame.columns),
        f"Missing columns in {path.name}: "
        f"{set(columns) - set(frame.columns)}",
    )

    require(
        len(frame) == expected_rows,
        f"Unexpected row count: {path.name}",
    )

    require(
        not frame[columns].isna().any().any(),
        f"Missing required values: {path.name}",
    )

    return frame


def finite_number(value, nonnegative=False):
    number = float(value)

    require(math.isfinite(number), f"Nonfinite value: {value}")

    if nonnegative:
        require(number >= 0, f"Negative value: {value}")

    return number


def positive_integer(value):
    number = finite_number(value)

    require(
        number > 0 and number.is_integer(),
        f"Invalid sample count: {value}",
    )

    return int(number)


def model_id(task, name):
    return f"{task}:{name}:v1"


def date_string(value):
    return pd.Timestamp(value).date().isoformat()


def check_splits(frame, column):
    require(
        set(frame[column].unique()) == SPLITS,
        f"Unexpected split labels: {column}",
    )


def check_unique(frame, columns, label):
    require(
        not frame.duplicated(columns).any(),
        f"Duplicate records: {label}",
    )


def source_record(source_id, path, count, synthetic):
    return [
        source_id,
        relative_path(path),
        sha256_file(path),
        count,
        synthetic,
        {
            "dataset_role": "frozen_forecasting_evaluation",
            "live_data": False,
            "real_world_validation": False,
        },
    ]


def registry_records():
    rows = []

    for task, names, synthetic in (
        ("groundwater_forecasting", GW_MODELS, False),
        ("water_demand_forecasting", DEMAND_MODELS, True),
    ):
        for name in names:
            selected = name in {
                "xgboost_historical",
                "climate_xgb",
            }

            artifact = None
            artifact_hash = None

            if name == "xgboost_historical":
                path = (
                    ROOT / "models" / "groundwater"
                    / "xgboost_historical.joblib"
                )
                artifact = relative_path(path)
                artifact_hash = sha256_file(path)

            elif name in {"climate_xgb", "historical_xgb"}:
                path = (
                    ROOT / "models" / "water_demand"
                    / f"{name}.joblib"
                )
                artifact = relative_path(path)
                artifact_hash = sha256_file(path)

            family = (
                "XGBoost"
                if "xgb" in name
                else "statistical_baseline"
            )

            if synthetic:
                mode = "rolling_one_day_ahead"
                limitations = (
                    "Synthetic demand history; no actual municipal "
                    "consumption validation. Assumes prior-day inputs "
                    "available at forecast issue time."
                )
            else:
                mode = "rolling_one_month_ahead"
                limitations = (
                    "Historical Telangana groundwater depth evaluation; "
                    "not a measure of available water volume. "
                    "Independent 2026 holdout evaluation pending. "
                    "Not operationally validated."
                )

            rows.append([
                model_id(task, name),
                name,
                family,
                task,
                "v1",
                artifact,
                artifact_hash,
                selected,
                synthetic,
                False,
                False,
                mode,
                limitations,
                {
                    "evaluation_run": RUN,
                    "training_end_year": 2022,
                    "validation_year": 2023,
                    "test_start_year": 2024,
                    "test_end_year": 2025,
                    "retrospective": True,
                    "live_forecast": False,
                },
            ])

    return rows


def load_groundwater_predictions(sources):
    path = FORECAST / "xgboost_predictions.csv"

    prediction_columns = {
        "xgboost_historical": "xgboost_prediction_m",
        "seasonal_naive": "seasonal_prediction_m",
        "persistence": "persistence_prediction_m",
    }

    columns = [
        "district_name",
        "month",
        "groundwater_depth_m",
        "period",
        *prediction_columns.values(),
    ]

    frame = read_csv(path, columns, 1188)

    check_splits(frame, "period")
    check_unique(
        frame,
        ["district_name", "month"],
        path.name,
    )

    require(
        frame["district_name"].nunique() == 33,
        "Groundwater district coverage mismatch",
    )

    require(
        frame["period"].value_counts().to_dict()
        == {"validation": 396, "test": 792},
        "Groundwater split coverage mismatch",
    )

    months = pd.to_datetime(frame["month"])

    require(
        (months.dt.day == 1).all(),
        "Groundwater dates must be month starts",
    )

    require(
        (months[frame["period"] == "validation"].dt.year == 2023).all(),
        "Unexpected groundwater validation dates",
    )

    require(
        months[frame["period"] == "test"].dt.year.isin(
            [2024, 2025]
        ).all(),
        "Unexpected groundwater test dates",
    )

    source_id = "groundwater_predictions_v1"

    sources.append(
        source_record(source_id, path, len(frame), False)
    )

    rows = []

    for record in frame.to_dict("records"):
        for name, prediction_column in prediction_columns.items():
            rows.append([
                model_id("groundwater_forecasting", name),
                source_id,
                str(record["district_name"]),
                date_string(record["month"]),
                finite_number(record["groundwater_depth_m"]),
                finite_number(record[prediction_column]),
                str(record["period"]),
            ])

    return rows


def load_demand_predictions(sources):
    path = DEMAND / "predictions.csv"

    columns = [
        "date",
        "zone_id",
        "required_volume_m3",
        "prediction_m3",
        "model",
        "split",
    ]

    frame = read_csv(path, columns, 21920)

    check_splits(frame, "split")

    check_unique(
        frame,
        ["model", "zone_id", "date"],
        path.name,
    )

    require(
        set(frame["model"]) == set(DEMAND_MODELS),
        "Unexpected demand model identifiers",
    )

    require(
        set(frame["zone_id"]) == {"A", "B", "C", "D", "E"},
        "Unexpected demand zone identifiers",
    )

    dates = pd.to_datetime(frame["date"])

    require(
        (dates[frame["split"] == "validation"].dt.year == 2023).all(),
        "Unexpected demand validation dates",
    )

    require(
        dates[frame["split"] == "test"].dt.year.isin(
            [2024, 2025]
        ).all(),
        "Unexpected demand test dates",
    )

    for name in DEMAND_MODELS:
        subset = frame[frame["model"] == name]

        require(
            subset["split"].value_counts().to_dict()
            == {"validation": 1825, "test": 3655},
            f"Demand coverage mismatch: {name}",
        )

    actual_counts = frame.groupby(
        ["zone_id", "date"]
    )["required_volume_m3"].nunique()

    require(
        (actual_counts == 1).all(),
        "Actual demand differs between comparison models",
    )

    source_id = "water_demand_predictions_v1"

    sources.append(
        source_record(source_id, path, len(frame), True)
    )

    rows = []

    for record in frame.to_dict("records"):
        rows.append([
            model_id(
                "water_demand_forecasting",
                record["model"],
            ),
            source_id,
            NETWORK_ID,
            str(record["zone_id"]),
            date_string(record["date"]),
            finite_number(
                record["required_volume_m3"],
                nonnegative=True,
            ),
            finite_number(
                record["prediction_m3"],
                nonnegative=True,
            ),
            str(record["split"]),
        ])

    return rows


def load_evaluation_file(
    sources,
    path,
    source_id,
    task,
    scope,
    expected_rows,
):
    synthetic = task == "water_demand_forecasting"

    split_column = "split" if synthetic else "period"

    metrics = (
        {
            "mae_m3": ("mae", "m3"),
            "rmse_m3": ("rmse", "m3"),
            "r2": ("r2", "dimensionless"),
            "wape_pct": ("wape", "percent"),
        }
        if synthetic
        else {
            "mae_m": ("mae", "m"),
            "rmse_m": ("rmse", "m"),
            "r2": ("r2", "dimensionless"),
        }
    )

    columns = [
        "model",
        split_column,
        *metrics.keys(),
    ]

    if scope == "district":
        columns.append("district_name")

    if scope == "zone":
        columns.append("zone_id")

    frame = read_csv(path, columns, expected_rows)

    check_splits(frame, split_column)

    allowed_models = (
        DEMAND_MODELS if synthetic else GW_MODELS
    )

    require(
        set(frame["model"]) == set(allowed_models),
        f"Unexpected model names: {path.name}",
    )

    keys = ["model", split_column]

    if scope == "district":
        keys.append("district_name")

        require(
            frame["district_name"].nunique() == 33,
            "District metric coverage mismatch",
        )

    if scope == "zone":
        keys.append("zone_id")

        require(
            set(frame["zone_id"]) == {"A", "B", "C", "D", "E"},
            "Zone metric coverage mismatch",
        )

    check_unique(frame, keys, path.name)

    sources.append(
        source_record(
            source_id,
            path,
            len(frame),
            synthetic,
        )
    )

    rows = []

    for record in frame.to_dict("records"):
        district = (
            str(record["district_name"])
            if scope == "district"
            else None
        )

        zone = (
            str(record["zone_id"])
            if scope == "zone"
            else None
        )

        network = NETWORK_ID if synthetic else None

        samples = None

        if "samples" in record:
            samples = positive_integer(record["samples"])

        for column, (metric, unit) in metrics.items():
            value = finite_number(
                record[column],
                nonnegative=(metric != "r2"),
            )

            if metric == "r2":
                require(
                    value <= 1.0 + 1e-9,
                    f"Invalid R-squared: {value}",
                )

            rows.append([
                model_id(task, record["model"]),
                source_id,
                RUN,
                str(record[split_column]),
                scope,
                district,
                network,
                zone,
                metric,
                value,
                unit,
                samples,
            ])

    return rows


def prepare_records():
    sources = []

    registry = registry_records()

    groundwater = load_groundwater_predictions(sources)
    demand = load_demand_predictions(sources)

    evaluations = []

    evaluation_files = [
        (
            FORECAST / "historical_model_comparison.csv",
            "groundwater_pooled_metrics_v1",
            "groundwater_forecasting",
            "pooled",
            6,
        ),
        (
            FORECAST / "xgboost_district_metrics.csv",
            "groundwater_district_metrics_v1",
            "groundwater_forecasting",
            "district",
            198,
        ),
        (
            DEMAND / "model_comparison.csv",
            "water_demand_pooled_metrics_v1",
            "water_demand_forecasting",
            "pooled",
            8,
        ),
        (
            DEMAND / "zone_metrics.csv",
            "water_demand_zone_metrics_v1",
            "water_demand_forecasting",
            "zone",
            40,
        ),
        (
            DEMAND / "system_metrics.csv",
            "water_demand_system_metrics_v1",
            "water_demand_forecasting",
            "system",
            8,
        ),
    ]

    for path, source_id, task, scope, count in evaluation_files:
        evaluations.extend(
            load_evaluation_file(
                sources,
                path,
                source_id,
                task,
                scope,
                count,
            )
        )

    tables = {
        "model_registry": registry,
        "import_sources": sources,
        "groundwater_predictions": groundwater,
        "water_demand_predictions": demand,
        "model_evaluations": evaluations,
    }

    for table, rows in tables.items():
        require(
            len(rows) == EXPECTED[table],
            f"Unexpected prepared count: {table}",
        )

        print(f"Validated {table}: {len(rows):,}")

    # Verify all source CSV hashes again before ingestion.
    for source in sources:
        path = ROOT / source[1]

        require(
            sha256_file(path) == source[2],
            f"Source changed during preparation: {path.name}",
        )

    return tables



def import_records(tables):
    script = BACKEND / "src" / "database" / "import_forecasting.js"

    require(script.is_file(), f"Missing importer: {script}")

    process = subprocess.Popen(
        ["node", str(script)],
        cwd=BACKEND,
        stdin=subprocess.PIPE,
        text=True,
        encoding="utf-8",
    )

    try:
        for table, rows in tables.items():
            for start in range(0, len(rows), CHUNK_SIZE):
                if process.poll() is not None:
                    raise RuntimeError(
                        "Node importer exited before ingestion "
                        f"completed (code {process.returncode})."
                    )

                message = {
                    "table": table,
                    "rows": rows[start:start + CHUNK_SIZE],
                }

                process.stdin.write(
                    json.dumps(message, allow_nan=False) + "\n"
                )

            process.stdin.flush()

        process.stdin.write(
            json.dumps({"complete": True}) + "\n"
        )

        process.stdin.close()

        return_code = process.wait()

        require(
            return_code == 0,
            f"Node importer exited with code {return_code}",
        )

    except OSError as exc:
        if process.stdin and not process.stdin.closed:
            try:
                process.stdin.close()
            except OSError:
                pass

        try:
            return_code = process.wait(timeout=10)

        except subprocess.TimeoutExpired:
            process.terminate()

            try:
                return_code = process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                return_code = process.wait()

        raise RuntimeError(
            "Forecasting importer communication failed. "
            f"Node exit code: {return_code}. "
            "Review the Node importer message above."
        ) from exc

    finally:
        if process.stdin and not process.stdin.closed:
            try:
                process.stdin.close()
            except OSError:
                pass

        if process.poll() is None:
            process.terminate()

            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()



def main():
    print("Preparing frozen forecasting analytics...")

    tables = prepare_records()

    print(
        "Total validated records:",
        f"{sum(len(rows) for rows in tables.values()):,}",
    )

    print("Starting local transactional database import...")

    import_records(tables)

    print("PASS: forecasting analytics ingestion completed")

if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"FAIL: {exc}")
        raise SystemExit(1) from None