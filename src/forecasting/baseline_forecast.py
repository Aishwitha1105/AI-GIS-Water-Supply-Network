from pathlib import Path

import numpy as np
import pandas as pd


ROOT_DIR = Path(__file__).resolve().parents[2]

PROCESSED_DIR = ROOT_DIR / "data" / "processed"
OUTPUT_DIR = PROCESSED_DIR / "forecasting"

OUTPUT_DIR.mkdir(parents=True, exist_ok=True)

TRAIN_START = "2016-01-01"
TRAIN_END = "2022-12-01"

VALIDATION_START = "2023-01-01"
VALIDATION_END = "2023-12-01"

TEST_START = "2024-01-01"
TEST_END = "2025-12-01"

MIN_TRAIN_MONTHS = 76
MIN_WELLS = 5


def prepare_model_data():

    df = pd.read_csv(
        PROCESSED_DIR / "groundwater_cleaned.csv",
        parse_dates=["date", "month"],
        dtype={"well_id": str}
    )

    # Use training observations for well selection.

    training = df[
        df["month"].between(
            TRAIN_START, TRAIN_END
        )
    ].copy()

    coordinates = training.groupby(
        "well_id"
    ).agg(
        latitudes=("latitude", "nunique"),
        longitudes=("longitude", "nunique")
    )

    inconsistent_wells = coordinates[
        (coordinates["latitudes"] > 1)
        | (coordinates["longitudes"] > 1)
    ].index

    flagged_wells = training.loc[
        training["exceeds_well_depth_flag"],
        "well_id"
    ].unique()

    excluded_wells = (
        set(inconsistent_wells)
        | set(flagged_wells)
    )

    df = df[
        ~df["well_id"].isin(excluded_wells)
        & df["valid_coordinates"]
        & ~df["exceeds_well_depth_flag"]
    ].copy()

    monthly_wells = df.groupby(
        ["district_name", "well_id", "month"],
        as_index=False
    ).agg(
        groundwater_depth_m=(
            "groundwater_depth_m", "median"
        )
    )

    training_wells = monthly_wells[
        monthly_wells["month"].between(
            TRAIN_START, TRAIN_END
        )
    ]

    continuity = training_wells.groupby(
        ["district_name", "well_id"]
    )["month"].nunique().reset_index(
        name="training_months"
    )

    selected_wells = continuity[
        continuity["training_months"]
        >= MIN_TRAIN_MONTHS
    ]

    monthly_wells = monthly_wells.merge(
        selected_wells[
            ["district_name", "well_id"]
        ],
        on=["district_name", "well_id"],
        how="inner"
    )

    monthly = monthly_wells.groupby(
        ["district_name", "month"],
        as_index=False
    ).agg(
        groundwater_depth_m=(
            "groundwater_depth_m", "mean"
        ),
        well_count=("well_id", "nunique")
    )

    monthly = monthly[
        monthly["month"].between(
            TRAIN_START, TEST_END
        )
    ].copy()

    monthly.loc[
        monthly["well_count"] < MIN_WELLS,
        "groundwater_depth_m"
    ] = np.nan

    print(
        "Wells excluded using training quality:",
        len(excluded_wells)
    )

    print(
        "Selected long-term wells:",
        selected_wells["well_id"].nunique()
    )

    print(
        "Districts represented:",
        monthly["district_name"].nunique()
    )

    return monthly


def generate_predictions(monthly):

    # Match exact calendar months rather than
    # shifting rows across potentially missing months.

    previous_year = monthly[
        [
            "district_name",
            "month",
            "groundwater_depth_m"
        ]
    ].copy()

    previous_year["month"] = (
        previous_year["month"]
        + pd.DateOffset(years=1)
    )

    previous_year = previous_year.rename(
        columns={
            "groundwater_depth_m": "prediction_m"
        }
    )

    predictions = monthly.merge(
        previous_year,
        on=["district_name", "month"],
        how="left",
        validate="one_to_one"
    )

    predictions["error_m"] = (
        predictions["groundwater_depth_m"]
        - predictions["prediction_m"]
    )

    predictions["model"] = "seasonal_naive"

    return predictions


def calculate_metrics(df):

    valid = df.dropna(
        subset=[
            "groundwater_depth_m",
            "prediction_m"
        ]
    )

    if valid.empty:
        return {
            "samples": 0,
            "mae_m": np.nan,
            "rmse_m": np.nan,
            "r2": np.nan
        }

    actual = valid[
        "groundwater_depth_m"
    ].to_numpy()

    predicted = valid[
        "prediction_m"
    ].to_numpy()

    errors = actual - predicted

    mae = np.mean(np.abs(errors))
    rmse = np.sqrt(np.mean(errors ** 2))

    residual_sum = np.sum(errors ** 2)

    total_sum = np.sum(
        (actual - actual.mean()) ** 2
    )

    r2 = (
        1 - residual_sum / total_sum
        if total_sum > 0
        else np.nan
    )

    return {
        "samples": len(valid),
        "mae_m": mae,
        "rmse_m": rmse,
        "r2": r2
    }


def evaluate_period(
    predictions, start, end, period_name
):

    period = predictions[
        predictions["month"].between(start, end)
    ].copy()

    results = []

    for district, group in period.groupby(
        "district_name"
    ):

        metrics = calculate_metrics(group)

        metrics["district_name"] = district
        metrics["period"] = period_name

        results.append(metrics)

    district_metrics = pd.DataFrame(results)

    overall = calculate_metrics(period)

    print(f"\n{period_name.upper()} RESULTS")

    print("Samples:", overall["samples"])
    print("MAE:", round(overall["mae_m"], 4), "m")
    print("RMSE:", round(overall["rmse_m"], 4), "m")
    print("R2:", round(overall["r2"], 4))

    return period, district_metrics


def main():

    print("=" * 60)
    print("SEASONAL NAIVE GROUNDWATER FORECASTING")
    print("=" * 60)

    monthly = prepare_model_data()

    predictions = generate_predictions(monthly)

    validation, validation_metrics = evaluate_period(
        predictions,
        VALIDATION_START,
        VALIDATION_END,
        "validation"
    )

    test, test_metrics = evaluate_period(
        predictions,
        TEST_START,
        TEST_END,
        "test"
    )

    monthly.to_csv(
        OUTPUT_DIR / "groundwater_model_monthly.csv",
        index=False
    )

    pd.concat(
        [validation, test],
        ignore_index=True
    ).to_csv(
        OUTPUT_DIR / "baseline_predictions.csv",
        index=False
    )

    pd.concat(
        [validation_metrics, test_metrics],
        ignore_index=True
    ).to_csv(
        OUTPUT_DIR / "baseline_metrics.csv",
        index=False
    )

    print("\nDISTRICT TEST METRICS")

    print(
        test_metrics.sort_values("mae_m")
        .round(4)
        .to_string(index=False)
    )

    print("\nOutput directory:", OUTPUT_DIR)

    print("Baseline forecasting completed.")


if __name__ == "__main__":
    main()