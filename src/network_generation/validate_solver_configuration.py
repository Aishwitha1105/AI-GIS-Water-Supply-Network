
from pathlib import Path
from datetime import datetime
import gc
import json
import time

import pandas as pd

import analyze_pipeline_hydraulic_criticality as hc


ROOT_DIR = Path(__file__).resolve().parents[2]

OUTPUT_DIR = (
    ROOT_DIR
    / "data/processed/custom_network"
    / "solver_configuration_validation"
)

CONFIGURATION_ID = "B1_flow_change"

SOLVER_ACCURACY = 0.001
SOLVER_FLOWCHANGE = 0.000001
SOLVER_HEADERROR = 0.0

TIMESTEPS = [300, 60]

MASS_BALANCE_TOLERANCE_LPS = 0.001

ORIGINAL_PREPARE_NETWORK = hc.prepare_network


def prepare_validated_candidate(
    pipe_id,
    timestep,
):
    network, sources, valves = (
        ORIGINAL_PREPARE_NETWORK(
            pipe_id,
            timestep,
        )
    )

    hydraulic = network.options.hydraulic

    hydraulic.accuracy = SOLVER_ACCURACY
    hydraulic.flowchange = SOLVER_FLOWCHANGE
    hydraulic.headerror = SOLVER_HEADERROR

    return network, sources, valves


def print_case_result(
    index,
    total,
    result,
):
    residual = result.get(
        "maximum_junction_mass_residual_lps"
    )

    unmet = result.get(
        "unmet_volume_m3"
    )

    print(
        f"[{index}/{total}]",
        result["case_id"],
        result["status"],
        "Residual L/s:",
        (
            f"{residual:.9f}"
            if residual is not None
            else "Unavailable"
        ),
        "Violations:",
        result.get(
            "mass_balance_violation_count",
            "Unavailable",
        ),
        "Unmet m3:",
        (
            round(unmet, 6)
            if unmet is not None
            else "Unavailable"
        ),
        flush=True,
    )


def compare_resolutions(table):
    coarse = table.loc[
        table["requested_timestep_seconds"].eq(300)
    ].copy()

    fine = table.loc[
        table["requested_timestep_seconds"].eq(60)
    ].copy()

    metrics = [
        "case_id",
        "screening_passed",
        "unmet_volume_m3",
        "satisfaction_pct",
        "minimum_consumer_pressure_m",
        "final_distribution_storage_m3",
        "maximum_junction_mass_residual_lps",
        "mass_balance_violation_count",
    ]

    for column in metrics:
        if column not in coarse.columns:
            coarse[column] = float("nan")

        if column not in fine.columns:
            fine[column] = float("nan")

    comparison = coarse[metrics].merge(
        fine[metrics],
        on="case_id",
        how="outer",
        suffixes=("_5min", "_1min"),
        validate="one_to_one",
    )

    comparison["both_resolutions_passed"] = (
        comparison["screening_passed_5min"].eq(True)
        & comparison["screening_passed_1min"].eq(True)
    )

    comparison["unmet_difference_m3"] = (
        comparison["unmet_volume_m3_1min"]
        - comparison["unmet_volume_m3_5min"]
    )

    comparison["absolute_unmet_difference_m3"] = (
        comparison["unmet_difference_m3"].abs()
    )

    comparison["satisfaction_difference_pp"] = (
        comparison["satisfaction_pct_1min"]
        - comparison["satisfaction_pct_5min"]
    )

    comparison["absolute_pressure_difference_m"] = (
        comparison["minimum_consumer_pressure_m_1min"]
        - comparison["minimum_consumer_pressure_m_5min"]
    ).abs()

    comparison["final_storage_difference_m3"] = (
        comparison["final_distribution_storage_m3_1min"]
        - comparison["final_distribution_storage_m3_5min"]
    )

    # Only calculate relative differences
    # when the fine-resolution shortage is
    # greater than the volume tolerance.

    fine_unmet = comparison[
        "unmet_volume_m3_1min"
    ]

    comparison["relative_unmet_difference_pct"] = (
        100
        * comparison["absolute_unmet_difference_m3"]
        / fine_unmet.where(fine_unmet > 0.01)
    )

    return comparison


def main():
    start = time.perf_counter()

    run_id = datetime.now().strftime(
        "run_%Y%m%d_%H%M%S_%f"
    )

    run_dir = OUTPUT_DIR / run_id

    run_dir.mkdir(
        parents=True,
        exist_ok=False,
    )

    input_files = [
        hc.NETWORK_FILE,
        hc.TOPOLOGY_FILE,
        hc.DATA_DIR / "network_pipes.csv",
        hc.DATA_DIR / "consumer_junctions.csv",
        hc.DATA_DIR / "storage_tanks.csv",
        hc.DATA_DIR / "water_sources.csv",
        Path(hc.__file__).resolve(),
    ]

    hashes_before = {
        str(path.relative_to(ROOT_DIR)):
        hc.file_hash(path)
        for path in input_files
    }

    pipes, consumers, topology, tanks = (
        hc.load_inputs()
    )

    selected_pipes = hc.choose_pipes(
        pipes,
        topology,
        "smoke",
    )

    if len(selected_pipes) != 10:
        raise RuntimeError(
            "Unexpected smoke-test case count."
        )

    selected_cases = [None] + selected_pipes

    expected_count = (
        len(TIMESTEPS)
        * len(selected_cases)
    )

    print("=" * 70)
    print("SOLVER CONFIGURATION VALIDATION")
    print("=" * 70)

    print("Configuration:", CONFIGURATION_ID)
    print("Accuracy:", SOLVER_ACCURACY)
    print("Assigned flowchange:", SOLVER_FLOWCHANGE)
    print("Headerror:", SOLVER_HEADERROR)
    print("Timesteps:", TIMESTEPS)
    print("Selected pipes:", selected_pipes)
    print("Planned simulations:", expected_count)

    rows = []
    baseline_failures = []

    try:
        hc.prepare_network = (
            prepare_validated_candidate
        )

        for timestep in TIMESTEPS:

            scenario_dir = (
                run_dir / f"step_{timestep}"
            )

            scenario_dir.mkdir()

            print("\n" + "-" * 70)
            print("Timestep:", timestep)

            network, _, _ = hc.prepare_network(
                None,
                timestep,
            )

            print(
                "Hydraulic settings:",
                network.options.hydraulic,
            )

            settings_file = (
                scenario_dir
                / "configured_network.inp"
            )

            hc.wntr.network.write_inpfile(
                network,
                str(settings_file),
                units="LPS",
                version=2.2,
            )

            exported_options = []

            for line in settings_file.read_text(
                encoding="utf-8",
                errors="replace",
            ).splitlines():

                if line.strip().upper().startswith((
                    "ACCURACY",
                    "HEADERROR",
                    "FLOWCHANGE",
                    "TRIALS",
                    "UNBALANCED",
                )):
                    exported_options.append(
                        line.strip()
                    )

            print("Exported EPANET options:")

            for line in exported_options:
                print(line)

            hc.write_json(
                scenario_dir / "solver_settings.json",
                {
                    "configuration": CONFIGURATION_ID,
                    "assigned_accuracy": SOLVER_ACCURACY,
                    "assigned_flowchange": (
                        SOLVER_FLOWCHANGE
                    ),
                    "assigned_headerror": (
                        SOLVER_HEADERROR
                    ),
                    "exported_inp_units": "LPS",
                    "exported_options": exported_options,
                    "flowchange_unit_conversion_verified": (
                        False
                    ),
                },
            )

            del network
            gc.collect()

            baseline = hc.evaluate_case(
                None,
                consumers,
                tanks,
                timestep,
                scenario_dir,
            )

            baseline = {
                "configuration": CONFIGURATION_ID,
                "requested_timestep_seconds": timestep,
                **baseline,
            }

            rows.append(baseline)

            print_case_result(
                1,
                len(selected_cases),
                baseline,
            )

            pd.DataFrame(rows).to_csv(
                run_dir / "checkpoint.csv",
                index=False,
            )

            if not baseline["screening_passed"]:

                baseline_failures.append(
                    timestep
                )

                print(
                    "Baseline failed. "
                    "Skipping closures at this resolution."
                )

                continue

            for index, pipe_id in enumerate(
                selected_pipes,
                start=2,
            ):
                result = hc.evaluate_case(
                    pipe_id,
                    consumers,
                    tanks,
                    timestep,
                    scenario_dir,
                )

                result = {
                    "configuration": CONFIGURATION_ID,
                    "requested_timestep_seconds": (
                        timestep
                    ),
                    **result,
                }

                rows.append(result)

                print_case_result(
                    index,
                    len(selected_cases),
                    result,
                )

                pd.DataFrame(rows).to_csv(
                    run_dir / "checkpoint.csv",
                    index=False,
                )

                gc.collect()

    finally:
        hc.prepare_network = (
            ORIGINAL_PREPARE_NETWORK
        )

    table = pd.DataFrame(rows)

    table.to_csv(
        run_dir / "validation_case_results.csv",
        index=False,
    )

    if table.duplicated([
        "case_id",
        "requested_timestep_seconds",
    ]).any():
        raise RuntimeError(
            "Duplicate simulation results."
        )

    comparison = compare_resolutions(
        table
    )

    comparison.to_csv(
        run_dir / "temporal_comparison.csv",
        index=False,
    )

    failed = table.loc[
        ~table["screening_passed"]
    ].copy()

    failed.to_csv(
        run_dir / "failed_cases.csv",
        index=False,
    )

    hashes_after = {
        str(path.relative_to(ROOT_DIR)):
        hc.file_hash(path)
        for path in input_files
    }

    if hashes_before != hashes_after:
        raise RuntimeError(
            "Original input files changed."
        )

    residuals = pd.to_numeric(
        table.get(
            "maximum_junction_mass_residual_lps",
            pd.Series(dtype=float),
        ),
        errors="coerce",
    ).dropna()

    all_passed = bool(
        len(table) == expected_count
        and failed.empty
        and not baseline_failures
    )

    summary = {
        "network_id": "custom_network_v1",
        "is_synthetic": True,
        "configuration": CONFIGURATION_ID,
        "solver_accuracy": SOLVER_ACCURACY,
        "assigned_solver_flowchange": (
            SOLVER_FLOWCHANGE
        ),
        "solver_headerror": SOLVER_HEADERROR,
        "mass_balance_tolerance_lps": (
            MASS_BALANCE_TOLERANCE_LPS
        ),
        "planned_simulations": expected_count,
        "attempted_simulations": len(table),
        "passed_simulations": int(
            table["screening_passed"].sum()
        ),
        "failed_simulations": len(failed),
        "skipped_simulations": (
            expected_count - len(table)
        ),
        "baseline_failure_timesteps": (
            baseline_failures
        ),
        "maximum_observed_mass_residual_lps": (
            float(residuals.max())
            if not residuals.empty
            else None
        ),
        "all_smoke_cases_passed": all_passed,
        "candidate_passed_smoke_screening": (
            all_passed
        ),
        "temporal_stability_requires_review": True,
        "full_217_pipeline_validation_completed": (
            False
        ),
        "original_inputs_unchanged": True,
        "input_sha256": hashes_before,
        "original_solver_configuration_modified": (
            False
        ),
        "physical_control_executed": False,
        "runtime_seconds": float(
            time.perf_counter() - start
        ),
    }

    hc.write_json(
        run_dir / "experiment_summary.json",
        summary,
    )

    print("\nVALIDATION RESULTS")

    columns = [
        "case_id",
        "requested_timestep_seconds",
        "status",
        "maximum_junction_mass_residual_lps",
        "mass_balance_violation_count",
        "unmet_volume_m3",
        "failed_checks",
    ]

    available = [
        column for column in columns
        if column in table.columns
    ]

    print(
        table[available].to_string(
            index=False
        )
    )

    print("\nTEMPORAL COMPARISON")

    comparison_columns = [
        "case_id",
        "both_resolutions_passed",
        "unmet_volume_m3_5min",
        "unmet_volume_m3_1min",
        "absolute_unmet_difference_m3",
        "relative_unmet_difference_pct",
        "satisfaction_difference_pp",
        "absolute_pressure_difference_m",
        "final_storage_difference_m3",
    ]

    print(
        comparison[
            comparison_columns
        ].to_string(index=False)
    )

    print("\nEXPERIMENT SUMMARY")

    print(
        json.dumps(
            summary,
            indent=2,
            allow_nan=False,
        )
    )

    print("\nReports saved to:", run_dir)

    print(
        "Original network and hydraulic "
        "criticality script unchanged."
    )


if __name__ == "__main__":
    main()
