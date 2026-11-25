
from pathlib import Path
import argparse
import json
import time

import pandas as pd
import requests


# --------------------------------------------------
# 1. Project paths
# --------------------------------------------------

ROOT_DIR = Path(__file__).resolve().parents[2]

COORDINATES_FILE = (
    ROOT_DIR / "data" / "processed"
    / "geoboundaries"
    / "district_coordinates.csv"
)

RAW_CLIMATE_DIR = (
    ROOT_DIR / "data" / "raw" / "climate" / "nasa_power"
)

PROCESSED_DIR = (
    ROOT_DIR / "data" / "processed"
    / "climate"
)

RAW_CLIMATE_DIR.mkdir(parents=True, exist_ok=True)
PROCESSED_DIR.mkdir(
    parents=True,
    exist_ok=True
)


# --------------------------------------------------
# 2. NASA POWER API configuration
# --------------------------------------------------

API_URL = "https://power.larc.nasa.gov/api/temporal/daily/point"

PARAMETERS = {
    "T2M": "temperature_mean_c",
    "T2M_MAX": "temperature_max_c",
    "T2M_MIN": "temperature_min_c",
    "RH2M": "relative_humidity_pct",
    "PRECTOTCORR": "precipitation_mm"
}

MAX_RETRIES = 3

SESSION = requests.Session()


# --------------------------------------------------
# 3. Load district coordinates
# --------------------------------------------------

def load_districts():

    districts = pd.read_csv(
        COORDINATES_FILE,
        dtype={"boundary_id": str}
    )

    required_columns = [
        "boundary_id",
        "district_name",
        "latitude",
        "longitude"
    ]

    missing_columns = [
        column
        for column in required_columns
        if column not in districts.columns
    ]

    if missing_columns:

        raise ValueError(
            f"Missing columns: {missing_columns}"
        )

    if districts.empty:

        raise ValueError(
            "No district coordinates available."
        )

    if districts[required_columns].isna().any().any():

        raise ValueError(
            "Missing district identifiers or coordinates."
        )

    if districts["boundary_id"].duplicated().any():

        raise ValueError(
            "Duplicate boundary identifiers."
        )

    if districts["district_name"].duplicated().any():

        raise ValueError(
            "Duplicate district names."
        )

    if not districts["latitude"].between(
        -90, 90
    ).all():

        raise ValueError("Invalid latitude.")

    if not districts["longitude"].between(
        -180, 180
    ).all():

        raise ValueError("Invalid longitude.")

    districts["grid_lat"] = (
        districts["latitude"] / 0.5
    ).round() * 0.5

    districts["grid_lon"] = (
        districts["longitude"] / 0.625
    ).round() * 0.625

    unique_grids = districts[
        ["grid_lat", "grid_lon"]
    ].drop_duplicates()

    print("Districts loaded:", len(districts))

    print(
        "Unique nominal climate grids:",
        len(unique_grids)
    )

    print(
        "Potential redundant requests avoided:",
        len(districts) - len(unique_grids)
    )

    return districts


# --------------------------------------------------
# 4. Validate API response
# --------------------------------------------------

def validate_response(data):

    observations = data["properties"]["parameter"]

    for parameter in PARAMETERS:

        if parameter not in observations:
            raise ValueError(
                f"Missing API parameter: {parameter}"
            )

    return observations


# --------------------------------------------------
# 5. Download climate data
# --------------------------------------------------

def fetch_district(district, start_date, end_date):

    boundary_id = str(district["boundary_id"])

    grid_lat = float(district["grid_lat"])
    grid_lon = float(district["grid_lon"])
    cache_file = RAW_CLIMATE_DIR / (
    f"grid_{grid_lat:.3f}_{grid_lon:.3f}_"
    f"{start_date}_{end_date}.json")

    # Avoid downloading previously collected data
    if cache_file.exists():

        print("  Using cached data")

        data = json.loads(
            cache_file.read_text(encoding="utf-8")
        )

        validate_response(data)

        return data

    query = {
        "parameters": ",".join(PARAMETERS),
        "community": "AG",
        "longitude": grid_lon,
        "latitude": grid_lat,
        "start": start_date,
        "end": end_date,
        "format": "JSON",
        "time-standard": "LST"
    }

    for attempt in range(1, MAX_RETRIES + 1):

        try:

            response = SESSION.get(
                API_URL,
                params=query,
                timeout=180
            )

            response.raise_for_status()

            data = response.json()

            validate_response(data)

            # Save original API response safely
            temporary_file = cache_file.with_suffix(".tmp")

            temporary_file.write_text(
                json.dumps(data),
                encoding="utf-8"
            )

            temporary_file.replace(cache_file)

            # Avoid sending requests too quickly
            time.sleep(2)

            return data

        except (
            requests.RequestException,
            ValueError,
            KeyError
        ) as error:

            print(f"  Attempt {attempt}: {error}")

            if attempt == MAX_RETRIES:

                raise RuntimeError(
                    f"Download failed for {boundary_id}"
                ) from error

            time.sleep(5 * attempt)


# --------------------------------------------------
# 6. Convert JSON response into a DataFrame
# --------------------------------------------------

def convert_to_dataframe(
    data,
    district,
    start_date,
    end_date
):

    observations = validate_response(data)

    df = pd.DataFrame({
        parameter: observations[parameter]
        for parameter in PARAMETERS
    })

    # Convert date strings into proper dates
    df.index = pd.to_datetime(
        df.index,
        format="%Y%m%d",
        errors="raise"
    )

    if df.index.has_duplicates:
        raise ValueError("Duplicate API dates found.")

    # Ensure every expected calendar date is present
    expected_dates = pd.date_range(
        start=pd.Timestamp(start_date),
        end=pd.Timestamp(end_date),
        freq="D"
    )

    df = df.reindex(expected_dates)

    df.index.name = "date"

    df = df.reset_index().rename(columns=PARAMETERS)

    climate_columns = list(PARAMETERS.values())

    # Convert climate measurements into numeric values
    df[climate_columns] = df[climate_columns].apply(
        pd.to_numeric,
        errors="coerce"
    )

    # Replace NASA missing-value indicators
    fill_value = data.get("header", {}).get(
        "fill_value",
        -999
    )

    df[climate_columns] = df[climate_columns].replace(
        [fill_value, -999],
        float("nan")
    )

    # Add district identification
    df.insert(
        0,
        "boundary_id",
        str(district["boundary_id"])
    )

    df.insert(
        1,
        "district_name",
        district["district_name"]
    )

    df["latitude"] = district["latitude"]
    df["longitude"] = district["longitude"]

    df["source"] = "NASA POWER"
    df["time_standard"] = "LST"
    df["climate_grid_latitude"] = district["grid_lat"]
    df["climate_grid_longitude"] = district["grid_lon"]
    df["spatial_method"] = "Nearest nominal MERRA-2 grid point"

    return df


# --------------------------------------------------
# 7. Main execution
# --------------------------------------------------

def main():

    parser = argparse.ArgumentParser()

    parser.add_argument(
        "--test",
        action="store_true",
        help="Download one month for one district"
    )

    args = parser.parse_args()

    districts = load_districts()

    if args.test:

        districts = districts.head(1)

        start_date = "20230101"
        end_date = "20230131"

        output_name = "nasa_power_test.csv"

    else:

        start_date = "20160101"
        end_date = "20251231"

        output_name = "nasa_power_daily.csv"

    print("\n" + "=" * 60)
    print("NASA POWER CLIMATE DATA COLLECTION")
    print("=" * 60)

    print(f"Districts: {len(districts)}")
    print(f"Start date: {start_date}")
    print(f"End date: {end_date}")

    datasets = []

    for number, (_, district) in enumerate(
        districts.iterrows(),
        start=1
    ):

        print(
            f"\n[{number}/{len(districts)}] "
            f"{district['district_name']}"
        )

        data = fetch_district(
            district,
            start_date,
            end_date
        )

        df = convert_to_dataframe(
            data,
            district,
            start_date,
            end_date
        )

        datasets.append(df)

        missing_values = df[
            list(PARAMETERS.values())
        ].isna().sum().sum()

        print(f"  Calendar records: {len(df)}")
        print(f"  Missing climate values: {missing_values}")

    # Combine all district datasets
    combined = pd.concat(
        datasets,
        ignore_index=True
    )

    combined = combined.sort_values(
        ["boundary_id", "date"]
    )

    output_file = PROCESSED_DIR / output_name

    combined.to_csv(
        output_file,
        index=False
    )

    print("\n" + "=" * 60)
    print("CLIMATE DATA COLLECTION COMPLETED")
    print("=" * 60)

    print(f"Total records: {len(combined)}")

    print(
        "Unique districts:",
        combined["boundary_id"].nunique()
    )

    print("First date:", combined["date"].min())
    print("Last date:", combined["date"].max())

    print("\nMissing values:")

    print(
        combined[
            list(PARAMETERS.values())
        ].isna().sum()
    )

    print("\nSample records:")

    print(combined.head(3).to_string(index=False))

    print(f"\nSaved to: {output_file}")


if __name__ == "__main__":
    main()
