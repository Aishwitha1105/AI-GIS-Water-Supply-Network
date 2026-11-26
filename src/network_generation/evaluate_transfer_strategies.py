
"""Evaluate localized disruption before transfer optimization."""

import gc
import hashlib
import time
import traceback

import numpy as np
import pandas as pd
import wntr

import simulate_capacity_constraints as capacity
import simulate_finite_sources as finite
import simulate_localized_disruptions as local

from network_config import (
    NETWORK_FILE,
    OUTPUT_DIR,
)


EXPERIMENT_DIR = (
    OUTPUT_DIR / "transfer_strategy_assessment"
)

SOURCE_CAPACITIES_LPS = [65, 65, 65]

DISRUPTED_PIPE = "MAIN_S3_E"

RECEIVER_ZONE = "E"

SCENARIOS = [
    ("R0_normal_reference", False, 1.0),
    ("R1_direct_supply_failure", True, 1.0),
    ("R2_failure_demand_stress", True, 1.75),
]


def configure_network(
    pipeline_failure,
    demand_multiplier,
):

    network, sources, valves = (
        capacity.configure_network(
            SOURCE_CAPACITIES_LPS
        )
    )

    if pipeline_failure:

        pipe = network.get_link(
            DISRUPTED_PIPE
        )

        pipe.initial_status = (
            wntr.network.LinkStatus.Closed
        )

    consumers = pd.read_csv(
        OUTPUT_DIR / "consumer_junctions.csv"
    )

    receiver_nodes = consumers.loc[
        consumers["zone_id"] == RECEIVER_ZONE,
        "node_id",
    ]

    for node_id in receiver_nodes:

        node = network.get_node(node_id)

        for demand in node.demand_timeseries_list:

            demand.base_value *= demand_multiplier

    return network, sources, valves


def execute_scenario(
    scenario_id,
    pipeline_failure,
    demand_multiplier,
    scenario_dir,
):

    start = time.perf_counter()

    scenario_dir.mkdir(
        parents=True,
        exist_ok=False,
    )

    network, configurations, valves = (
        configure_network(
            pipeline_failure,
            demand_multiplier,
        )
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
        capacity.analyze_capacity(
            results,
            configurations,
            valves,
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

    # ---------------------------------------------
    # Verify the disrupted pipeline
    # ---------------------------------------------

    pipe_flow_lps = (
        results.link["flowrate"][DISRUPTED_PIPE]
        .to_numpy(dtype=np.float64)
        * 1000
    )

    pipe_status = (
        results.link["status"][DISRUPTED_PIPE]
        .to_numpy()
    )

    maximum_disrupted_pipe_flow = float(
        np.abs(pipe_flow_lps).max()
    )

    disruption_passed = (
        not pipeline_failure
        or (
            maximum_disrupted_pipe_flow <= 0.001
            and np.all(pipe_status == 0)
        )
    )

    # ---------------------------------------------
    # Water accounting
    # ---------------------------------------------

    mass_residual = (
        results.node["demand"]
        .to_numpy(dtype=np.float64)
        .sum(axis=1)
        * 1000
    )

    source_withdrawal = float(
        sources["net_withdrawal_m3"].sum()
    )

    initial_storage = float(total_storage[0])

    final_storage = float(total_storage[-1])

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
                zone_comparison[f"{metric}_new"],
                zone_comparison[f"{metric}_reference"],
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
        "capacity_constraints_passed": bool(
            capacity_summary["capacity_passed"].all()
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
        "pipeline_disruption_passed": bool(
            disruption_passed
        ),
    }

    validation_passed = bool(
        all(checks.values())
    )

    # ---------------------------------------------
    # Resource availability assessment
    # ---------------------------------------------

    bounds = capacity.assess_resource_bounds(
        summary["required_volume_m3"],
        sources,
        initial_storage,
        int(times[-1] - times[0]),
        SOURCE_CAPACITIES_LPS,
    )

    summary.update(bounds)

    receiver = zones.loc[
        zones["zone_id"] == RECEIVER_ZONE
    ].iloc[0]

    other_zones = zones.loc[
        zones["zone_id"] != RECEIVER_ZONE
    ]

    receiver_candidates = candidates

    if "receiver_zone" in candidates.columns:

        receiver_candidates = candidates.loc[
            candidates["receiver_zone"]
            == RECEIVER_ZONE
        ]

    elif "receiver_zone_id" in candidates.columns:

        receiver_candidates = candidates.loc[
            candidates["receiver_zone_id"]
            == RECEIVER_ZONE
        ]

    else:

        receiver_candidates = candidates.iloc[0:0]

    # ---------------------------------------------
    # Save scenario summary
    # ---------------------------------------------

    summary.update({
        "scenario_id": scenario_id,
        "pipeline_failure": pipeline_failure,
        "receiver_zone": RECEIVER_ZONE,
        "receiver_demand_multiplier": demand_multiplier,
        "receiver_unmet_volume_m3": float(
            receiver["unmet_volume_m3"]
        ),
        "receiver_satisfaction_pct": float(
            receiver["satisfaction_pct"]
        ),
        "receiver_minimum_pressure_m": float(
            receiver["minimum_pressure_m"]
        ),
        "other_zones_unmet_volume_m3": float(
            other_zones["unmet_volume_m3"].sum()
        ),
        "affected_zones": int(
            (zones["affected_consumers"] > 0).sum()
        ),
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
        "maximum_disrupted_pipe_flow_lps": (
            maximum_disrupted_pipe_flow
        ),
        "redistribution_candidate_pairs": int(
            len(candidates)
        ),
        "receiver_candidate_pairs": int(
            len(receiver_candidates)
        ),
        "validation_passed": validation_passed,
        "validation_checks": checks,
        "is_synthetic": True,
    })

    system["distribution_storage_m3"] = (
        total_storage
    )

    system["mass_balance_residual_lps"] = (
        mass_residual
    )

    disruption_series = pd.DataFrame({
        "time_seconds": times,
        "time_hours": times / 3600,
        "pipeline_id": DISRUPTED_PIPE,
        "flow_lps": pipe_flow_lps,
        "status": pipe_status,
    })

    outputs = {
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
        "disrupted_pipeline_timeseries.csv": (
            disruption_series
        ),
    }

    for filename, frame in outputs.items():

        frame.to_csv(
            scenario_dir / filename,
            index=False,
        )

    summary["runtime_seconds"] = (
        time.perf_counter() - start
    )

    summary["binary_cleanup_recovered_mb"] = 0.0

    finite.write_json(
        scenario_dir / "scenario_summary.json",
        summary,
    )

    # ---------------------------------------------
    # Guarded binary cleanup
    # ---------------------------------------------

    required_files = list(outputs) + [
        "scenario_summary.json"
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
        validation_passed
        and outputs_exist
        and binary.is_file()
    ):

        summary["binary_cleanup_recovered_mb"] = (
            binary.stat().st_size / 1024**2
        )

        binary.unlink()

    finite.write_json(
        scenario_dir / "scenario_summary.json",
        summary,
    )

    print("\nSCENARIO:", scenario_id)

    print(
        "System satisfaction:",
        round(summary["demand_satisfaction_pct"], 6),
        "%",
    )

    print(
        "Zone E satisfaction:",
        round(summary["receiver_satisfaction_pct"], 6),
        "%",
    )

    print(
        "Zone E unmet demand:",
        round(summary["receiver_unmet_volume_m3"], 3),
        "m3",
    )

    print(
        "Other zones unmet demand:",
        round(summary["other_zones_unmet_volume_m3"], 3),
        "m3",
    )

    print(
        "Candidate redistribution pairs:",
        len(candidates),
    )

    print(
        "Resource deficit lower bound:",
        round(
            summary["resource_deficit_lower_bound_m3"],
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

    print("Validation:", validation_passed)

    print("Validation checks:", checks)

    print("\nZONE SUMMARY")

    print(
        zones[[
            "zone_id",
            "unmet_volume_m3",
            "satisfaction_pct",
            "minimum_pressure_m",
            "minimum_storage_pct",
            "net_interzone_import_m3",
        ]].to_string(index=False)
    )

    if not candidates.empty:

        print("\nREDISTRIBUTION CANDIDATES")

        print(
            candidates.to_string(index=False)
        )

    return summary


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

    print("LOCALIZED TRANSFER STRATEGY ASSESSMENT")

    print("=" * 65)

    for scenario_id, failure, multiplier in SCENARIOS:

        try:

            summaries.append(
                execute_scenario(
                    scenario_id,
                    failure,
                    multiplier,
                    run_dir / scenario_id,
                )
            )

        except Exception as error:

            failures.append({
                "scenario_id": scenario_id,
                "error": str(error),
                "traceback": traceback.format_exc(),
            })

            print(
                "FAILED:",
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

    if final_hash != original_hash:

        raise RuntimeError(
            "Original network was modified."
        )

    if not summaries:

        raise RuntimeError(
            "No scenarios completed."
        )

    comparison = pd.DataFrame(summaries)

    comparison.to_csv(
        run_dir / "scenario_comparison.csv",
        index=False,
    )

    print("\nSCENARIO COMPARISON")

    print(
        comparison[[
            "scenario_id",
            "receiver_unmet_volume_m3",
            "other_zones_unmet_volume_m3",
            "demand_satisfaction_pct",
            "redistribution_candidate_pairs",
            "validation_passed",
        ]].to_string(index=False)
    )

    metadata = {
        "original_network_unchanged": True,
        "original_network_sha256": original_hash,
        "attempted_scenarios": len(SCENARIOS),
        "completed_scenarios": len(summaries),
        "failed_scenarios": len(failures),
        "validated_scenarios": int(
            comparison["validation_passed"].sum()
        ),
        "runtime_seconds": (
            time.perf_counter() - start
        ),
        "memory": finite.get_memory_usage(),
        "limitations": [
            "Synthetic disruption scenarios.",
            "Pipeline closure lasts the full simulation.",
            "Interzone pipes remain passively open.",
            "Reserve threshold is screening only.",
            "No active transfer optimization yet.",
            "Candidate donors require hydraulic verification.",
        ],
    }

    finite.write_json(
        run_dir / "experiment_metadata.json",
        metadata,
    )

    print("\nEXPERIMENT METADATA")

    print(metadata)

    print("\nResults directory:", run_dir)


if __name__ == "__main__":

    main()
