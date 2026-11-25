from pathlib import Path

import pandas as pd
import numpy as np


ROOT_DIR = Path(__file__).resolve().parents[2]

RAW_DIR = ROOT_DIR / "data" / "raw" / "groundwater"
PROCESSED_DIR = ROOT_DIR / "data" / "processed"

PROCESSED_DIR.mkdir(parents=True, exist_ok=True)

DISTRICT_ALIASES = {
    "BHADRADRI": "Bhadradri Kothagudem",
    "BHUPALPALLY": "Jayashankar Bhupalapally",
    "JAGITYAL": "Jagitial",
    "JANGAON": "Jangoan",
    "JOGULAMBA(GADWAL)": "Jogulamba Gadwal",
    "KUMURAM BHEEM": "Kumuram Bheem Asifabad",
    "MEDCHAL": "Medchal Malkajgiri",
    "PEDDAPALLY": "Peddapalli",
    "RANGAREDDY": "Ranga Reddy",
    "SIRCILLA": "Rajanna Sircilla",
    "YADADRI": "Yadadri Bhuvanagiri",
    "WANAPARTHY": "Wanaparthy"
}


def load_groundwater():

    files = sorted(RAW_DIR.glob("*monthly*.csv"))

    if len(files) != 1:
        raise ValueError(
            "Expected exactly one monthly groundwater CSV."
        )

    df = pd.read_csv(
        files[0],
        encoding="cp1252",
        low_memory=False,
        dtype={"Well ID": str}
    )

    print("Source file:", files[0].name)
    print("Original records:", len(df))

    return df


def clean_groundwater(df):

    df = df.rename(columns={
        "Well ID": "well_id",
        "District Name (as per LGD)": "district_name",
        "Latitude": "latitude",
        "Longitude": "longitude",
        "Date": "date",
        "Well Depth, m": "well_depth_m",
        "Water Level in mbgl": "groundwater_depth_m"
    })

    columns = [
        "well_id",
        "district_name",
        "latitude",
        "longitude",
        "date",
        "well_depth_m",
        "groundwater_depth_m"
    ]

    df = df[columns].copy()

    df["well_id"] = df["well_id"].str.strip()

    df["district_name"] = (
        df["district_name"]
        .str.strip()
        .str.upper()
    )

    df["district_name"] = df["district_name"].map(
        lambda name: DISTRICT_ALIASES.get(
            name, name.title()
        ) if isinstance(name, str) else name
    )

    df["date"] = pd.to_datetime(
        df["date"],
        format="%d-%m-%Y",
        errors="coerce"
    )

    numeric_columns = [
        "latitude",
        "longitude",
        "well_depth_m",
        "groundwater_depth_m"
    ]

    for column in numeric_columns:
        df[column] = pd.to_numeric(
            df[column],
            errors="coerce"
        )

    before = len(df)

    df = df.dropna(subset=[
        "well_id",
        "district_name",
        "date",
        "groundwater_depth_m"
    ]).copy()

    print("Incomplete records removed:", before - len(df))

    before = len(df)

    df = df.drop_duplicates().copy()

    print("Exact duplicates removed:", before - len(df))

    df["month"] = (
        df["date"]
        .dt.to_period("M")
        .dt.to_timestamp()
    )

    # Quality flags: preserve unusual observations
    # instead of deleting them without evidence.

    df["negative_depth_flag"] = (
        df["groundwater_depth_m"] < 0
    )

    df["exceeds_well_depth_flag"] = (
        (df["well_depth_m"] > 0)
        & (
            df["groundwater_depth_m"]
            > df["well_depth_m"]
        )
    )

    df["valid_coordinates"] = (
        df["latitude"].between(-90, 90)
        & df["longitude"].between(-180, 180)
    )

    df["source"] = (
        "Telangana Ground Water Department / NWIC"
    )

    return df.sort_values(["well_id", "date"])


def prepare_monthly_wells(df):

    # Give each well equal weight within a month.

    monthly = df.groupby(
        ["district_name", "well_id", "month"],
        as_index=False
    ).agg(
        groundwater_depth_m=(
            "groundwater_depth_m", "median"
        ),
        observation_count=(
            "groundwater_depth_m", "size"
        ),
        negative_depth_flag=(
            "negative_depth_flag", "max"
        ),
        exceeds_well_depth_flag=(
            "exceeds_well_depth_flag", "max"
        )
    )

    return monthly


def prepare_monthly_districts(monthly_wells):

    monthly = monthly_wells.groupby(
        ["district_name", "month"],
        as_index=False
    ).agg(
        mean_groundwater_depth_m=(
            "groundwater_depth_m", "mean"
        ),
        median_groundwater_depth_m=(
            "groundwater_depth_m", "median"
        ),
        min_groundwater_depth_m=(
            "groundwater_depth_m", "min"
        ),
        max_groundwater_depth_m=(
            "groundwater_depth_m", "max"
        ),
        std_groundwater_depth_m=(
            "groundwater_depth_m", "std"
        ),
        well_count=("well_id", "nunique"),
        observation_count=(
            "observation_count", "sum"
        )
    )

    monthly["source"] = (
        "Telangana Ground Water Department / NWIC"
    )

    return monthly.sort_values([
        "district_name", "month"
    ])


def evaluate_coverage(monthly_wells, monthly_districts):

    start = pd.Timestamp("2016-01-01")
    end = pd.Timestamp("2025-12-01")

    expected_months = len(
        pd.date_range(start, end, freq="MS")
    )

    period = monthly_districts[
        monthly_districts["month"].between(start, end)
    ].copy()

    # Provisional requirement:
    # at least five monitored wells per month.

    period["sufficient_wells"] = (
        period["well_count"] >= 5
    )

    coverage = period.groupby(
        "district_name",
        as_index=False
    ).agg(
        available_months=("month", "nunique"),
        sufficient_months=("sufficient_wells", "sum"),
        average_wells=("well_count", "mean"),
        minimum_wells=("well_count", "min")
    )

    coverage["expected_months"] = expected_months

    coverage["coverage_pct"] = (
        coverage["sufficient_months"]
        / expected_months * 100
    ).round(2)

    coverage["average_wells"] = (
        coverage["average_wells"].round(2)
    )

    coverage["forecast_candidate"] = (
        coverage["coverage_pct"] >= 90
    )

    return coverage.sort_values(
        ["coverage_pct", "average_wells"],
        ascending=False
    )


def main():

    print("=" * 60)
    print("GROUNDWATER DATA PREPROCESSING")
    print("=" * 60)

    raw = load_groundwater()
    cleaned = clean_groundwater(raw)

    monthly_wells = prepare_monthly_wells(cleaned)

    monthly_districts = prepare_monthly_districts(
        monthly_wells
    )

    coverage = evaluate_coverage(
        monthly_wells,
        monthly_districts
    )

    cleaned.to_csv(
        PROCESSED_DIR / "groundwater_cleaned.csv",
        index=False
    )

    monthly_wells.to_csv(
        PROCESSED_DIR / "groundwater_well_monthly.csv",
        index=False
    )

    monthly_districts.to_csv(
        PROCESSED_DIR / "groundwater_district_monthly.csv",
        index=False
    )

    coverage.to_csv(
        PROCESSED_DIR / "groundwater_coverage.csv",
        index=False
    )

    print("\nCLEANING SUMMARY")
    print("Cleaned records:", len(cleaned))
    print("Districts:", cleaned["district_name"].nunique())
    print("Unique well IDs:", cleaned["well_id"].nunique())
    print("First date:", cleaned["date"].min())
    print("Last date:", cleaned["date"].max())

    print(
        "Negative depth observations:",
        cleaned["negative_depth_flag"].sum()
    )

    print(
        "Depth exceeding well depth:",
        cleaned["exceeds_well_depth_flag"].sum()
    )

    print(
        "Invalid or missing coordinates:",
        (~cleaned["valid_coordinates"]).sum()
    )

    print("\nMONTHLY AGGREGATION")
    print("Well-month records:", len(monthly_wells))
    print("District-month records:", len(monthly_districts))

    print("\nDISTRICT COVERAGE: 2016-2025")
    print(coverage.to_string(index=False))

    print(
        "\nInitial forecasting candidates:",
        coverage["forecast_candidate"].sum()
    )

    print("\nSample monthly records:")
    print(monthly_districts.head(5).to_string(index=False))

    print("\nFiles saved to:", PROCESSED_DIR)
    print("Groundwater preprocessing completed.")


if __name__ == "__main__":
    main()