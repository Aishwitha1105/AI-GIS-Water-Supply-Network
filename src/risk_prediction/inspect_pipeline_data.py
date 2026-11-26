
from pathlib import Path
import hashlib
import json
import time

import numpy as np
import pandas as pd
import geopandas as gpd
import shapely


ROOT_DIR = Path(__file__).resolve().parents[2]

RAW_DIR = ROOT_DIR / "data" / "raw" / "pipeline_risk"
OUTPUT_DIR = ROOT_DIR / "data" / "processed" / "pipeline_risk"

MAINS_FILE = RAW_DIR / "calgary_water_mains.csv"
BREAKS_FILE = RAW_DIR / "calgary_water_main_breaks.csv"

CURRENT_YEAR = pd.Timestamp.now().year

MAINS_COLUMNS = [
    "P_ZONE",
    "STATUS_IND",
    "LENGTH",
    "DIAM",
    "MATERIAL",
    "YEAR",
    "GLOBALID",
    "MULTILINESTRING",
]

BREAKS_COLUMNS = [
    "BREAK_DATE",
    "BREAK_TYPE",
    "STATUS",
    "point",
]


def file_hash(path):
    digest = hashlib.sha256()

    with path.open("rb") as file:
        for block in iter(
            lambda: file.read(1024 * 1024), b""
        ):
            digest.update(block)

    return digest.hexdigest()


def print_section(title):
    print("\n" + "=" * 70)
    print(title)
    print("=" * 70)


def validate_columns(data, expected, dataset_name):
    missing = sorted(set(expected) - set(data.columns))

    if missing:
        raise ValueError(
            f"{dataset_name}: missing columns {missing}"
        )


def missing_value_report(data):
    report = pd.DataFrame({
        "column": data.columns,
        "missing_count": data.isna().sum().values,
        "missing_pct": (
            data.isna().mean().values * 100
        ),
    })

    return report


def category_counts(series):
    cleaned = (
        series.astype("string")
        .str.strip()
        .replace("", pd.NA)
        .fillna("<MISSING>")
    )

    return {
        str(key): int(value)
        for key, value in cleaned.value_counts().items()
    }


def numeric_summary(series):
    values = pd.to_numeric(
        series, errors="coerce"
    ).replace([np.inf, -np.inf], np.nan)

    valid = values.dropna()

    if valid.empty:
        return {
            "valid_count": 0,
            "missing_or_invalid_count": int(len(values)),
        }

    return {
        "valid_count": int(valid.size),
        "missing_or_invalid_count": int(
            values.isna().sum()
        ),
        "minimum": float(valid.min()),
        "maximum": float(valid.max()),
        "mean": float(valid.mean()),
        "median": float(valid.median()),
        "standard_deviation": (
            float(valid.std())
            if len(valid) > 1
            else None
        ),
    }


def inspect_geometry(series, allowed_types):
    geometries = shapely.from_wkt(
        series.to_numpy(dtype=object),
        on_invalid="ignore",
    )

    geo = gpd.GeoSeries(
        geometries,
        crs="EPSG:4326",
    )

    missing = geo.isna()
    empty = geo.is_empty
    invalid = ~geo.is_valid & ~missing

    wrong_type = (
        ~geo.geom_type.isin(allowed_types)
        & ~missing
    )

    bounds = geo.bounds

    finite_bounds = pd.Series(
        np.isfinite(
            bounds.to_numpy(dtype=float)
        ).all(axis=1),
        index=geo.index,
    )

    coordinate_range_error = (
        (bounds["minx"] < -180)
        | (bounds["maxx"] > 180)
        | (bounds["miny"] < -90)
        | (bounds["maxy"] > 90)
    )

    coordinate_error = (
        (~finite_bounds | coordinate_range_error)
        & ~missing
        & ~empty
    )

    usable = ~(
        missing
        | empty
        | invalid
        | wrong_type
        | coordinate_error
    )

    usable_geo = geo[usable]

    extent = (
        usable_geo.total_bounds.tolist()
        if not usable_geo.empty
        else None
    )

    report = {
        "total_geometries": int(len(geo)),
        "missing_or_unparseable": int(missing.sum()),
        "empty_geometries": int(empty.sum()),
        "invalid_geometries": int(invalid.sum()),
        "unexpected_geometry_types": int(
            wrong_type.sum()
        ),
        "coordinate_range_errors": int(
            coordinate_error.sum()
        ),
        "usable_geometries": int(usable.sum()),
        "geometry_types": category_counts(
            geo.geom_type
        ),
        "extent_wgs84": extent,
    }

    return geo, usable, report


def inspect_mains(data):
    print_section("WATER MAIN ASSET INSPECTION")

    validate_columns(
        data,
        MAINS_COLUMNS,
        "Water mains",
    )

    missing = missing_value_report(data)

    print("Total records:", len(data))
    print("\nMissing values:")
    print(missing.to_string(index=False))

    length = pd.to_numeric(
        data["LENGTH"], errors="coerce"
    )

    diameter = pd.to_numeric(
        data["DIAM"], errors="coerce"
    )

    year = pd.to_numeric(
        data["YEAR"], errors="coerce"
    )

    identifiers = (
        data["GLOBALID"]
        .astype("string")
        .str.strip()
        .str.lower()
        .replace("", pd.NA)
    )

    invalid_year = (
        year.notna()
        & (
            ~np.isfinite(year)
            | (year < 1800)
            | (year > CURRENT_YEAR)
            | (year % 1 != 0)
        )
    )

    valid_year = year[
        year.notna() & ~invalid_year
    ]

    duplicate_ids = (
        identifiers.notna()
        & identifiers.duplicated(keep=False)
    )

    geometry, usable, geometry_report = (
        inspect_geometry(
            data["MULTILINESTRING"],
            ["LineString", "MultiLineString"],
        )
    )

    valid_length = length[
        np.isfinite(length) & (length > 0)
    ]

    report = {
        "total_records": int(len(data)),
        "exact_duplicate_rows": int(
            data.duplicated().sum()
        ),
        "missing_asset_ids": int(
            identifiers.isna().sum()
        ),
        "duplicate_asset_id_rows": int(
            duplicate_ids.sum()
        ),
        "unique_asset_ids": int(
            identifiers.nunique()
        ),
        "nonpositive_length_rows": int(
            (length <= 0).sum()
        ),
        "nonpositive_diameter_rows": int(
            (diameter <= 0).sum()
        ),
        "missing_or_invalid_installation_years": int(
            year.isna().sum() + invalid_year.sum()
        ),
        "earliest_valid_installation_year": (
            int(valid_year.min())
            if not valid_year.empty
            else None
        ),
        "latest_valid_installation_year": (
            int(valid_year.max())
            if not valid_year.empty
            else None
        ),
        "reported_positive_pipe_length_km": float(
            valid_length.sum() / 1000
        ),
        "length_m": numeric_summary(data["LENGTH"]),
        "diameter_mm": numeric_summary(data["DIAM"]),
        "installation_year": numeric_summary(
            data["YEAR"]
        ),
        "asset_status_counts": category_counts(
            data["STATUS_IND"]
        ),
        "material_counts": category_counts(
            data["MATERIAL"]
        ),
        "pressure_zone_counts": category_counts(
            data["P_ZONE"]
        ),
        "geometry": geometry_report,
    }

    # Calgary lies in UTM zone 11 North.
    # This projection is used for diagnostic lengths,
    # not yet for final event matching.
    if usable.any():
        projected = geometry[usable].to_crs(
            "EPSG:32611"
        )

        calculated_length = projected.length

        recorded_length = length.loc[
            calculated_length.index
        ]

        comparable = (
            np.isfinite(recorded_length)
            & (recorded_length > 0)
            & np.isfinite(calculated_length)
        )

        difference = (
            calculated_length[comparable]
            - recorded_length[comparable]
        ).abs()

        relative_difference = (
            difference
            / recorded_length[comparable]
            * 100
        )

        report["geometry_length_comparison"] = {
            "comparable_records": int(
                comparable.sum()
            ),
            "projected_total_length_km": float(
                calculated_length.sum() / 1000
            ),
            "median_absolute_difference_m": (
                float(difference.median())
                if not difference.empty
                else None
            ),
            "median_relative_difference_pct": (
                float(relative_difference.median())
                if not relative_difference.empty
                else None
            ),
            "relative_difference_above_10_pct": int(
                (relative_difference > 10).sum()
            ),
        }

    installation_counts = (
        valid_year.astype(int)
        .value_counts()
        .sort_index()
        .rename_axis("installation_year")
        .reset_index(name="asset_count")
    )

    missing.to_csv(
        OUTPUT_DIR / "mains_missing_values.csv",
        index=False,
    )

    installation_counts.to_csv(
        OUTPUT_DIR / "mains_installation_year_counts.csv",
        index=False,
    )

    print("\nAsset inspection summary:")
    print(json.dumps(report, indent=2, allow_nan=False))

    return report


def inspect_breaks(data):
    print_section("WATER MAIN BREAK INSPECTION")

    validate_columns(
        data,
        BREAKS_COLUMNS,
        "Water main breaks",
    )

    missing = missing_value_report(data)

    print("Total records:", len(data))
    print("\nMissing values:")
    print(missing.to_string(index=False))

    dates = pd.to_datetime(
        data["BREAK_DATE"],
        format="mixed",
        errors="coerce",
    )

    valid_dates = dates.dropna()

    future_dates = dates > pd.Timestamp.now()

    geometry, usable, geometry_report = (
        inspect_geometry(
            data["point"],
            ["Point"],
        )
    )

    # Identical date and location can represent
    # duplicate records or separate events.
    # Flag them without automatically removing them.
    same_date_location = (
        data["BREAK_DATE"].notna()
        & data["point"].notna()
        & data.duplicated(
            subset=["BREAK_DATE", "point"],
            keep=False,
        )
    )

    report = {
        "total_records": int(len(data)),
        "exact_duplicate_rows": int(
            data.duplicated().sum()
        ),
        "same_date_location_rows": int(
            same_date_location.sum()
        ),
        "missing_or_invalid_dates": int(
            dates.isna().sum()
        ),
        "future_date_rows": int(
            future_dates.sum()
        ),
        "earliest_break_date": (
            str(valid_dates.min().date())
            if not valid_dates.empty
            else None
        ),
        "latest_break_date": (
            str(valid_dates.max().date())
            if not valid_dates.empty
            else None
        ),
        "break_type_counts": category_counts(
            data["BREAK_TYPE"]
        ),
        "break_status_counts": category_counts(
            data["STATUS"]
        ),
        "geometry": geometry_report,
    }

    annual_counts = (
        valid_dates.dt.year
        .value_counts()
        .sort_index()
        .rename_axis("year")
        .reset_index(name="recorded_break_count")
    )

    monthly_counts = (
        valid_dates.dt.to_period("M")
        .astype(str)
        .value_counts()
        .sort_index()
        .rename_axis("month")
        .reset_index(name="recorded_break_count")
    )

    missing.to_csv(
        OUTPUT_DIR / "breaks_missing_values.csv",
        index=False,
    )

    annual_counts.to_csv(
        OUTPUT_DIR / "breaks_annual_counts.csv",
        index=False,
    )

    monthly_counts.to_csv(
        OUTPUT_DIR / "breaks_monthly_counts.csv",
        index=False,
    )

    print("\nAnnual recorded break counts:")
    print(annual_counts.to_string(index=False))

    print("\nBreak inspection summary:")
    print(json.dumps(report, indent=2, allow_nan=False))

    return report


def main():
    start = time.perf_counter()

    OUTPUT_DIR.mkdir(
        parents=True,
        exist_ok=True,
    )

    for path in [MAINS_FILE, BREAKS_FILE]:
        if not path.is_file():
            raise FileNotFoundError(path)

    print_section("CALGARY PIPELINE DATA QUALITY AUDIT")

    hashes_before = {
        path.name: file_hash(path)
        for path in [MAINS_FILE, BREAKS_FILE]
    }

    mains = pd.read_csv(
        MAINS_FILE,
        dtype={"GLOBALID": "string"},
    )

    breaks = pd.read_csv(BREAKS_FILE)

    memory_mib = (
        mains.memory_usage(deep=True).sum()
        + breaks.memory_usage(deep=True).sum()
    ) / (1024 ** 2)

    mains_report = inspect_mains(mains)
    breaks_report = inspect_breaks(breaks)

    hashes_after = {
        path.name: file_hash(path)
        for path in [MAINS_FILE, BREAKS_FILE]
    }

    if hashes_before != hashes_after:
        raise RuntimeError(
            "Raw dataset integrity check failed."
        )

    summary = {
        "inspection_timestamp": (
            pd.Timestamp.now().isoformat()
        ),
        "data_provider": "The City of Calgary",
        "is_synthetic": False,
        "dataset_ids": {
            "water_mains": "w6h9-w33i",
            "water_main_breaks": "dpcu-jr23",
        },
        "licence_url": (
            "https://data.calgary.ca/d/"
            "Open-Data-Terms/u45n-7awa"
        ),
        "attribution": (
            "Contains information licensed under "
            "the Open Government Licence - "
            "City of Calgary."
        ),
        "raw_file_sha256": hashes_before,
        "raw_files_unchanged": True,
        "dataframe_memory_mib": float(memory_mib),
        "water_mains": mains_report,
        "water_main_breaks": breaks_report,
        "runtime_seconds": float(
            time.perf_counter() - start
        ),
    }

    summary_file = (
        OUTPUT_DIR / "pipeline_data_inspection.json"
    )

    with summary_file.open(
        "w", encoding="utf-8"
    ) as file:
        json.dump(
            summary,
            file,
            indent=2,
            allow_nan=False,
        )

    print_section("INSPECTION COMPLETED")

    print("Water main records:", len(mains))
    print("Water main break records:", len(breaks))
    print(
        f"DataFrame memory: {memory_mib:.2f} MiB"
    )
    print("Raw files unchanged: True")
    print(
        f"Runtime: {summary['runtime_seconds']:.2f} seconds"
    )
    print("Reports saved to:", OUTPUT_DIR)
    print("Summary:", summary_file)
    print("No raw records removed or modified.")
    print("No failure labels generated.")


if __name__ == "__main__":
    main()
