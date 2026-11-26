
"""Evaluate hydraulic temporal resolution sensitivity."""

import gc
import json
import time
import traceback

import numpy as np
import pandas as pd

import optimize_network_operations as ops


# ==================================================
# EXPERIMENT CONFIGURATION
# ==================================================

OUTPUT_DIR = (
    ops.OUTPUT_DIR / "temporal_sensitivity"
)

RESOLUTIONS_MINUTES = [60, 30, 15, 5, 1]

SELECTED_SCENARIOS = [
    "S0_baseline",
    "S1_speed_95",
    "S3_speed_85",
    "S4_storage_30_85",
    "S5_storage_40_80",
]

RULE_TIMESTEP_SECONDS = 60

FINEST_RESOLUTION_MINUTES = 1

# Experimental screening tolerances.
STORAGE_RESIDUAL_TOLERANCE_PCT = 0.1
ENERGY_DIFFERENCE_TOLERANCE_PCT = 1.0
PRESSURE_DIFFERENCE_TOLERANCE_M = 0.5
FINAL_STORAGE_TOLERANCE_PCT = 1.0


# ==================================================
# TEMPORAL CONFIGURATION
# ==================================================

def configure_resolution(minutes):

    seconds = minutes * 60

    ops.HYDRAULIC_TIMESTEP = seconds
    ops.REPORT_TIMESTEP = seconds
    ops.RULE_TIMESTEP = RULE_TIMESTEP_SECONDS

    ops.PATTERN_TIMESTEP = 3600

    print("Hydraulic timestep:", seconds)
    print("Reporting timestep:", seconds)
    print("Rule timestep:", ops.RULE_TIMESTEP)
    print("Pattern timestep:", ops.PATTERN_TIMESTEP)


# ==================================================
# NUMERICAL INTEGRATION
# ==================================================

def integrate_series(values, times):

    values = np.asarray(values, dtype=float)
    times = np.asarray(times, dtype=float)

    if len(values) != len(times):
        raise ValueError("Integration length mismatch.")

    if len(times) < 2:
        raise ValueError("Insufficient timestamps.")

    if not np.isfinite(values).all():
        raise ValueError("Non-finite integration values.")

    if not np.isfinite(times).all():
        raise ValueError("Invalid timestamps.")

    intervals = np.diff(times)

    if (intervals <= 0).any():
        raise ValueError(
            "Timestamps must be strictly increasing."
        )

    left = np.sum(
        values[:-1] * intervals
    )

    trapezoidal = np.sum(
        (
            values[:-1] + values[1:]
        ) / 2 * intervals
    )

    return float(left), float(trapezoidal)


def calculate_integration_metrics(system):

    system = system.sort_values(
        "time_seconds"
    ).reset_index(drop=True)

    times = system["time_seconds"].to_numpy(
        dtype=float
    )

    required = float(
        system["required_volume_m3"].sum()
    )

    initial_storage = float(
        system["total_storage_m3"].iloc[0]
    )

    final_storage = float(
        system["total_storage_m3"].iloc[-1]
    )

    storage_change = (
        final_storage - initial_storage
    )

    source_left, source_trap = integrate_series(
        system["net_reservoir_supply_lps"],
        times,
    )

    tank_left, tank_trap = integrate_series(
        system["net_tank_supply_lps"],
        times,
    )

    energy_left, energy_trap = integrate_series(
        system["total_power_kw"],
        times,
    )

    # Convert litre-based integration to m3.
    source_left /= 1000
    source_trap /= 1000

    tank_left /= 1000
    tank_trap /= 1000

    # Convert kW-seconds to kWh.
    energy_left /= 3600
    energy_trap /= 3600

    residual_left = (
        tank_left + storage_change
    )

    residual_trap = (
        tank_trap + storage_change
    )

    return {
        "source_volume_left_m3": source_left,
        "source_volume_trapezoidal_m3": source_trap,
        "tank_supply_left_m3": tank_left,
        "tank_supply_trapezoidal_m3": tank_trap,
        "actual_storage_change_m3": storage_change,
        "storage_residual_left_m3": residual_left,
        "storage_residual_trapezoidal_m3": residual_trap,
        "absolute_storage_residual_left_m3": abs(
            residual_left
        ),
        "absolute_storage_residual_trapezoidal_m3": abs(
            residual_trap
        ),
        "storage_residual_left_pct": (
            abs(residual_left) / required * 100
        ),
        "storage_residual_trapezoidal_pct": (
            abs(residual_trap) / required * 100
        ),
        "energy_left_kwh": energy_left,
        "energy_trapezoidal_kwh": energy_trap,
        "energy_integration_difference_kwh": (
            energy_trap - energy_left
        ),
    }


# ==================================================
# INDIVIDUAL SENSITIVITY EXPERIMENT
# ==================================================

def execute_experiment(
    scenario,
    resolution,
    experiment_dir,
):

    start = time.perf_counter()

    scenario_id = scenario["scenario_id"]

    print("\n" + "=" * 65)
    print("SCENARIO:", scenario_id)
    print("RESOLUTION:", resolution, "minutes")
    print("=" * 65)

    configure_resolution(resolution)

    experiment_dir.mkdir(
        parents=True,
        exist_ok=False,
    )

    network = ops.configure_scenario(
        scenario
    )

    results, simulation_runtime = (
        ops.run_simulation(
            network,
            experiment_dir,
        )
    )

    ops.validate_results(
        network,
        results,
    )

    consumers = ops.analyze_consumers(
        network,
        results,
        scenario,
    )

    pipes = ops.analyze_pipelines(
        network,
        results,
    )

    tanks = ops.analyze_tanks(
        network,
        results,
    )

    pumps = ops.analyze_pumps(
        network,
        results,
    )

    pumps = ops.calculate_pump_energy(
        pumps,
        scenario,
    )

    pump_summary = ops.create_pump_summary(
        pumps
    )

    storage_summary = (
        ops.create_storage_summary(tanks)
    )

    system = ops.create_system_summary(
        network,
        results,
        consumers,
        tanks,
        pumps,
        scenario,
    )

    summary = ops.evaluate_scenario(
        network,
        results,
        scenario,
        consumers,
        pipes,
        tanks,
        pumps,
        pump_summary,
        storage_summary,
        system,
        simulation_runtime,
    )

    integration = (
        calculate_integration_metrics(system)
    )

    summary.update(integration)

    summary["resolution_minutes"] = resolution

    summary["rule_timestep_seconds"] = (
        RULE_TIMESTEP_SECONDS
    )

    summary["expected_reporting_timestamps"] = (
        ops.DURATION_HOURS * 60
        // resolution + 1
    )

    if (
        summary["reporting_timestamps"]
        != summary["expected_reporting_timestamps"]
    ):
        raise ValueError(
            "Unexpected reporting timestamp count."
        )

    # Independently verify energy accounting.
    if not np.isclose(
        summary["energy_left_kwh"],
        summary["estimated_energy_kwh"],
        rtol=1e-9,
        atol=1e-6,
    ):
        raise ValueError(
            "Energy integration mismatch."
        )

    summary["storage_integration_passed"] = (
        summary["storage_residual_left_pct"]
        <= STORAGE_RESIDUAL_TOLERANCE_PCT
    )

    # Save compact outputs instead of all asset
    # time-series records at every resolution.
    system.to_csv(
        experiment_dir / "system_timeseries.csv",
        index=False,
    )

    pump_summary.to_csv(
        experiment_dir / "pump_summary.csv",
        index=False,
    )

    storage_summary.to_csv(
        experiment_dir / "storage_summary.csv",
        index=False,
    )

    summary["total_processing_seconds"] = (
        time.perf_counter() - start
    )

    with open(
        experiment_dir / "summary.json",
        "w",
        encoding="utf-8",
    ) as file:

        json.dump(
            summary,
            file,
            indent=4,
            allow_nan=False,
        )

    print(
        "Reporting timestamps:",
        summary["reporting_timestamps"],
    )

    print(
        "Demand satisfaction:",
        round(
            summary["demand_satisfaction_pct"],
            6,
        ),
    )

    print(
        "Minimum pressure:",
        round(
            summary["minimum_consumer_pressure_m"],
            6,
        ),
    )

    print(
        "Estimated energy:",
        round(summary["energy_left_kwh"], 6),
        "kWh",
    )

    print(
        "Left storage residual:",
        round(
            summary["storage_residual_left_m3"],
            6,
        ),
        "m3",
    )

    print(
        "Trapezoidal storage residual:",
        round(
            summary[
                "storage_residual_trapezoidal_m3"
            ],
            6,
        ),
        "m3",
    )

    print(
        "Hydraulic acceptance:",
        summary["hydraulic_acceptance_passed"],
    )

    print(
        "Storage integration screening:",
        summary["storage_integration_passed"],
    )

    print(
        "Total processing time:",
        round(
            summary["total_processing_seconds"],
            3,
        ),
        "seconds",
    )

    return summary


# ==================================================
# COMPARISON WITH FINEST TESTED RESOLUTION
# ==================================================

def compare_with_reference(comparison):

    records = []

    for scenario_id, group in comparison.groupby(
        "scenario_id"
    ):

        reference_rows = group.loc[
            group["resolution_minutes"]
            == FINEST_RESOLUTION_MINUTES
        ]

        if reference_rows.empty:
            print(
                "Missing finest-resolution reference:",
                scenario_id,
            )
            continue

        reference = reference_rows.iloc[0]

        for _, row in group.iterrows():

            energy_difference = (
                row["energy_left_kwh"]
                - reference["energy_left_kwh"]
            )

            energy_difference_pct = (
                energy_difference
                / reference["energy_left_kwh"]
                * 100
            )

            pressure_difference = (
                row["minimum_consumer_pressure_m"]
                - reference[
                    "minimum_consumer_pressure_m"
                ]
            )

            storage_difference = (
                row["final_storage_m3"]
                - reference["final_storage_m3"]
            )

            storage_difference_pct = (
                storage_difference
                / reference[
                    "total_usable_storage_capacity_m3"
                ]
                * 100
            )

            shortage_difference = (
                row["unmet_volume_m3"]
                - reference["unmet_volume_m3"]
            )

            acceptance_consistent = bool(
                row["hydraulic_acceptance_passed"]
                == reference[
                    "hydraulic_acceptance_passed"
                ]
            )

            records.append({
                "scenario_id": scenario_id,
                "resolution_minutes": int(
                    row["resolution_minutes"]
                ),
                "reference_resolution_minutes": (
                    FINEST_RESOLUTION_MINUTES
                ),
                "energy_difference_kwh": (
                    energy_difference
                ),
                "energy_difference_pct": (
                    energy_difference_pct
                ),
                "minimum_pressure_difference_m": (
                    pressure_difference
                ),
                "final_storage_difference_m3": (
                    storage_difference
                ),
                "final_storage_difference_pct": (
                    storage_difference_pct
                ),
                "unmet_volume_difference_m3": (
                    shortage_difference
                ),
                "affected_junction_difference": int(
                    row["affected_consumer_nodes"]
                    - reference[
                        "affected_consumer_nodes"
                    ]
                ),
                "pump_start_difference": int(
                    row["observed_pump_starts"]
                    - reference["observed_pump_starts"]
                ),
                "hydraulic_acceptance_consistent": (
                    acceptance_consistent
                ),
                "storage_integration_passed": bool(
                    row["storage_integration_passed"]
                ),
                "energy_difference_passed": (
                    abs(energy_difference_pct)
                    <= ENERGY_DIFFERENCE_TOLERANCE_PCT
                ),
                "pressure_difference_passed": (
                    abs(pressure_difference)
                    <= PRESSURE_DIFFERENCE_TOLERANCE_M
                ),
                "final_storage_difference_passed": (
                    abs(storage_difference_pct)
                    <= FINAL_STORAGE_TOLERANCE_PCT
                ),
            })

    return pd.DataFrame(records)


# ==================================================
# ENERGY SAVINGS STABILITY
# ==================================================

def compare_energy_savings(comparison):

    records = []

    for resolution, group in comparison.groupby(
        "resolution_minutes"
    ):

        baseline_rows = group.loc[
            group["scenario_id"] == "S0_baseline"
        ]

        candidate_rows = group.loc[
            group["scenario_id"] == "S1_speed_95"
        ]

        if baseline_rows.empty or candidate_rows.empty:
            continue

        baseline = baseline_rows.iloc[0]
        candidate = candidate_rows.iloc[0]

        reduction_pct = (
            (
                baseline["energy_left_kwh"]
                - candidate["energy_left_kwh"]
            )
            / baseline["energy_left_kwh"]
            * 100
        )

        storage_difference = (
            candidate["final_storage_m3"]
            - baseline["final_storage_m3"]
        )

        storage_tolerance = (
            baseline[
                "total_usable_storage_capacity_m3"
            ]
            * ops.STORAGE_COMPARISON_TOLERANCE_PCT
            / 100
        )

        comparable_service = bool(
            baseline["hydraulic_acceptance_passed"]
            and candidate["hydraulic_acceptance_passed"]
            and abs(
                baseline["delivered_volume_m3"]
                - candidate["delivered_volume_m3"]
            ) <= 1e-6
        )

        comparable_storage = bool(
            abs(storage_difference)
            <= storage_tolerance
        )

        records.append({
            "resolution_minutes": int(resolution),
            "baseline_energy_kwh": (
                baseline["energy_left_kwh"]
            ),
            "candidate_energy_kwh": (
                candidate["energy_left_kwh"]
            ),
            "estimated_energy_reduction_pct": (
                reduction_pct
            ),
            "final_storage_difference_m3": (
                storage_difference
            ),
            "comparable_service": comparable_service,
            "comparable_storage": comparable_storage,
            "eligible_for_energy_comparison": (
                comparable_service
                and comparable_storage
            ),
        })

    return pd.DataFrame(records)


# ==================================================
# RESOLUTION SCREENING
# ==================================================

def screen_resolutions(reference_comparison):

    if reference_comparison.empty:
        return pd.DataFrame()

    records = []

    checks = [
        "hydraulic_acceptance_consistent",
        "storage_integration_passed",
        "energy_difference_passed",
        "pressure_difference_passed",
        "final_storage_difference_passed",
    ]

    for resolution, group in (
        reference_comparison.groupby(
            "resolution_minutes"
        )
    ):

        complete = (
            group["scenario_id"].nunique()
            == len(SELECTED_SCENARIOS)
        )

        all_checks_passed = bool(
            group[checks].to_numpy().all()
        )

        records.append({
            "resolution_minutes": int(resolution),
            "compared_scenarios": len(group),
            "complete_scenario_coverage": complete,
            "all_screening_checks_passed": (
                all_checks_passed
            ),
            "candidate_resolution": (
                complete and all_checks_passed
            ),
        })

    return pd.DataFrame(records)


# ==================================================
# MAIN EXPERIMENT
# ==================================================

def main():

    print("=" * 65)
    print("TEMPORAL RESOLUTION SENSITIVITY STUDY")
    print("=" * 65)

    start = time.perf_counter()

    OUTPUT_DIR.mkdir(
        parents=True,
        exist_ok=True,
    )

    run_id = time.strftime(
        "run_%Y%m%d_%H%M%S"
    )

    run_dir = OUTPUT_DIR / run_id

    run_dir.mkdir(
        parents=True,
        exist_ok=False,
    )

    scenarios = [
        scenario
        for scenario in ops.SCENARIOS
        if scenario["scenario_id"]
        in SELECTED_SCENARIOS
    ]

    if len(scenarios) != len(SELECTED_SCENARIOS):
        raise ValueError(
            "Selected scenario configuration mismatch."
        )

    summaries = []
    failures = []

    original_settings = {
        "HYDRAULIC_TIMESTEP": (
            ops.HYDRAULIC_TIMESTEP
        ),
        "REPORT_TIMESTEP": (
            ops.REPORT_TIMESTEP
        ),
        "RULE_TIMESTEP": (
            ops.RULE_TIMESTEP
        ),
        "PATTERN_TIMESTEP": (
            ops.PATTERN_TIMESTEP
        ),
    }

    try:

        for resolution in RESOLUTIONS_MINUTES:

            for scenario in scenarios:

                scenario_id = (
                    scenario["scenario_id"]
                )

                experiment_dir = (
                    run_dir
                    / f"T{resolution:02d}"
                    / scenario_id
                )

                try:

                    summary = execute_experiment(
                        scenario,
                        resolution,
                        experiment_dir,
                    )

                    summaries.append(summary)

                except Exception as error:

                    failures.append({
                        "scenario_id": scenario_id,
                        "resolution_minutes": resolution,
                        "error_type": type(error).__name__,
                        "error_message": str(error),
                        "traceback": traceback.format_exc(),
                    })

                    print(
                        "EXPERIMENT FAILED:",
                        scenario_id,
                        resolution,
                    )

                    print(str(error))

                finally:

                    gc.collect()

    finally:

        for name, value in original_settings.items():
            setattr(ops, name, value)

    with open(
        run_dir / "failed_experiments.json",
        "w",
        encoding="utf-8",
    ) as file:

        json.dump(
            failures,
            file,
            indent=4,
        )

    if not summaries:
        raise RuntimeError(
            "No sensitivity experiments completed."
        )

    comparison = pd.DataFrame(summaries)

    comparison.to_csv(
        run_dir / "temporal_comparison.csv",
        index=False,
    )

    reference_comparison = (
        compare_with_reference(comparison)
    )

    reference_comparison.to_csv(
        run_dir / "finest_resolution_comparison.csv",
        index=False,
    )

    energy_comparison = (
        compare_energy_savings(comparison)
    )

    energy_comparison.to_csv(
        run_dir / "energy_savings_stability.csv",
        index=False,
    )

    screening = screen_resolutions(
        reference_comparison
    )

    screening.to_csv(
        run_dir / "resolution_screening.csv",
        index=False,
    )

    metadata = {
        "network_id": ops.NETWORK_ID,
        "run_id": run_id,
        "duration_hours": ops.DURATION_HOURS,
        "resolutions_minutes": RESOLUTIONS_MINUTES,
        "selected_scenarios": SELECTED_SCENARIOS,
        "rule_timestep_seconds": (
            RULE_TIMESTEP_SECONDS
        ),
        "pattern_timestep_seconds": 3600,
        "assumed_pump_efficiency": (
            ops.PUMP_EFFICIENCY
        ),
        "attempted_experiments": (
            len(scenarios)
            * len(RESOLUTIONS_MINUTES)
        ),
        "completed_experiments": len(summaries),
        "failed_experiments": len(failures),
        "finest_reference_minutes": (
            FINEST_RESOLUTION_MINUTES
        ),
        "screening_tolerances": {
            "storage_residual_pct": (
                STORAGE_RESIDUAL_TOLERANCE_PCT
            ),
            "energy_difference_pct": (
                ENERGY_DIFFERENCE_TOLERANCE_PCT
            ),
            "pressure_difference_m": (
                PRESSURE_DIFFERENCE_TOLERANCE_M
            ),
            "final_storage_difference_pct": (
                FINAL_STORAGE_TOLERANCE_PCT
            ),
        },
        "limitations": [
            "Synthetic network.",
            "Finest tested resolution is not ground truth.",
            "Hydraulic and reporting timesteps vary together.",
            "Rule timestep differs from earlier experiments.",
            "Both integration methods are approximations.",
            "Internal events may occur between reports.",
            "Pump efficiency is assumed constant.",
            "Screening tolerances are experimental.",
            "Shortage differences require separate review.",
            "Finite source availability is not enforced.",
        ],
        "total_experiment_seconds": (
            time.perf_counter() - start
        ),
    }

    with open(
        run_dir / "experiment_metadata.json",
        "w",
        encoding="utf-8",
    ) as file:

        json.dump(
            metadata,
            file,
            indent=4,
        )

    print("\n" + "=" * 65)
    print("TEMPORAL SENSITIVITY RESULTS")
    print("=" * 65)

    columns = [
        "scenario_id",
        "resolution_minutes",
        "reporting_timestamps",
        "minimum_consumer_pressure_m",
        "unmet_volume_m3",
        "energy_left_kwh",
        "storage_residual_left_m3",
        "storage_residual_trapezoidal_m3",
        "final_storage_m3",
        "hydraulic_acceptance_passed",
    ]

    print(
        comparison[columns]
        .sort_values(
            ["scenario_id", "resolution_minutes"],
            ascending=[True, False],
        )
        .to_string(index=False)
    )

    print("\nENERGY SAVINGS STABILITY")

    print(
        energy_comparison.to_string(index=False)
    )

    print("\nRESOLUTION SCREENING")

    print(
        screening.to_string(index=False)
    )

    print("\nEXPERIMENT SUMMARY")

    print(
        "Attempted:",
        metadata["attempted_experiments"],
    )

    print("Completed:", len(summaries))
    print("Failed:", len(failures))

    print(
        "Total execution time:",
        round(
            metadata["total_experiment_seconds"],
            3,
        ),
        "seconds",
    )

    print("Results directory:", run_dir)

    print(
        "\nReview all sensitivity metrics "
        "before selecting a resolution."
    )


if __name__ == "__main__":
    main()
