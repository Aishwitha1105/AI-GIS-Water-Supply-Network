from pathlib import Path

import numpy as np
import pandas as pd


# --------------------------------------------------
# 1. Project configuration
# --------------------------------------------------

ROOT_DIR = Path(__file__).resolve().parents[2]

CLIMATE_DIR = (
    ROOT_DIR / "data" / "processed" / "climate"
)

INPUT_FILE = CLIMATE_DIR / "nasa_power_daily.csv"

OUTPUT_FILE = CLIMATE_DIR / "climate_monthly.csv"

FEATURES_FILE = (
    CLIMATE_DIR / "climate_monthly_features.csv"
)

COVERAGE_FILE = (
    CLIMATE_DIR / "climate_coverage.csv"
)

START_DATE = "2016-01-01"
END_DATE = "2025-12-31"

RAINY_DAY_THRESHOLD_MM = 1.0

CLIMATE_COLUMNS = [
    "temperature_mean_c",
    "temperature_max_c",
    "temperature_min_c",
    "relative_humidity_pct",
    "precipitation_mm"
]


# --------------------------------------------------
# 2. Load daily climate data
# --------------------------------------------------

def load_climate_data():

    df = pd.read_csv(
        INPUT_FILE,
        dtype={"boundary_id": str},
        parse_dates=["date"]
    )

    required_columns = [
        "boundary_id",
        "district_name",
        "date",
        "climate_grid_latitude",
        "climate_grid_longitude"
    ] + CLIMATE_COLUMNS

    missing_columns = [
        column
        for column in required_columns
        if column not in df.columns
    ]

    if missing_columns:

        raise ValueError(
            f"Missing columns: {missing_columns}"
        )

    if df.empty:

        raise ValueError(
            "Climate dataset is empty."
        )

    df[CLIMATE_COLUMNS] = df[
        CLIMATE_COLUMNS
    ].apply(
        pd.to_numeric,
        errors="coerce"
    )

    df = df.sort_values(
        ["district_name", "date"]
    ).reset_index(drop=True)

    print("\nDAILY CLIMATE DATA")

    print("Records:", len(df))

    print(
        "Districts:",
        df["district_name"].nunique()
    )

    print("First date:", df["date"].min())
    print("Last date:", df["date"].max())

    return df


# --------------------------------------------------
# 3. Validate climate observations
# --------------------------------------------------

def validate_climate_data(df):

    duplicates = df.duplicated(
        subset=["district_name", "date"]
    ).sum()

    missing_values = df[
        CLIMATE_COLUMNS
    ].isna().sum()

    invalid_precipitation = (
        df["precipitation_mm"] < 0
    ).sum()

    invalid_humidity = (
        ~df["relative_humidity_pct"].between(
            0, 100
        )
    ).sum()

    invalid_temperature = (
        (
            df["temperature_min_c"]
            > df["temperature_mean_c"]
        )
        |
        (
            df["temperature_mean_c"]
            > df["temperature_max_c"]
        )
    ).sum()

    print("\nDATA QUALITY VALIDATION")

    print("Duplicate district-date rows:", duplicates)

    print(
        "Negative precipitation:",
        invalid_precipitation
    )

    print(
        "Invalid humidity:",
        invalid_humidity
    )

    print(
        "Inconsistent temperature:",
        invalid_temperature
    )

    print("\nMissing climate values:")

    print(missing_values)

    if df[
        ["district_name", "boundary_id", "date"]
    ].isna().any().any():

        raise ValueError(
            "Missing district identifiers or dates."
        )

    if (
        duplicates > 0
        or missing_values.sum() > 0
        or invalid_precipitation > 0
        or invalid_humidity > 0
        or invalid_temperature > 0
        or not np.isfinite(
            df[CLIMATE_COLUMNS].to_numpy()
        ).all()
    ):

        raise ValueError(
            "Climate quality checks failed. "
            "Inspect observations before aggregation."
        )

    expected_dates = pd.date_range(
        START_DATE,
        END_DATE,
        freq="D"
    )

    for district, group in df.groupby(
        "district_name"
    ):

        actual_dates = pd.DatetimeIndex(
            group["date"]
        ).sort_values()

        if not actual_dates.equals(
            expected_dates
        ):

            raise ValueError(
                f"Incomplete daily coverage: {district}"
            )

        if group["boundary_id"].nunique() != 1:

            raise ValueError(
                f"Inconsistent boundary ID: {district}"
            )

        grid_count = group[
            [
                "climate_grid_latitude",
                "climate_grid_longitude"
            ]
        ].drop_duplicates().shape[0]

        if grid_count != 1:

            raise ValueError(
                f"Inconsistent climate grid: {district}"
            )

    print("\nDaily coverage validation passed.")


# --------------------------------------------------
# 4. Aggregate daily data into monthly data
# --------------------------------------------------

def aggregate_monthly(df):

    df = df.copy()

    df["month"] = (
        df["date"]
        .dt.to_period("M")
        .dt.to_timestamp()
    )

    df["rainy_day"] = (
        df["precipitation_mm"]
        >= RAINY_DAY_THRESHOLD_MM
    ).astype(int)

    monthly = df.groupby(
        ["boundary_id", "district_name", "month"],
        as_index=False
    ).agg(

        temperature_mean_c=(
            "temperature_mean_c", "mean"
        ),

        temperature_max_c=(
            "temperature_max_c", "max"
        ),

        temperature_min_c=(
            "temperature_min_c", "min"
        ),

        relative_humidity_pct=(
            "relative_humidity_pct", "mean"
        ),

        precipitation_total_mm=(
            "precipitation_mm", "sum"
        ),

        rainy_days=(
            "rainy_day", "sum"
        ),

        observed_days=(
            "date", "nunique"
        ),

        climate_grid_latitude=(
            "climate_grid_latitude", "first"
        ),

        climate_grid_longitude=(
            "climate_grid_longitude", "first"
        )
    )

    monthly["expected_days"] = (
        monthly["month"].dt.days_in_month
    )

    monthly["coverage_pct"] = (
        monthly["observed_days"]
        / monthly["expected_days"]
        * 100
    )

    monthly["source"] = "NASA POWER"

    monthly = monthly.sort_values(
        ["district_name", "month"]
    ).reset_index(drop=True)

    if not monthly["coverage_pct"].eq(100).all():

        raise ValueError(
            "Incomplete monthly climate coverage."
        )

    print("\nMONTHLY CLIMATE DATA")

    print("Monthly records:", len(monthly))

    print(
        "Districts:",
        monthly["district_name"].nunique()
    )

    print(
        "Unique months:",
        monthly["month"].nunique()
    )

    print(
        "Incomplete months:",
        monthly["coverage_pct"].lt(100).sum()
    )

    return monthly


# --------------------------------------------------
# 5. Generate historical climate features
# --------------------------------------------------

def create_climate_features(monthly):

    features = monthly.copy()

    group = features.groupby(
        "district_name",
        sort=False
    )

    monthly_variables = [
        "temperature_mean_c",
        "temperature_max_c",
        "temperature_min_c",
        "relative_humidity_pct",
        "precipitation_total_mm",
        "rainy_days"
    ]

    # Previous month's climate observations

    for column in monthly_variables:

        features[f"{column}_lag_1"] = (
            group[column].shift(1)
        )

    # Earlier precipitation observations

    for lag in [2, 3, 6]:

        features[f"precipitation_lag_{lag}"] = (
            group["precipitation_total_mm"]
            .shift(lag)
        )

    # Accumulated rainfall in preceding months

    for window in [3, 6, 12]:

        features[
            f"precipitation_sum_{window}m"
        ] = group[
            "precipitation_total_mm"
        ].transform(
            lambda series:
                series.shift(1)
                .rolling(
                    window,
                    min_periods=window
                ).sum()
        )

    # Average temperature and humidity
    # during preceding three months

    for column in [
        "temperature_mean_c",
        "relative_humidity_pct"
    ]:

        features[f"{column}_mean_3m"] = (
            group[column].transform(
                lambda series:
                    series.shift(1)
                    .rolling(
                        3,
                        min_periods=3
                    ).mean()
            )
        )

    feature_columns = [
        f"{column}_lag_1"
        for column in monthly_variables
    ] + [
        "precipitation_lag_2",
        "precipitation_lag_3",
        "precipitation_lag_6",
        "precipitation_sum_3m",
        "precipitation_sum_6m",
        "precipitation_sum_12m",
        "temperature_mean_c_mean_3m",
        "relative_humidity_pct_mean_3m"
    ]

    output = features[
        [
            "boundary_id",
            "district_name",
            "month"
        ] + feature_columns
    ].copy()

    print("\nCLIMATE FEATURE ENGINEERING")

    print(
        "Climate features generated:",
        len(feature_columns)
    )

    print("Total feature rows:", len(output))

    print(
        "Rows with complete features:",
        output[feature_columns]
        .notna().all(axis=1).sum()
    )

    print("\nMissing feature values:")

    print(
        output[feature_columns].isna().sum()
    )

    return output


# --------------------------------------------------
# 6. Generate district coverage report
# --------------------------------------------------

def create_coverage_report(monthly):

    coverage = monthly.groupby(
        "district_name",
        as_index=False
    ).agg(

        months_available=(
            "month", "nunique"
        ),

        total_observed_days=(
            "observed_days", "sum"
        ),

        average_coverage_pct=(
            "coverage_pct", "mean"
        ),

        first_month=(
            "month", "min"
        ),

        last_month=(
            "month", "max"
        )
    )

    return coverage


# --------------------------------------------------
# 7. Main execution
# --------------------------------------------------

def main():

    print("=" * 60)

    print("NASA POWER CLIMATE PREPROCESSING")

    print("=" * 60)

    daily = load_climate_data()

    validate_climate_data(daily)

    monthly = aggregate_monthly(daily)

    features = create_climate_features(monthly)

    coverage = create_coverage_report(monthly)

    monthly.to_csv(
        OUTPUT_FILE,
        index=False
    )

    features.to_csv(
        FEATURES_FILE,
        index=False
    )

    coverage.to_csv(
        COVERAGE_FILE,
        index=False
    )

    print("\nMONTHLY CLIMATE SAMPLE")

    print(
        monthly.head(3).to_string(index=False)
    )

    print("\nSAVED OUTPUTS")

    print(OUTPUT_FILE)

    print(FEATURES_FILE)

    print(COVERAGE_FILE)

    print("\nClimate preprocessing completed.")


if __name__ == "__main__":

    main()