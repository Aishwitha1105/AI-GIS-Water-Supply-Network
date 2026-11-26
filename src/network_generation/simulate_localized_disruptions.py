
"""Localized supply disruption experiments for the synthetic water network."""

import gc
import hashlib
import json
import math
import time
import traceback

import numpy as np
import pandas as pd
import wntr

import simulate_finite_sources as finite

from network_config import (
    NETWORK_ID,
    NETWORK_FILE,
    OUTPUT_DIR,
)


# ==================================================
# EXPERIMENT CONFIGURATION
# ==================================================

EXPERIMENT_DIR = OUTPUT_DIR / "localized_disruptions"

NORMAL_SOURCE_MULTIPLIER = 1.25

NORMAL_SOURCE_BUDGET_M3 = (
    finite.NOMINAL_WEEKLY_DEMAND_M3
    * NORMAL_SOURCE_MULTIPLIER
    / len(finite.SOURCE_IDS)
)

SOURCE_IDS = ["S1", "S2", "S3"]

FLOW_TOLERANCE_LPS = 0.001

RESERVE_SCREENING_PCT = 20.0

VELOCITY_SCREENING_MPS = 2.0

SCENARIOS = [
    {
        "scenario_id": "L0_normal",
        "source_factors": [1.0, 1.0, 1.0],
        "failed_pumps": [],
        "zone_demand_factors": {},
    },
    {
        "scenario_id": "L1_source_S1_restricted",
        "source_factors": [0.25, 1.0, 1.0],
        "failed_pumps": [],
        "zone_demand_factors": {},
    },
    {
        "scenario_id": "L2_source_S2_restricted",
        "source_factors": [1.0, 0.25, 1.0],
        "failed_pumps": [],
        "zone_demand_factors": {},
    },
    {
        "scenario_id": "L3_source_S3_restricted",
        "source_factors": [1.0, 1.0, 0.25],
        "failed_pumps": [],
        "zone_demand_factors": {},
    },
    {
        "scenario_id": "L4_source_S2_pump_failure",
        "source_factors": [1.0, 1.0, 1.0],
        "failed_pumps": ["PU_S2"],
        "zone_demand_factors": {},
    },
    {
        "scenario_id": "L5_zone_E_demand_stress",
        "source_factors": [1.0, 1.0, 1.0],
        "failed_pumps": [],
        "zone_demand_factors": {"E": 1.75},
    },
    {
        "scenario_id": "L6_combined_disruption",
        "source_factors": [1.0, 1.0, 0.25],
        "failed_pumps": [],
        "zone_demand_factors": {"E": 1.75},
    },
]


# ==================================================
# NETWORK CONFIGURATION
# ==================================================

def configure_scenario(scenario):

    network = finite.load_network()

    configurations = finite.configure_finite_sources(
        network,
        NORMAL_SOURCE_MULTIPLIER,
    )

    factors = dict(
        zip(
            SOURCE_IDS,
            scenario["source_factors"],
        )
    )

    for config in configurations:

        source_id = config["source_id"]

        factor = factors[source_id]

        if factor <= 0:

            raise ValueError(
                "Source factors must be positive."
            )

        budget = (
            NORMAL_SOURCE_BUDGET_M3 * factor
        )

        tank = network.get_node(
            config["source_tank_id"]
        )

        diameter = math.sqrt(
            4 * budget
            / (
                math.pi
                * finite.SOURCE_LEVEL_RANGE_M
            )
        )

        area = math.pi * diameter**2 / 4

        tank.diameter = diameter

        config["initial_budget_m3"] = budget

        config["equivalent_diameter_m"] = diameter

        config["area_m2"] = area

        config["availability_factor"] = factor

        config["pump_failure"] = (
            config["pump_id"]
            in scenario["failed_pumps"]
        )

    for pump_id in scenario["failed_pumps"]:

        pump = network.get_link(pump_id)

        pump.initial_status = (
            wntr.network.LinkStatus.Closed
        )

    consumers = pd.read_csv(
        OUTPUT_DIR / "consumer_junctions.csv",
        usecols=["node_id", "zone_id"],
    )

    for zone_id, factor in (
        scenario["zone_demand_factors"].items()
    ):

        if factor <= 0:

            raise ValueError(
                "Demand factors must be positive."
            )

        selected = consumers.loc[
            consumers["zone_id"] == zone_id,
            "node_id",
        ]

        if selected.empty:

            raise ValueError(
                f"Unknown demand zone: {zone_id}"
            )

        for node_id in selected:

            junction = network.get_node(node_id)

            for demand in junction.demand_timeseries_list:

                demand.base_value *= factor

    return network, configurations


# ==================================================
# INTERZONE FLOW ACCOUNTING
# ==================================================

def analyze_interzone_flows(
    network,
    results,
    times,
):

    connections = pd.read_csv(
        OUTPUT_DIR / "interzone_connections.csv"
    )

    if connections["connection_id"].duplicated().any():

        raise ValueError(
            "Duplicate interzone connection IDs."
        )

    intervals = np.diff(
        times,
        append=times[-1],
    ).astype(np.float64)

    records = []

    time_series = []

    zone_net_import = {}

    zone_ids = sorted(
        set(connections["zone_a"])
        | set(connections["zone_b"])
    )

    for zone_id in zone_ids:

        zone_net_import[zone_id] = np.zeros(
            len(times),
            dtype=np.float64,
        )

    for row in connections.itertuples(index=False):

        pipe_id = row.connection_id

        pipe = network.get_link(pipe_id)

        if (
            pipe.start_node_name != row.start_node_id
            or pipe.end_node_name != row.end_node_id
        ):

            raise ValueError(
                f"Connection orientation mismatch: {pipe_id}"
            )

        flow = results.link["flowrate"][
            pipe_id
        ].to_numpy(dtype=np.float64)

        velocity = results.link["velocity"][
            pipe_id
        ].to_numpy(dtype=np.float64)

        forward_flow = np.maximum(
            flow,
            0.0,
        )

        reverse_flow = np.maximum(
            -flow,
            0.0,
        )

        forward_volume = float(
            np.sum(forward_flow * intervals)
        )

        reverse_volume = float(
            np.sum(reverse_flow * intervals)
        )

        net_volume = (
            forward_volume - reverse_volume
        )

        zone_net_import[row.zone_a] -= flow

        zone_net_import[row.zone_b] += flow

        significant = (
            np.abs(flow) * 1000
            > FLOW_TOLERANCE_LPS
        )

        signs = np.sign(
            flow[significant]
        )

        reversals = int(
            np.count_nonzero(
                np.diff(signs) != 0
            )
        )

        records.append({
            "connection_id": pipe_id,
            "zone_a": row.zone_a,
            "zone_b": row.zone_b,
            "forward_volume_m3": forward_volume,
            "reverse_volume_m3": reverse_volume,
            "net_a_to_b_volume_m3": net_volume,
            "gross_transfer_volume_m3": (
                forward_volume + reverse_volume
            ),
            "maximum_absolute_flow_lps": float(
                np.abs(flow).max() * 1000
            ),
            "maximum_velocity_mps": float(
                np.abs(velocity).max()
            ),
            "observed_flow_reversals": reversals,
            "high_velocity_hours": float(
                np.sum(
                    intervals[
                        np.abs(velocity)
                        > VELOCITY_SCREENING_MPS
                    ]
                ) / 3600
            ),
        })

        time_series.append(
            pd.DataFrame({
                "connection_id": pipe_id,
                "zone_a": row.zone_a,
                "zone_b": row.zone_b,
                "time_seconds": times,
                "time_hours": times / 3600,
                "interval_seconds": intervals,
                "signed_flow_lps": flow * 1000,
                "velocity_mps": velocity,
                "flow_direction": np.select(
                    [
                        flow * 1000
                        > FLOW_TOLERANCE_LPS,

                        flow * 1000
                        < -FLOW_TOLERANCE_LPS,
                    ],
                    [
                        f"{row.zone_a}_to_{row.zone_b}",
                        f"{row.zone_b}_to_{row.zone_a}",
                    ],
                    default="NEGLIGIBLE",
                ),
            })
        )

    net_import_matrix = np.column_stack(
        list(zone_net_import.values())
    )

    transfer_residual = float(
        np.abs(
            net_import_matrix.sum(axis=1)
        ).max() * 1000
    )

    if transfer_residual > 1e-6:

        raise ValueError(
            "Interzone transfer accounting mismatch."
        )

    return (
        pd.DataFrame(records),
        pd.concat(time_series, ignore_index=True),
        zone_net_import,
        transfer_residual,
    )


# ==================================================
# ZONE-LEVEL SERVICE AND STORAGE
# ==================================================

def analyze_zone_conditions(
    network,
    results,
    times,
    zone_net_import,
):

    metadata = pd.read_csv(
        OUTPUT_DIR / "consumer_junctions.csv",
        usecols=["node_id", "zone_id"],
    )

    expected = wntr.metrics.expected_demand(
        network,
        start_time=0,
        end_time=finite.DURATION_HOURS * 3600,
        timestep=finite.TIMESTEP_SECONDS,
    )

    if not np.array_equal(
        expected.index.to_numpy(),
        times,
    ):

        raise ValueError(
            "Zone demand timestamps mismatch."
        )

    intervals = np.diff(
        times,
        append=times[-1],
    ).astype(np.float64)

    records = []

    time_series = []

    for zone_id, group in metadata.groupby("zone_id"):

        node_ids = group["node_id"].tolist()

        required = expected[
            node_ids
        ].to_numpy(dtype=np.float64)

        raw = results.node["demand"][
            node_ids
        ].to_numpy(dtype=np.float64)

        pressure = results.node["pressure"][
            node_ids
        ].to_numpy(dtype=np.float64)

        delivered = np.minimum(
            required,
            np.maximum(raw, 0.0),
        )

        tolerance = (
            finite.DEMAND_TOLERANCE_LPS / 1000
        )

        delivered = np.where(
            np.abs(required - delivered) <= tolerance,
            required,
            delivered,
        )

        unmet = required - delivered

        shortage = unmet > tolerance

        affected = shortage.sum(axis=1)

        minimum_pressure = pressure.min(axis=1)

        required_lps = (
            required.sum(axis=1) * 1000
        )

        delivered_lps = (
            delivered.sum(axis=1) * 1000
        )

        unmet_lps = (
            unmet.sum(axis=1) * 1000
        )

        satisfaction = np.divide(
            delivered_lps * 100,
            required_lps,
            out=np.full(
                len(times),
                100.0,
            ),
            where=required_lps > 0,
        )

        tank_id = f"T_{zone_id}"

        tank = network.get_node(tank_id)

        area = (
            math.pi * tank.diameter**2 / 4
        )

        capacity = (
            tank.max_level - tank.min_level
        ) * area

        level = (
            results.node["head"][tank_id]
            .to_numpy(dtype=np.float64)
            - tank.elevation
        )

        storage = np.clip(
            (level - tank.min_level) * area,
            0.0,
            capacity,
        )

        storage_pct = (
            storage / capacity * 100
        )

        reserve = (
            capacity
            * RESERVE_SCREENING_PCT
            / 100
        )

        storage_above_reserve = np.maximum(
            storage - reserve,
            0.0,
        )

        net_import = zone_net_import[zone_id]

        required_volume = float(
            np.sum(
                required.sum(axis=1)
                * intervals
            )
        )

        delivered_volume = float(
            np.sum(
                delivered.sum(axis=1)
                * intervals
            )
        )

        unmet_volume = float(
            np.sum(
                unmet.sum(axis=1)
                * intervals
            )
        )

        shortage_indices = np.flatnonzero(
            affected > 0
        )

        first_shortage_hour = (
            float(
                times[shortage_indices[0]]
                / 3600
            )
            if shortage_indices.size
            else None
        )

        # This is only a screening indicator.
        # It does not establish transferable surplus.

        resource_screen = (
            (affected == 0)
            & (
                minimum_pressure
                >= finite.REQUIRED_PRESSURE_M
            )
            & (storage_above_reserve > 0)
        )

        records.append({
            "zone_id": zone_id,
            "required_volume_m3": required_volume,
            "delivered_volume_m3": delivered_volume,
            "unmet_volume_m3": unmet_volume,
            "satisfaction_pct": (
                delivered_volume
                / required_volume
                * 100
            ),
            "minimum_pressure_m": float(
                minimum_pressure.min()
            ),
            "affected_consumers": int(
                shortage.any(axis=0).sum()
            ),
            "first_shortage_hour": (
                first_shortage_hour
            ),
            "shortage_hours": float(
                intervals[affected > 0].sum()
                / 3600
            ),
            "initial_storage_m3": float(
                storage[0]
            ),
            "final_storage_m3": float(
                storage[-1]
            ),
            "minimum_storage_pct": float(
                storage_pct.min()
            ),
            "reserve_screening_pct": (
                RESERVE_SCREENING_PCT
            ),
            "below_reserve_hours": float(
                intervals[
                    storage_pct
                    < RESERVE_SCREENING_PCT
                ].sum() / 3600
            ),
            "final_storage_above_reserve_m3": float(
                storage_above_reserve[-1]
            ),
            "net_interzone_import_m3": float(
                np.sum(
                    net_import * intervals
                )
            ),
            "resource_screening_hours": float(
                intervals[resource_screen].sum()
                / 3600
            ),
        })

        time_series.append(
            pd.DataFrame({
                "zone_id": zone_id,
                "time_seconds": times,
                "time_hours": times / 3600,
                "interval_seconds": intervals,
                "required_demand_lps": required_lps,
                "delivered_demand_lps": delivered_lps,
                "unmet_demand_lps": unmet_lps,
                "satisfaction_pct": satisfaction,
                "minimum_pressure_m": minimum_pressure,
                "affected_consumers": affected,
                "storage_m3": storage,
                "storage_pct": storage_pct,
                "storage_above_reserve_m3": (
                    storage_above_reserve
                ),
                "net_interzone_import_lps": (
                    net_import * 1000
                ),
                "resource_screen_passed": (
                    resource_screen
                ),
            })
        )

    return (
        pd.DataFrame(records),
        pd.concat(
            time_series,
            ignore_index=True,
        ),
    )


# ==================================================
# REDISTRIBUTION OPPORTUNITY SCREENING
# ==================================================

def screen_redistribution_opportunities(
    zone_series,
    times,
):

    zones = sorted(
        zone_series["zone_id"].unique()
    )

    intervals = np.diff(
        times,
        append=times[-1],
    )

    grouped = {
        zone: (
            zone_series.loc[
                zone_series["zone_id"] == zone
            ]
            .set_index("time_seconds")
            .reindex(times)
        )
        for zone in zones
    }

    connections = pd.read_csv(
        OUTPUT_DIR / "interzone_connections.csv"
    )

    adjacency = set()

    for row in connections.itertuples(index=False):

        adjacency.add(
            (row.zone_a, row.zone_b)
        )

        adjacency.add(
            (row.zone_b, row.zone_a)
        )

    records = []

    for receiver in zones:

        receiver_data = grouped[receiver]

        receiver_shortage = (
            receiver_data["affected_consumers"]
            .to_numpy() > 0
        )

        for candidate in zones:

            if candidate == receiver:
                continue

            candidate_data = grouped[candidate]

            candidate_screen = (
                candidate_data[
                    "resource_screen_passed"
                ].to_numpy(dtype=bool)
            )

            simultaneous = (
                receiver_shortage
                & candidate_screen
            )

            duration = float(
                intervals[simultaneous].sum()
                / 3600
            )

            if duration <= 0:
                continue

            indices = np.flatnonzero(
                simultaneous
            )

            records.append({
                "receiver_zone": receiver,
                "candidate_zone": candidate,
                "directly_connected": (
                    (candidate, receiver)
                    in adjacency
                ),
                "first_opportunity_hour": float(
                    times[indices[0]] / 3600
                ),
                "opportunity_hours": duration,
                "receiver_unmet_volume_during_window_m3": (
                    float(
                        np.sum(
                            receiver_data[
                                "unmet_demand_lps"
                            ].to_numpy()[simultaneous]
                            * intervals[simultaneous]
                            / 1000
                        )
                    )
                ),
                "maximum_candidate_storage_above_reserve_m3": (
                    float(
                        candidate_data[
                            "storage_above_reserve_m3"
                        ].to_numpy()[simultaneous].max()
                    )
                ),
                "hydraulic_transfer_verified": False,
            })

    columns = [
        "receiver_zone",
        "candidate_zone",
        "directly_connected",
        "first_opportunity_hour",
        "opportunity_hours",
        "receiver_unmet_volume_during_window_m3",
        "maximum_candidate_storage_above_reserve_m3",
        "hydraulic_transfer_verified",
    ]

    return pd.DataFrame(
        records,
        columns=columns,
    )


# ==================================================
# SCENARIO EXECUTION
# ==================================================

def execute_scenario(scenario, scenario_dir):

    start = time.perf_counter()

    scenario_dir.mkdir(
        parents=True,
        exist_ok=False,
    )

    network, configurations = (
        configure_scenario(scenario)
    )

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

    times = finite.validate_results(
        network,
        results,
    )

    system, original_zones, summary = (
        finite.analyze_consumers(
            network,
            results,
            times,
        )
    )

    sources, source_series = (
        finite.analyze_sources(
            network,
            results,
            configurations,
            times,
        )
    )

    tanks, total_storage = (
        finite.analyze_distribution_storage(
            network,
            results,
            times,
        )
    )

    (
        interzone_summary,
        interzone_series,
        zone_net_import,
        transfer_residual,
    ) = analyze_interzone_flows(
        network,
        results,
        times,
    )

    zones, zone_series = (
        analyze_zone_conditions(
            network,
            results,
            times,
            zone_net_import,
        )
    )

    opportunities = (
        screen_redistribution_opportunities(
            zone_series,
            times,
        )
    )

    system["distribution_storage_m3"] = (
        total_storage
    )

    system["total_source_remaining_m3"] = (
        source_series.groupby("time_seconds")[
            "remaining_volume_m3"
        ]
        .sum()
        .reindex(times)
        .to_numpy()
    )

    mass_residual = (
        results.node["demand"]
        .to_numpy(dtype=np.float64)
        .sum(axis=1) * 1000
    )

    system["mass_balance_residual_lps"] = (
        mass_residual
    )

    source_withdrawal = float(
        sources["net_withdrawal_m3"].sum()
    )

    storage_based_supply = (
        source_withdrawal
        + float(total_storage[0])
        - float(total_storage[-1])
    )

    volume_residual = (
        storage_based_supply
        - summary["raw_delivered_volume_m3"]
    )

    consumer_residual = abs(
        summary["required_volume_m3"]
        - summary["delivered_volume_m3"]
        - summary["unmet_volume_m3"]
    )

    zone_residual = abs(
        zones["unmet_volume_m3"].sum()
        - summary["unmet_volume_m3"]
    )

    zone_reference = zones.merge(
        original_zones,
        on="zone_id",
        suffixes=("_new", "_reference"),
        validate="one_to_one",
    )

    zone_reference_passed = (
        len(zone_reference) == len(zones)
        and len(zones) == len(original_zones)
    )

    for metric in [
        "required_volume_m3",
        "delivered_volume_m3",
        "unmet_volume_m3",
    ]:

        zone_reference_passed = (
            zone_reference_passed
            and np.allclose(
                zone_reference[f"{metric}_new"],
                zone_reference[f"{metric}_reference"],
                atol=1e-6,
                rtol=0,
            )
        )

    failed_pumps_passed = True

    for pump_id in scenario["failed_pumps"]:

        flow = results.link["flowrate"][
            pump_id
        ].to_numpy(dtype=np.float64)

        status = results.link["status"][
            pump_id
        ].to_numpy(dtype=np.float64)

        failed_pumps_passed = (
            failed_pumps_passed
            and bool(
                (
                    np.abs(flow) * 1000
                    <= FLOW_TOLERANCE_LPS
                ).all()
            )
            and bool(
                (status == 0).all()
            )
        )

    checks = {
        "source_budgets_passed": bool(
            sources["budget_passed"].all()
        ),
        "distribution_tank_limits_passed": bool(
            tanks["level_violations"].sum() == 0
        ),
        "instantaneous_mass_balance_passed": bool(
            np.abs(mass_residual).max()
            <= finite.MASS_BALANCE_TOLERANCE_LPS
        ),
        "consumer_accounting_passed": bool(
            consumer_residual <= 1e-6
        ),
        "zone_accounting_passed": bool(
            zone_residual <= 1e-6
        ),
        "zone_reference_passed": bool(
            zone_reference_passed
        ),
        "interzone_accounting_passed": bool(
            transfer_residual <= 1e-6
        ),
        "storage_volume_screening_passed": bool(
            abs(volume_residual)
            / summary["required_volume_m3"]
            * 100 <= 0.1
        ),
        "depletion_flow_screening_passed": bool(
            not sources[
                "flow_at_sampled_depletion"
            ].any()
        ),
        "failed_pumps_passed": bool(
            failed_pumps_passed
        ),
    }

    negative_pressure_observations = int(
        (
            results.node["pressure"][
                network.junction_name_list
            ].to_numpy() < 0
        ).sum()
    )

    summary.update({
        "network_id": NETWORK_ID,
        "scenario_id": scenario["scenario_id"],
        "total_source_budget_m3": float(
            sources["initial_budget_m3"].sum()
        ),
        "final_source_storage_m3": float(
            sources["remaining_volume_m3"].sum()
        ),
        "source_withdrawal_m3": source_withdrawal,
        "initial_distribution_storage_m3": float(
            total_storage[0]
        ),
        "final_distribution_storage_m3": float(
            total_storage[-1]
        ),
        "storage_volume_residual_m3": float(
            volume_residual
        ),
        "maximum_mass_balance_residual_lps": float(
            np.abs(mass_residual).max()
        ),
        "interzone_accounting_residual_lps": (
            transfer_residual
        ),
        "negative_junction_pressure_observations": (
            negative_pressure_observations
        ),
        "affected_zones": int(
            (zones["affected_consumers"] > 0).sum()
        ),
        "gross_interzone_transfer_m3": float(
            interzone_summary[
                "gross_transfer_volume_m3"
            ].sum()
        ),
        "maximum_interzone_velocity_mps": float(
            interzone_summary[
                "maximum_velocity_mps"
            ].max()
        ),
        "redistribution_candidate_pairs": int(
            len(opportunities)
        ),
        "direct_candidate_pairs": int(
            opportunities[
                "directly_connected"
            ].sum()
        ),
        "reporting_timestamps": int(len(times)),
        "numerical_validation_passed": bool(
            all(checks.values())
        ),
        "full_service_passed": bool(
            summary["affected_consumer_nodes"] == 0
            and summary["minimum_consumer_pressure_m"]
            >= finite.REQUIRED_PRESSURE_M
            and negative_pressure_observations == 0
        ),
        "validation_checks": checks,
        "is_synthetic": True,
    })

    outputs = {
        "source_configuration.csv": (
            pd.DataFrame(configurations)
        ),
        "source_summary.csv": sources,
        "source_timeseries.csv": source_series,
        "zone_summary.csv": zones,
        "zone_timeseries.csv": zone_series,
        "distribution_storage_summary.csv": tanks,
        "system_timeseries.csv": system,
        "interzone_summary.csv": interzone_summary,
        "interzone_timeseries.csv": interzone_series,
        "redistribution_candidates.csv": opportunities,
    }

    for filename, frame in outputs.items():

        frame.to_csv(
            scenario_dir / filename,
            index=False,
        )

    finite.write_json(
        scenario_dir / "scenario_configuration.json",
        scenario,
    )

    summary.update(
        finite.get_memory_usage()
    )

    summary["runtime_seconds"] = (
        time.perf_counter() - start
    )

    finite.write_json(
        scenario_dir / "scenario_summary.json",
        summary,
    )

    required_files = list(outputs) + [
        "scenario_summary.json",
        "scenario_configuration.json",
    ]

    outputs_exist = all(
        (scenario_dir / name).is_file()
        and (scenario_dir / name).stat().st_size > 0
        for name in required_files
    )

    recovered = 0.0

    binary = scenario_dir / "simulation.bin"

    if (
        summary["numerical_validation_passed"]
        and outputs_exist
        and binary.is_file()
    ):

        recovered = (
            binary.stat().st_size / 1024**2
        )

        binary.unlink()

    summary["binary_cleanup_recovered_mb"] = (
        recovered
    )

    finite.write_json(
        scenario_dir / "scenario_summary.json",
        summary,
    )

    print("\nSCENARIO:", scenario["scenario_id"])

    print(
        "Demand satisfaction:",
        round(
            summary["demand_satisfaction_pct"],
            6,
        ),
        "%",
    )

    print(
        "Unmet demand:",
        round(summary["unmet_volume_m3"], 3),
        "m3",
    )

    print(
        "Affected zones:",
        summary["affected_zones"],
    )

    print(
        "Candidate redistribution pairs:",
        summary["redistribution_candidate_pairs"],
    )

    print(
        "Numerical validation:",
        summary["numerical_validation_passed"],
    )

    print("Validation checks:", checks)

    print(
        "Binary cleanup:",
        round(recovered, 2),
        "MB",
    )

    return summary


# ==================================================
# MAIN EXPERIMENT
# ==================================================

def main():

    start = time.perf_counter()

    run_id = time.strftime(
        "run_%Y%m%d_%H%M%S"
    )

    run_dir = EXPERIMENT_DIR / run_id

    run_dir.mkdir(
        parents=True,
        exist_ok=False,
    )

    original_hash = hashlib.sha256(
        NETWORK_FILE.read_bytes()
    ).hexdigest()

    summaries = []

    failures = []

    print("=" * 65)

    print("LOCALIZED SUPPLY DISRUPTION EXPERIMENTS")

    print("=" * 65)

    print(
        "Initial memory:",
        finite.get_memory_usage(),
    )

    for scenario in SCENARIOS:

        scenario_id = scenario["scenario_id"]

        try:

            summary = execute_scenario(
                scenario,
                run_dir / scenario_id,
            )

            summaries.append(summary)

        except Exception as error:

            failures.append({
                "scenario_id": scenario_id,
                "error": str(error),
                "traceback": traceback.format_exc(),
            })

            print(
                "\nFAILED:",
                scenario_id,
                str(error),
            )

        finally:

            gc.collect()

    finite.write_json(
        run_dir / "failed_scenarios.json",
        failures,
    )

    final_hash = hashlib.sha256(
        NETWORK_FILE.read_bytes()
    ).hexdigest()

    if original_hash != final_hash:

        raise RuntimeError(
            "Original network file was modified."
        )

    if not summaries:

        raise RuntimeError(
            "No localized scenarios completed."
        )

    comparison = pd.DataFrame(summaries)

    comparison.to_csv(
        run_dir / "scenario_comparison.csv",
        index=False,
    )

    metadata = {
        "network_id": NETWORK_ID,
        "original_network_sha256": original_hash,
        "original_network_unchanged": True,
        "duration_hours": finite.DURATION_HOURS,
        "timestep_seconds": finite.TIMESTEP_SECONDS,
        "normal_source_budget_m3": (
            NORMAL_SOURCE_BUDGET_M3
        ),
        "reserve_screening_pct": (
            RESERVE_SCREENING_PCT
        ),
        "velocity_screening_mps": (
            VELOCITY_SCREENING_MPS
        ),
        "attempted_scenarios": len(SCENARIOS),
        "completed_scenarios": len(summaries),
        "failed_scenarios": len(failures),
        "numerically_validated_scenarios": int(
            comparison[
                "numerical_validation_passed"
            ].sum()
        ),
        "total_binary_cleanup_mb": float(
            comparison[
                "binary_cleanup_recovered_mb"
            ].sum()
        ),
        "total_runtime_seconds": (
            time.perf_counter() - start
        ),
        "memory": finite.get_memory_usage(),
        "limitations": [
            "Synthetic network and source budgets.",
            "Experimental disruption severity levels.",
            "No source replenishment.",
            "Independent withdrawal caps not enforced.",
            "Reserve threshold is screening only.",
            "Velocity threshold is screening only.",
            "Interzone pipes remain passively open.",
            "Sampled transfer integration is approximate.",
            "Candidate zones are not verified donors.",
            "Candidate pair volumes are not additive.",
            "No active redistribution optimization yet.",
            "Pump failure is modelled for the full simulation.",
        ],
    }

    finite.write_json(
        run_dir / "experiment_metadata.json",
        metadata,
    )

    columns = [
        "scenario_id",
        "unmet_volume_m3",
        "demand_satisfaction_pct",
        "affected_zones",
        "redistribution_candidate_pairs",
        "numerical_validation_passed",
        "full_service_passed",
    ]

    print("\nLOCALIZED DISRUPTION COMPARISON")

    print(
        comparison[columns].to_string(
            index=False
        )
    )

    print("\nEXPERIMENT METADATA")

    print(
        json.dumps(
            metadata,
            indent=4,
        )
    )

    print("\nResults directory:", run_dir)


if __name__ == "__main__":
    main()
