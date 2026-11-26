
"""Hydraulically constrained water redistribution optimization.

Evaluates discrete pump operating strategies using EPANET.
All recommendations are simulation-based, not physical controls.
"""

import gc
import hashlib
import itertools
import json
import time
import traceback

import numpy as np
import pandas as pd
import wntr

import simulate_finite_sources as finite
import simulate_localized_disruptions as local
import simulate_capacity_constraints as capacity

from network_config import (
    NETWORK_ID,
    NETWORK_FILE,
    OUTPUT_DIR,
)


# ==================================================
# CONFIGURATION
# ==================================================

EXPERIMENT_DIR = (
    OUTPUT_DIR / "redistribution_optimization_v2"
)

OPERATING_OBJECTIVE = "routine"  # or "high_storage"

SOURCE_IDS = ["S1", "S2", "S3"]

ZONE_IDS = ["A", "B", "C", "D", "E"]

REQUIRED_PRESSURE_M = 25.0

PROTECTED_STORAGE_PCT = 20.0

MAXIMUM_PUMP_SPEED = 1.0

PUMP_EFFICIENCY = 0.75

WATER_DENSITY = 1000.0

GRAVITY = 9.81

VOLUME_TOLERANCE_M3 = 0.01

PRESSURE_TOLERANCE_M = 0.001

STORAGE_TOLERANCE_PCT = 0.001

FLOW_TOLERANCE_LPS = 0.001


CASES = [
    {
        "case_id": "O0_normal",
        "capacities_lps": [65, 65, 65],
        "baseline_speeds": [0.95, 0.95, 0.95],
        "closed_pipes": [],
        "demand_factors": {},
    },
    {
        "case_id": "O1_local_disruption",
        "capacities_lps": [65, 65, 65],
        "baseline_speeds": [0.95, 0.95, 0.95],
        "closed_pipes": ["MAIN_S3_E"],
        "demand_factors": {"E": 1.75},
    },
    {
        "case_id": "O2_capacity_deficit",
        "capacities_lps": [30, 30, 30],
        "baseline_speeds": [0.95, 0.95, 0.95],
        "closed_pipes": [],
        "demand_factors": {},
    },
    {
        "case_id": "O3_reduced_pump_operation",
        "capacities_lps": [65, 65, 65],
        "baseline_speeds": [0.80, 0.80, 0.80],
        "closed_pipes": ["MAIN_S3_E"],
        "demand_factors": {"E": 1.75},
    },
]


# ==================================================
# NETWORK CONFIGURATION
# ==================================================

def configure_network(case, speeds):

    network, sources, valves = (
        capacity.configure_network(
            case["capacities_lps"]
        )
    )

    for source_id, speed in zip(
        SOURCE_IDS,
        speeds,
    ):

        if not 0 < speed <= MAXIMUM_PUMP_SPEED:

            raise ValueError(
                "Invalid pump operating speed."
            )

        pump = network.get_link(
            f"PU_{source_id}"
        )

        pump.base_speed = float(speed)

    for pipe_id in case["closed_pipes"]:

        pipe = network.get_link(pipe_id)

        pipe.initial_status = (
            wntr.network.LinkStatus.Closed
        )

    consumers = pd.read_csv(
        OUTPUT_DIR / "consumer_junctions.csv",
        usecols=["node_id", "zone_id"],
    )

    for row in consumers.itertuples(index=False):

        factor = case["demand_factors"].get(
            row.zone_id,
            1.0,
        )

        node = network.get_node(row.node_id)

        for demand in node.demand_timeseries_list:

            demand.base_value *= factor

    return network, sources, valves


# ==================================================
# PUMP ENERGY ESTIMATION
# ==================================================

def calculate_pump_energy(
    network,
    results,
    times,
):

    intervals = np.diff(
        times,
        append=times[-1],
    ).astype(np.float64)

    records = []

    for pump_id, pump in network.pumps():

        flow = (
            results.link["flowrate"][pump_id]
            .to_numpy(dtype=np.float64)
        )

        start_head = (
            results.node["head"][
                pump.start_node_name
            ].to_numpy(dtype=np.float64)
        )

        end_head = (
            results.node["head"][
                pump.end_node_name
            ].to_numpy(dtype=np.float64)
        )

        status = (
            results.link["status"][pump_id]
            .to_numpy()
        )

        head_gain = end_head - start_head

        operating = (
            (status > 0)
            & (flow > FLOW_TOLERANCE_LPS / 1000)
        )

        invalid_head = (
            operating
            & (head_gain < -PRESSURE_TOLERANCE_M)
        )

        power_kw = np.where(
            operating,
            WATER_DENSITY
            * GRAVITY
            * np.maximum(flow, 0)
            * np.maximum(head_gain, 0)
            / (1000 * PUMP_EFFICIENCY),
            0.0,
        )

        energy_kwh = float(
            np.sum(
                power_kw * intervals / 3600
            )
        )

        records.append({
            "pump_id": pump_id,
            "speed": float(pump.base_speed),
            "energy_kwh": energy_kwh,
            "maximum_power_kw": float(
                power_kw.max()
            ),
            "invalid_head_observations": int(
                invalid_head.sum()
            ),
        })

    return pd.DataFrame(records)


# ==================================================
# HYDRAULIC STRATEGY EVALUATION
# ==================================================

def evaluate_strategy(
    case,
    strategy_id,
    speeds,
    strategy_dir,
):

    start = time.perf_counter()

    strategy_dir.mkdir(
        parents=True,
        exist_ok=False,
    )

    network, configurations, valves = (
        configure_network(case, speeds)
    )

    results = wntr.sim.EpanetSimulator(
        network
    ).run_sim(
        file_prefix=str(
            strategy_dir / "simulation"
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

    energy = calculate_pump_energy(
        network,
        results,
        times,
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

    initial_storage = float(
        total_storage[0]
    )

    final_storage = float(
        total_storage[-1]
    )

    source_withdrawal = float(
        sources["net_withdrawal_m3"].sum()
    )

    volume_residual = (
        source_withdrawal
        + initial_storage
        - final_storage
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
        == len(ZONE_IDS)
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

    # ---------------------------------------------
    # Verify that disruptions remain unchanged
    # ---------------------------------------------

    disruption_passed = True

    for pipe_id in case["closed_pipes"]:

        flow_lps = (
            results.link["flowrate"][pipe_id]
            .to_numpy(dtype=np.float64)
            * 1000
        )

        status = (
            results.link["status"][pipe_id]
            .to_numpy()
        )

        disruption_passed = (
            disruption_passed
            and np.abs(flow_lps).max()
            <= FLOW_TOLERANCE_LPS
            and np.all(status == 0)
        )

    # ---------------------------------------------
    # Hydraulic and numerical validation
    # ---------------------------------------------

    checks = {
        "source_budgets_passed": bool(
            sources["budget_passed"].all()
        ),
        "capacity_constraints_passed": bool(
            capacity_summary[
                "capacity_passed"
            ].all()
        ),
        "tank_limits_passed": bool(
            tanks["level_violations"].sum() == 0
        ),
        "mass_balance_passed": bool(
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
        "disruptions_preserved": bool(
            disruption_passed
        ),
        "pump_energy_screening_passed": bool(
            energy[
                "invalid_head_observations"
            ].sum() == 0
        ),
    }

    validation_passed = bool(
        all(checks.values())
    )

    bounds = capacity.assess_resource_bounds(
        summary["required_volume_m3"],
        sources,
        initial_storage,
        int(times[-1] - times[0]),
        case["capacities_lps"],
    )

    summary.update(bounds)

    negative_pressure_observations = int(
        (
            results.node["pressure"][
                network.junction_name_list
            ].to_numpy() < 0
        ).sum()
    )

    total_energy = float(
        energy["energy_kwh"].sum()
    )

    delivered = summary[
        "delivered_volume_m3"
    ]

    summary.update({
        "network_id": NETWORK_ID,
        "case_id": case["case_id"],
        "strategy_id": strategy_id,
        "S1_speed": float(speeds[0]),
        "S2_speed": float(speeds[1]),
        "S3_speed": float(speeds[2]),
        "energy_kwh": total_energy,
        "energy_kwh_per_m3": (
            total_energy / delivered
            if delivered > 0 else None
        ),
        "minimum_zone_satisfaction_pct": float(
            zones["satisfaction_pct"].min()
        ),
        "minimum_zone_storage_pct": float(
            zones["minimum_storage_pct"].min()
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
        "negative_junction_pressure_observations": (
            negative_pressure_observations
        ),
        "maximum_mass_balance_residual_lps": float(
            np.abs(mass_residual).max()
        ),
        "validation_passed": validation_passed,
        "validation_checks": checks,
        "full_service_passed": bool(
            summary["affected_consumer_nodes"] == 0
            and summary["minimum_consumer_pressure_m"]
            >= REQUIRED_PRESSURE_M
            and negative_pressure_observations == 0
        ),
        "all_zone_reserves_passed": bool(
            zones["minimum_storage_pct"].min()
            >= PROTECTED_STORAGE_PCT
            - STORAGE_TOLERANCE_PCT
        ),
        "redistribution_candidate_pairs": int(
            len(candidates)
        ),
        "is_synthetic": True,
    })

    system["distribution_storage_m3"] = (
        total_storage
    )

    system["mass_balance_residual_lps"] = (
        mass_residual
    )

    outputs = {
        "zone_summary.csv": zones,
        "zone_timeseries.csv": zone_series,
        "system_timeseries.csv": system,
        "source_summary.csv": sources,
        "source_timeseries.csv": source_series,
        "capacity_summary.csv": capacity_summary,
        "distribution_storage_summary.csv": tanks,
        "interzone_summary.csv": interzone_summary,
        "interzone_timeseries.csv": interzone_series,
        "redistribution_candidates.csv": candidates,
        "pump_energy_summary.csv": energy,
    }

    for filename, frame in outputs.items():

        frame.to_csv(
            strategy_dir / filename,
            index=False,
        )

    finite.write_json(
        strategy_dir / "strategy_configuration.json",
        {
            "case": case,
            "strategy_id": strategy_id,
            "pump_speeds": list(speeds),
        },
    )

    summary["runtime_seconds"] = (
        time.perf_counter() - start
    )

    summary["binary_cleanup_recovered_mb"] = 0.0

    finite.write_json(
        strategy_dir / "strategy_summary.json",
        summary,
    )

    required_files = list(outputs) + [
        "strategy_summary.json",
        "strategy_configuration.json",
    ]

    binary = strategy_dir / "simulation.bin"

    if (
        validation_passed
        and binary.is_file()
        and all(
            (strategy_dir / name).is_file()
            and (
                strategy_dir / name
            ).stat().st_size > 0
            for name in required_files
        )
    ):

        summary["binary_cleanup_recovered_mb"] = (
            binary.stat().st_size / 1024**2
        )

        binary.unlink()

    finite.write_json(
        strategy_dir / "strategy_summary.json",
        summary,
    )

    print(
        strategy_id,
        "| satisfaction:",
        round(summary["demand_satisfaction_pct"], 6),
        "| unmet m3:",
        round(summary["unmet_volume_m3"], 3),
        "| energy kWh:",
        round(total_energy, 3),
        "| validation:",
        validation_passed,
    )

    return summary, zones, zone_series


# ==================================================
# DYNAMIC RECEIVER AND DONOR IDENTIFICATION
# ==================================================

def identify_receivers(zones):

    return sorted(
        zones.loc[
            zones["unmet_volume_m3"]
            > VOLUME_TOLERANCE_M3,
            "zone_id",
        ].tolist()
    )


def identify_connected_partners(receivers):

    connections = pd.read_csv(
        OUTPUT_DIR / "interzone_connections.csv",
        usecols=["zone_a", "zone_b"],
    )

    partners = set()

    for row in connections.itertuples(index=False):

        if row.zone_a in receivers:

            partners.add(row.zone_b)

        if row.zone_b in receivers:

            partners.add(row.zone_a)

    return sorted(
        partners - set(receivers)
    )


# ==================================================
# DONOR PROTECTION AND STRATEGY FEASIBILITY
# ==================================================

def assess_strategy(
    baseline,
    baseline_zones,
    baseline_series,
    candidate,
    candidate_zones,
    candidate_series,
    receivers,
):

    base = baseline_zones.set_index(
        "zone_id"
    )

    new = candidate_zones.set_index(
        "zone_id"
    )

    protected_zones = sorted(
        set(ZONE_IDS) - set(receivers)
    )

    receiver_before = float(
        base.loc[
            receivers,
            "unmet_volume_m3",
        ].sum()
    )

    receiver_after = float(
        new.loc[
            receivers,
            "unmet_volume_m3",
        ].sum()
    )

    receiver_improvement = (
        receiver_before - receiver_after
    )

    system_improvement = (
        baseline["unmet_volume_m3"]
        - candidate["unmet_volume_m3"]
    )

    # Compare every zone at matching timestamps.
    comparison = baseline_series.merge(
        candidate_series,
        on=["zone_id", "time_seconds"],
        suffixes=("_base", "_new"),
        validate="one_to_one",
    )

    complete_comparison = (
        len(comparison)
        == len(baseline_series)
        == len(candidate_series)
    )

    protected = comparison.loc[
        comparison["zone_id"].isin(
            protected_zones
        )
    ]

    receiver_rows = comparison.loc[
        comparison["zone_id"].isin(
            receivers
        )
    ]

    # No additional unmet demand at sampled times
    # in any protected zone.
    no_protected_shortage_increase = bool(
        (
            protected["unmet_demand_lps_new"]
            <= protected["unmet_demand_lps_base"]
            + FLOW_TOLERANCE_LPS
        ).all()
    )

    no_zone_volume_increase = bool(
        (
            new["unmet_volume_m3"]
            <= base["unmet_volume_m3"]
            + VOLUME_TOLERANCE_M3
        ).all()
    )

    protected_pressure_passed = bool(
        (
            protected["minimum_pressure_m_new"]
            >= REQUIRED_PRESSURE_M
            - PRESSURE_TOLERANCE_M
        ).all()
    )

    protected_storage_passed = bool(
        (
            protected["storage_pct_new"]
            >= PROTECTED_STORAGE_PCT
            - STORAGE_TOLERANCE_PCT
        ).all()
    )

    # Require protected zones to retain at least
    # the experimental reserve throughout.
    # Receiver zones may remain partially deficient.
    receiver_no_sampled_worsening = bool(
        (
            receiver_rows["unmet_demand_lps_new"]
            <= receiver_rows["unmet_demand_lps_base"]
            + FLOW_TOLERANCE_LPS
        ).all()
    )

    same_required_demand = bool(
        np.allclose(
            comparison["required_demand_lps_base"],
            comparison["required_demand_lps_new"],
            atol=1e-6,
            rtol=0,
        )
    )

    checks = {
        "baseline_validated": bool(
            baseline["validation_passed"]
        ),
        "candidate_validated": bool(
            candidate["validation_passed"]
        ),
        "complete_time_comparison": bool(
            complete_comparison
        ),
        "same_required_demand": same_required_demand,
        "receiver_improved": bool(
            receiver_improvement
            > VOLUME_TOLERANCE_M3
        ),
        "system_improved": bool(
            system_improvement
            > VOLUME_TOLERANCE_M3
        ),
        "no_zone_volume_increase": (
            no_zone_volume_increase
        ),
        "protected_shortage_passed": (
            no_protected_shortage_increase
        ),
        "protected_pressure_passed": (
            protected_pressure_passed
        ),
        "protected_storage_passed": (
            protected_storage_passed
        ),
        "receiver_no_sampled_worsening": (
            receiver_no_sampled_worsening
        ),
        "no_negative_junction_pressure": bool(
            candidate[
                "negative_junction_pressure_observations"
            ] == 0
        ),
    }

    # Complete recovery must protect every zone, including receivers.
    if candidate["unmet_volume_m3"] <= VOLUME_TOLERANCE_M3:
        checks["complete_recovery_service"] = bool(candidate["full_service_passed"])
        checks["all_zone_reserves"] = bool(candidate["all_zone_reserves_passed"])

    feasible = bool(all(checks.values()))

    return {
        "strategy_id": candidate["strategy_id"],
        "receiver_unmet_before_m3": receiver_before,
        "receiver_unmet_after_m3": receiver_after,
        "receiver_improvement_m3": (
            receiver_improvement
        ),
        "system_improvement_m3": (
            system_improvement
        ),
        "protected_zones": protected_zones,
        "feasible": feasible,
        "failed_constraints": [
            key
            for key, passed in checks.items()
            if not passed
        ],
        "feasibility_checks": checks,
    }


# ==================================================
# CANDIDATE STRATEGY GENERATION
# ==================================================

def generate_strategies(baseline_speeds):

    options = []

    for speed in baseline_speeds:

        # Evaluate current, intermediate and
        # maximum permitted operating speeds.
        levels = sorted(set([
            round(float(speed), 4),
            round(
                (
                    speed + MAXIMUM_PUMP_SPEED
                ) / 2,
                4,
            ),
            MAXIMUM_PUMP_SPEED,
        ]))

        options.append(levels)

    baseline_tuple = tuple(
        baseline_speeds
    )

    strategies = [
        tuple(float(value) for value in values)
        for values in itertools.product(*options)
        if tuple(values) != baseline_tuple
    ]

    return strategies


# ==================================================
# CASE OPTIMIZATION
# ==================================================

def optimize_case(case, case_dir):

    case_dir.mkdir(
        parents=True,
        exist_ok=False,
    )

    print("\n" + "=" * 65)

    print("CASE:", case["case_id"])

    print("=" * 65)

    baseline, baseline_zones, baseline_series = (
        evaluate_strategy(
            case,
            "P00_baseline",
            case["baseline_speeds"],
            case_dir / "P00_baseline",
        )
    )

    receivers = identify_receivers(
        baseline_zones
    )

    partners = identify_connected_partners(
        receivers
    )

    recommendation = {
        "case_id": case["case_id"],
        "receiver_zones": receivers,
        "connected_potential_partners": partners,
        "baseline_unmet_m3": baseline[
            "unmet_volume_m3"
        ],
        "baseline_satisfaction_pct": baseline[
            "demand_satisfaction_pct"
        ],
        "resource_deficit_lower_bound_m3": baseline[
            "resource_deficit_lower_bound_m3"
        ],
        "rate_limited_deficit_lower_bound_m3": baseline[
            "rate_limited_deficit_lower_bound_m3"
        ],
        "selected_strategy_id": None,
        "selected_pump_speeds": None,
        "selected_unmet_m3": None,
        "selected_satisfaction_pct": None,
        "shortage_reduction_m3": 0.0,
        "evaluated_candidates": 0,
        "feasible_candidates": 0,
        "failed_candidate_executions": 0,
        "physical_control_executed": False,
        "verification_status": "NOT_APPLICABLE",
        "verified_donor_transfer": False,
        "is_synthetic": True,
    }

    strategy_records = [baseline]

    feasibility_records = []

    feasible_strategies = []

    failures = []

    if not baseline["validation_passed"]:

        recommendation["decision"] = (
            "INVALID_BASELINE"
        )

        recommendation["reason"] = (
            "Baseline hydraulic validation failed."
        )

    elif not receivers:

        if (
            baseline["full_service_passed"]
            and baseline["all_zone_reserves_passed"]
        ):

            recommendation["decision"] = (
                "MAINTAIN_OPERATION"
            )

            recommendation["reason"] = (
                "Adequate consumer service and "
                "acceptable storage reserves."
            )

        else:

            recommendation["decision"] = (
                "OPERATIONAL_REVIEW_REQUIRED"
            )

            recommendation["reason"] = (
                "No material zone shortage, but "
                "pressure or reserve requirements "
                "are not fully satisfied."
            )

    elif (
        baseline[
            "rate_limited_deficit_lower_bound_m3"
        ] > VOLUME_TOLERANCE_M3
    ):

        recommendation["decision"] = (
            "FULL_SERVICE_INFEASIBLE_UNDER_CURRENT_CAPACITY"
        )

        recommendation["reason"] = (
            "The optimistic available-volume bound "
            "is below required demand. Full service "
            "cannot be restored through redistribution "
            "alone under the current constraints. "
            "Consider demand management, additional "
            "supply or increased delivery capacity."
        )

        recommendation[
            "partial_improvement_search_skipped"
        ] = True

    else:

        strategies = generate_strategies(
            case["baseline_speeds"]
        )

        print(
            "Receiver zones:",
            receivers,
        )

        print(
            "Connected potential partners:",
            partners,
        )

        print(
            "Candidate strategies:",
            len(strategies),
        )

        for index, speeds in enumerate(
            strategies,
            start=1,
        ):

            strategy_id = f"P{index:02d}"

            try:

                candidate, zones, series = (
                    evaluate_strategy(
                        case,
                        strategy_id,
                        speeds,
                        case_dir / strategy_id,
                    )
                )

                strategy_records.append(
                    candidate
                )

                assessment = assess_strategy(
                    baseline,
                    baseline_zones,
                    baseline_series,
                    candidate,
                    zones,
                    series,
                    receivers,
                )

                feasibility_records.append(
                    assessment
                )

                finite.write_json(
                    case_dir
                    / strategy_id
                    / "feasibility_assessment.json",
                    assessment,
                )

                if assessment["feasible"]:

                    feasible_strategies.append(
                        (candidate, assessment)
                    )

                print(
                    "Feasible:",
                    assessment["feasible"],
                    "| Failed constraints:",
                    assessment["failed_constraints"],
                )

            except Exception as error:

                failures.append({
                    "strategy_id": strategy_id,
                    "pump_speeds": list(speeds),
                    "error": str(error),
                    "traceback": traceback.format_exc(),
                })

                print(
                    "FAILED:",
                    strategy_id,
                    str(error),
                )

            finally:

                gc.collect()

        recommendation["evaluated_candidates"] = (
            len(feasibility_records)
        )

        recommendation["feasible_candidates"] = (
            len(feasible_strategies)
        )

        recommendation[
            "failed_candidate_executions"
        ] = len(failures)

        if feasible_strategies:

            objective = case.get("objective", OPERATING_OBJECTIVE)
            if objective not in {"routine", "high_storage"}:
                raise ValueError("Unknown operating objective")

            def rank(item, mode):
                candidate, assessment = item
                common = (
                    assessment["receiver_unmet_after_m3"],
                    candidate["unmet_volume_m3"],
                    -candidate["minimum_zone_satisfaction_pct"],
                )
                energy = candidate["energy_kwh"]
                storage = candidate["final_distribution_storage_m3"]
                return common + ((energy, -storage) if mode == "routine"
                                 else (-storage, energy)) + (candidate["strategy_id"],)

            def alternative(item):
                c, a = item
                return {key: c[key] for key in (
                    "strategy_id", "S1_speed", "S2_speed", "S3_speed",
                    "unmet_volume_m3", "energy_kwh", "full_service_passed",
                    "all_zone_reserves_passed", "minimum_zone_storage_pct",
                    "final_distribution_storage_m3", "final_source_storage_m3",
                )}

            recommendation["operating_objective"] = objective
            recommendation["alternatives"] = {
                mode: alternative(min(feasible_strategies, key=lambda item: rank(item, mode)))
                for mode in ("routine", "high_storage")
            }
            feasible_strategies.sort(key=lambda item: rank(item, objective))

            selected, assessment = (
                feasible_strategies[0]
            )

            recommendation.update({
                "decision": (
                    "PUMP_RECOVERY_CANDIDATE"
                ),
                "verification_status": "PENDING_ONE_MINUTE_VERIFICATION",
                "verified_donor_transfer": False,
                "reason": (
                    "A simulated operational strategy "
                    "reduces unmet demand while "
                    "satisfying the implemented "
                    "hydraulic protection constraints."
                ),
                "selected_strategy_id": selected[
                    "strategy_id"
                ],
                "selected_pump_speeds": [
                    selected["S1_speed"],
                    selected["S2_speed"],
                    selected["S3_speed"],
                ],
                "selected_unmet_m3": selected[
                    "unmet_volume_m3"
                ],
                "selected_satisfaction_pct": selected[
                    "demand_satisfaction_pct"
                ],
                "shortage_reduction_m3": assessment[
                    "system_improvement_m3"
                ],
                "receiver_shortage_reduction_m3": (
                    assessment[
                        "receiver_improvement_m3"
                    ]
                ),
                "baseline_energy_kwh": baseline[
                    "energy_kwh"
                ],
                "selected_energy_kwh": selected[
                    "energy_kwh"
                ],
                "energy_difference_kwh": (
                    selected["energy_kwh"]
                    - baseline["energy_kwh"]
                ),
                "protected_zones": assessment[
                    "protected_zones"
                ],
                "feasibility_checks": assessment[
                    "feasibility_checks"
                ],
                "selected_full_service": selected[
                    "full_service_passed"
                ],
            })

        else:

            recommendation["decision"] = (
                "NO_SAFE_STRATEGY_FOUND"
            )

            recommendation["reason"] = (
                "No successfully evaluated candidate "
                "satisfies every implemented constraint."
            )

        recommendation["search_complete"] = bool(
            not failures
            and len(feasibility_records)
            == len(strategies)
        )

    if recommendation["decision"] == (
        "MAINTAIN_OPERATION"
    ):

        recommendation.update({
            "selected_strategy_id": (
                baseline["strategy_id"]
            ),
            "selected_pump_speeds": (
                case["baseline_speeds"]
            ),
            "selected_unmet_m3": (
                baseline["unmet_volume_m3"]
            ),
            "selected_satisfaction_pct": (
                baseline["demand_satisfaction_pct"]
            ),
        })

    pd.DataFrame(
        strategy_records
    ).to_csv(
        case_dir / "strategy_comparison.csv",
        index=False,
    )

    finite.write_json(
        case_dir / "feasibility_assessments.json",
        feasibility_records,
    )

    finite.write_json(
        case_dir / "failed_candidates.json",
        failures,
    )

    finite.write_json(
        case_dir / "recommendation.json",
        recommendation,
    )

    print("\nRECOMMENDATION")

    print(
        json.dumps(
            recommendation,
            indent=4,
        )
    )

    return recommendation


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

    recommendations = []

    failures = []

    print("=" * 65)

    print(
        "HYDRAULIC WATER REDISTRIBUTION OPTIMIZATION"
    )

    print("=" * 65)

    for case in CASES:

        try:

            recommendation = optimize_case(
                case,
                run_dir / case["case_id"],
            )

            recommendations.append(
                recommendation
            )

        except Exception as error:

            failures.append({
                "case_id": case["case_id"],
                "error": str(error),
                "traceback": traceback.format_exc(),
            })

            print(
                "CASE FAILED:",
                case["case_id"],
                str(error),
            )

        finally:

            gc.collect()

    final_hash = hashlib.sha256(
        NETWORK_FILE.read_bytes()
    ).hexdigest()

    if original_hash != final_hash:

        raise RuntimeError(
            "Original network file was modified."
        )

    finite.write_json(
        run_dir / "failed_cases.json",
        failures,
    )

    finite.write_json(
        run_dir / "recommendations.json",
        recommendations,
    )

    if not recommendations:

        raise RuntimeError(
            "No optimization cases completed."
        )

    comparison = pd.DataFrame(
        recommendations
    )

    comparison.to_csv(
        run_dir / "optimization_comparison.csv",
        index=False,
    )

    metadata = {
        "network_id": NETWORK_ID,
        "original_network_unchanged": True,
        "original_network_sha256": original_hash,
        "attempted_cases": len(CASES),
        "completed_cases": len(recommendations),
        "failed_cases": len(failures),
        "total_evaluated_candidates": int(
            comparison[
                "evaluated_candidates"
            ].sum()
        ),
        "total_feasible_candidates": int(
            comparison[
                "feasible_candidates"
            ].sum()
        ),
        "total_failed_candidate_executions": int(
            comparison[
                "failed_candidate_executions"
            ].sum()
        ),
        "protected_storage_pct": (
            PROTECTED_STORAGE_PCT
        ),
        "required_pressure_m": (
            REQUIRED_PRESSURE_M
        ),
        "maximum_pump_speed": (
            MAXIMUM_PUMP_SPEED
        ),
        "duration_hours": finite.DURATION_HOURS,
        "timestep_seconds": finite.TIMESTEP_SECONDS,
        "runtime_seconds": (
            time.perf_counter() - start
        ),
        "memory": finite.get_memory_usage(),
        "limitations": [
            "Independently generated synthetic network.",
            "Discrete constant-speed strategy search.",
            "No physical control actions executed.",
            "No independent interzone valve control.",
            "Reserve protection is a sampled "
            "recommendation acceptance constraint.",
            "Zone-level protection does not prove "
            "individual consumer no-harm.",
            "Connected partners are not verified donors.",
            "Energy uses assumed constant pump efficiency.",
            "Different final storage volumes limit "
            "direct energy-saving comparisons.",
            "Resource-deficit cases skip partial "
            "improvement search.",
            "Optimality applies only to the successfully "
            "evaluated candidate set.",
            "Recovery candidates remain provisional until finer-resolution verification.",
            "High distribution storage does not establish emergency resilience.",
            "All-zone reserve protection is required for complete recovery.",
        ],
    }

    finite.write_json(
        run_dir / "experiment_metadata.json",
        metadata,
    )

    print("\nOPTIMIZATION COMPARISON")

    print(
        comparison[[
            "case_id",
            "decision",
            "baseline_unmet_m3",
            "selected_unmet_m3",
            "shortage_reduction_m3",
            "evaluated_candidates",
            "feasible_candidates",
        ]].to_string(index=False)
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
