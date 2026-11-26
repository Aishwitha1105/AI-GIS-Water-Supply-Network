
from pathlib import Path
import json
import time

import numpy as np
import pandas as pd

from inspect_pipeline_data import file_hash

from assess_historical_exposure import (
    load_data,
    select_matches,
)

from assess_spatial_matching import (
    load_assets,
    load_breaks,
    find_candidates,
)


ROOT_DIR = Path(__file__).resolve().parents[2]

RAW_DIR = ROOT_DIR / "data/raw/pipeline_risk"

OUTPUT_DIR = (
    ROOT_DIR
    / "data/processed/pipeline_risk"
    / "model_features"
)

START_YEAR = 2010
END_YEAR = 2025

PRIMARY_DISTANCE_M = 5.0

FEATURE_COLUMNS = [
    "pipe_age_years",
    "diameter_mm",
    "length_m",
    "material",
    "prior_break_count",
    "breaks_previous_3_years",
    "breaks_previous_5_years",
    "years_since_last_break",
    "has_prior_break",
]

TARGET_COLUMN = "associated_break_label"


def get_split(year):
    if year <= 2019:
        return "training"

    if year <= 2022:
        return "validation"

    return "testing"


def identify_uncertain_pipe_years(
    events, matches
):
    """
    Identify all eligible nearby candidate assets
    for unresolved events, rather than only the
    nearest eligible asset.
    """

    recent = events[
        events["break_year"].between(
            START_YEAR, END_YEAR
        )
    ]

    accepted_ids = set(matches["break_id"])

    unresolved = recent[
        ~recent["break_id"].isin(accepted_ids)
    ]

    spatial_assets = load_assets()

    spatial_events, _ = load_breaks()

    # Confirm event ordering before reusing
    # spatial candidate indices.
    if not np.array_equal(
        spatial_events["break_id"].to_numpy(),
        events["break_id"].to_numpy(),
    ):
        raise RuntimeError(
            "Spatial event ordering mismatch."
        )

    unresolved_ids = set(
        unresolved["break_id"]
    )

    unresolved_spatial = spatial_events[
        spatial_events["break_id"].isin(
            unresolved_ids
        )
    ].reset_index(drop=True)

    if unresolved_spatial.empty:
        return pd.DataFrame(
            columns=["asset_id", "year"]
        )

    candidates = find_candidates(
        spatial_assets,
        unresolved_spatial,
    )

    eligible = candidates[
        candidates["temporally_eligible"]
    ].copy()

    asset_indices = eligible[
        "asset_idx"
    ].to_numpy(dtype=int)

    event_indices = eligible[
        "event_idx"
    ].to_numpy(dtype=int)

    uncertain = pd.DataFrame({
        "asset_id": (
            spatial_assets["asset_id"]
            .to_numpy()[asset_indices]
        ),
        "year": (
            unresolved_spatial["break_year"]
            .to_numpy()[event_indices]
        ),
    })

    uncertain = uncertain.drop_duplicates()

    print(
        "Unresolved recent events:",
        len(unresolved),
    )

    print(
        "Uncertain candidate pipe-years:",
        len(uncertain),
    )

    return uncertain


def build_annual_features(
    cohort,
    matches,
    uncertain,
    year,
):
    # Strictly earlier installations only.
    eligible = cohort[
        cohort["installation_year"] < year
    ].copy()

    eligible = eligible.reset_index(drop=True)

    eligible["year"] = year

    eligible["split"] = get_split(year)

    eligible["pipe_age_years"] = (
        year - eligible["installation_year"]
    ).astype("int16")

    # Only information before the prediction
    # year may contribute to historical features.
    history = matches[
        matches["break_year"] < year
    ]

    history_3 = history[
        history["break_year"] >= year - 3
    ]

    history_5 = history[
        history["break_year"] >= year - 5
    ]

    prior_counts = history.groupby(
        "asset_id"
    ).size()

    recent_3_counts = history_3.groupby(
        "asset_id"
    ).size()

    recent_5_counts = history_5.groupby(
        "asset_id"
    ).size()

    last_break_year = history.groupby(
        "asset_id"
    )["break_year"].max()

    eligible["prior_break_count"] = (
        eligible["asset_id"]
        .map(prior_counts)
        .fillna(0)
        .astype("int16")
    )

    eligible["breaks_previous_3_years"] = (
        eligible["asset_id"]
        .map(recent_3_counts)
        .fillna(0)
        .astype("int16")
    )

    eligible["breaks_previous_5_years"] = (
        eligible["asset_id"]
        .map(recent_5_counts)
        .fillna(0)
        .astype("int16")
    )

    eligible["has_prior_break"] = (
        eligible["prior_break_count"] > 0
    ).astype("int8")

    last_year = eligible[
        "asset_id"
    ].map(last_break_year)

    # Missing means no previously associated
    # event, not zero years since a break.
    eligible["years_since_last_break"] = (
        year - last_year
    )

    # Current-year events are used only
    # to construct the retrospective target.
    current_events = matches[
        matches["break_year"] == year
    ]

    positive_ids = set(
        current_events["asset_id"]
    )

    eligible[TARGET_COLUMN] = (
        eligible["asset_id"].isin(
            positive_ids
        )
    ).astype("int8")

    uncertain_ids = set(
        uncertain.loc[
            uncertain["year"] == year,
            "asset_id",
        ]
    )

    eligible["uncertain_association"] = (
        eligible["asset_id"].isin(
            uncertain_ids
        )
    )

    # Preserve provisional positives.
    # Exclude unlabeled observations with
    # unresolved nearby failure evidence.
    exclusion = (
        eligible["uncertain_association"]
        & eligible[TARGET_COLUMN].eq(0)
    )

    eligible["include_primary_experiment"] = (
        ~exclusion
    )

    eligible["label_interpretation"] = np.where(
        eligible[TARGET_COLUMN].eq(1),
        "PROVISIONAL_POSITIVE",
        "UNLABELED",
    )

    if (
        eligible["pipe_age_years"] <= 0
    ).any():
        raise RuntimeError(
            "Invalid pipe age."
        )

    if (
        eligible["years_since_last_break"]
        .dropna() <= 0
    ).any():
        raise RuntimeError(
            "Future history leakage detected."
        )

    if (
        eligible["breaks_previous_3_years"]
        > eligible["breaks_previous_5_years"]
    ).any():
        raise RuntimeError(
            "Invalid historical counts."
        )

    if (
        eligible["breaks_previous_5_years"]
        > eligible["prior_break_count"]
    ).any():
        raise RuntimeError(
            "Invalid cumulative history."
        )

    output_columns = [
        "asset_id",
        "year",
        "split",
        *FEATURE_COLUMNS,
        TARGET_COLUMN,
        "uncertain_association",
        "include_primary_experiment",
        "label_interpretation",
    ]

    return eligible[output_columns]


def summarize_dataset(data):
    rows = []

    for split, group in data.groupby(
        "split", sort=False
    ):
        included = group[
            group["include_primary_experiment"]
        ]

        positives = int(
            included[TARGET_COLUMN].sum()
        )

        unlabeled = (
            len(included) - positives
        )

        rows.append({
            "split": split,
            "total_proxy_pipe_years": len(group),
            "excluded_uncertain_pipe_years": (
                len(group) - len(included)
            ),
            "included_pipe_years": len(included),
            "positive_associations": positives,
            "unlabeled_observations": unlabeled,
            "positive_prevalence_pct": (
                100 * positives / len(included)
                if len(included)
                else 0.0
            ),
            "unlabeled_to_positive_ratio": (
                unlabeled / positives
                if positives
                else None
            ),
            "distinct_assets": int(
                included["asset_id"].nunique()
            ),
        })

    return pd.DataFrame(rows)


def main():
    start = time.perf_counter()

    OUTPUT_DIR.mkdir(
        parents=True,
        exist_ok=True,
    )

    print("=" * 70)
    print("PIPELINE RISK FEATURE CONSTRUCTION")
    print("=" * 70)

    assets, events, hashes_before = load_data()

    matches = select_matches(
        events,
        assets,
        PRIMARY_DISTANCE_M,
    )

    cohort = assets[
        assets["asset_status"].eq("ACTIVE")
        & assets["valid_core_attributes"]
    ].copy()

    matches = matches[
        matches["asset_id"].isin(
            cohort["asset_id"]
        )
    ].copy()

    # Earlier historical associations are
    # retained for lagged history features.
    # The target period remains 2010-2025.
    print("Eligible snapshot assets:", len(cohort))

    print(
        "All-year active asset associations:",
        len(matches),
    )

    uncertain = identify_uncertain_pipe_years(
        events,
        select_matches(
            events,
            assets,
            PRIMARY_DISTANCE_M,
        ),
    )

    annual_frames = []

    for year in range(
        START_YEAR, END_YEAR + 1
    ):
        annual = build_annual_features(
            cohort,
            matches,
            uncertain,
            year,
        )

        annual_frames.append(annual)

        print(
            f"Year {year}: "
            f"{len(annual):,} pipe-years, "
            f"{annual[TARGET_COLUMN].sum():,} "
            "positive associations"
        )

    data = pd.concat(
        annual_frames,
        ignore_index=True,
    )

    del annual_frames

    if data.duplicated(
        subset=["asset_id", "year"]
    ).any():
        raise RuntimeError(
            "Duplicate pipe-year observations."
        )

    # Reconcile with the previous validated
    # historical exposure assessment.
    exposure_file = (
        ROOT_DIR
        / "data/processed/pipeline_risk"
        / "historical_exposure"
        / "historical_exposure_assessment.json"
    )

    with exposure_file.open(
        encoding="utf-8"
    ) as file:
        exposure = json.load(file)

    if exposure["raw_file_sha256"] != hashes_before:
        raise RuntimeError(
            "Exposure report source mismatch."
        )

    if len(data) != exposure[
        "snapshot_proxy_pipe_years"
    ]:
        raise RuntimeError(
            "Pipe-year reconciliation failed."
        )

    if int(data[TARGET_COLUMN].sum()) != exposure[
        "snapshot_proxy_positive_pipe_years"
    ]:
        raise RuntimeError(
            "Positive label reconciliation failed."
        )

    summary_table = summarize_dataset(data)

    hashes_after = {
        name: file_hash(RAW_DIR / name)
        for name in hashes_before
    }

    if hashes_before != hashes_after:
        raise RuntimeError(
            "Raw file integrity check failed."
        )

    # Save one compressed feature dataset,
    # avoiding separate duplicated split files.
    dataset_file = (
        OUTPUT_DIR / "pipeline_pipe_years.csv.gz"
    )

    data.to_csv(
        dataset_file,
        index=False,
        compression="gzip",
    )

    summary_table.to_csv(
        OUTPUT_DIR / "dataset_split_summary.csv",
        index=False,
    )

    uncertain.to_csv(
        OUTPUT_DIR / "uncertain_pipe_years.csv",
        index=False,
    )

    summary = {
        "data_provider": "The City of Calgary",
        "is_synthetic": False,
        "prediction_objective": (
            "Retrospective failure association "
            "susceptibility ranking"
        ),
        "observation_unit": "pipe-year",
        "feature_columns": FEATURE_COLUMNS,
        "target_column": TARGET_COLUMN,
        "target_zero_interpretation": "UNLABELED",
        "target_one_interpretation": (
            "PROVISIONAL_POSITIVE"
        ),
        "primary_distance_m": PRIMARY_DISTANCE_M,
        "total_pipe_years": int(len(data)),
        "positive_pipe_years": int(
            data[TARGET_COLUMN].sum()
        ),
        "excluded_uncertain_pipe_years": int(
            (~data[
                "include_primary_experiment"
            ]).sum()
        ),
        "positive_pipe_years_with_uncertainty": int(
            (
                data["uncertain_association"]
                & data[TARGET_COLUMN].eq(1)
            ).sum()
        ),
        "dataset_memory_mib": float(
            data.memory_usage(deep=True).sum()
            / 1024 ** 2
        ),
        "compressed_dataset_size_mib": float(
            dataset_file.stat().st_size
            / 1024 ** 2
        ),
        "split_summary": (
            summary_table.to_dict(
                orient="records"
            )
        ),
        "historical_exposure_verified": False,
        "survivorship_bias_resolved": False,
        "confirmed_failure_probability": False,
        "machine_learning_training_performed": False,
        "raw_file_sha256": hashes_before,
        "raw_files_unchanged": True,
        "runtime_seconds": float(
            time.perf_counter() - start
        ),
    }

    with (
        OUTPUT_DIR / "feature_dataset_metadata.json"
    ).open("w", encoding="utf-8") as file:
        json.dump(
            summary,
            file,
            indent=2,
            allow_nan=False,
        )

    print("\nDATASET SPLIT SUMMARY")
    print(
        summary_table.to_string(index=False)
    )

    print("\nFEATURE DATASET SUMMARY")
    print(
        json.dumps(
            summary,
            indent=2,
            allow_nan=False,
        )
    )

    print("\nDataset saved to:", dataset_file)
    print("Raw datasets unchanged.")
    print("No synthetic failure labels generated.")
    print("No model training performed.")


if __name__ == "__main__":
    main()
