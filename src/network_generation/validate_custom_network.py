
"""Hydraulic validation of the independent synthetic network."""

import json
import time

import numpy as np
import pandas as pd
import wntr

from network_config import (
    NETWORK_ID,
    NETWORK_FILE,
    OUTPUT_DIR,
    SIMULATION_DURATION_HOURS,
    REPORT_TIMESTEP_SECONDS,
    REQUIRED_PRESSURE_M,
    DEMAND_TOLERANCE_LPS,
    TANK_LEVEL_TOLERANCE_M,
)


VALIDATION_DIR = OUTPUT_DIR / "baseline_validation"

MASS_BALANCE_TOLERANCE_LPS = 0.001

VELOCITY_SCREENING_THRESHOLD_MPS = 2.0


def load_network():

    if not NETWORK_FILE.exists():
        raise FileNotFoundError(NETWORK_FILE)

    network = wntr.network.WaterNetworkModel(
        str(NETWORK_FILE)
    )

    print("Network loaded:", NETWORK_ID)
    print("Nodes:", network.num_nodes)
    print("Links:", network.num_links)

    return network


def run_simulation(network):

    VALIDATION_DIR.mkdir(
        parents=True,
        exist_ok=True,
    )

    print("\nRunning EPANET 2.2 simulation...")

    start_time = time.perf_counter()

    simulator = wntr.sim.EpanetSimulator(network)

    results = simulator.run_sim(
        file_prefix=str(
            VALIDATION_DIR / "baseline_epanet"
        ),
        version=2.2,
        convergence_error=True,
    )

    elapsed = time.perf_counter() - start_time

    print("Simulation completed.")
    print(f"Execution time: {elapsed:.3f} seconds")

    return results, elapsed


def validate_result_matrices(network, results):

    expected_times = np.arange(
        0,
        SIMULATION_DURATION_HOURS * 3600 + 1,
        REPORT_TIMESTEP_SECONDS,
    )

    required_metrics = [
        (
            results.node,
            "pressure",
            network.node_name_list,
        ),
        (
            results.node,
            "head",
            network.node_name_list,
        ),
        (
            results.node,
            "demand",
            network.node_name_list,
        ),
        (
            results.link,
            "flowrate",
            network.link_name_list,
        ),
        (
            results.link,
            "velocity",
            network.link_name_list,
        ),
        (
            results.link,
            "status",
            network.link_name_list,
        ),
    ]

    for collection, metric, asset_ids in required_metrics:

        frame = collection[metric]

        if not np.array_equal(
            frame.index.to_numpy(),
            expected_times,
        ):
            raise ValueError(
                f"Unexpected timestamps: {metric}"
            )

        if frame.columns.duplicated().any():
            raise ValueError(
                f"Duplicate asset IDs: {metric}"
            )

        if set(frame.columns) != set(asset_ids):
            raise ValueError(
                f"Unexpected asset IDs: {metric}"
            )

        if not np.isfinite(
            frame.to_numpy(dtype=float)
        ).all():
            raise ValueError(
                f"Invalid numerical values: {metric}"
            )

        print(f"Validated matrix: {metric}")

    return expected_times


def to_long(frame, asset_column, value_column):

    return (
        frame.rename_axis("time_seconds")
        .reset_index()
        .melt(
            id_vars="time_seconds",
            var_name=asset_column,
            value_name=value_column,
        )
    )


def add_metadata(frame):

    frame["network_id"] = NETWORK_ID

    frame["scenario_id"] = "custom_baseline"

    frame["time_hours"] = (
        frame["time_seconds"] / 3600
    )

    frame["is_simulated"] = True

    return frame


def analyze_consumer_demand(network, results):

    consumers = pd.read_csv(
        OUTPUT_DIR / "consumer_junctions.csv",
        dtype={"node_id": str},
    )

    consumer_ids = consumers["node_id"].tolist()

    expected = wntr.metrics.expected_demand(
        network,
        start_time=0,
        end_time=network.options.time.duration,
        timestep=REPORT_TIMESTEP_SECONDS,
    )

    expected = (
        expected[consumer_ids]
        .astype(float) * 1000
    )

    delivered = (
        results.node["demand"][consumer_ids]
        .astype(float) * 1000
    )

    pressure = (
        results.node["pressure"][consumer_ids]
        .astype(float)
    )

    if not expected.index.equals(delivered.index):
        raise ValueError(
            "Expected and delivered timestamps differ."
        )

    required_long = to_long(
        expected,
        "node_id",
        "required_demand_lps",
    )

    delivered_long = to_long(
        delivered,
        "node_id",
        "raw_delivered_demand_lps",
    )

    pressure_long = to_long(
        pressure,
        "node_id",
        "pressure_m",
    )

    data = required_long.merge(
        delivered_long,
        on=["time_seconds", "node_id"],
        validate="one_to_one",
    )

    data = data.merge(
        pressure_long,
        on=["time_seconds", "node_id"],
        validate="one_to_one",
    )

    required = data["required_demand_lps"]

    raw = data["raw_delivered_demand_lps"]

    if not np.isfinite(required).all():
        raise ValueError("Invalid expected demand.")

    if (required < 0).any():
        raise ValueError("Negative expected demand.")

    if (
        raw < -DEMAND_TOLERANCE_LPS
    ).any():
        raise ValueError("Negative delivered demand.")

    if (
        raw - required > DEMAND_TOLERANCE_LPS
    ).any():
        raise ValueError(
            "Delivered demand exceeds expected demand."
        )

    effective = np.minimum(
        required,
        raw.clip(lower=0),
    )

    within_tolerance = (
        (required - raw).abs()
        <= DEMAND_TOLERANCE_LPS
    )

    effective = effective.where(
        ~within_tolerance,
        required,
    )

    data["effective_delivered_demand_lps"] = (
        effective
    )

    data["numerical_adjustment_lps"] = (
        effective - raw
    )

    data["unmet_demand_lps"] = (
        required - effective
    )

    data["has_shortage"] = (
        data["unmet_demand_lps"] > 0
    )

    data["low_pressure"] = (
        data["pressure_m"] < REQUIRED_PRESSURE_M
    )

    data["negative_pressure"] = (
        data["pressure_m"] < 0
    )

    data["demand_satisfaction_pct"] = np.where(
        required > DEMAND_TOLERANCE_LPS,
        effective / required.replace(0, np.nan) * 100,
        np.nan,
    )

    data = data.merge(
        consumers[
            ["node_id", "zone_id", "population"]
        ],
        on="node_id",
        validate="many_to_one",
    )

    return add_metadata(data)


def analyze_pipelines(network, results):

    pipe_ids = network.pipe_name_list

    flow = (
        results.link["flowrate"][pipe_ids]
        .astype(float) * 1000
    )

    velocity = (
        results.link["velocity"][pipe_ids]
        .astype(float)
    )

    data = to_long(
        flow,
        "pipe_id",
        "flow_lps",
    )

    data = data.merge(
        to_long(
            velocity,
            "pipe_id",
            "velocity_mps",
        ),
        on=["time_seconds", "pipe_id"],
        validate="one_to_one",
    )

    data["absolute_flow_lps"] = (
        data["flow_lps"].abs()
    )

    data["absolute_velocity_mps"] = (
        data["velocity_mps"].abs()
    )

    data["high_velocity"] = (
        data["absolute_velocity_mps"]
        > VELOCITY_SCREENING_THRESHOLD_MPS
    )

    return add_metadata(data)


def analyze_tanks(network, results):

    records = []

    for tank_id, tank in network.tanks():

        levels = (
            results.node["head"][tank_id]
            .astype(float)
            - tank.elevation
        )

        area = (
            np.pi * tank.diameter ** 2 / 4
        )

        for timestamp, level in levels.items():

            usable_volume = (
                area * (level - tank.min_level)
            )

            usable_capacity = (
                area
                * (tank.max_level - tank.min_level)
            )

            below_minimum = (
                level
                < tank.min_level
                - TANK_LEVEL_TOLERANCE_M
            )

            above_maximum = (
                level
                > tank.max_level
                + TANK_LEVEL_TOLERANCE_M
            )

            records.append({
                "time_seconds": timestamp,
                "tank_id": tank_id,
                "water_level_m": level,
                "minimum_level_m": tank.min_level,
                "maximum_level_m": tank.max_level,
                "usable_volume_m3": usable_volume,
                "usable_capacity_m3": usable_capacity,
                "storage_used_pct": (
                    usable_volume
                    / usable_capacity * 100
                ),
                "below_minimum": below_minimum,
                "above_maximum": above_maximum,
                "level_violation": (
                    below_minimum or above_maximum
                ),
            })

    return add_metadata(
        pd.DataFrame(records)
    )


def analyze_pumps(network, results):

    records = []

    for pump_id, pump in network.pumps():

        flow = (
            results.link["flowrate"][pump_id]
            .astype(float)
        )

        status = results.link["status"][pump_id]

        head_gain = (
            results.node["head"][pump.end_node_name]
            - results.node["head"][pump.start_node_name]
        ).astype(float)

        for timestamp in flow.index:

            records.append({
                "time_seconds": timestamp,
                "pump_id": pump_id,
                "flow_lps": (
                    flow.loc[timestamp] * 1000
                ),
                "head_gain_m": (
                    head_gain.loc[timestamp]
                ),
                "pump_status": status.loc[timestamp],
            })

    return add_metadata(
        pd.DataFrame(records)
    )


def create_hourly_summary(network, results, consumers):

    hourly = (
        consumers.groupby("time_seconds")
        .agg(
            required_demand_lps=(
                "required_demand_lps", "sum"
            ),
            raw_delivered_demand_lps=(
                "raw_delivered_demand_lps", "sum"
            ),
            effective_delivered_demand_lps=(
                "effective_delivered_demand_lps",
                "sum"
            ),
            unmet_demand_lps=(
                "unmet_demand_lps", "sum"
            ),
            minimum_consumer_pressure_m=(
                "pressure_m", "min"
            ),
            maximum_consumer_pressure_m=(
                "pressure_m", "max"
            ),
            average_consumer_pressure_m=(
                "pressure_m", "mean"
            ),
            affected_consumer_nodes=(
                "has_shortage", "sum"
            ),
            low_pressure_nodes=(
                "low_pressure", "sum"
            ),
            negative_pressure_nodes=(
                "negative_pressure", "sum"
            ),
        )
        .reset_index()
        .sort_values("time_seconds")
    )

    demand = (
        results.node["demand"]
        .astype(float) * 1000
    )

    hourly["net_reservoir_supply_lps"] = (
        -demand[network.reservoir_name_list]
        .sum(axis=1)
        .to_numpy()
    )

    hourly["net_tank_supply_lps"] = (
        -demand[network.tank_name_list]
        .sum(axis=1)
        .to_numpy()
    )

    hourly["mass_balance_residual_lps"] = (
        demand.sum(axis=1).to_numpy()
    )

    hourly["interval_seconds"] = (
        hourly["time_seconds"].shift(-1)
        - hourly["time_seconds"]
    ).fillna(0)

    for metric in [
        "required_demand",
        "effective_delivered_demand",
        "unmet_demand",
    ]:

        hourly[f"{metric}_volume_m3"] = (
            hourly[f"{metric}_lps"]
            * hourly["interval_seconds"]
            / 1000
        )

    hourly["demand_satisfaction_pct"] = (
        hourly["effective_delivered_demand_lps"]
        / hourly["required_demand_lps"]
        * 100
    )

    return add_metadata(hourly)


def create_asset_summaries(consumers, pipes, tanks):

    junction_summary = (
        consumers.groupby(
            ["zone_id", "node_id"],
            as_index=False,
        )
        .agg(
            minimum_pressure_m=("pressure_m", "min"),
            average_pressure_m=("pressure_m", "mean"),
            maximum_pressure_m=("pressure_m", "max"),
            maximum_unmet_demand_lps=(
                "unmet_demand_lps", "max"
            ),
            shortage_observations=(
                "has_shortage", "sum"
            ),
            low_pressure_observations=(
                "low_pressure", "sum"
            ),
            negative_pressure_observations=(
                "negative_pressure", "sum"
            ),
        )
    )

    pipe_summary = (
        pipes.groupby("pipe_id", as_index=False)
        .agg(
            maximum_velocity_mps=(
                "absolute_velocity_mps", "max"
            ),
            average_velocity_mps=(
                "absolute_velocity_mps", "mean"
            ),
            maximum_absolute_flow_lps=(
                "absolute_flow_lps", "max"
            ),
            high_velocity_observations=(
                "high_velocity", "sum"
            ),
        )
    )

    tank_summary = (
        tanks.groupby("tank_id", as_index=False)
        .agg(
            minimum_water_level_m=(
                "water_level_m", "min"
            ),
            maximum_water_level_m=(
                "water_level_m", "max"
            ),
            average_water_level_m=(
                "water_level_m", "mean"
            ),
            minimum_usable_volume_m3=(
                "usable_volume_m3", "min"
            ),
            maximum_usable_volume_m3=(
                "usable_volume_m3", "max"
            ),
            level_violations=(
                "level_violation", "sum"
            ),
        )
    )

    return (
        junction_summary,
        pipe_summary,
        tank_summary,
    )


def evaluate_baseline(
    network,
    results,
    consumers,
    pipes,
    tanks,
    pumps,
    hourly,
    elapsed,
):

    required_volume = float(
        hourly["required_demand_volume_m3"].sum()
    )

    delivered_volume = float(
        hourly[
            "effective_delivered_demand_volume_m3"
        ].sum()
    )

    unmet_volume = float(
        hourly["unmet_demand_volume_m3"].sum()
    )

    volume_residual = (
        required_volume
        - delivered_volume
        - unmet_volume
    )

    satisfaction = (
        delivered_volume / required_volume * 100
    )

    max_mass_residual = float(
        hourly["mass_balance_residual_lps"]
        .abs().max()
    )

    all_junction_pressure = (
        results.node["pressure"][
            network.junction_name_list
        ]
    )

    summary = {
        "network_id": NETWORK_ID,
        "scenario_id": "custom_baseline",
        "simulation_completed": True,
        "execution_time_seconds": elapsed,
        "reporting_timestamps": len(hourly),
        "consumer_records": len(consumers),
        "pipeline_records": len(pipes),
        "tank_records": len(tanks),
        "pump_records": len(pumps),
        "required_volume_m3": required_volume,
        "delivered_volume_m3": delivered_volume,
        "unmet_volume_m3": unmet_volume,
        "volume_accounting_residual_m3": (
            volume_residual
        ),
        "demand_satisfaction_pct": satisfaction,
        "peak_required_demand_lps": float(
            hourly["required_demand_lps"].max()
        ),
        "peak_unmet_demand_lps": float(
            hourly["unmet_demand_lps"].max()
        ),
        "minimum_consumer_pressure_m": float(
            consumers["pressure_m"].min()
        ),
        "maximum_consumer_pressure_m": float(
            consumers["pressure_m"].max()
        ),
        "minimum_all_junction_pressure_m": float(
            all_junction_pressure.min().min()
        ),
        "negative_junction_pressure_observations": int(
            (all_junction_pressure < 0)
            .to_numpy().sum()
        ),
        "consumer_shortage_observations": int(
            consumers["has_shortage"].sum()
        ),
        "affected_consumer_nodes": int(
            consumers.loc[
                consumers["has_shortage"],
                "node_id",
            ].nunique()
        ),
        "maximum_pipeline_velocity_mps": float(
            pipes["absolute_velocity_mps"].max()
        ),
        "high_velocity_pipeline_observations": int(
            pipes["high_velocity"].sum()
        ),
        "tank_level_violations": int(
            tanks["level_violation"].sum()
        ),
        "maximum_mass_balance_residual_lps": (
            max_mass_residual
        ),
        "maximum_absolute_numerical_adjustment_lps": (
            float(
                consumers["numerical_adjustment_lps"]
                .abs().max()
            )
        ),
        "is_simulated": True,
    }

    checks = {
        "mass_balance_passed": (
            max_mass_residual
            <= MASS_BALANCE_TOLERANCE_LPS
        ),
        "volume_accounting_passed": (
            abs(volume_residual) <= 1e-6
        ),
        "tank_operating_limits_passed": (
            summary["tank_level_violations"] == 0
        ),
        "no_negative_junction_pressure": (
            summary[
                "negative_junction_pressure_observations"
            ] == 0
        ),
        "no_consumer_shortages": (
            summary[
                "consumer_shortage_observations"
            ] == 0
        ),
    }

    summary["validation_checks"] = checks

    summary["baseline_acceptance_passed"] = (
        all(checks.values())
    )

    summary["limitations"] = [
        "Synthetic infrastructure and demand assumptions.",
        "Hourly left-endpoint volume estimation.",
        "Experimental pressure and velocity thresholds.",
        "Finite source capacities are not enforced.",
        "Pump operating controls are not yet optimized.",
        "No real-world hydraulic calibration.",
    ]

    return summary


def save_results(datasets, summary):

    for filename, frame in datasets.items():

        frame.to_csv(
            VALIDATION_DIR / filename,
            index=False,
        )

        print("Saved:", filename)

    with open(
        VALIDATION_DIR / "validation_summary.json",
        "w",
        encoding="utf-8",
    ) as file:

        json.dump(summary, file, indent=4)

    print("Saved: validation_summary.json")


def main():

    print("=" * 65)
    print("CUSTOM NETWORK BASELINE HYDRAULIC VALIDATION")
    print("=" * 65)

    network = load_network()

    results, elapsed = run_simulation(network)

    validate_result_matrices(network, results)

    consumers = analyze_consumer_demand(
        network, results
    )

    pipes = analyze_pipelines(network, results)

    tanks = analyze_tanks(network, results)

    pumps = analyze_pumps(network, results)

    hourly = create_hourly_summary(
        network, results, consumers
    )

    (
        junction_summary,
        pipe_summary,
        tank_summary,
    ) = create_asset_summaries(
        consumers, pipes, tanks
    )

    summary = evaluate_baseline(
        network,
        results,
        consumers,
        pipes,
        tanks,
        pumps,
        hourly,
        elapsed,
    )

    datasets = {
        "consumer_timeseries.csv": consumers,
        "pipeline_timeseries.csv": pipes,
        "tank_timeseries.csv": tanks,
        "pump_timeseries.csv": pumps,
        "hourly_system_summary.csv": hourly,
        "junction_summary.csv": junction_summary,
        "pipeline_summary.csv": pipe_summary,
        "tank_summary.csv": tank_summary,
    }

    print("\nSAVING RESULTS")

    save_results(datasets, summary)

    print("\nBASELINE HYDRAULIC RESULTS")

    for key, value in summary.items():

        if key not in [
            "validation_checks",
            "limitations",
        ]:
            print(f"{key}: {value}")

    print("\nVALIDATION CHECKS")

    for key, value in (
        summary["validation_checks"].items()
    ):
        print(f"{key}: {value}")

    print("\nLOWEST PRESSURE CONSUMER JUNCTIONS")

    print(
        junction_summary.sort_values(
            "minimum_pressure_m"
        ).head(10).to_string(index=False)
    )

    print("\nHIGHEST VELOCITY PIPELINES")

    print(
        pipe_summary.sort_values(
            "maximum_velocity_mps",
            ascending=False,
        ).head(10).to_string(index=False)
    )

    print("\nTANK STORAGE SUMMARY")

    print(tank_summary.to_string(index=False))

    if summary["baseline_acceptance_passed"]:

        print(
            "\nInitial baseline acceptance checks passed."
        )

    else:

        print(
            "\nBaseline requires hydraulic refinement."
        )

    print("\nHydraulic validation completed.")


if __name__ == "__main__":
    main()
