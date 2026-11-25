
from pathlib import Path

import numpy as np
import pandas as pd


# --------------------------------------------------
# 1. Project paths
# --------------------------------------------------

ROOT_DIR = Path(__file__).resolve().parents[2]

INPUT_FILE = ROOT_DIR / "data" / "raw" / "enso" / "oni.data"

OUTPUT_DIR = ROOT_DIR / "data" / "processed"

OUTPUT_FILE = OUTPUT_DIR / "enso_monthly.csv"

OUTPUT_DIR.mkdir(parents=True, exist_ok=True)


# --------------------------------------------------
# 2. Configuration
# --------------------------------------------------

SOURCE_URL = "https://psl.noaa.gov/data/correlation/oni.data"

SEASONS = [
    "DJF", "JFM", "FMA", "MAM",
    "AMJ", "MJJ", "JJA", "JAS",
    "ASO", "SON", "OND", "NDJ"
]


# --------------------------------------------------
# 3. Read and validate NOAA data
# --------------------------------------------------

def load_enso_data():

    lines = [
        line.strip()
        for line in INPUT_FILE.read_text(
            encoding="utf-8"
        ).splitlines()
        if line.strip()
    ]

    start_year, end_year = map(
        int, lines[0].split()
    )

    number_of_years = end_year - start_year + 1

    annual_rows = lines[1:number_of_years + 1]

    # NOAA specifies the missing-value marker
    # immediately after the annual records.

    missing_marker = float(
        lines[number_of_years + 1].split()[0]
    )

    records = []

    for expected_year, line in zip(
        range(start_year, end_year + 1),
        annual_rows
    ):

        parts = line.split()

        if len(parts) != 13:
            raise ValueError(
                f"Invalid annual record: {line}"
            )

        year = int(parts[0])

        if year != expected_year:
            raise ValueError(
                f"Unexpected year: {year}"
            )

        values = list(map(float, parts[1:]))

        for month, value in enumerate(
            values, start=1
        ):

            if value == missing_marker:
                value = np.nan

            records.append({
                "date": pd.Timestamp(
                    year=year,
                    month=month,
                    day=1
                ),
                "year": year,
                "month": month,
                "season": SEASONS[month - 1],
                "oni_c": value
            })

    df = pd.DataFrame(records)

    expected_records = number_of_years * 12

    if len(df) != expected_records:
        raise ValueError(
            "Unexpected number of monthly records."
        )

    return df


# --------------------------------------------------
# 4. Prepare forecasting features
# --------------------------------------------------

def prepare_features(df):

    df = df.sort_values("date").reset_index(drop=True)

    if df["date"].duplicated().any():
        raise ValueError("Duplicate dates found.")

    # Threshold-based monthly conditions.
    # These are not official ENSO event declarations.

    df["oni_condition"] = np.select(
        [
            df["oni_c"].isna(),
            df["oni_c"] >= 0.5,
            df["oni_c"] <= -0.5
        ],
        [
            "Missing",
            "Warm",
            "Cool"
        ],
        default="Neutral"
    )

    # Lagged features for forecasting.
    # Avoid using a centered ONI value before
    # its full three-month season has ended.

    for lag in [3, 6, 12]:

        df[f"oni_lag_{lag}m"] = (
            df["oni_c"].shift(lag)
        )

    df["source"] = "NOAA CPC / PSL"

    df["source_url"] = SOURCE_URL

    return df


# --------------------------------------------------
# 5. Main execution
# --------------------------------------------------

def main():

    print("=" * 60)
    print("ENSO DATA PREPROCESSING")
    print("=" * 60)

    df = load_enso_data()

    print(f"Original monthly records: {len(df)}")

    print(
        "Original missing ONI values:",
        df["oni_c"].isna().sum()
    )

    df = prepare_features(df)

    # Match our historical climate period.
    # Calculate lags before filtering.

    df = df[
        (df["year"] >= 1991) &
        (df["year"] <= 2025)
    ].copy()

    if len(df) != 420:
        raise ValueError(
            "Expected 420 monthly records."
        )

    df.to_csv(OUTPUT_FILE, index=False)

    print("\nPreprocessing completed successfully.")

    print(f"Total records: {len(df)}")

    print(f"First date: {df['date'].min()}")

    print(f"Last date: {df['date'].max()}")

    print("\nMissing values:")
    print(df.isna().sum())

    print("\nONI conditions:")
    print(df["oni_condition"].value_counts())

    print("\nSample records:")

    columns = [
        "date",
        "season",
        "oni_c",
        "oni_condition",
        "oni_lag_3m",
        "oni_lag_6m",
        "oni_lag_12m"
    ]

    print(
        df[columns].head(10).to_string(index=False)
    )

    print(f"\nSaved to: {OUTPUT_FILE}")


if __name__ == "__main__":
    main()
