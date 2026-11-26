
from pathlib import Path
import json
import time

import numpy as np
import pandas as pd

from inspect_pipeline_data import file_hash


ROOT_DIR = Path(__file__).resolve().parents[2]

RAW_DIR = ROOT_DIR / "data/raw/pipeline_risk"

PROCESSED_DIR = (
    ROOT_DIR / "data/processed/pipeline_risk"
)

MATCHING_DIR = (
    PROCESSED_DIR / "matching_assessment"
)

OUTPUT_DIR = (
    PROCESSED_DIR / "historical_exposure"
)

MAINS_FILE = RAW_DIR / "calgary_water_mains.csv"

BREAKS_FILE = (
    RAW_DIR / "calgary_water_main_breaks.csv"
)

DIAGNOSTICS_FILE = (
    MATCHING_DIR / "event_diagnostics.csv"
)

MATCHING_SUMMARY_FILE = (
    MATCHING_DIR / "matching_assessment.json"
)

PRIMARY_DISTANCE_M = 5.0

DISTANCE_THRESHOLDS_M = [1.0, 2.0, 5.0]

START_YEAR = 2010
END_YEAR = 2025

PERIODS = {
    "training": (2010, 2019),
    "validation": (2020, 2022),
    "testing": (2023, 2025),
}

AGE_BINS = [
    0, 10, 20, 30, 40, 50,
    60, 80, 100, np.inf
]

AGE_LABELS = [
    "0-9", "10-19", "20-29",
    "30-39", "40-49", "50-59",
    "60-79", "80-99", "100+"
]


def print_section(title):
    print("\n" + "=" * 70)
    print(title)
    print("=" * 70)


def load_data():
    with MATCHING_SUMMARY_FILE.open(
        encoding="utf-8"
    ) as file:
        matching_summary = json.load(file)

    hashes = {
        path.name: file_hash(path)
        for path in [MAINS_FILE, BREAKS_FILE]
    }

    if hashes != matching_summary[
        "raw_file_sha256"
    ]:
        raise RuntimeError(
            "Raw files differ from the matching assessment."
        )

    assets = pd.read_csv(
        MAINS_FILE,
        usecols=[
            "GLOBALID",
            "STATUS_IND",
            "MATERIAL",
            "DIAM",
            "LENGTH",
            "YEAR",
            "P_ZONE",
        ],
    )

    assets = assets.rename(columns={
        "GLOBALID": "asset_id",
        "STATUS_IND": "asset_status",
        "MATERIAL": "material",
        "DIAM": "diameter_mm",
        "LENGTH": "length_m",
        "YEAR": "installation_year",
        "P_ZONE": "pressure_zone",
    })

    assets["asset_id"] = (
        assets["asset_id"]
        .astype("string")
        .str.strip()
        .str.lower()
    )

    for column in [
        "asset_status",
        "material",
        "pressure_zone",
    ]:
        assets[column] = (
            assets[column]
            .astype("string")
            .str.strip()
            .str.upper()
            .replace("", pd.NA)
            .fillna("UNKNOWN")
        )

    for column in [
        "installation_year",
        "diameter_mm",
        "length_m",
    ]:
        assets[column] = pd.to_numeric(
            assets[column],
            errors="coerce",
        )

    assets["valid_installation_year"] = (
        np.isfinite(assets["installation_year"])
        & assets["installation_year"].between(
            1800,
            pd.Timestamp.now().year,
        )
        & (
            assets["installation_year"] % 1 == 0
        )
    )

    assets["valid_diameter"] = (
        np.isfinite(assets["diameter_mm"])
        & (assets["diameter_mm"] > 0)
    )

    assets["valid_length"] = (
        np.isfinite(assets["length_m"])
        & (assets["length_m"] > 0)
    )

    assets["valid_core_attributes"] = (
        assets["valid_installation_year"]
        & assets["valid_diameter"]
        & assets["valid_length"]
    )

    if (
        assets["asset_id"].isna().any()
        or assets["asset_id"].duplicated().any()
    ):
        raise ValueError(
            "Invalid or duplicate asset identifiers."
        )

    events = pd.read_csv(
        DIAGNOSTICS_FILE,
        parse_dates=["break_date"],
    )

    if len(events) != matching_summary[
        "unique_break_records"
    ]:
        raise RuntimeError(
            "Matching diagnostics record count mismatch."
        )

    if events["break_id"].duplicated().any():
        raise ValueError(
            "Duplicate break identifiers."
        )

    if events["break_date"].isna().any():
        raise ValueError("Invalid event dates.")

    events["candidate_asset_id"] = (
        events["candidate_asset_id"]
        .astype("string")
        .str.strip()
        .str.lower()
    )

    for column in [
        "ambiguity_screen_passed",
        "same_date_location_flag",
    ]:
        if events[column].dtype != bool:
            converted = (
                events[column]
                .astype(str)
                .str.lower()
                .map({
                    "true": True,
                    "false": False,
                })
            )

            if converted.isna().any():
                raise ValueError(
                    f"Invalid boolean column: {column}"
                )

            events[column] = converted.astype(bool)

    return assets, events, hashes


def select_matches(events, assets, threshold):
    selected = events[
        (
            events["nearest_eligible_distance_m"]
            <= threshold
        )
        & events["ambiguity_screen_passed"]
        & ~events["same_date_location_flag"]
    ].copy()

    selected = selected.merge(
        assets,
        left_on="candidate_asset_id",
        right_on="asset_id",
        how="left",
        validate="many_to_one",
    )

    if selected["asset_id"].isna().any():
        raise RuntimeError(
            "Matched asset identifier not found."
        )

    selected["age_at_break"] = (
        selected["break_year"]
        - selected["installation_year"]
    )

    if (selected["age_at_break"] <= 0).any():
        raise RuntimeError(
            "Temporal consistency check failed."
        )

    selected["age_group"] = pd.cut(
        selected["age_at_break"],
        bins=AGE_BINS,
        labels=AGE_LABELS,
        right=False,
    )

    selected["association_type"] = (
        "PROVISIONAL_SPATIAL_TEMPORAL"
    )

    return selected


def assess_periods(events, matches):
    rows = []

    for period, (first, last) in PERIODS.items():
        period_events = events[
            events["break_year"].between(
                first, last
            )
        ]

        period_matches = matches[
            matches["break_year"].between(
                first, last
            )
        ]

        active = period_matches[
            period_matches["asset_status"]
            == "ACTIVE"
        ]

        valid_active = active[
            active["valid_core_attributes"]
        ]

        rows.append({
            "period": period,
            "start_year": first,
            "end_year": last,
            "recorded_events": len(period_events),
            "provisional_matches": len(
                period_matches
            ),
            "matching_coverage_pct": (
                100 * len(period_matches)
                / len(period_events)
                if len(period_events)
                else 0.0
            ),
            "distinct_matched_assets": int(
                period_matches["asset_id"].nunique()
            ),
            "active_asset_matches": len(active),
            "inactive_asset_matches": int(
                (
                    period_matches["asset_status"]
                    == "INACTIVE"
                ).sum()
            ),
            "valid_active_asset_matches": len(
                valid_active
            ),
            "distinct_valid_active_assets": int(
                valid_active["asset_id"].nunique()
            ),
        })

    return pd.DataFrame(rows)


def assess_repeated_failures(matches):
    recent = matches[
        matches["break_year"].between(
            START_YEAR, END_YEAR
        )
    ]

    counts = (
        recent.groupby("asset_id")
        .agg(
            provisional_event_count=(
                "break_id", "count"
            ),
            first_associated_break=(
                "break_date", "min"
            ),
            last_associated_break=(
                "break_date", "max"
            ),
            asset_status=(
                "asset_status", "first"
            ),
            material=("material", "first"),
        )
        .reset_index()
        .sort_values(
            "provisional_event_count",
            ascending=False,
        )
    )

    distribution = (
        counts["provisional_event_count"]
        .value_counts()
        .sort_index()
        .rename_axis("events_per_asset")
        .reset_index(name="asset_count")
    )

    return counts, distribution


def assess_snapshot_exposure(assets, matches):
    # This is a retrospective proxy cohort,
    # NOT a verified historical asset inventory.

    cohort = assets[
        (assets["asset_status"] == "ACTIVE")
        & assets["valid_core_attributes"]
    ].copy()

    recent = matches[
        matches["break_year"].between(
            START_YEAR, END_YEAR
        )
    ]

    rows = []

    for year in range(
        START_YEAR, END_YEAR + 1
    ):
        # Same-year installations are excluded.
        eligible = cohort[
            cohort["installation_year"] < year
        ]

        eligible_ids = set(eligible["asset_id"])

        annual_matches = recent[
            (recent["break_year"] == year)
            & recent["asset_id"].isin(eligible_ids)
        ]

        matched_ids = set(
            annual_matches["asset_id"]
        )

        proxy_count = len(eligible)

        rows.append({
            "year": year,
            "snapshot_eligible_assets": proxy_count,
            "snapshot_eligible_length_km": float(
                eligible["length_m"].sum() / 1000
            ),
            "provisional_associated_events": len(
                annual_matches
            ),
            "assets_with_associated_events": len(
                matched_ids
            ),
            "assets_without_associated_events": (
                proxy_count - len(matched_ids)
            ),
            "association_prevalence_pct": (
                100 * len(matched_ids) / proxy_count
                if proxy_count
                else 0.0
            ),
            "historical_exposure_verified": False,
        })

    return pd.DataFrame(rows)


def assess_material_distribution(
    assets, matches
):
    cohort = assets[
        (assets["asset_status"] == "ACTIVE")
        & assets["valid_core_attributes"]
        & (assets["installation_year"] < END_YEAR)
    ]

    recent = matches[
        matches["break_year"].between(
            START_YEAR, END_YEAR
        )
        & (matches["asset_status"] == "ACTIVE")
        & matches["valid_core_attributes"]
    ]

    asset_counts = (
        cohort.groupby("material")
        .agg(
            snapshot_asset_count=(
                "asset_id", "nunique"
            ),
            snapshot_length_m=(
                "length_m", "sum"
            ),
        )
    )

    event_counts = (
        recent.groupby("material")
        .agg(
            associated_event_count=(
                "break_id", "count"
            ),
            distinct_associated_assets=(
                "asset_id", "nunique"
            ),
        )
    )

    result = asset_counts.join(
        event_counts,
        how="left",
    ).fillna(0).reset_index()

    result["snapshot_length_km"] = (
        result["snapshot_length_m"] / 1000
    )

    result["historical_exposure_verified"] = False

    return result.sort_values(
        "snapshot_asset_count",
        ascending=False,
    )


def assess_unresolved_events(
    events, assets, matches
):
    recent = events[
        events["break_year"].between(
            START_YEAR, END_YEAR
        )
    ].copy()

    accepted_ids = set(matches["break_id"])

    unresolved = recent[
        ~recent["break_id"].isin(accepted_ids)
    ].copy()

    unresolved = unresolved.merge(
        assets[[
            "asset_id",
            "asset_status",
            "valid_core_attributes",
        ]],
        left_on="candidate_asset_id",
        right_on="asset_id",
        how="left",
        validate="many_to_one",
    )

    possible_active = unresolved[
        (unresolved["asset_status"] == "ACTIVE")
        & unresolved[
            "valid_core_attributes"
        ].eq(True)
    ]

    summary = {
        "recent_recorded_events": len(recent),
        "recent_unresolved_events": len(
            unresolved
        ),
        "unresolved_with_active_candidate": len(
            possible_active
        ),
        "distinct_active_candidates": int(
            possible_active["asset_id"].nunique()
        ),
        "unresolved_without_eligible_candidate": (
            int(
                unresolved[
                    "candidate_asset_id"
                ].isna().sum()
            )
        ),
        "all_possible_affected_assets_identified": (
            False
        ),
        "confirmed_nonfailure_labels": False,
    }

    return unresolved, summary


def assess_threshold_sensitivity(
    assets, events
):
    rows = []

    for threshold in DISTANCE_THRESHOLDS_M:
        matches = select_matches(
            events,
            assets,
            threshold,
        )

        recent = matches[
            matches["break_year"].between(
                START_YEAR, END_YEAR
            )
        ]

        valid_active = recent[
            (recent["asset_status"] == "ACTIVE")
            & recent["valid_core_attributes"]
        ]

        rows.append({
            "threshold_m": threshold,
            "all_year_matches": len(matches),
            "recent_matches": len(recent),
            "recent_distinct_assets": int(
                recent["asset_id"].nunique()
            ),
            "recent_valid_active_matches": len(
                valid_active
            ),
            "recent_valid_active_assets": int(
                valid_active["asset_id"].nunique()
            ),
        })

    return pd.DataFrame(rows)


def assess_period_overlap(matches):
    period_assets = {}

    for period, (first, last) in PERIODS.items():
        selected = matches[
            matches["break_year"].between(
                first, last
            )
            & (matches["asset_status"] == "ACTIVE")
            & matches["valid_core_attributes"]
        ]

        period_assets[period] = set(
            selected["asset_id"]
        )

    train = period_assets["training"]
    validation = period_assets["validation"]
    test = period_assets["testing"]

    return {
        "training_distinct_assets": len(train),
        "validation_distinct_assets": len(
            validation
        ),
        "testing_distinct_assets": len(test),
        "training_validation_overlap": len(
            train & validation
        ),
        "training_testing_overlap": len(
            train & test
        ),
        "validation_testing_overlap": len(
            validation & test
        ),
        "testing_assets_not_in_training_matches": (
            len(test - train)
        ),
        "testing_assets_not_in_earlier_matches": (
            len(test - (train | validation))
        ),
    }


def main():
    start = time.perf_counter()

    OUTPUT_DIR.mkdir(
        parents=True,
        exist_ok=True,
    )

    print_section(
        "HISTORICAL EXPOSURE FEASIBILITY ASSESSMENT"
    )

    assets, events, hashes_before = load_data()

    matches = select_matches(
        events,
        assets,
        PRIMARY_DISTANCE_M,
    )

    recent = matches[
        matches["break_year"].between(
            START_YEAR, END_YEAR
        )
    ].copy()

    print("Asset records:", len(assets))
    print("Historical events:", len(events))
    print("All-year provisional matches:", len(matches))
    print("2010-2025 provisional matches:", len(recent))

    print_section("MATCHED ASSET STATUS")

    status_counts = (
        recent["asset_status"].value_counts()
    )

    print(status_counts.to_string())

    print_section("CHRONOLOGICAL PERIOD ASSESSMENT")

    periods = assess_periods(events, matches)

    print(periods.to_string(index=False))

    print_section("REPEATED FAILURE ASSOCIATIONS")

    repeated, repeat_distribution = (
        assess_repeated_failures(matches)
    )

    print(repeat_distribution.to_string(index=False))

    print_section("SNAPSHOT-BASED EXPOSURE PROXY")

    exposure = assess_snapshot_exposure(
        assets, matches
    )

    print(exposure.to_string(index=False))

    print_section("MATERIAL DISTRIBUTION")

    materials = assess_material_distribution(
        assets, matches
    )

    print(materials.to_string(index=False))

    print_section("AGE AT ASSOCIATED BREAK")

    age_distribution = (
        recent["age_group"]
        .value_counts(sort=False)
        .rename_axis("age_group")
        .reset_index(name="associated_event_count")
    )

    print(age_distribution.to_string(index=False))

    print_section("UNRESOLVED EVENT ASSESSMENT")

    unresolved, unresolved_summary = (
        assess_unresolved_events(
            events, assets, matches
        )
    )

    print(json.dumps(
        unresolved_summary,
        indent=2,
    ))

    print_section("MATCHING THRESHOLD SENSITIVITY")

    sensitivity = assess_threshold_sensitivity(
        assets, events
    )

    print(sensitivity.to_string(index=False))

    print_section("TEMPORAL PERIOD ASSET OVERLAP")

    overlap = assess_period_overlap(matches)

    print(json.dumps(overlap, indent=2))

    valid_active = recent[
        (recent["asset_status"] == "ACTIVE")
        & recent["valid_core_attributes"]
    ]

    hashes_after = {
        path.name: file_hash(path)
        for path in [MAINS_FILE, BREAKS_FILE]
    }

    if hashes_before != hashes_after:
        raise RuntimeError(
            "Raw file integrity check failed."
        )

    outputs = {
        "provisional_failure_associations.csv": recent,
        "period_assessment.csv": periods,
        "repeated_failure_associations.csv": repeated,
        "repeat_count_distribution.csv": (
            repeat_distribution
        ),
        "annual_snapshot_exposure_proxy.csv": exposure,
        "material_distribution.csv": materials,
        "age_distribution.csv": age_distribution,
        "unresolved_recent_events.csv": unresolved,
        "threshold_sensitivity.csv": sensitivity,
    }

    for filename, dataframe in outputs.items():
        dataframe.to_csv(
            OUTPUT_DIR / filename,
            index=False,
        )

    summary = {
        "data_provider": "The City of Calgary",
        "is_synthetic": False,
        "primary_distance_m": PRIMARY_DISTANCE_M,
        "modelling_period_start": START_YEAR,
        "modelling_period_end": END_YEAR,
        "asset_records": len(assets),
        "all_year_provisional_matches": len(matches),
        "recent_provisional_matches": len(recent),
        "recent_distinct_matched_assets": int(
            recent["asset_id"].nunique()
        ),
        "recent_valid_active_matches": len(
            valid_active
        ),
        "recent_valid_active_assets": int(
            valid_active["asset_id"].nunique()
        ),
        "assets_with_repeated_associations": int(
            (
                repeated["provisional_event_count"]
                > 1
            ).sum()
        ),
        "maximum_associated_events_per_asset": (
            int(
                repeated[
                    "provisional_event_count"
                ].max()
            )
            if len(repeated)
            else 0
        ),
        "snapshot_proxy_pipe_years": int(
            exposure[
                "snapshot_eligible_assets"
            ].sum()
        ),
        "snapshot_proxy_positive_pipe_years": int(
            exposure[
                "assets_with_associated_events"
            ].sum()
        ),
        "period_assessment": (
            periods.to_dict(orient="records")
        ),
        "unresolved_event_assessment": (
            unresolved_summary
        ),
        "period_asset_overlap": overlap,
        "historical_exposure_verified": False,
        "survivorship_bias_resolved": False,
        "confirmed_failure_labels_generated": False,
        "confirmed_nonfailure_labels_generated": False,
        "machine_learning_training_performed": False,
        "raw_file_sha256": hashes_before,
        "raw_files_unchanged": True,
        "runtime_seconds": float(
            time.perf_counter() - start
        ),
    }

    summary_file = (
        OUTPUT_DIR / "historical_exposure_assessment.json"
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

    print_section("ASSESSMENT SUMMARY")

    print(json.dumps(
        summary,
        indent=2,
        allow_nan=False,
    ))

    print("\nReports saved to:", OUTPUT_DIR)
    print("Raw datasets unchanged.")
    print("No confirmed failure labels generated.")
    print("No confirmed nonfailure labels generated.")
    print("No machine learning training performed.")


if __name__ == "__main__":
    main()
