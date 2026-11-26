
"""Capacity-constrained hydraulic experiments."""

import gc
import hashlib
import json
import time
import traceback

import numpy as np
import pandas as pd
import wntr

import simulate_finite_sources as finite
import simulate_localized_disruptions as local

from network_config import (
    NETWORK_ID,
    NETWORK_FILE,
    OUTPUT_DIR,
)


# ==================================================
# EXPERIMENT CONFIGURATION
# ==================================================

EXPERIMENT_DIR = OUTPUT_DIR / "capacity_constraints"

SOURCE_IDS = ["S1", "S2", "S3"]

NORMAL_SOURCE_MULTIPLIER = 1.25

VALVE_DIAMETER_M = 0.45

CAPACITY_TOLERANCE_LPS = 0.01

SCENARIOS = [
    ("C0_reference", None),
    ("C1_high_capacity", [65, 65, 65]),
    ("C2_S1_restricted", [20, 65, 65]),
    ("C3_S2_restricted", [65, 20, 65]),
    ("C4_S3_restricted", [65, 65, 20]),
    ("C5_moderate_system", [40, 40, 40]),
    ("C6_severe_system", [30, 30, 30]),
]


# ==================================================
# NETWORK CONFIGURATION
# ==================================================

def configure_network(capacities):

    network = finite.load_network()

    configurations = finite.configure_finite_sources(
        network,
        NORMAL_SOURCE_MULTIPLIER,
    )

    if capacities is None:

        return network, configurations, []

    if len(capacities) != len(SOURCE_IDS):

        raise ValueError(
            "Incorrect number of source capacities."
        )

    capacity_map = dict(
        zip(SOURCE_IDS, capacities)
    )

    valve_configurations = []

    for config in configurations:

        source_id = config["source_id"]

        capacity_lps = float(
            capacity_map[source_id]
        )

        if capacity_lps <= 0:

            raise ValueError(
                "Capacity must be positive."
            )

        pump_id = config["pump_id"]

        pump = network.get_link(pump_id)

        start_node = pump.start_node_name

        end_node = pump.end_node_name

        curve_name = pump.pump_curve_name

        speed = float(pump.base_speed)

        supply_node = network.get_node(
            end_node
        )

        intermediate_id = f"CAP_J_{source_id}"

        valve_id = f"FCV_{source_id}"

        x, y = supply_node.coordinates

        network.add_junction(
            intermediate_id,
            base_demand=0.0,
            elevation=supply_node.elevation,
            coordinates=(x, y + 25),
        )

        network.remove_link(pump_id)

        network.add_pump(
            pump_id,
            start_node,
            intermediate_id,
            pump_type="HEAD",
            pump_parameter=curve_name,
            speed=speed,
            initial_status="OPEN",
        )

        network.add_valve(
            valve_id,
            intermediate_id,
            end_node,
            diameter=VALVE_DIAMETER_M,
            valve_type="FCV",
            minor_loss=0.0,
            initial_setting=capacity_lps / 1000,
            initial_status="ACTIVE",
        )

        valve_configurations.append({
            "source_id": source_id,
            "pump_id": pump_id,
            "valve_id": valve_id,
            "intermediate_node_id": intermediate_id,
            "supply_node_id": end_node,
            "capacity_lps": capacity_lps,
            "diameter_m": VALVE_DIAMETER_M,
            "is_synthetic": True,
        })

    return (
        network,
        configurations,
        valve_configurations,
    )


# ==================================================
# CAPACITY VALIDATION
# ==================================================

def analyze_capacity(
    results,
    configurations,
    valve_configurations,
    times,
):

    valve_map = {
        row["source_id"]: row
        for row in valve_configurations
    }

    intervals = np.diff(
        times,
        append=times[-1],
    ).astype(np.float64)

    records = []

    time_series = []

    for config in configurations:

        source_id = config["source_id"]

        pump_id = config["pump_id"]

        pump_flow = (
            results.link["flowrate"][pump_id]
            .to_numpy(dtype=np.float64)
            * 1000
        )

        pump_status = (
            results.link["status"][pump_id]
            .to_numpy(dtype=np.float64)
        )

        valve_config = valve_map.get(
            source_id
        )

        constrained = (
            valve_config is not None
        )

        capacity_lps = None

        valve_id = None

        valve_flow = np.full(
            len(times),
            np.nan,
        )

        valve_status = np.full(
            len(times),
            np.nan,
        )

        excess = np.zeros(
            len(times),
            dtype=np.float64,
        )

        violations = np.zeros(
            len(times),
            dtype=bool,
        )

        flow_mismatch = np.zeros(
            len(times),
            dtype=np.float64,
        )

        near_capacity = np.zeros(
            len(times),
            dtype=bool,
        )

        if constrained:

            capacity_lps = valve_config[
                "capacity_lps"
            ]

            valve_id = valve_config[
                "valve_id"
            ]

            valve_flow = (
                results.link["flowrate"][valve_id]
                .to_numpy(dtype=np.float64)
                * 1000
            )

            valve_status = (
                results.link["status"][valve_id]
                .to_numpy(dtype=np.float64)
            )

            excess = np.maximum(
                np.maximum(
                    pump_flow,
                    valve_flow,
                ) - capacity_lps,
                0.0,
            )

            violations = (
                excess > CAPACITY_TOLERANCE_LPS
            )

            flow_mismatch = np.abs(
                pump_flow - valve_flow
            )

            near_capacity = (
                np.abs(
                    pump_flow - capacity_lps
                )
                <= CAPACITY_TOLERANCE_LPS
            )

        reverse_flow = (
            pump_flow < -CAPACITY_TOLERANCE_LPS
        )

        if constrained:

            reverse_flow |= (
                valve_flow
                < -CAPACITY_TOLERANCE_LPS
            )

        records.append({
            "source_id": source_id,
            "pump_id": pump_id,
            "valve_id": valve_id,
            "capacity_constrained": constrained,
            "capacity_lps": capacity_lps,
            "maximum_withdrawal_lps": float(
                pump_flow.max()
            ),
            "mean_withdrawal_lps": float(
                pump_flow.mean()
            ),
            "maximum_capacity_excess_lps": float(
                excess.max()
            ),
            "capacity_violation_observations": int(
                violations.sum()
            ),
            "capacity_violation_hours": float(
                intervals[violations].sum()
                / 3600
            ),
            "near_capacity_hours": float(
                intervals[near_capacity].sum()
                / 3600
            ),
            "maximum_pump_valve_mismatch_lps": float(
                flow_mismatch.max()
            ),
            "reverse_flow_observations": int(
                reverse_flow.sum()
            ),
            "valve_active_observations": int(
                (valve_status == 2).sum()
            ),
            "valve_open_observations": int(
                (valve_status == 1).sum()
            ),
            "valve_closed_observations": int(
                (valve_status == 0).sum()
            ),
            "capacity_passed": bool(
                not violations.any()
                and not reverse_flow.any()
                and flow_mismatch.max()
                <= finite.MASS_BALANCE_TOLERANCE_LPS
            ),
        })

        time_series.append(
            pd.DataFrame({
                "source_id": source_id,
                "time_seconds": times,
                "time_hours": times / 3600,
                "interval_seconds": intervals,
                "capacity_lps": capacity_lps,
                "pump_flow_lps": pump_flow,
                "pump_status": pump_status,
                "valve_flow_lps": valve_flow,
                "valve_status": valve_status,
                "capacity_excess_lps": excess,
                "capacity_violation": violations,
                "near_capacity": near_capacity,
                "reverse_flow": reverse_flow,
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
# RESOURCE DEFICIT ASSESSMENT
# ==================================================

def assess_resource_bounds(
    required_volume,
    sources,
    initial_distribution_storage,
    duration_seconds,
    capacities,
):

    total_source_budget = float(
        sources["initial_budget_m3"].sum()
    )

    initial_resource_volume = (
        total_source_budget
        + initial_distribution_storage
    )

    resource_deficit_lower_bound = max(
        0.0,
        required_volume
        - initial_resource_volume,
    )

    rate_limited_source_volume = (
        total_source_budget
    )

    if capacities is not None:

        capacity_map = dict(
            zip(SOURCE_IDS, capacities)
        )

        rate_limited_source_volume = sum(
            min(
                float(row.initial_budget_m3),
                capacity_map[row.source_id]
                * duration_seconds
                / 1000,
            )
            for row in sources.itertuples(
                index=False
            )
        )

    rate_limited_available_volume = (
        rate_limited_source_volume
        + initial_distribution_storage
    )

    rate_limited_deficit_lower_bound = max(
        0.0,
        required_volume
        - rate_limited_available_volume,
    )

    return {
        "initial_resource_volume_m3": float(
            initial_resource_volume
        ),
        "resource_deficit_lower_bound_m3": float(
            resource_deficit_lower_bound
        ),
        "rate_limited_source_upper_bound_m3": float(
            rate_limited_source_volume
        ),
        "rate_limited_deficit_lower_bound_m3": float(
            rate_limited_deficit_lower_bound
        ),
    }


# ==================================================
# SCENARIO EXECUTION
# ==================================================

def execute_scenario(
    scenario_id,
    capacities,
    scenario_dir,
):

    start = time.perf_counter()

    scenario_dir.mkdir(
        parents=True,
        exist_ok=False,
    )

    (
        network,
        configurations,
        valve_configurations,
    ) = configure_network(capacities)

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

    system, reference_zones, summary = (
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

    capacity_summary, capacity_series = (
        analyze_capacity(
            results,
            configurations,
            valve_configurations,
            times,
        )
    )

    (
        interzone_summary,
        interzone_series,
        zone_net_import,
        transfer_residual,
    ) = local.analyze_interzone_flows(
        network,
        results,
        times,
    )

    zones, zone_series = (
        local.analyze_zone_conditions(
            network,
            results,
            times,
            zone_net_import,
        )
    )

    candidates = (
        local.screen_redistribution_opportunities(
            zone_series,
            times,
        )
    )

    # --------------------------------------------------
    # WATER ACCOUNTING
    # --------------------------------------------------

    mass_residual = (
        results.node["demand"]
        .to_numpy(dtype=np.float64)
        .sum(axis=1)
        * 1000
    )

    system["mass_balance_residual_lps"] = (
        mass_residual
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

    source_withdrawal = float(
        sources["net_withdrawal_m3"].sum()
    )

    initial_storage = float(
        total_storage[0]
    )

    final_storage = float(
        total_storage[-1]
    )

    storage_based_supply = (
        source_withdrawal
        + initial_storage
        - final_storage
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

    zone_comparison = zones.merge(
        reference_zones,
        on="zone_id",
        suffixes=("_new", "_reference"),
        validate="one_to_one",
    )

    zone_accounting_passed = (
        len(zone_comparison)
        == len(zones)
        == len(reference_zones)
    )

    for metric in [
        "required_volume_m3",
        "delivered_volume_m3",
        "unmet_volume_m3",
    ]:

        zone_accounting_passed = (
            zone_accounting_passed
            and np.allclose(
                zone_comparison[
                    f"{metric}_new"
                ],
                zone_comparison[
                    f"{metric}_reference"
                ],
                atol=1e-6,
                rtol=0,
            )
            and abs(
                float(zones[metric].sum())
                - summary[metric]
            ) <= 1e-6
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
            zone_accounting_passed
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
    }

    capacity_passed = bool(
        capacity_summary[
            "capacity_passed"
        ].all()
    )

    numerical_passed = bool(
        all(checks.values())
    )

    negative_pressure_observations = int(
        (
            results.node["pressure"][
                network.junction_name_list
            ].to_numpy() < 0
        ).sum()
    )

    # --------------------------------------------------
    # THEORETICAL RESOURCE BOUNDS
    # --------------------------------------------------

    bounds = assess_resource_bounds(
        summary["required_volume_m3"],
        sources,
        initial_storage,
        int(times[-1] - times[0]),
        capacities,
    )

    summary.update(bounds)

    # --------------------------------------------------
    # SCENARIO SUMMARY
    # --------------------------------------------------

    summary.update({
        "network_id": NETWORK_ID,
        "scenario_id": scenario_id,
        "capacity_constrained": (
            capacities is not None
        ),
        "total_source_budget_m3": float(
            sources["initial_budget_m3"].sum()
        ),
        "source_withdrawal_m3": source_withdrawal,
        "final_source_storage_m3": float(
            sources["remaining_volume_m3"].sum()
        ),
        "initial_distribution_storage_m3": (
            initial_storage
        ),
        "final_distribution_storage_m3": (
            final_storage
        ),
        "storage_volume_residual_m3": float(
            volume_residual
        ),
        "maximum_mass_balance_residual_lps": float(
            np.abs(mass_residual).max()
        ),
        "negative_junction_pressure_observations": (
            negative_pressure_observations
        ),
        "affected_zones": int(
            (
                zones["affected_consumers"] > 0
            ).sum()
        ),
        "maximum_capacity_excess_lps": float(
            capacity_summary[
                "maximum_capacity_excess_lps"
            ].max()
        ),
        "capacity_violation_observations": int(
            capacity_summary[
                "capacity_violation_observations"
            ].sum()
        ),
        "gross_interzone_transfer_m3": float(
            interzone_summary[
                "gross_transfer_volume_m3"
            ].sum()
        ),
        "redistribution_candidate_pairs": int(
            len(candidates)
        ),
        "direct_candidate_pairs": int(
            candidates[
                "directly_connected"
            ].sum()
        ),
        "reporting_timestamps": int(
            len(times)
        ),
        "numerical_validation_passed": (
            numerical_passed
        ),
        "capacity_constraints_passed": (
            capacity_passed
        ),
        "experiment_validation_passed": bool(
            numerical_passed
            and capacity_passed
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

    # --------------------------------------------------
    # SAVE OUTPUTS
    # --------------------------------------------------

    valve_columns = [
        "source_id",
        "pump_id",
        "valve_id",
        "intermediate_node_id",
        "supply_node_id",
        "capacity_lps",
        "diameter_m",
        "is_synthetic",
    ]

    outputs = {
        "source_configuration.csv": (
            pd.DataFrame(configurations)
        ),
        "valve_configuration.csv": (
            pd.DataFrame(
                valve_configurations,
                columns=valve_columns,
            )
        ),
        "source_summary.csv": sources,
        "source_timeseries.csv": source_series,
        "capacity_summary.csv": capacity_summary,
        "capacity_timeseries.csv": capacity_series,
        "distribution_storage_summary.csv": tanks,
        "system_timeseries.csv": system,
        "zone_summary.csv": zones,
        "zone_timeseries.csv": zone_series,
        "interzone_summary.csv": interzone_summary,
        "interzone_timeseries.csv": interzone_series,
        "redistribution_candidates.csv": candidates,
    }

    for filename, frame in outputs.items():

        frame.to_csv(
            scenario_dir / filename,
            index=False,
        )

    finite.write_json(
        scenario_dir / "scenario_configuration.json",
        {
            "scenario_id": scenario_id,
            "capacities_lps": capacities,
            "normal_source_multiplier": (
                NORMAL_SOURCE_MULTIPLIER
            ),
        },
    )

    summary["runtime_seconds"] = (
        time.perf_counter() - start
    )

    summary.update(
        finite.get_memory_usage()
    )

    summary["binary_cleanup_recovered_mb"] = 0.0

    finite.write_json(
        scenario_dir / "scenario_summary.json",
        summary,
    )

    # --------------------------------------------------
    # GUARDED BINARY CLEANUP
    # --------------------------------------------------

    required_files = list(outputs) + [
        "scenario_configuration.json",
        "scenario_summary.json",
    ]

    outputs_exist = all(
        (scenario_dir / filename).is_file()
        and (
            scenario_dir / filename
        ).stat().st_size > 0
        for filename in required_files
    )

    binary = scenario_dir / "simulation.bin"

    if (
        summary["experiment_validation_passed"]
        and outputs_exist
        and binary.is_file()
    ):

        recovered = (
            binary.stat().st_size / 1024**2
        )

        binary.unlink()

        summary[
            "binary_cleanup_recovered_mb"
        ] = recovered

    finite.write_json(
        scenario_dir / "scenario_summary.json",
        summary,
    )

    print("\nSCENARIO:", scenario_id)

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
        round(
            summary["unmet_volume_m3"],
            3,
        ),
        "m3",
    )

    print(
        "Remaining source water:",
        round(
            summary["final_source_storage_m3"],
            3,
        ),
        "m3",
    )

    print(
        "Numerical validation:",
        numerical_passed,
    )

    print(
        "Capacity constraints:",
        capacity_passed,
    )

    print(
        "Maximum capacity excess:",
        round(
            summary[
                "maximum_capacity_excess_lps"
            ],
            6,
        ),
        "L/s",
    )

    print(
        "Candidate redistribution pairs:",
        summary[
            "redistribution_candidate_pairs"
        ],
    )

    print(
        "Resource deficit lower bound:",
        round(
            summary[
                "resource_deficit_lower_bound_m3"
            ],
            3,
        ),
        "m3",
    )

    print(
        "Rate-limited deficit lower bound:",
        round(
            summary[
                "rate_limited_deficit_lower_bound_m3"
            ],
            3,
        ),
        "m3",
    )

    print(
        "Validation checks:",
        checks,
    )

    print(
        "Binary cleanup:",
        round(
            summary[
                "binary_cleanup_recovered_mb"
            ],
            2,
        ),
        "MB",
    )

    return summary


# ==================================================
# MAIN EXPERIMENT
# ==================================================

def main():

    start = time.perf_counter()

    run_dir = EXPERIMENT_DIR / time.strftime(
        "run_%Y%m%d_%H%M%S"
    )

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

    print(
        "CAPACITY-CONSTRAINED HYDRAULIC EXPERIMENTS"
    )

    print("=" * 65)

    print(
        "Initial memory:",
        finite.get_memory_usage(),
    )

    for scenario_id, capacities in SCENARIOS:

        try:

            summary = execute_scenario(
                scenario_id,
                capacities,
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
            "No capacity scenarios completed."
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
        "capacity_tolerance_lps": (
            CAPACITY_TOLERANCE_LPS
        ),
        "attempted_scenarios": len(SCENARIOS),
        "completed_scenarios": len(summaries),
        "failed_scenarios": len(failures),
        "numerically_validated_scenarios": int(
            comparison[
                "numerical_validation_passed"
            ].sum()
        ),
        "capacity_validated_scenarios": int(
            comparison[
                "capacity_constraints_passed"
            ].sum()
        ),
        "fully_validated_scenarios": int(
            comparison[
                "experiment_validation_passed"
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
            "Experimental source capacity limits.",
            "FCV settings require actual flow verification.",
            "Capacity checks use sampled reporting times.",
            "No source replenishment.",
            "Resource bounds are optimistic volume bounds.",
            "Storage reserves are screened but not enforced.",
            "Interzone connections remain passively open.",
            "Candidate zones are not verified donors.",
            "No active redistribution optimization yet.",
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
        "final_source_storage_m3",
        "maximum_capacity_excess_lps",
        "redistribution_candidate_pairs",
        "numerical_validation_passed",
        "capacity_constraints_passed",
        "full_service_passed",
    ]

    print("\nCAPACITY CONSTRAINT COMPARISON")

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
