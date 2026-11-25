from pathlib import Path
import json

import numpy as np
import pandas as pd
import wntr

from inspect_network import load_network


# --------------------------------------------------
# 1. Configuration
# --------------------------------------------------

ROOT_DIR = Path(__file__).resolve().parents[2]

OUTPUT_DIR = (
    ROOT_DIR
    / "data"
    / "processed"
    / "hydraulic_network"
    / "baseline"
)

OUTPUT_DIR.mkdir(parents=True, exist_ok=True)

NETWORK_ID = "net3"
SCENARIO_ID = "baseline_dda"

DATA_SOURCE = "EPANET hydraulic simulation"


# --------------------------------------------------
# 2. Execute baseline simulation
# --------------------------------------------------

def run_simulation(network):

    print("\nRUNNING HYDRAULIC SIMULATION")

    network.options.hydraulic.demand_model = "DDA"

    simulator = wntr.sim.EpanetSimulator(network)

    results = simulator.run_sim(
        file_prefix=str(OUTPUT_DIR / "baseline_epanet"),
        version=2.2,
        convergence_error=True
    )

    print("Hydraulic simulation completed.")

    print(
        "Available node results:",
        list(results.node.keys())
    )

    print(
        "Available link results:",
        list(results.link.keys())
    )

    return results


# --------------------------------------------------
# 3. Validate simulation outputs
# --------------------------------------------------

def validate_results(network, results):

    expected_times = np.arange(
        network.options.time.report_start,
        network.options.time.duration + 1,
        network.options.time.report_timestep
    )

    required_node_results = [
        "pressure",
        "head",
        "demand"
    ]

    required_link_results = [
        "flowrate",
        "velocity",
        "status"
    ]

    checks = {}

    result_groups = [
        (
            "node",
            results.node,
            required_node_results,
            network.node_name_list
        ),
        (
            "link",
            results.link,
            required_link_results,
            network.link_name_list
        )
    ]

    for group, data, metrics, asset_ids in result_groups:

        for metric in metrics:

            if metric not in data:

                raise ValueError(
                    f"Missing result: {group}.{metric}"
                )

            frame = data[metric]

            if not np.array_equal(
                frame.index.to_numpy(),
                expected_times
            ):

                raise ValueError(
                    f"Unexpected timestamps: {metric}"
                )

            if (
                not frame.columns.is_unique
                or set(frame.columns) != set(asset_ids)
            ):

                raise ValueError(
                    f"Asset mismatch: {metric}"
                )

            invalid_values = int(
                (~np.isfinite(
                    frame.to_numpy(dtype=float)
                )).sum()
            )

            checks[f"{group}_{metric}_invalid"] = (
                invalid_values
            )

            if invalid_values:

                raise ValueError(
                    f"Invalid values in {metric}"
                )

    print("\nSIMULATION VALIDATION")

    for name, value in checks.items():

        print(f"{name}: {value}")

    print(
        "Reporting timestamps:",
        len(expected_times)
    )

    print("Simulation validation passed.")

    return checks


# --------------------------------------------------
# 4. Convert result matrices into time series
# --------------------------------------------------

def to_long_format(frame, asset_column, value_column):

    output = (
        frame
        .rename_axis("time_seconds")
        .reset_index()
        .melt(
            id_vars="time_seconds",
            var_name=asset_column,
            value_name=value_column
        )
    )

    output[asset_column] = (
        output[asset_column].astype(str)
    )

    return output


def combine_metrics(
    result_data,
    metric_mapping,
    asset_column
):

    combined = None

    for original_name, output_name in (
        metric_mapping.items()
    ):

        frame = to_long_format(
            result_data[original_name],
            asset_column,
            output_name
        )

        if combined is None:

            combined = frame

        else:

            combined = combined.merge(
                frame,
                on=["time_seconds", asset_column],
                how="inner",
                validate="one_to_one"
            )

    combined.insert(0, "network_id", NETWORK_ID)

    combined.insert(1, "scenario_id", SCENARIO_ID)

    combined["time_hours"] = (
        combined["time_seconds"] / 3600
    )

    combined["data_source"] = DATA_SOURCE

    combined["is_simulated"] = True

    return combined


# --------------------------------------------------
# 5. Extract node measurements
# --------------------------------------------------

def extract_node_results(network, results):

    metrics = {
        "pressure": "pressure_m",
        "head": "head_m",
        "demand": "demand_m3s"
    }

    nodes = combine_metrics(
        results.node,
        metrics,
        "node_id"
    )

    node_types = {
        str(node_id): node.node_type
        for node_id, node in network.nodes()
    }

    nodes["node_type"] = (
        nodes["node_id"].map(node_types)
    )

    nodes["demand_lps"] = (
        nodes["demand_m3s"] * 1000
    )

    nodes = nodes.sort_values(
        ["time_seconds", "node_id"]
    ).reset_index(drop=True)

    print("\nNODE MEASUREMENTS")

    print("Total records:", len(nodes))

    return nodes


# --------------------------------------------------
# 6. Extract link measurements
# --------------------------------------------------

def extract_link_results(network, results):

    metrics = {
        "flowrate": "flow_m3s",
        "velocity": "velocity_mps",
        "status": "link_status"
    }

    links = combine_metrics(
        results.link,
        metrics,
        "link_id"
    )

    link_types = {
        str(link_id): link.link_type
        for link_id, link in network.links()
    }

    links["link_type"] = (
        links["link_id"].map(link_types)
    )

    links["flow_lps"] = (
        links["flow_m3s"] * 1000
    )

    links["absolute_flow_lps"] = (
        links["flow_lps"].abs()
    )

    # Velocity is meaningful for physical pipes.
    links.loc[
        links["link_type"] != "Pipe",
        "velocity_mps"
    ] = np.nan

    links = links.sort_values(
        ["time_seconds", "link_id"]
    ).reset_index(drop=True)

    print("\nLINK MEASUREMENTS")

    print("Total records:", len(links))

    return links


# --------------------------------------------------
# 7. Extract tank water levels
# --------------------------------------------------

def extract_tank_results(network, nodes):

    tanks = nodes[
        nodes["node_type"] == "Tank"
    ].copy()

    elevations = {
        str(tank_id): tank.elevation
        for tank_id, tank in network.tanks()
    }

    minimum_levels = {
        str(tank_id): tank.min_level
        for tank_id, tank in network.tanks()
    }

    maximum_levels = {
        str(tank_id): tank.max_level
        for tank_id, tank in network.tanks()
    }

    tanks["elevation_m"] = (
        tanks["node_id"].map(elevations)
    )

    tanks["water_level_m"] = (
        tanks["head_m"] - tanks["elevation_m"]
    )

    tanks["minimum_level_m"] = (
        tanks["node_id"].map(minimum_levels)
    )

    tanks["maximum_level_m"] = (
        tanks["node_id"].map(maximum_levels)
    )

    tanks["level_below_minimum"] = (
        tanks["water_level_m"]
        < tanks["minimum_level_m"] - 0.001
    )

    tanks["level_above_maximum"] = (
        tanks["water_level_m"]
        > tanks["maximum_level_m"] + 0.001
    )

    print("\nTANK MEASUREMENTS")

    print("Total records:", len(tanks))

    return tanks


# --------------------------------------------------
# 8. Create hourly system summary
# --------------------------------------------------

def create_hourly_summary(nodes, links):

    junctions = nodes[
        nodes["node_type"] == "Junction"
    ].copy()

    reservoirs = nodes[
        nodes["node_type"] == "Reservoir"
    ].copy()

    tanks = nodes[
        nodes["node_type"] == "Tank"
    ].copy()

    pipes = links[
        links["link_type"] == "Pipe"
    ].copy()

    junctions["negative_pressure"] = (
        junctions["pressure_m"] < 0
    )

    summary = junctions.groupby(
        "time_seconds",
        as_index=False
    ).agg(
        minimum_pressure_m=("pressure_m", "min"),
        maximum_pressure_m=("pressure_m", "max"),
        average_pressure_m=("pressure_m", "mean"),
        junction_demand_lps=("demand_lps", "sum"),
        negative_pressure_nodes=(
            "negative_pressure", "sum"
        )
    )

    reservoir_supply = (
        reservoirs.groupby("time_seconds")[
            "demand_lps"
        ].sum() * -1
    ).rename("net_reservoir_supply_lps")

    tank_supply = (
        tanks.groupby("time_seconds")[
            "demand_lps"
        ].sum() * -1
    ).rename("net_tank_supply_lps")

    pipe_summary = pipes.groupby(
        "time_seconds"
    ).agg(
        maximum_absolute_pipe_flow_lps=(
            "absolute_flow_lps", "max"
        ),
        maximum_pipe_velocity_mps=(
            "velocity_mps", "max"
        )
    )

    summary = summary.merge(
        reservoir_supply.reset_index(),
        on="time_seconds",
        validate="one_to_one"
    )

    summary = summary.merge(
        tank_supply.reset_index(),
        on="time_seconds",
        validate="one_to_one"
    )

    summary = summary.merge(
        pipe_summary.reset_index(),
        on="time_seconds",
        validate="one_to_one"
    )

    summary["time_hours"] = (
        summary["time_seconds"] / 3600
    )

    summary["net_supply_lps"] = (
        summary["net_reservoir_supply_lps"]
        + summary["net_tank_supply_lps"]
    )

    summary["mass_balance_residual_lps"] = (
        summary["net_supply_lps"]
        - summary["junction_demand_lps"]
    )

    summary["scenario_id"] = SCENARIO_ID

    return summary


# --------------------------------------------------
# 9. Create asset-level summaries
# --------------------------------------------------

def create_asset_summaries(nodes, links):

    junctions = nodes[
        nodes["node_type"] == "Junction"
    ].copy()

    junctions["negative_pressure"] = (
        junctions["pressure_m"] < 0
    )

    node_summary = junctions.groupby(
        "node_id",
        as_index=False
    ).agg(
        minimum_pressure_m=("pressure_m", "min"),
        maximum_pressure_m=("pressure_m", "max"),
        average_pressure_m=("pressure_m", "mean"),
        average_demand_lps=("demand_lps", "mean"),
        negative_pressure_observations=(
            "negative_pressure", "sum"
        )
    )

    pipes = links[
        links["link_type"] == "Pipe"
    ].copy()

    pipe_summary = pipes.groupby(
        "link_id",
        as_index=False
    ).agg(
        average_absolute_flow_lps=(
            "absolute_flow_lps", "mean"
        ),
        maximum_absolute_flow_lps=(
            "absolute_flow_lps", "max"
        ),
        average_velocity_mps=(
            "velocity_mps", "mean"
        ),
        maximum_velocity_mps=(
            "velocity_mps", "max"
        )
    )

    return node_summary, pipe_summary


# --------------------------------------------------
# 10. Main execution
# --------------------------------------------------

def main():

    print("=" * 60)
    print("BASELINE HYDRAULIC SIMULATION")
    print("=" * 60)

    network = load_network()

    results = run_simulation(network)

    validation = validate_results(
        network,
        results
    )

    nodes = extract_node_results(
        network,
        results
    )

    links = extract_link_results(
        network,
        results
    )

    tanks = extract_tank_results(
        network,
        nodes
    )

    hourly = create_hourly_summary(
        nodes,
        links
    )

    node_summary, pipe_summary = (
        create_asset_summaries(nodes, links)
    )

    outputs = {
        "node_timeseries.csv": nodes,
        "link_timeseries.csv": links,
        "tank_timeseries.csv": tanks,
        "hourly_system_summary.csv": hourly,
        "junction_summary.csv": node_summary,
        "pipe_summary.csv": pipe_summary
    }

    for filename, frame in outputs.items():

        frame.to_csv(
            OUTPUT_DIR / filename,
            index=False
        )

    metadata = {
        "network_id": NETWORK_ID,
        "scenario_id": SCENARIO_ID,
        "simulation_engine": "EPANET 2.2",
        "wntr_version": wntr.__version__,
        "demand_model": "DDA",
        "duration_hours": float(
            network.options.time.duration / 3600
        ),
        "report_timestep_seconds": int(
            network.options.time.report_timestep
        ),
        "reporting_timestamps": len(hourly),
        "node_records": len(nodes),
        "link_records": len(links),
        "tank_records": len(tanks),
        "minimum_junction_pressure_m": float(
            hourly["minimum_pressure_m"].min()
        ),
        "maximum_junction_pressure_m": float(
            hourly["maximum_pressure_m"].max()
        ),
        "maximum_junction_demand_lps": float(
            hourly["junction_demand_lps"].max()
        ),
        "maximum_absolute_mass_balance_residual_lps":
            float(
                hourly[
                    "mass_balance_residual_lps"
                ].abs().max()
            ),
        "negative_pressure_observations": int(
            hourly["negative_pressure_nodes"].sum()
        ),
        "tank_below_minimum_observations": int(
            tanks["level_below_minimum"].sum()
        ),
        "tank_above_maximum_observations": int(
            tanks["level_above_maximum"].sum()
        ),
        "validation": validation,
        "is_simulated": True,
        "limitations": [
            "Benchmark network, not actual Telangana assets.",
            "DDA assumes prescribed demand is delivered.",
            "Simulation results are not measured sensor data.",
            "Structural connectivity is not hydraulic feasibility."
        ]
    }

    metadata_path = (
        OUTPUT_DIR / "simulation_metadata.json"
    )

    metadata_path.write_text(
        json.dumps(
            metadata,
            indent=4,
            allow_nan=False
        ),
        encoding="utf-8"
    )

    print("\nBASELINE SIMULATION SUMMARY")

    print(json.dumps(metadata, indent=4))

    print("\nHOURLY SYSTEM SAMPLE")

    print(hourly.head(5).to_string(index=False))

    print("\nLOWEST PRESSURE JUNCTIONS")

    print(
        node_summary.sort_values(
            "minimum_pressure_m"
        ).head(10).to_string(index=False)
    )

    print("\nHIGHEST VELOCITY PIPES")

    print(
        pipe_summary.sort_values(
            "maximum_velocity_mps",
            ascending=False
        ).head(10).to_string(index=False)
    )

    print("\nSAVED OUTPUTS")

    for filename in outputs:

        print(OUTPUT_DIR / filename)

    print(metadata_path)

    print("\nBaseline hydraulic simulation completed.")


if __name__ == "__main__":

    main()