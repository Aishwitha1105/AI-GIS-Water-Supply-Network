
from pathlib import Path
from datetime import datetime
import argparse
import gc
import json
import time

import pandas as pd

import analyze_pipeline_hydraulic_criticality as hc


ROOT_DIR = Path(__file__).resolve().parents[2]

OUTPUT_DIR = (
    ROOT_DIR
    / "data/processed/custom_network"
    / "solver_sensitivity"
)

CONFIGURATIONS = {
    "A0_existing": 0.001,
    "A1_strict": 0.0001,
    "A2_very_strict": 0.00001,
}

CASES = [
    None,
    "TP_C",
    "IZ_A_B",
    "MAIN_S2_B",
]

TIMESTEPS = [300, 60]

MASS_BALANCE_TOLERANCE_LPS = 0.001

ORIGINAL_PREPARE_NETWORK = hc.prepare_network


def write_json(path, content):
    with path.open(
        "w",
        encoding="utf-8",
    ) as file:
        json.dump(
            content,
            file,
            indent=2,
            allow_nan=False,
        )


def make_network_preparer(accuracy):
    def prepare_network(pipe_id, timestep):
        (
            network,
            source_configurations,
            valve_configurations,
        ) = ORIGINAL_PREPARE_NETWORK(
            pipe_id,
            timestep,
        )

        # Change only the convergence accuracy.
        # All physical network parameters remain
        # inherited from the original configuration.

        network.options.hydraulic.accuracy = (
            accuracy
        )

        return (
            network,
            source_configurations,
            valve_configurations,
        )

    return prepare_network


def print_result(result):
    residual = result.get(
        "maximum_junction_mass_residual_lps"
    )

    print(
        result["case_id"],
        result["status"],
        "Residual:",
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
        result.get(
            "unmet_volume_m3",
            "Unavailable",
        ),
        flush=True,
    )


def summarize_configurations(table):
    rows = []

    for config_id, group in table.groupby(
        "configuration",
        sort=False,
    ):
        residuals = pd.to_numeric(
            group.get(
                "maximum_junction_mass_residual_lps",
                pd.Series(
                    index=group.index,
                    dtype=float,
                ),
            ),
            errors="coerce",
        )

        valid_residuals = residuals.dropna()

        violations = pd.to_numeric(
            group.get(
                "mass_balance_violation_count",
                pd.Series(
                    index=group.index,
                    dtype=float,
                ),
            ),
            errors="coerce",
        )

        passed = int(
            group["screening_passed"].sum()
        )

        rows.append({
            "configuration": config_id,
            "solver_accuracy": float(
                group["solver_accuracy"].iloc[0]
            ),
            "attempted_cases": len(group),
            "screening_passed_cases": passed,
            "failed_cases": len(group) - passed,
            "maximum_mass_residual_lps": (
                float(valid_residuals.max())
                if not valid_residuals.empty
                else None
            ),
            "total_reported_mass_violations": (
                int(violations.sum())
            ),
            "mass_residual_available_cases": (
                int(residuals.notna().sum())
            ),
            "all_cases_passed": bool(
                passed == len(group)
            ),
            "total_case_runtime_seconds": float(
                group["runtime_seconds"].sum()
            ),
        })

    return pd.DataFrame(rows)


def main():
    parser = argparse.ArgumentParser()

    parser.add_argument(
        "--mode",
        choices=["quick", "full"],
        default="quick",
    )

    args = parser.parse_args()

    start = time.perf_counter()

    run_id = datetime.now().strftime(
        "run_%Y%m%d_%H%M%S_%f"
    )

    run_dir = (
        OUTPUT_DIR / args.mode / run_id
    )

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

    (
        pipes,
        consumers,
        topology,
        tanks,
    ) = hc.load_inputs()

    # Quick mode first tests the known
    # problematic one-minute baseline.

    if args.mode == "quick":
        selected_cases = [None]
        selected_timesteps = [60]
    else:
        selected_cases = CASES
        selected_timesteps = TIMESTEPS

    expected_count = (
        len(CONFIGURATIONS)
        * len(selected_cases)
        * len(selected_timesteps)
    )

    print("=" * 70)
    print("EPANET SOLVER SENSITIVITY ANALYSIS")
    print("=" * 70)

    print("Mode:", args.mode)
    print("Planned simulations:", expected_count)
    print(
        "Mass balance tolerance L/s:",
        MASS_BALANCE_TOLERANCE_LPS,
    )

    rows = []

    try:
        for config_id, accuracy in (
            CONFIGURATIONS.items()
        ):
            hc.prepare_network = (
                make_network_preparer(accuracy)
            )

            for timestep in selected_timesteps:
                scenario_dir = (
                    run_dir
                    / config_id
                    / f"step_{timestep}"
                )

                scenario_dir.mkdir(
                    parents=True,
                    exist_ok=False,
                )

                print("\n" + "-" * 70)
                print("Configuration:", config_id)
                print("Accuracy:", accuracy)
                print("Timestep:", timestep)

                # Confirm actual configured settings.

                network, _, _ = hc.prepare_network(
                    None,
                    timestep,
                )

                print(
                    "Hydraulic settings:",
                    network.options.hydraulic,
                )

                del network
                gc.collect()

                for pipe_id in selected_cases:
                    result = hc.evaluate_case(
                        pipe_id,
                        consumers,
                        tanks,
                        timestep,
                        scenario_dir,
                    )

                    result = {
                        "configuration": config_id,
                        "solver_accuracy": accuracy,
                        "requested_timestep_seconds": (
                            timestep
                        ),
                        **result,
                    }

                    rows.append(result)

                    print_result(result)

                    # Save progress after every case.

                    pd.DataFrame(rows).to_csv(
                        run_dir
                        / "solver_checkpoint.csv",
                        index=False,
                    )

                    gc.collect()

    finally:
        # Restore the original function even
        # if an unexpected error occurs.

        hc.prepare_network = (
            ORIGINAL_PREPARE_NETWORK
        )

    table = pd.DataFrame(rows)

    if len(table) != expected_count:
        raise RuntimeError(
            "Incomplete sensitivity experiment."
        )

    configuration_summary = (
        summarize_configurations(table)
    )

    table.to_csv(
        run_dir / "solver_case_results.csv",
        index=False,
    )

    configuration_summary.to_csv(
        run_dir / "solver_comparison.csv",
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

    passing = configuration_summary.loc[
        configuration_summary[
            "all_cases_passed"
        ]
    ].sort_values(
        "solver_accuracy",
        ascending=False,
    )

    # Prefer the least restrictive solver
    # setting that passes every tested case.

    candidate = (
        str(passing.iloc[0]["configuration"])
        if not passing.empty
        else None
    )

    summary = {
        "network_id": "custom_network_v1",
        "is_synthetic": True,
        "mode": args.mode,
        "attempted_simulations": len(table),
        "screening_passed_simulations": int(
            table["screening_passed"].sum()
        ),
        "failed_simulations": int(
            (~table["screening_passed"]).sum()
        ),
        "mass_balance_tolerance_lps": (
            MASS_BALANCE_TOLERANCE_LPS
        ),
        "candidate_configuration": candidate,
        "candidate_validated_on_all_217_pipes": False,
        "original_inputs_unchanged": True,
        "input_sha256": hashes_before,
        "original_solver_configuration_modified": False,
        "physical_control_executed": False,
        "runtime_seconds": float(
            time.perf_counter() - start
        ),
    }

    write_json(
        run_dir / "experiment_summary.json",
        summary,
    )

    print("\nSOLVER CONFIGURATION COMPARISON")

    print(
        configuration_summary.to_string(
            index=False
        )
    )

    print("\nINDIVIDUAL CASE RESULTS")

    columns = [
        "configuration",
        "case_id",
        "requested_timestep_seconds",
        "status",
        "maximum_junction_mass_residual_lps",
        "mass_balance_violation_count",
        "unmet_volume_m3",
        "failed_checks",
    ]

    available_columns = [
        column
        for column in columns
        if column in table.columns
    ]

    print(
        table[available_columns].to_string(
            index=False
        )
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

    print(
        "Candidate configuration requires "
        "further validation."
    )


if __name__ == "__main__":
    main()
