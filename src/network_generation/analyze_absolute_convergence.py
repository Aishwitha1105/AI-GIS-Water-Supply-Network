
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
    / "absolute_convergence"
)

CONFIGURATIONS = {
    "B0_reference": {
        "accuracy": 0.001,
        "headerror": 0.0,
        "flowchange": 0.0,
    },
    "B1_flow_change": {
        "accuracy": 0.001,
        "headerror": 0.0,
        "flowchange": 0.000001,
    },
    "B2_head_error": {
        "accuracy": 0.001,
        "headerror": 0.0001,
        "flowchange": 0.0,
    },
    "B3_combined": {
        "accuracy": 0.00001,
        "headerror": 0.0001,
        "flowchange": 0.000001,
    },
}

TIMESTEP = 60

ORIGINAL_PREPARE_NETWORK = hc.prepare_network


def make_preparer(settings):
    def prepare_network(pipe_id, timestep):
        network, sources, valves = (
            ORIGINAL_PREPARE_NETWORK(
                pipe_id,
                timestep,
            )
        )

        hydraulic = network.options.hydraulic

        hydraulic.accuracy = settings["accuracy"]
        hydraulic.headerror = settings["headerror"]
        hydraulic.flowchange = settings["flowchange"]

        return network, sources, valves

    return prepare_network


def inspect_written_options(case_dir):
    inp_file = (
        case_dir
        / "epanet_temporary"
        / "simulation.inp"
    )

    if not inp_file.exists():
        return []

    lines = inp_file.read_text(
        encoding="utf-8",
        errors="replace",
    ).splitlines()

    selected = []

    for line in lines:
        text = line.strip().upper()

        if text.startswith((
            "ACCURACY",
            "HEADERROR",
            "FLOWCHANGE",
            "TRIALS",
            "UNBALANCED",
        )):
            selected.append(line.strip())

    return selected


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

    rows = []

    print("=" * 70)
    print("ABSOLUTE CONVERGENCE EXPERIMENT")
    print("=" * 70)

    print("Planned simulations:", len(CONFIGURATIONS))
    print("Timestep seconds:", TIMESTEP)
    print("Mass balance tolerance L/s: 0.001")

    try:
        for config_id, settings in (
            CONFIGURATIONS.items()
        ):
            print("\n" + "-" * 70)
            print("Configuration:", config_id)
            print("Requested settings:", settings)

            hc.prepare_network = make_preparer(
                settings
            )

            config_dir = run_dir / config_id

            config_dir.mkdir()

            network, _, _ = hc.prepare_network(
                None,
                TIMESTEP,
            )

            print(
                "Hydraulic settings:",
                network.options.hydraulic,
            )

            # Write a small independent INP file
            # to verify the exported solver settings.

            settings_file = (
                config_dir / "configured_network.inp"
            )

            hc.wntr.network.write_inpfile(
                network,
                str(settings_file),
                units="LPS",
                version=2.2,
            )

            option_lines = []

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
                    option_lines.append(
                        line.strip()
                    )

            print("Exported EPANET options:")

            for line in option_lines:
                print(line)

            del network
            gc.collect()

            result = hc.evaluate_case(
                None,
                consumers,
                tanks,
                TIMESTEP,
                config_dir,
            )

            case_dir = (
                config_dir / "cases" / "BASELINE"
            )

            actual_options = inspect_written_options(
                case_dir
            )

            row = {
                "configuration": config_id,
                "solver_accuracy": settings["accuracy"],
                "solver_headerror_m": settings["headerror"],
                "solver_flowchange_m3s": settings["flowchange"],
                **result,
            }

            rows.append(row)

            print("Status:", result["status"])

            print(
                "Maximum residual L/s:",
                result.get(
                    "maximum_junction_mass_residual_lps"
                ),
            )

            print(
                "Violating observations:",
                result.get(
                    "mass_balance_violation_count"
                ),
            )

            print(
                "Failed checks:",
                result.get("failed_checks"),
            )

            print(
                "Worst junction:",
                result.get("worst_residual_junction"),
            )

            print(
                "Worst timestamp:",
                result.get("worst_residual_time_seconds"),
            )

            if actual_options:
                print(
                    "Retained simulation INP options:",
                    actual_options,
                )

            pd.DataFrame(rows).to_csv(
                run_dir / "checkpoint.csv",
                index=False,
            )

            gc.collect()

    finally:
        hc.prepare_network = ORIGINAL_PREPARE_NETWORK

    table = pd.DataFrame(rows)

    table.to_csv(
        run_dir / "convergence_results.csv",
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

    passed = table.loc[
        table["screening_passed"]
    ]

    summary = {
        "network_id": "custom_network_v1",
        "is_synthetic": True,
        "attempted_cases": len(table),
        "passed_cases": len(passed),
        "failed_cases": len(table) - len(passed),
        "passing_configurations": (
            passed["configuration"].tolist()
        ),
        "mass_balance_tolerance_lps": 0.001,
        "original_inputs_unchanged": True,
        "input_sha256": hashes_before,
        "original_solver_configuration_modified": False,
        "full_pipeline_validation_completed": False,
        "physical_control_executed": False,
        "runtime_seconds": (
            time.perf_counter() - start
        ),
    }

    hc.write_json(
        run_dir / "experiment_summary.json",
        summary,
    )

    columns = [
        "configuration",
        "status",
        "maximum_junction_mass_residual_lps",
        "mass_balance_violation_count",
        "unmet_volume_m3",
        "failed_checks",
        "runtime_seconds",
    ]

    available = [
        col for col in columns
        if col in table.columns
    ]

    print("\nCONVERGENCE COMPARISON")

    print(
        table[available].to_string(index=False)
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
    print("Original network inputs unchanged.")


if __name__ == "__main__":
    main()
