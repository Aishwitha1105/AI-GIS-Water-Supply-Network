
from pathlib import Path
import json
import time

import numpy as np
import pandas as pd
import geopandas as gpd
import shapely

from inspect_pipeline_data import file_hash


ROOT_DIR = Path(__file__).resolve().parents[2]

RAW_DIR = ROOT_DIR / "data" / "raw" / "pipeline_risk"
OUTPUT_DIR = (
    ROOT_DIR / "data" / "processed"
    / "pipeline_risk" / "matching_assessment"
)

MAINS_FILE = RAW_DIR / "calgary_water_mains.csv"
BREAKS_FILE = RAW_DIR / "calgary_water_main_breaks.csv"

PROJECTED_CRS = "EPSG:32611"

SEARCH_RADIUS_M = 20.0
DISTANCE_THRESHOLDS_M = [1, 2, 5, 10, 20]

# Provisional diagnostic ambiguity margin.
AMBIGUITY_MARGIN_M = 2.0

# Process events in batches to limit memory usage.
BATCH_SIZE = 2000


def load_assets():
    data = pd.read_csv(MAINS_FILE)

    data["asset_row"] = np.arange(len(data))

    data["installation_year"] = pd.to_numeric(
        data["YEAR"], errors="coerce"
    )

    data["asset_status"] = (
        data["STATUS_IND"]
        .astype("string")
        .str.strip()
        .str.upper()
    )

    data["asset_id"] = (
        data["GLOBALID"]
        .astype("string")
        .str.strip()
        .str.lower()
    )

    geometry = shapely.from_wkt(
        data["MULTILINESTRING"].to_numpy(
            dtype=object
        ),
        on_invalid="ignore",
    )

    assets = gpd.GeoDataFrame(
        data.drop(columns=["MULTILINESTRING"]),
        geometry=geometry,
        crs="EPSG:4326",
    )

    if (
        assets.geometry.isna().any()
        or assets.geometry.is_empty.any()
        or (~assets.geometry.is_valid).any()
    ):
        raise ValueError(
            "Unexpected invalid asset geometry."
        )

    if (
        assets["asset_id"].isna().any()
        or assets["asset_id"].duplicated().any()
    ):
        raise ValueError(
            "Unexpected asset identifier problem."
        )

    return assets.to_crs(PROJECTED_CRS)


def load_breaks():
    data = pd.read_csv(BREAKS_FILE)

    original_count = len(data)

    data["original_row"] = np.arange(len(data))

    duplicate_columns = [
        "BREAK_DATE",
        "BREAK_TYPE",
        "STATUS",
        "point",
    ]

    data = data.drop_duplicates(
        subset=duplicate_columns
    ).reset_index(drop=True)

    removed_duplicates = (
        original_count - len(data)
    )

    data["break_id"] = data["original_row"].map(
        lambda value: f"BR_{value:06d}"
    )

    data["break_date"] = pd.to_datetime(
        data["BREAK_DATE"],
        format="mixed",
        errors="coerce",
    )

    if data["break_date"].isna().any():
        raise ValueError(
            "Unexpected invalid break dates."
        )

    data["break_year"] = (
        data["break_date"].dt.year
    )

    data["same_date_location_flag"] = (
        data.duplicated(
            subset=["break_date", "point"],
            keep=False,
        )
    )

    geometry = shapely.from_wkt(
        data["point"].to_numpy(dtype=object),
        on_invalid="ignore",
    )

    events = gpd.GeoDataFrame(
        data.drop(columns=["point"]),
        geometry=geometry,
        crs="EPSG:4326",
    )

    if (
        events.geometry.isna().any()
        or events.geometry.is_empty.any()
        or (~events.geometry.is_valid).any()
    ):
        raise ValueError(
            "Unexpected invalid break geometry."
        )

    return (
        events.to_crs(PROJECTED_CRS),
        removed_duplicates,
    )


def find_candidates(assets, events):
    tree = shapely.STRtree(
        assets.geometry.to_numpy()
    )

    asset_geometry = assets.geometry.to_numpy()
    event_geometry = events.geometry.to_numpy()

    asset_year = assets[
        "installation_year"
    ].to_numpy(dtype=float)

    event_year = events[
        "break_year"
    ].to_numpy(dtype=int)

    asset_status = assets[
        "asset_status"
    ].to_numpy()

    results = []

    for start in range(
        0, len(events), BATCH_SIZE
    ):
        stop = min(
            start + BATCH_SIZE,
            len(events),
        )

        batch = event_geometry[start:stop]

        pairs = tree.query(
            batch,
            predicate="dwithin",
            distance=SEARCH_RADIUS_M,
        )

        if pairs.shape[1] == 0:
            continue

        event_idx = pairs[0] + start
        asset_idx = pairs[1]

        distances = shapely.distance(
            event_geometry[event_idx],
            asset_geometry[asset_idx],
        )

        years = asset_year[asset_idx]
        break_years = event_year[event_idx]

        valid_year = (
            np.isfinite(years)
            & (years >= 1800)
            & (years <= pd.Timestamp.now().year)
            & (years % 1 == 0)
        )

        # Same-year installations are uncertain:
        # exact installation dates are unavailable.
        installed_before = (
            valid_year & (years < break_years)
        )

        installed_same_year = (
            valid_year & (years == break_years)
        )

        installed_after = (
            valid_year & (years > break_years)
        )

        status_eligible = np.isin(
            asset_status[asset_idx],
            ["ACTIVE", "INACTIVE"],
        )

        eligible = (
            installed_before
            & status_eligible
        )

        batch_results = pd.DataFrame({
            "event_idx": event_idx,
            "asset_idx": asset_idx,
            "distance_m": distances,
            "installation_year": years,
            "valid_installation_year": valid_year,
            "installed_before_break": (
                installed_before
            ),
            "installed_same_year": (
                installed_same_year
            ),
            "installed_after_break": (
                installed_after
            ),
            "asset_status_eligible": (
                status_eligible
            ),
            "temporally_eligible": eligible,
        })

        results.append(batch_results)

        print(
            f"Processed {stop:,}/{len(events):,}"
            " break records"
        )

    if not results:
        raise RuntimeError(
            "No spatial candidates found."
        )

    candidates = pd.concat(
        results,
        ignore_index=True,
    )

    return candidates.sort_values(
        ["event_idx", "distance_m", "asset_idx"]
    ).reset_index(drop=True)


def build_event_diagnostics(
    assets, events, candidates
):
    diagnostics = events[[
        "break_id",
        "break_date",
        "break_year",
        "BREAK_TYPE",
        "STATUS",
        "same_date_location_flag",
    ]].copy()

    diagnostics["event_idx"] = np.arange(
        len(events)
    )

    all_counts = candidates.groupby(
        "event_idx"
    ).size()

    diagnostics["spatial_candidate_count"] = (
        diagnostics["event_idx"]
        .map(all_counts)
        .fillna(0)
        .astype(int)
    )

    nearest = candidates.drop_duplicates(
        "event_idx"
    ).set_index("event_idx")

    diagnostics["nearest_distance_m"] = (
        diagnostics["event_idx"].map(
            nearest["distance_m"]
        )
    )

    diagnostics[
        "nearest_installed_after_break"
    ] = (
        diagnostics["event_idx"]
        .map(nearest["installed_after_break"])
        .eq(True)
    )

    eligible = candidates[
        candidates["temporally_eligible"]
    ].copy()

    eligible["rank"] = (
        eligible.groupby("event_idx")
        .cumcount() + 1
    )

    eligible_counts = eligible.groupby(
        "event_idx"
    ).size()

    diagnostics["eligible_candidate_count"] = (
        diagnostics["event_idx"]
        .map(eligible_counts)
        .fillna(0)
        .astype(int)
    )

    first = eligible[
        eligible["rank"] == 1
    ].set_index("event_idx")

    second = eligible[
        eligible["rank"] == 2
    ].set_index("event_idx")

    diagnostics["nearest_eligible_distance_m"] = (
        diagnostics["event_idx"].map(
            first["distance_m"]
        )
    )

    diagnostics["second_eligible_distance_m"] = (
        diagnostics["event_idx"].map(
            second["distance_m"]
        )
    )

    diagnostics["eligible_distance_gap_m"] = (
        diagnostics["second_eligible_distance_m"]
        - diagnostics["nearest_eligible_distance_m"]
    )

    asset_lookup = assets["asset_id"].to_dict()

    diagnostics["candidate_asset_id"] = (
        diagnostics["event_idx"]
        .map(first["asset_idx"])
        .map(asset_lookup)
    )

    diagnostics[
        "candidate_installation_year"
    ] = diagnostics["event_idx"].map(
        first["installation_year"]
    )

    diagnostics["candidate_age_at_break"] = (
        diagnostics["break_year"]
        - diagnostics[
            "candidate_installation_year"
        ]
    )

    # Compare the best eligible pipe against
    # every other nearby pipe, including pipes
    # installed after the recorded failure.
    alternatives = candidates.merge(
        first[["asset_idx"]].rename(
            columns={
                "asset_idx": "selected_asset_idx"
            }
        ),
        left_on="event_idx",
        right_index=True,
        how="inner",
    )

    alternatives = alternatives[
        alternatives["asset_idx"]
        != alternatives["selected_asset_idx"]
    ]

    alternative_distance = (
        alternatives.groupby("event_idx")[
            "distance_m"
        ].min()
    )

    diagnostics["nearest_other_pipe_distance_m"] = (
        diagnostics["event_idx"].map(
            alternative_distance
        )
    )

    diagnostics["other_pipe_distance_gap_m"] = (
        diagnostics[
            "nearest_other_pipe_distance_m"
        ]
        - diagnostics[
            "nearest_eligible_distance_m"
        ]
    )

    # No competitor within the search radius
    # is treated as censored distance evidence.
    # This is a conservative lower bound.
    diagnostics["separation_lower_bound_m"] = (
        diagnostics[
            "other_pipe_distance_gap_m"
        ].fillna(
            SEARCH_RADIUS_M
            - diagnostics[
                "nearest_eligible_distance_m"
            ]
        )
    )

    diagnostics["ambiguity_screen_passed"] = (
        diagnostics[
            "nearest_eligible_distance_m"
        ].notna()
        & (
            diagnostics[
                "separation_lower_bound_m"
            ] >= AMBIGUITY_MARGIN_M
        )
    )

    diagnostics["provisional_match_status"] = (
        np.select(
            [
                diagnostics[
                    "spatial_candidate_count"
                ].eq(0),

                diagnostics[
                    "eligible_candidate_count"
                ].eq(0),

                ~diagnostics[
                    "ambiguity_screen_passed"
                ],

                diagnostics[
                    "same_date_location_flag"
                ],
            ],
            [
                "NO_SPATIAL_CANDIDATE",
                "NO_TEMPORALLY_ELIGIBLE_PIPE",
                "AMBIGUOUS_SPATIAL_MATCH",
                "DUPLICATE_LOCATION_REVIEW",
            ],
            default="PROVISIONAL_CANDIDATE",
        )
    )

    return diagnostics


def threshold_analysis(diagnostics):
    rows = []

    total = len(diagnostics)

    for threshold in DISTANCE_THRESHOLDS_M:
        spatial = (
            diagnostics["nearest_distance_m"]
            <= threshold
        )

        temporal = (
            diagnostics[
                "nearest_eligible_distance_m"
            ] <= threshold
        )

        conservative = (
            temporal
            & diagnostics[
                "ambiguity_screen_passed"
            ]
            & ~diagnostics[
                "same_date_location_flag"
            ]
        )

        rows.append({
            "distance_threshold_m": threshold,
            "total_break_records": total,
            "spatial_candidate_events": int(
                spatial.sum()
            ),
            "temporally_eligible_events": int(
                temporal.sum()
            ),
            "conservative_candidate_events": int(
                conservative.sum()
            ),
            "conservative_candidate_pct": (
                float(conservative.mean() * 100)
            ),
            "ambiguous_or_duplicate_events": int(
                (temporal & ~conservative).sum()
            ),
            "unmatched_temporally_events": int(
                (~temporal).sum()
            ),
        })

    return pd.DataFrame(rows)


def annual_analysis(diagnostics):
    rows = []

    for year, group in diagnostics.groupby(
        "break_year"
    ):
        for threshold in DISTANCE_THRESHOLDS_M:
            temporal = (
                group[
                    "nearest_eligible_distance_m"
                ] <= threshold
            )

            conservative = (
                temporal
                & group[
                    "ambiguity_screen_passed"
                ]
                & ~group[
                    "same_date_location_flag"
                ]
            )

            rows.append({
                "year": int(year),
                "distance_threshold_m": threshold,
                "total_break_records": len(group),
                "temporally_eligible_events": int(
                    temporal.sum()
                ),
                "conservative_candidate_events": (
                    int(conservative.sum())
                ),
                "conservative_candidate_pct": (
                    float(
                        conservative.mean() * 100
                    )
                ),
            })

    return pd.DataFrame(rows)


def main():
    start = time.perf_counter()

    OUTPUT_DIR.mkdir(
        parents=True,
        exist_ok=True,
    )

    hashes_before = {
        path.name: file_hash(path)
        for path in [MAINS_FILE, BREAKS_FILE]
    }

    print("=" * 65)
    print("PIPELINE SPATIAL MATCHING ASSESSMENT")
    print("=" * 65)

    assets = load_assets()

    events, duplicates_removed = load_breaks()

    print("Pipeline assets:", len(assets))
    print("Break records:", len(events))
    print(
        "Exact duplicate break rows removed:",
        duplicates_removed,
    )

    candidates = find_candidates(
        assets, events
    )

    diagnostics = build_event_diagnostics(
        assets, events, candidates
    )

    thresholds = threshold_analysis(
        diagnostics
    )

    annual = annual_analysis(diagnostics)

    recent = annual[
        annual["year"] >= 2010
    ]

    recent_five_m = recent[
        recent["distance_threshold_m"] == 5
    ]

    status_counts = {
        str(key): int(value)
        for key, value in diagnostics[
            "provisional_match_status"
        ].value_counts().items()
    }

    hashes_after = {
        path.name: file_hash(path)
        for path in [MAINS_FILE, BREAKS_FILE]
    }

    if hashes_before != hashes_after:
        raise RuntimeError(
            "Raw file integrity check failed."
        )

    diagnostics.to_csv(
        OUTPUT_DIR / "event_diagnostics.csv",
        index=False,
    )

    thresholds.to_csv(
        OUTPUT_DIR / "threshold_comparison.csv",
        index=False,
    )

    annual.to_csv(
        OUTPUT_DIR / "annual_matching_coverage.csv",
        index=False,
    )

    summary = {
        "asset_records": int(len(assets)),
        "unique_break_records": int(len(events)),
        "exact_duplicate_break_rows_removed": (
            int(duplicates_removed)
        ),
        "candidate_pairs": int(len(candidates)),
        "eligible_candidate_pairs": int(
            candidates[
                "temporally_eligible"
            ].sum()
        ),
        "nearest_pipe_installed_after_break": int(
            diagnostics[
                "nearest_installed_after_break"
            ].sum()
        ),
        "same_date_location_review_events": int(
            diagnostics[
                "same_date_location_flag"
            ].sum()
        ),
        "search_radius_m": SEARCH_RADIUS_M,
        "ambiguity_margin_m": AMBIGUITY_MARGIN_M,
        "projected_crs": PROJECTED_CRS,
        "provisional_match_status_counts": (
            status_counts
        ),
        "threshold_comparison": (
            thresholds.to_dict(orient="records")
        ),
        "raw_file_sha256": hashes_before,
        "raw_files_unchanged": True,
        "confirmed_failure_labels_generated": False,
        "historical_exposure_verified": False,
        "is_synthetic": False,
        "runtime_seconds": float(
            time.perf_counter() - start
        ),
    }

    with (
        OUTPUT_DIR / "matching_assessment.json"
    ).open("w", encoding="utf-8") as file:
        json.dump(
            summary,
            file,
            indent=2,
            allow_nan=False,
        )

    print("\nDISTANCE THRESHOLD COMPARISON")
    print(thresholds.to_string(index=False))

    print("\nRECENT ANNUAL COVERAGE")
    print("Diagnostic distance threshold: 5 m")
    print(recent_five_m.to_string(index=False))

    print("\nMATCHING ASSESSMENT SUMMARY")
    print(
        json.dumps(
            summary,
            indent=2,
            allow_nan=False,
        )
    )

    print("\nReports saved to:", OUTPUT_DIR)
    print("Raw datasets unchanged.")
    print("No confirmed failure labels generated.")
    print("No machine learning training performed.")


if __name__ == "__main__":
    main()
