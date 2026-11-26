
from pathlib import Path
import json

import numpy as np
import pandas as pd
import wntr

from inspect_network import load_network

from run_baseline_simulation import (
    validate_results
)

from run_pressure_driven_simulation import (
    load_reference_demand,
    to_long,
    extract_junction_results,
    calculate_shortages,
    create_hourly_summary,
    add_interval_volumes,
    create_junction_summary,
    check_hydraulics,
    evaluate_scenario,
    DEMAND_TOLERANCE_LPS
)


# --------------------------------------------------
# 1. Configuration
# --------------------------------------------------

ROOT_DIR = Path(__file__).resolve().parents[2]

NETWORK_DIR = (
    ROOT_DIR / "data" / "processed"
    / "hydraulic_network"
)

OUTPUT_DIR = NETWORK_DIR / "demand_stress"

OUTPUT_DIR.mkdir(
    parents=True,
    exist_ok=True
)

NETWORK_ID = "net3"

REQUIRED_PRESSURE = 25

MINIMUM_PRESSURE = 0.0

PRESSURE_EXPONENT = 0.5

SCENARIOS = [
    ("normal", 1.00),
    ("mild", 1.10),
    ("moderate", 1.25),
    ("high", 1.50),
    ("severe", 1.75),
    ("extreme", 2.00)
]


# --------------------------------------------------
# 2. Calculate prescribed demand
# --------------------------------------------------

def calculate_expected_demand(network):

    expected = wntr.metrics.expected_demand(
        network,
        start_time=network.options.time.report_start,
        end_time=network.options.time.duration,
        timestep=network.options.time.report_timestep
    )

    expected = expected.astype(float)

    expected_times = np.arange(
        network.options.time.report_start,
        network.options.time.duration + 1,
        network.options.time.report_timestep
    )

    if not np.array_equal(
        expected.index.to_numpy(),
        expected_times
    ):
        raise ValueError(
            "Unexpected demand timestamps."
        )

    if set(expected.columns) != set(
        network.junction_name_list
    ):
        raise ValueError(
            "Expected demand junction mismatch."
        )

    if not np.isfinite(
        expected.to_numpy()
    ).all():
        raise ValueError(
            "Invalid expected demand values."
        )

    if (expected.to_numpy() < 0).any():
        raise ValueError(
            "Negative expected demand detected."
        )

    expected.index = expected.index.astype(int)

    reference = to_long(
        expected,
        "required_demand_m3s"
    )

    reference["required_demand_lps"] = (
        reference["required_demand_m3s"]
        * 1000
    )

    return reference


# --------------------------------------------------
# 3. Verify expected demand against baseline
# --------------------------------------------------

def validate_expected_demand():

    network = load_network()

    expected = calculate_expected_demand(
        network
    )

    baseline = load_reference_demand()

    baseline = baseline.rename(
        columns={
            "required_demand_lps":
                "dda_required_demand_lps"
        }
    )

    comparison = expected.merge(
        baseline[
            [
                "time_seconds",
                "node_id",
                "dda_required_demand_lps"
            ]
        ],
        on=["time_seconds", "node_id"],
        how="outer",
        validate="one_to_one",
        indicator=True
    )

    if not comparison["_merge"].eq("both").all():
        raise ValueError(
            "Expected demand and baseline "
            "records do not match."
        )

    comparison = comparison.drop(
        columns="_merge"
    )

    comparison["absolute_difference_lps"] = (
        comparison["required_demand_lps"]
        - comparison["dda_required_demand_lps"]
    ).abs()

    maximum_difference = float(
        comparison[
            "absolute_difference_lps"
        ].max()
    )

    print("\nEXPECTED DEMAND VALIDATION")

    print("Compared records:", len(comparison))

    print(
        "Maximum absolute difference (L/s):",
        maximum_difference
    )

    if maximum_difference > DEMAND_TOLERANCE_LPS:
        raise ValueError(
            "Expected demand differs from "
            "baseline beyond numerical tolerance."
        )

    comparison.to_csv(
        OUTPUT_DIR
        / "expected_demand_validation.csv",
        index=False
    )

    print("Expected demand validation passed.")

    return expected


# --------------------------------------------------
# 4. Configure a stress scenario
# --------------------------------------------------

def configure_network(multiplier):

    network = load_network()

    hydraulic = network.options.hydraulic

    original_multiplier = float(
        hydraulic.demand_multiplier
    )

    hydraulic.demand_multiplier = (
        original_multiplier * multiplier
    )

    hydraulic.demand_model = "PDA"

    hydraulic.minimum_pressure = (
        MINIMUM_PRESSURE
    )

    hydraulic.required_pressure = float(
        REQUIRED_PRESSURE
    )

    hydraulic.pressure_exponent = (
        PRESSURE_EXPONENT
    )

    return network


# --------------------------------------------------
# 5. Verify scenario demand scaling
# --------------------------------------------------

def validate_demand_scaling(
    normal_reference,
    scenario_reference,
    multiplier
):

    normal = normal_reference[
        [
            "time_seconds",
            "node_id",
            "required_demand_lps"
        ]
    ].rename(
        columns={
            "required_demand_lps":
                "normal_demand_lps"
        }
    )

    comparison = scenario_reference.merge(
        normal,
        on=["time_seconds", "node_id"],
        how="outer",
        validate="one_to_one",
        indicator=True
    )

    if not comparison["_merge"].eq("both").all():
        raise ValueError(
            "Demand scaling records do not match."
        )

    expected_scaled = (
        comparison["normal_demand_lps"]
        * multiplier
    )

    actual_scaled = comparison[
        "required_demand_lps"
    ]

    if not np.allclose(
        actual_scaled,
        expected_scaled,
        rtol=1e-9,
        atol=1e-8
    ):
        raise ValueError(
            "Demand multiplier was not "
            "applied correctly."
        )

    print("Demand scaling validation passed.")


# --------------------------------------------------
# 6. Run hydraulic simulation
# --------------------------------------------------

def run_simulation(network, scenario_dir):

    simulator = wntr.sim.EpanetSimulator(
        network
    )

    results = simulator.run_sim(
        file_prefix=str(
            scenario_dir / "simulation"
        ),
        version=2.2,
        convergence_error=True
    )

    validate_results(network, results)

    return results


# --------------------------------------------------
# 7. Extract reservoir and tank supply
# --------------------------------------------------

def extract_supply_summary(network, results):

    demand = results.node["demand"].astype(float)

    reservoirs = network.reservoir_name_list

    tanks = network.tank_name_list

    supply = pd.DataFrame({
        "time_seconds": demand.index.astype(int),

        "net_reservoir_supply_lps":
            -demand[reservoirs].sum(axis=1)
            .to_numpy() * 1000,

        "net_tank_supply_lps":
            -demand[tanks].sum(axis=1)
            .to_numpy() * 1000
    })

    supply["net_system_supply_lps"] = (
        supply["net_reservoir_supply_lps"]
        + supply["net_tank_supply_lps"]
    )

    return supply


# --------------------------------------------------
# 8. Extract tank water levels
# --------------------------------------------------

def extract_tank_levels(network, results):

    records = []

    for tank_id, tank in network.tanks():

        levels = (
            results.node["head"][tank_id]
            .astype(float)
            - tank.elevation
        )

        frame = pd.DataFrame({
            "time_seconds": levels.index.astype(int),

            "tank_id": tank_id,

            "water_level_m": levels.to_numpy(),

            "minimum_level_m": tank.min_level,

            "maximum_level_m": tank.max_level
        })

        frame["storage_range_used_pct"] = (
            (
                frame["water_level_m"]
                - tank.min_level
            )
            / (tank.max_level - tank.min_level)
            * 100
        )

        records.append(frame)

    return pd.concat(
        records,
        ignore_index=True
    )


# --------------------------------------------------
# 9. Extract pipeline hydraulic results
# --------------------------------------------------

def extract_pipe_results(network, results):

    pipe_ids = network.pipe_name_list

    flow = to_long(
        results.link["flowrate"][pipe_ids],
        "flow_m3s"
    ).rename(
        columns={"node_id": "pipe_id"}
    )

    velocity = to_long(
        results.link["velocity"][pipe_ids],
        "velocity_mps"
    ).rename(
        columns={"node_id": "pipe_id"}
    )

    status = to_long(
        results.link["status"][pipe_ids],
        "link_status"
    ).rename(
        columns={"node_id": "pipe_id"}
    )

    pipes = flow.merge(
        velocity,
        on=["time_seconds", "pipe_id"],
        validate="one_to_one"
    ).merge(
        status,
        on=["time_seconds", "pipe_id"],
        validate="one_to_one"
    )

    pipes["flow_lps"] = (
        pipes["flow_m3s"].astype(float)
        * 1000
    )

    pipes["absolute_flow_lps"] = (
        pipes["flow_lps"].abs()
    )

    pipes["absolute_velocity_mps"] = (
        pipes["velocity_mps"].abs()
    )

    return pipes


# --------------------------------------------------
# 10. Add scenario identification
# --------------------------------------------------

def add_scenario_metadata(
    frame, scenario_id, multiplier
):

    frame = frame.copy()

    frame["network_id"] = NETWORK_ID

    frame["scenario_id"] = scenario_id

    frame["demand_multiplier"] = multiplier

    frame["demand_increase_pct"] = round(
        (multiplier - 1) * 100,
        6
    )

    frame["required_pressure_m"] = (
        REQUIRED_PRESSURE
    )

    frame["is_simulated"] = True

    if "time_seconds" in frame.columns:

        frame["time_hours"] = (
            frame["time_seconds"] / 3600
        )

    return frame


# --------------------------------------------------
# 11. Execute one stress scenario
# --------------------------------------------------

def execute_scenario(
    scenario_name,
    multiplier,
    normal_reference
):

    scenario_id = f"stress_{scenario_name}"

    scenario_dir = OUTPUT_DIR / scenario_id

    scenario_dir.mkdir(
        parents=True,
        exist_ok=True
    )

    print("\n" + "=" * 60)

    print("RUNNING SCENARIO:", scenario_id)

    print("Demand multiplier:", multiplier)

    print(
        "Demand increase (%):",
        round((multiplier - 1) * 100, 2)
    )

    network = configure_network(multiplier)

    reference = calculate_expected_demand(
        network
    )

    validate_demand_scaling(
        normal_reference,
        reference,
        multiplier
    )

    results = run_simulation(
        network,
        scenario_dir
    )

    delivered = extract_junction_results(
        network,
        results
    )

    # Use double precision for demand accounting.

    delivered["delivered_demand_lps"] = (
        delivered["delivered_demand_m3s"]
        .astype(float) * 1000
    )

    data = calculate_shortages(
        reference,
        delivered,
        REQUIRED_PRESSURE
    )

    data = add_scenario_metadata(
        data,
        scenario_id,
        multiplier
    )

    hourly = create_hourly_summary(data)

    hourly = add_interval_volumes(hourly)

    supply = extract_supply_summary(
        network,
        results
    )

    hourly = hourly.merge(
        supply,
        on="time_seconds",
        validate="one_to_one"
    )

    hourly = add_scenario_metadata(
        hourly,
        scenario_id,
        multiplier
    )

    junction_summary = create_junction_summary(
        data
    )

    junction_summary = add_scenario_metadata(
        junction_summary,
        scenario_id,
        multiplier
    )

    tanks = extract_tank_levels(
        network,
        results
    )

    tanks = add_scenario_metadata(
        tanks,
        scenario_id,
        multiplier
    )

    pipes = extract_pipe_results(
        network,
        results
    )

    pipes = add_scenario_metadata(
        pipes,
        scenario_id,
        multiplier
    )

    hydraulic_checks = check_hydraulics(
        network,
        results
    )

    summary = evaluate_scenario(
        data,
        hourly,
        REQUIRED_PRESSURE,
        hydraulic_checks
    )

    summary["scenario_id"] = scenario_id

    summary["network_id"] = NETWORK_ID

    summary["demand_multiplier"] = multiplier

    summary["demand_increase_pct"] = round(
        (multiplier - 1) * 100,
        6
    )

    summary["peak_required_demand_lps"] = float(
        hourly["required_demand_lps"].max()
    )

    summary["peak_delivered_demand_lps"] = float(
        hourly[
            "effective_delivered_demand_lps"
        ].max()
    )

    summary["maximum_pipe_velocity_mps"] = float(
        pipes["absolute_velocity_mps"].max()
    )

    summary["maximum_reservoir_supply_lps"] = float(
        hourly["net_reservoir_supply_lps"].max()
    )

    summary["minimum_tank_level_m"] = float(
        tanks["water_level_m"].min()
    )

    summary["is_simulated"] = True

    # Save scenario results.

    outputs = {
        "junction_timeseries.csv": data,

        "hourly_system_summary.csv": hourly,

        "junction_shortage_summary.csv":
            junction_summary,

        "tank_timeseries.csv": tanks,

        "pipe_timeseries.csv": pipes
    }

    for filename, frame in outputs.items():

        frame.to_csv(
            scenario_dir / filename,
            index=False
        )

    (scenario_dir / "scenario_summary.json").write_text(
        json.dumps(summary, indent=4),
        encoding="utf-8"
    )

    print("\nSCENARIO SUMMARY")

    print(json.dumps(summary, indent=4))

    return summary


# --------------------------------------------------
# 12. Main execution
# --------------------------------------------------

def main():

    print("=" * 60)

    print("HYDRAULIC DEMAND STRESS ANALYSIS")

    print("=" * 60)

    normal_reference = validate_expected_demand()

    summaries = []

    failures = []

    for scenario_name, multiplier in SCENARIOS:

        try:

            summary = execute_scenario(
                scenario_name,
                multiplier,
                normal_reference
            )

            summaries.append(summary)

        except Exception as error:

            failure = {
                "scenario_id":
                    f"stress_{scenario_name}",

                "demand_multiplier":
                    multiplier,

                "error_type":
                    type(error).__name__,

                "error_message":
                    str(error)
            }

            failures.append(failure)

            print("\nSCENARIO FAILED")

            print(json.dumps(failure, indent=4))

    # Preserve failed scenarios for investigation.

    (OUTPUT_DIR / "failed_scenarios.json").write_text(
        json.dumps(failures, indent=4),
        encoding="utf-8"
    )

    if not summaries:

        raise RuntimeError(
            "No demand stress scenario completed."
        )

    comparison = pd.DataFrame(summaries)

    comparison.to_csv(
        OUTPUT_DIR / "scenario_comparison.csv",
        index=False
    )

    metadata = {
        "network_id": NETWORK_ID,

        "simulation_engine": "EPANET 2.2",

        "wntr_version": wntr.__version__,

        "demand_model": "PDA",

        "required_pressure_m": REQUIRED_PRESSURE,

        "minimum_pressure_m": MINIMUM_PRESSURE,

        "pressure_exponent": PRESSURE_EXPONENT,

        "demand_tolerance_lps":
            DEMAND_TOLERANCE_LPS,

        "reference_demand_method":
            "WNTR expected demand",

        "demand_multipliers": [
            multiplier
            for _, multiplier in SCENARIOS
        ],

        "completed_scenarios": len(summaries),

        "failed_scenarios": len(failures),

        "is_simulated": True,

        "limitations": [
            "Demand increases are hypothetical.",

            "Pressure thresholds are experimental.",

            "Volumes use hourly reporting intervals.",

            "Numerical tolerance is used for "
            "effective demand accounting.",

            "Benchmark network does not represent "
            "actual Telangana infrastructure.",

            "A failed simulation does not by itself "
            "prove physical network infeasibility."
        ]
    }

    (OUTPUT_DIR / "experiment_metadata.json").write_text(
        json.dumps(metadata, indent=4),
        encoding="utf-8"
    )

    print("\nFINAL DEMAND STRESS COMPARISON")

    columns = [
        "scenario_id",
        "demand_multiplier",
        "peak_required_demand_lps",
        "affected_consumer_nodes",
        "estimated_unmet_volume_m3",
        "volume_weighted_satisfaction_pct",
        "minimum_junction_pressure_m",
        "maximum_pipe_velocity_mps",
        "tank_level_violations"
    ]

    print(
        comparison[columns].to_string(
            index=False
        )
    )

    print("\nEXECUTION SUMMARY")

    print("Completed scenarios:", len(summaries))

    print("Failed scenarios:", len(failures))

    print("\nOUTPUT DIRECTORY")

    print(OUTPUT_DIR)

    if failures:

        print(
            "\nDemand stress analysis completed "
            "with scenario failures. "
            "Review failed_scenarios.json."
        )

    else:

        print(
            "\nDemand stress analysis "
            "completed successfully."
        )


if __name__ == "__main__":

    main()
