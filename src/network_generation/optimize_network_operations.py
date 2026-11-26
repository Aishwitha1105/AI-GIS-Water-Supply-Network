
"""Evaluate alternative pumping and storage strategies."""

import json
import time
import traceback
from functools import reduce

import numpy as np
import pandas as pd
import wntr

from wntr.network.base import LinkStatus

from wntr.network.controls import (
    ControlAction,
    ValueCondition,
    AndCondition,
    OrCondition,
    Rule,
)

from network_config import (
    NETWORK_ID,
    NETWORK_FILE,
    OUTPUT_DIR,
    REQUIRED_PRESSURE_M,
    DEMAND_TOLERANCE_LPS,
    TANK_LEVEL_TOLERANCE_M,
)

from validate_custom_network import (
    to_long,
    analyze_pipelines,
    analyze_tanks,
    analyze_pumps,
    create_asset_summaries,
)


# ==================================================
# EXPERIMENT CONFIGURATION
# ==================================================

EXPERIMENT_DIR = (
    OUTPUT_DIR / "operational_optimization"
)

DURATION_HOURS = 168

HYDRAULIC_TIMESTEP = 900
REPORT_TIMESTEP = 900
PATTERN_TIMESTEP = 3600
RULE_TIMESTEP = 300

WATER_DENSITY = 1000.0
GRAVITY = 9.81

PUMP_EFFICIENCY = 0.75

MASS_BALANCE_TOLERANCE_LPS = 0.001

STORAGE_COMPARISON_TOLERANCE_PCT = 1.0

SCENARIOS = [
    {
        "scenario_id": "S0_baseline",
        "pump_speed": 1.00,
        "storage_control": False,
    },
    {
        "scenario_id": "S1_speed_95",
        "pump_speed": 0.95,
        "storage_control": False,
    },
    {
        "scenario_id": "S2_speed_90",
        "pump_speed": 0.90,
        "storage_control": False,
    },
    {
        "scenario_id": "S3_speed_85",
        "pump_speed": 0.85,
        "storage_control": False,
    },
    {
        "scenario_id": "S4_storage_30_85",
        "pump_speed": 1.00,
        "storage_control": True,
        "lower_storage_pct": 30.0,
        "upper_storage_pct": 85.0,
    },
    {
        "scenario_id": "S5_storage_40_80",
        "pump_speed": 1.00,
        "storage_control": True,
        "lower_storage_pct": 40.0,
        "upper_storage_pct": 80.0,
    },
]


# ==================================================
# NETWORK CONFIGURATION
# ==================================================

def load_network():

    if not NETWORK_FILE.exists():
        raise FileNotFoundError(NETWORK_FILE)

    network = wntr.network.WaterNetworkModel(
        str(NETWORK_FILE)
    )

    network.options.time.duration = (
        DURATION_HOURS * 3600
    )

    network.options.time.hydraulic_timestep = (
        HYDRAULIC_TIMESTEP
    )

    network.options.time.report_timestep = (
        REPORT_TIMESTEP
    )

    network.options.time.pattern_timestep = (
        PATTERN_TIMESTEP
    )

    network.options.time.rule_timestep = (
        RULE_TIMESTEP
    )

    network.options.time.report_start = 0

    network.options.hydraulic.demand_model = "PDA"

    network.options.hydraulic.required_pressure = (
        REQUIRED_PRESSURE_M
    )

    return network


def configure_pump_speeds(network, speed):

    if not 0 < speed <= 1:
        raise ValueError("Invalid pump speed.")

    for pump_id, pump in network.pumps():

        pump.base_speed = float(speed)

        pump.initial_status = LinkStatus.Open

        print(
            f"{pump_id}: speed={speed:.2f}"
        )


# ==================================================
# STORAGE-RESPONSIVE PUMP CONTROLS
# ==================================================

def add_storage_controls(
    network,
    lower_pct,
    upper_pct,
):

    if not 0 < lower_pct < upper_pct < 100:
        raise ValueError(
            "Invalid storage control thresholds."
        )

    lower_conditions = []
    upper_conditions = []

    for tank_id, tank in network.tanks():

        operating_range = (
            tank.max_level - tank.min_level
        )

        lower_level = (
            tank.min_level
            + operating_range * lower_pct / 100
        )

        upper_level = (
            tank.min_level
            + operating_range * upper_pct / 100
        )

        lower_conditions.append(
            ValueCondition(
                tank,
                "level",
                "<=",
                lower_level,
            )
        )

        upper_conditions.append(
            ValueCondition(
                tank,
                "level",
                ">=",
                upper_level,
            )
        )

        print(
            f"{tank_id}: "
            f"lower={lower_level:.2f} m, "
            f"upper={upper_level:.2f} m"
        )

    # Open pumps when ANY tank is low.
    open_condition = reduce(
        OrCondition,
        lower_conditions,
    )

    # Close pumps when ALL tanks are high.
    close_condition = reduce(
        AndCondition,
        upper_conditions,
    )

    open_actions = []
    close_actions = []

    for pump_id, pump in network.pumps():

        open_actions.append(
            ControlAction(
                pump,
                "status",
                LinkStatus.Open,
            )
        )

        close_actions.append(
            ControlAction(
                pump,
                "status",
                LinkStatus.Closed,
            )
        )

    open_rule = Rule(
        open_condition,
        open_actions,
        name="storage_pumps_open",
    )

    close_rule = Rule(
        close_condition,
        close_actions,
        name="storage_pumps_close",
    )

    network.add_control(
        "storage_pumps_open",
        open_rule,
    )

    network.add_control(
        "storage_pumps_close",
        close_rule,
    )

    print(
        "Storage controls installed:",
        network.control_name_list,
    )


def configure_scenario(scenario):

    network = load_network()

    configure_pump_speeds(
        network,
        scenario["pump_speed"],
    )

    if scenario["storage_control"]:

        add_storage_controls(
            network,
            scenario["lower_storage_pct"],
            scenario["upper_storage_pct"],
        )

    return network


# ==================================================
# HYDRAULIC SIMULATION
# ==================================================

def run_simulation(network, scenario_dir):

    start = time.perf_counter()

    simulator = wntr.sim.EpanetSimulator(
        network
    )

    results = simulator.run_sim(
        file_prefix=str(
            scenario_dir / "simulation"
        ),
        version=2.2,
        convergence_error=True,
    )

    elapsed = time.perf_counter() - start

    return results, elapsed


def validate_results(network, results):

    expected_times = np.arange(
        0,
        DURATION_HOURS * 3600 + 1,
        REPORT_TIMESTEP,
    )

    metrics = [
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

    for collection, metric, asset_ids in metrics:

        frame = collection[metric]

        if not np.array_equal(
            frame.index.to_numpy(),
            expected_times,
        ):
            raise ValueError(
                f"Invalid timestamps: {metric}"
            )

        if frame.columns.duplicated().any():
            raise ValueError(
                f"Duplicate assets: {metric}"
            )

        if set(frame.columns) != set(asset_ids):
            raise ValueError(
                f"Asset mismatch: {metric}"
            )

        if not np.isfinite(
            frame.to_numpy(dtype=float)
        ).all():
            raise ValueError(
                f"Invalid values: {metric}"
            )

    print(
        "All six hydraulic matrices validated."
    )


# ==================================================
# METADATA AND INTERVAL ACCOUNTING
# ==================================================

def add_metadata(frame, scenario):

    frame["network_id"] = NETWORK_ID

    frame["scenario_id"] = (
        scenario["scenario_id"]
    )

    frame["pump_speed"] = (
        scenario["pump_speed"]
    )

    frame["storage_control"] = (
        scenario["storage_control"]
    )

    frame["time_hours"] = (
        frame["time_seconds"] / 3600
    )

    frame["is_simulated"] = True

    return frame


def add_intervals(frame):

    duration_seconds = (
        DURATION_HOURS * 3600
    )

    frame["interval_seconds"] = np.minimum(
        REPORT_TIMESTEP,
        duration_seconds - frame["time_seconds"],
    ).clip(lower=0)

    return frame


# ==================================================
# CONSUMER DEMAND ACCOUNTING
# ==================================================

def analyze_consumers(network, results, scenario):

    assets = pd.read_csv(
        OUTPUT_DIR / "consumer_junctions.csv",
        dtype={"node_id": str},
    )

    consumer_ids = assets["node_id"].tolist()

    expected = wntr.metrics.expected_demand(
        network,
        start_time=0,
        end_time=DURATION_HOURS * 3600,
        timestep=REPORT_TIMESTEP,
    )

    expected = (
        expected[consumer_ids].astype(float)
        * 1000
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
            "Demand timestamp mismatch."
        )

    data = to_long(
        expected,
        "node_id",
        "required_demand_lps",
    )

    data = data.merge(
        to_long(
            delivered,
            "node_id",
            "raw_delivered_demand_lps",
        ),
        on=["time_seconds", "node_id"],
        validate="one_to_one",
    )

    data = data.merge(
        to_long(
            pressure,
            "node_id",
            "pressure_m",
        ),
        on=["time_seconds", "node_id"],
        validate="one_to_one",
    )

    required = data["required_demand_lps"]

    raw = data["raw_delivered_demand_lps"]

    if not np.isfinite(required).all():
        raise ValueError(
            "Invalid expected demand."
        )

    if (required < 0).any():
        raise ValueError(
            "Negative required demand."
        )

    if (
        raw < -DEMAND_TOLERANCE_LPS
    ).any():
        raise ValueError(
            "Negative delivered demand."
        )

    if (
        raw - required > DEMAND_TOLERANCE_LPS
    ).any():
        raise ValueError(
            "Delivered demand exceeds requirement."
        )

    effective = np.minimum(
        required,
        raw.clip(lower=0),
    )

    effective = effective.where(
        (required - raw).abs()
        > DEMAND_TOLERANCE_LPS,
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

    data["demand_satisfaction_pct"] = (
        effective
        / required.replace(0, np.nan)
        * 100
    )

    data = data.merge(
        assets[
            ["node_id", "zone_id", "population"]
        ],
        on="node_id",
        validate="many_to_one",
    )

    data = add_intervals(data)

    for metric in [
        "required_demand",
        "raw_delivered_demand",
        "effective_delivered_demand",
        "unmet_demand",
        "numerical_adjustment",
    ]:

        data[f"{metric}_volume_m3"] = (
            data[f"{metric}_lps"]
            * data["interval_seconds"]
            / 1000
        )

    return add_metadata(data, scenario)


# ==================================================
# PUMP ENERGY ESTIMATION
# ==================================================

def calculate_pump_energy(pumps, scenario):

    pumps = pumps.copy()

    pumps = add_intervals(pumps)

    pumps["is_operating"] = (
        (pumps["pump_status"] > 0)
        & (pumps["flow_lps"] > 0.001)
    )

    pumps["flow_m3s"] = (
        pumps["flow_lps"] / 1000
    )

    operating = pumps["is_operating"]

    if (
        pumps.loc[operating, "head_gain_m"]
        < -0.001
    ).any():
        raise ValueError(
            "Operating pump has negative head gain."
        )

    pumps["hydraulic_power_kw"] = np.where(
        operating,
        (
            WATER_DENSITY
            * GRAVITY
            * pumps["flow_m3s"].clip(lower=0)
            * pumps["head_gain_m"].clip(lower=0)
            / 1000
        ),
        0.0,
    )

    pumps["assumed_efficiency"] = (
        PUMP_EFFICIENCY
    )

    pumps["electrical_power_kw"] = (
        pumps["hydraulic_power_kw"]
        / PUMP_EFFICIENCY
    )

    pumps["estimated_energy_kwh"] = (
        pumps["electrical_power_kw"]
        * pumps["interval_seconds"]
        / 3600
    )

    pumps["operating_hours"] = np.where(
        operating,
        pumps["interval_seconds"] / 3600,
        0.0,
    )

    pumps["pumped_volume_m3"] = (
        pumps["flow_m3s"]
        * pumps["interval_seconds"]
    )

    return add_metadata(pumps, scenario)


def create_pump_summary(pumps):

    records = []

    for pump_id, group in pumps.groupby(
        "pump_id"
    ):

        group = group.sort_values(
            "time_seconds"
        )

        status = (
            group["pump_status"] > 0
        ).astype(int)

        changes = status.diff()

        starts = int(
            (changes == 1).sum()
        )

        stops = int(
            (changes == -1).sum()
        )

        records.append({
            "pump_id": pump_id,
            "estimated_energy_kwh": float(
                group["estimated_energy_kwh"].sum()
            ),
            "operating_hours": float(
                group["operating_hours"].sum()
            ),
            "observed_starts": starts,
            "observed_stops": stops,
            "pumped_volume_m3": float(
                group["pumped_volume_m3"].sum()
            ),
            "maximum_flow_lps": float(
                group["flow_lps"].max()
            ),
            "maximum_power_kw": float(
                group["electrical_power_kw"].max()
            ),
        })

    return pd.DataFrame(records)


# ==================================================
# STORAGE ACCOUNTING
# ==================================================

def create_storage_summary(tanks):

    records = []

    for tank_id, group in tanks.groupby(
        "tank_id"
    ):

        group = group.sort_values(
            "time_seconds"
        )

        volume = group["usable_volume_m3"]

        change = volume.diff().fillna(0)

        records.append({
            "tank_id": tank_id,
            "initial_storage_m3": float(
                volume.iloc[0]
            ),
            "final_storage_m3": float(
                volume.iloc[-1]
            ),
            "net_storage_change_m3": float(
                volume.iloc[-1] - volume.iloc[0]
            ),
            "minimum_storage_m3": float(
                volume.min()
            ),
            "maximum_storage_m3": float(
                volume.max()
            ),
            "average_storage_pct": float(
                group["storage_used_pct"].mean()
            ),
            "minimum_storage_pct": float(
                group["storage_used_pct"].min()
            ),
            "estimated_filled_volume_m3": float(
                change.clip(lower=0).sum()
            ),
            "estimated_discharged_volume_m3": float(
                -change.clip(upper=0).sum()
            ),
            "full_level_observations": int(
                (
                    group["water_level_m"]
                    >= group["maximum_level_m"]
                    - TANK_LEVEL_TOLERANCE_M
                ).sum()
            ),
            "level_violations": int(
                group["level_violation"].sum()
            ),
        })

    return pd.DataFrame(records)


# ==================================================
# SYSTEM SUMMARY
# ==================================================

def create_system_summary(
    network,
    results,
    consumers,
    tanks,
    pumps,
    scenario,
):

    hourly = (
        consumers.groupby(
            "time_seconds",
            as_index=False,
        )
        .agg(
            required_demand_lps=(
                "required_demand_lps", "sum"
            ),
            effective_delivered_demand_lps=(
                "effective_delivered_demand_lps",
                "sum",
            ),
            unmet_demand_lps=(
                "unmet_demand_lps", "sum"
            ),
            minimum_pressure_m=(
                "pressure_m", "min"
            ),
            maximum_pressure_m=(
                "pressure_m", "max"
            ),
            affected_consumer_nodes=(
                "has_shortage", "sum"
            ),
            required_volume_m3=(
                "required_demand_volume_m3", "sum"
            ),
            delivered_volume_m3=(
                "effective_delivered_demand_volume_m3",
                "sum",
            ),
            unmet_volume_m3=(
                "unmet_demand_volume_m3", "sum"
            ),
        )
        .sort_values("time_seconds")
    )

    demand = (
        results.node["demand"].astype(float)
        * 1000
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

    storage = (
        tanks.groupby(
            "time_seconds",
            as_index=False,
        )
        .agg(
            total_storage_m3=(
                "usable_volume_m3", "sum"
            ),
            minimum_tank_storage_pct=(
                "storage_used_pct", "min"
            ),
        )
    )

    power = (
        pumps.groupby(
            "time_seconds",
            as_index=False,
        )
        .agg(
            total_power_kw=(
                "electrical_power_kw", "sum"
            ),
            estimated_energy_kwh=(
                "estimated_energy_kwh", "sum"
            ),
            operating_pumps=(
                "is_operating", "sum"
            ),
        )
    )

    hourly = hourly.merge(
        storage,
        on="time_seconds",
        validate="one_to_one",
    )

    hourly = hourly.merge(
        power,
        on="time_seconds",
        validate="one_to_one",
    )

    hourly["demand_satisfaction_pct"] = (
        hourly["effective_delivered_demand_lps"]
        / hourly["required_demand_lps"]
        * 100
    )

    hourly = add_intervals(hourly)

    return add_metadata(hourly, scenario)


# ==================================================
# SCENARIO EVALUATION
# ==================================================

def evaluate_scenario(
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
    elapsed,
):

    required = float(
        system["required_volume_m3"].sum()
    )

    delivered = float(
        system["delivered_volume_m3"].sum()
    )

    unmet = float(
        system["unmet_volume_m3"].sum()
    )

    energy = float(
        pumps["estimated_energy_kwh"].sum()
    )

    initial_storage = float(
        storage_summary["initial_storage_m3"].sum()
    )

    final_storage = float(
        storage_summary["final_storage_m3"].sum()
    )

    storage_change = (
        final_storage - initial_storage
    )

    all_pressure = (
        results.node["pressure"][
            network.junction_name_list
        ]
    )

    negative_pressure_count = int(
        (all_pressure < 0).to_numpy().sum()
    )

    mass_residual = float(
        system["mass_balance_residual_lps"]
        .abs().max()
    )

    volume_residual = (
        required - delivered - unmet
    )

    total_capacity = float(
        tanks.groupby("tank_id")[
            "usable_capacity_m3"
        ].first().sum()
    )

    summary = {
        "network_id": NETWORK_ID,
        "scenario_id": scenario["scenario_id"],
        "pump_speed": scenario["pump_speed"],
        "storage_control": scenario["storage_control"],
        "lower_storage_pct": scenario.get(
            "lower_storage_pct"
        ),
        "upper_storage_pct": scenario.get(
            "upper_storage_pct"
        ),
        "simulation_completed": True,
        "execution_time_seconds": elapsed,
        "reporting_timestamps": len(system),
        "required_volume_m3": required,
        "delivered_volume_m3": delivered,
        "unmet_volume_m3": unmet,
        "demand_satisfaction_pct": (
            delivered / required * 100
        ),
        "minimum_consumer_pressure_m": float(
            consumers["pressure_m"].min()
        ),
        "maximum_consumer_pressure_m": float(
            consumers["pressure_m"].max()
        ),
        "negative_pressure_observations": (
            negative_pressure_count
        ),
        "low_pressure_observations": int(
            consumers["low_pressure"].sum()
        ),
        "shortage_observations": int(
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
        "tank_level_violations": int(
            tanks["level_violation"].sum()
        ),
        "initial_storage_m3": initial_storage,
        "final_storage_m3": final_storage,
        "net_storage_change_m3": storage_change,
        "total_usable_storage_capacity_m3": (
            total_capacity
        ),
        "minimum_tank_storage_pct": float(
            tanks["storage_used_pct"].min()
        ),
        "average_tank_storage_pct": float(
            tanks["storage_used_pct"].mean()
        ),
        "estimated_tank_discharge_m3": float(
            storage_summary[
                "estimated_discharged_volume_m3"
            ].sum()
        ),
        "estimated_energy_kwh": energy,
        "specific_energy_kwh_per_m3": (
            energy / delivered
            if delivered > 0 else None
        ),
        "total_pump_operating_hours": float(
            pump_summary["operating_hours"].sum()
        ),
        "observed_pump_starts": int(
            pump_summary["observed_starts"].sum()
        ),
        "observed_pump_stops": int(
            pump_summary["observed_stops"].sum()
        ),
        "maximum_mass_balance_residual_lps": (
            mass_residual
        ),
        "volume_accounting_residual_m3": (
            volume_residual
        ),
        "maximum_numerical_adjustment_lps": float(
            consumers["numerical_adjustment_lps"]
            .abs().max()
        ),
        "assumed_pump_efficiency": (
            PUMP_EFFICIENCY
        ),
        "is_simulated": True,
    }

    checks = {
        "mass_balance_passed": (
            mass_residual
            <= MASS_BALANCE_TOLERANCE_LPS
        ),
        "volume_accounting_passed": (
            abs(volume_residual) <= 1e-6
        ),
        "tank_limits_passed": (
            summary["tank_level_violations"] == 0
        ),
        "no_negative_pressure": (
            negative_pressure_count == 0
        ),
        "no_consumer_shortages": (
            summary["shortage_observations"] == 0
        ),
        "required_consumer_pressure_passed": (
            summary["low_pressure_observations"] == 0
        ),
    }

    summary.update(checks)

    summary["hydraulic_acceptance_passed"] = (
        all(checks.values())
    )

    return summary


# ==================================================
# EXECUTE INDIVIDUAL SCENARIO
# ==================================================

def execute_scenario(scenario, scenario_dir):

    scenario_id = scenario["scenario_id"]

    print("\n" + "=" * 65)
    print("SCENARIO:", scenario_id)
    print("=" * 65)

    scenario_dir.mkdir(
        parents=True,
        exist_ok=False,
    )

    network = configure_scenario(scenario)

    results, elapsed = run_simulation(
        network,
        scenario_dir,
    )

    validate_results(network, results)

    consumers = analyze_consumers(
        network,
        results,
        scenario,
    )

    pipes = analyze_pipelines(
        network,
        results,
    )

    pipes = add_metadata(pipes, scenario)

    tanks = analyze_tanks(
        network,
        results,
    )

    tanks = add_metadata(tanks, scenario)

    pumps = analyze_pumps(
        network,
        results,
    )

    pumps = calculate_pump_energy(
        pumps,
        scenario,
    )

    pump_summary = create_pump_summary(pumps)

    storage_summary = create_storage_summary(
        tanks
    )

    system = create_system_summary(
        network,
        results,
        consumers,
        tanks,
        pumps,
        scenario,
    )

    (
        junction_summary,
        pipeline_summary,
        tank_summary,
    ) = create_asset_summaries(
        consumers,
        pipes,
        tanks,
    )

    summary = evaluate_scenario(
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
        elapsed,
    )

    datasets = {
        "consumer_timeseries.csv": consumers,
        "pipeline_timeseries.csv": pipes,
        "tank_timeseries.csv": tanks,
        "pump_timeseries.csv": pumps,
        "system_timeseries.csv": system,
        "junction_summary.csv": junction_summary,
        "pipeline_summary.csv": pipeline_summary,
        "tank_summary.csv": tank_summary,
        "pump_energy_summary.csv": pump_summary,
        "storage_operation_summary.csv": (
            storage_summary
        ),
    }

    for filename, frame in datasets.items():

        frame.to_csv(
            scenario_dir / filename,
            index=False,
        )

    with open(
        scenario_dir / "scenario_summary.json",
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
        "Demand satisfaction:",
        f"{summary['demand_satisfaction_pct']:.6f}%"
    )

    print(
        "Minimum pressure:",
        f"{summary['minimum_consumer_pressure_m']:.3f} m"
    )

    print(
        "Maximum pressure:",
        f"{summary['maximum_consumer_pressure_m']:.3f} m"
    )

    print(
        "Estimated energy:",
        f"{summary['estimated_energy_kwh']:.3f} kWh"
    )

    print(
        "Final storage:",
        f"{summary['final_storage_m3']:.3f} m3"
    )

    print(
        "Observed pump starts:",
        summary["observed_pump_starts"],
    )

    print(
        "Hydraulic acceptance:",
        summary["hydraulic_acceptance_passed"],
    )

    print(
        "Execution time:",
        f"{elapsed:.3f} seconds"
    )

    return summary


# ==================================================
# FAIR BASELINE COMPARISON
# ==================================================

def compare_scenarios(summaries):

    comparison = pd.DataFrame(summaries)

    baseline_rows = comparison.loc[
        comparison["scenario_id"] == "S0_baseline"
    ]

    if baseline_rows.empty:

        print(
            "WARNING: Baseline failed. "
            "Energy comparisons are unavailable."
        )

        return comparison

    baseline = baseline_rows.iloc[0]

    baseline_energy = (
        baseline["estimated_energy_kwh"]
    )

    comparison["apparent_energy_reduction_pct"] = (
        (
            baseline_energy
            - comparison["estimated_energy_kwh"]
        )
        / baseline_energy
        * 100
    )

    comparison["final_storage_difference_m3"] = (
        comparison["final_storage_m3"]
        - baseline["final_storage_m3"]
    )

    storage_tolerance = (
        baseline["total_usable_storage_capacity_m3"]
        * STORAGE_COMPARISON_TOLERANCE_PCT
        / 100
    )

    comparison["comparable_final_storage"] = (
        comparison["final_storage_difference_m3"]
        .abs() <= storage_tolerance
    )

    comparison["comparable_delivered_volume"] = (
        (
            comparison["delivered_volume_m3"]
            - baseline["delivered_volume_m3"]
        ).abs() <= 1e-6
    )

    comparison["eligible_for_energy_comparison"] = (
        comparison["hydraulic_acceptance_passed"]
        & bool(baseline["hydraulic_acceptance_passed"])
        & comparison["comparable_final_storage"]
        & comparison["comparable_delivered_volume"]
    )

    comparison["comparable_energy_reduction_pct"] = (
        comparison["apparent_energy_reduction_pct"]
        .where(
            comparison[
                "eligible_for_energy_comparison"
            ]
        )
    )

    return comparison


# ==================================================
# MAIN EXPERIMENT
# ==================================================

def main():

    print("=" * 65)
    print("CUSTOM NETWORK OPERATIONAL OPTIMIZATION")
    print("=" * 65)

    EXPERIMENT_DIR.mkdir(
        parents=True,
        exist_ok=True,
    )

    # Preserve previous experiment runs.
    run_id = time.strftime(
        "run_%Y%m%d_%H%M%S"
    )

    run_dir = EXPERIMENT_DIR / run_id

    run_dir.mkdir(
        parents=True,
        exist_ok=False,
    )

    summaries = []
    failures = []

    for scenario in SCENARIOS:

        scenario_id = scenario["scenario_id"]

        scenario_dir = run_dir / scenario_id

        try:

            summary = execute_scenario(
                scenario,
                scenario_dir,
            )

            summaries.append(summary)

        except Exception as error:

            failures.append({
                "scenario_id": scenario_id,
                "error_type": type(error).__name__,
                "error_message": str(error),
                "traceback": traceback.format_exc(),
            })

            print(
                "SCENARIO FAILED:",
                scenario_id,
            )

            print(str(error))

    with open(
        run_dir / "failed_scenarios.json",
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
            "No scenarios completed successfully."
        )

    comparison = compare_scenarios(summaries)

    comparison.to_csv(
        run_dir / "scenario_comparison.csv",
        index=False,
    )

    metadata = {
        "network_id": NETWORK_ID,
        "run_id": run_id,
        "duration_hours": DURATION_HOURS,
        "hydraulic_timestep_seconds": (
            HYDRAULIC_TIMESTEP
        ),
        "report_timestep_seconds": (
            REPORT_TIMESTEP
        ),
        "pattern_timestep_seconds": (
            PATTERN_TIMESTEP
        ),
        "rule_timestep_seconds": RULE_TIMESTEP,
        "assumed_pump_efficiency": (
            PUMP_EFFICIENCY
        ),
        "storage_comparison_tolerance_pct": (
            STORAGE_COMPARISON_TOLERANCE_PCT
        ),
        "attempted_scenarios": len(SCENARIOS),
        "completed_scenarios": len(summaries),
        "failed_scenarios": len(failures),
        "scenarios": SCENARIOS,
        "limitations": [
            "Independently generated synthetic network.",
            "Pump efficiency is assumed constant.",
            "Energy uses reporting-interval integration.",
            "Pump starts and stops are sampled estimates.",
            "Short switching events may not be captured.",
            "Storage cycling uses reported level changes.",
            "Finite source availability is not enforced.",
            "Storage thresholds are experimental.",
            "No maximum pressure acceptance limit yet.",
            "Energy comparisons require comparable storage.",
            "Comparable energy does not prove optimality.",
            "Failed execution does not establish infeasibility.",
        ],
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
    print("OPERATIONAL STRATEGY COMPARISON")
    print("=" * 65)

    columns = [
        "scenario_id",
        "demand_satisfaction_pct",
        "minimum_consumer_pressure_m",
        "maximum_consumer_pressure_m",
        "estimated_energy_kwh",
        "final_storage_m3",
        "observed_pump_starts",
        "hydraulic_acceptance_passed",
    ]

    print(
        comparison[columns].to_string(
            index=False
        )
    )

    if (
        "eligible_for_energy_comparison"
        in comparison.columns
    ):

        print("\nENERGY COMPARISON ELIGIBILITY")

        print(
            comparison[
                [
                    "scenario_id",
                    "apparent_energy_reduction_pct",
                    "final_storage_difference_m3",
                    "comparable_final_storage",
                    "eligible_for_energy_comparison",
                    "comparable_energy_reduction_pct",
                ]
            ].to_string(index=False)
        )

    print("\nEXPERIMENT SUMMARY")
    print("Attempted:", len(SCENARIOS))
    print("Completed:", len(summaries))
    print("Failed:", len(failures))
    print("Results directory:", run_dir)

    print(
        "\nOperational experiments completed."
    )

    print(
        "Review results before selecting "
        "an operating strategy."
    )


if __name__ == "__main__":
    main()
