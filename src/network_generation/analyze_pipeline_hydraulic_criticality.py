
from pathlib import Path
from datetime import datetime
import argparse
import gc
import hashlib
import json
import shutil
import time
import traceback

import numpy as np
import pandas as pd
import wntr
import networkx as nx

from simulate_capacity_constraints import (
    configure_network,
)

from simulate_finite_sources import (
    validate_results,
    analyze_consumers,
    analyze_sources,
    analyze_distribution_storage,
)


ROOT_DIR = Path(__file__).resolve().parents[2]

DATA_DIR = (
    ROOT_DIR
    / "data/processed/custom_network"
)

NETWORK_FILE = (
    ROOT_DIR
    / "data/simulated/custom_network/network.inp"
)

TOPOLOGY_FILE = (
    DATA_DIR
    / "pipeline_topology"
    / "pipeline_topology_results.csv"
)

OUTPUT_DIR = (
    DATA_DIR / "pipeline_hydraulic_criticality"
)

DURATION_HOURS = 168

REQUIRED_PRESSURE_M = 25.0

SOURCE_CAPACITIES_LPS = [
    65.0,
    65.0,
    65.0,
]

EXPECTED_PIPE_COUNT = 217

DEMAND_TOLERANCE_LPS = 0.001

PRESSURE_TOLERANCE_M = 0.001

FLOW_TOLERANCE_LPS = 0.001

STORAGE_TOLERANCE_M = 0.001

CAPACITY_TOLERANCE_LPS = 0.01

RESERVE_THRESHOLD_PCT = 20.0


def file_hash(path):
    digest = hashlib.sha256()

    with path.open("rb") as file:
        for chunk in iter(
            lambda: file.read(1024 * 1024),
            b"",
        ):
            digest.update(chunk)

    return digest.hexdigest()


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


def load_inputs():
    pipes = pd.read_csv(
        DATA_DIR / "network_pipes.csv"
    )

    consumers = pd.read_csv(
        DATA_DIR / "consumer_junctions.csv"
    )

    topology = pd.read_csv(
        TOPOLOGY_FILE
    )

    tanks = pd.read_csv(
        DATA_DIR / "storage_tanks.csv"
    )

    if len(pipes) != EXPECTED_PIPE_COUNT:
        raise RuntimeError(
            "Unexpected pipeline count."
        )

    if len(topology) != EXPECTED_PIPE_COUNT:
        raise RuntimeError(
            "Incomplete topology results."
        )

    if len(consumers) != 125:
        raise RuntimeError(
            "Unexpected consumer count."
        )

    if int(consumers["population"].sum()) != 74000:
        raise RuntimeError(
            "Population reconciliation failed."
        )

    if pipes["pipe_id"].duplicated().any():
        raise RuntimeError(
            "Duplicate pipeline IDs."
        )

    if topology["pipe_id"].duplicated().any():
        raise RuntimeError(
            "Duplicate topology IDs."
        )

    if set(pipes["pipe_id"]) != set(
        topology["pipe_id"]
    ):
        raise RuntimeError(
            "Pipeline and topology mismatch."
        )

    return pipes, consumers, topology, tanks


def choose_pipes(pipes, topology, mode):
    if mode == "full":
        return sorted(
            pipes["pipe_id"].tolist()
        )

    bridges = sorted(
        topology.loc[
            topology["is_structural_bridge"],
            "pipe_id",
        ].tolist()
    )

    if len(bridges) != 6:
        raise RuntimeError(
            "Unexpected bridge count."
        )

    representatives = []

    for pipe_class in [
        "primary",
        "secondary",
        "local",
        "interzone",
    ]:
        eligible = pipes.loc[
            pipes["pipe_class"].eq(
                pipe_class
            )
            & ~pipes["pipe_id"].isin(
                bridges
            )
        ].sort_values("pipe_id")

        if eligible.empty:
            raise RuntimeError(
                f"No representative: {pipe_class}"
            )

        representatives.append(
            eligible.iloc[0]["pipe_id"]
        )

    return bridges + representatives


def prepare_network(pipe_id, timestep):
    (
        network,
        source_configurations,
        valve_configurations,
    ) = configure_network(
        SOURCE_CAPACITIES_LPS
    )

    network.options.time.duration = (
        DURATION_HOURS * 3600
    )

    network.options.time.hydraulic_timestep = (
        timestep
    )

    network.options.time.report_timestep = (
        timestep
    )

    network.options.time.pattern_timestep = 3600

    network.options.time.rule_timestep = 60

    network.options.hydraulic.demand_model = "PDA"

    network.options.hydraulic.minimum_pressure = 0

    network.options.hydraulic.required_pressure = (
        REQUIRED_PRESSURE_M
    )

    network.options.hydraulic.pressure_exponent = 0.5
    # B1 solver configuration validated across
    # 22 representative hydraulic simulations.
    network.options.hydraulic.accuracy = 0.001
    network.options.hydraulic.flowchange = 0.000001
    network.options.hydraulic.headerror = 0.0
    network.options.hydraulic.trials = 200
    network.options.hydraulic.unbalanced = "STOP"

    if pipe_id is not None:
        pipe = network.get_link(pipe_id)

        pipe.initial_status = (
            wntr.network.LinkStatus.Closed
        )

    return (
        network,
        source_configurations,
        valve_configurations,
    )


def expected_consumer_demand(
    network,
    times,
    consumer_ids,
):
    expected = (
        wntr.metrics.hydraulic.expected_demand(
            network,
            start_time=int(times[0]),
            end_time=int(times[-1]),
            timestep=int(
                times[1] - times[0]
            ),
        )
    )

    expected = expected.loc[
        times,
        consumer_ids,
    ]

    values = expected.to_numpy(
        dtype=np.float64
    )

    if not np.isfinite(values).all():
        raise RuntimeError(
            "Invalid expected demand."
        )

    if (values < 0).any():
        raise RuntimeError(
            "Negative expected consumer demand."
        )

    return values


def assess_service(
    network,
    results,
    times,
    consumers,
):
    consumer_ids = (
        consumers["node_id"].tolist()
    )

    expected = expected_consumer_demand(
        network,
        times,
        consumer_ids,
    )

    raw_delivered = results.node[
        "demand"
    ].loc[
        times,
        consumer_ids,
    ].to_numpy(
        dtype=np.float64
    )

    pressure = results.node[
        "pressure"
    ].loc[
        times,
        consumer_ids,
    ].to_numpy(
        dtype=np.float64
    )

    if not np.isfinite(
        raw_delivered
    ).all():
        raise RuntimeError(
            "Nonfinite consumer demand."
        )

    if not np.isfinite(pressure).all():
        raise RuntimeError(
            "Nonfinite consumer pressure."
        )

    delivered = np.minimum(
        expected,
        np.maximum(
            raw_delivered,
            0.0,
        ),
    )

    unmet = expected - delivered

    unmet[
        unmet
        <= DEMAND_TOLERANCE_LPS / 1000
    ] = 0.0

    delivered = expected - unmet

    dt = np.diff(times).astype(
        np.float64
    )

    # Left-endpoint integration.
    # The final timestamp contributes
    # no additional demand volume.

    required_by_node = (
        expected[:-1]
        * dt[:, None]
    ).sum(axis=0)

    delivered_by_node = (
        delivered[:-1]
        * dt[:, None]
    ).sum(axis=0)

    unmet_by_node = (
        unmet[:-1]
        * dt[:, None]
    ).sum(axis=0)

    shortage_mask = (
        unmet
        > DEMAND_TOLERANCE_LPS / 1000
    )

    low_pressure_mask = (
        pressure
        < REQUIRED_PRESSURE_M
        - PRESSURE_TOLERANCE_M
    )

    affected = (
        unmet_by_node > 0.0
    )

    populations = consumers[
        "population"
    ].to_numpy(dtype=np.int64)

    shortage_hours_by_node = (
        shortage_mask[:-1]
        * dt[:, None]
    ).sum(axis=0) / 3600

    low_pressure_hours_by_node = (
        low_pressure_mask[:-1]
        * dt[:, None]
    ).sum(axis=0) / 3600

    required_volume = float(
        required_by_node.sum()
    )

    delivered_volume = float(
        delivered_by_node.sum()
    )

    unmet_volume = float(
        unmet_by_node.sum()
    )

    shortage_intervals = np.flatnonzero(
        shortage_mask[:-1].any(axis=1)
    )

    first_shortage_hour = (
        float(
            times[shortage_intervals[0]]
            / 3600
        )
        if len(shortage_intervals)
        else None
    )

    details = consumers[[
        "node_id",
        "zone_id",
        "population",
    ]].copy()

    details["required_volume_m3"] = (
        required_by_node
    )

    details["delivered_volume_m3"] = (
        delivered_by_node
    )

    details["unmet_volume_m3"] = (
        unmet_by_node
    )

    details["minimum_pressure_m"] = (
        pressure.min(axis=0)
    )

    details["shortage_hours"] = (
        shortage_hours_by_node
    )

    details["low_pressure_hours"] = (
        low_pressure_hours_by_node
    )

    details["affected_by_shortage"] = (
        affected
    )

    zone_rows = []

    for zone_id, group in details.groupby(
        "zone_id"
    ):
        required = float(
            group[
                "required_volume_m3"
            ].sum()
        )

        supplied = float(
            group[
                "delivered_volume_m3"
            ].sum()
        )

        zone_rows.append({
            "zone_id": str(zone_id),
            "required_volume_m3": required,
            "delivered_volume_m3": supplied,
            "unmet_volume_m3": float(
                group[
                    "unmet_volume_m3"
                ].sum()
            ),
            "satisfaction_pct": (
                100 * supplied / required
            ),
            "minimum_pressure_m": float(
                group[
                    "minimum_pressure_m"
                ].min()
            ),
            "affected_junctions": int(
                group[
                    "affected_by_shortage"
                ].sum()
            ),
            "affected_population": int(
                group.loc[
                    group[
                        "affected_by_shortage"
                    ],
                    "population",
                ].sum()
            ),
        })

    summary = {
        "required_volume_m3": (
            required_volume
        ),
        "delivered_volume_m3": (
            delivered_volume
        ),
        "unmet_volume_m3": (
            unmet_volume
        ),
        "satisfaction_pct": (
            100
            * delivered_volume
            / required_volume
        ),
        "minimum_consumer_pressure_m": float(
            pressure.min()
        ),
        "maximum_consumer_pressure_m": float(
            pressure.max()
        ),
        "affected_consumer_junctions": int(
            affected.sum()
        ),
        "affected_population": int(
            populations[affected].sum()
        ),
        "population_hours_of_shortage": float(
            np.dot(
                populations,
                shortage_hours_by_node,
            )
        ),
        "low_pressure_node_hours": float(
            low_pressure_hours_by_node.sum()
        ),
        "negative_consumer_pressure_observations": int(
            (
                pressure
                < -PRESSURE_TOLERANCE_M
            ).sum()
        ),
        "first_shortage_hour": (
            first_shortage_hour
        ),
        "affected_zone_count": int(
            sum(
                row["unmet_volume_m3"] > 0
                for row in zone_rows
            )
        ),
        "volume_reconciliation_error_m3": (
            abs(
                required_volume
                - delivered_volume
                - unmet_volume
            )
        ),
        "minimum_raw_consumer_demand_lps": float(
            raw_delivered.min() * 1000
        ),
        "maximum_raw_demand_excess_lps": float(
            np.maximum(
                raw_delivered - expected,
                0.0,
            ).max() * 1000
        ),
    }

    return (
        summary,
        pd.DataFrame(zone_rows),
        details,
    )


def assess_tanks(results, times, tanks):
    rows = []

    for tank in tanks.itertuples(
        index=False
    ):
        levels = results.node[
            "pressure"
        ].loc[
            times,
            tank.tank_id,
        ].to_numpy(dtype=np.float64)

        if not np.isfinite(levels).all():
            raise RuntimeError(
                f"Invalid tank levels: {tank.tank_id}"
            )

        level_range = (
            tank.maximum_level_m
            - tank.minimum_level_m
        )

        if level_range <= 0:
            raise RuntimeError(
                "Invalid storage range."
            )

        raw_fraction = (
            levels - tank.minimum_level_m
        ) / level_range

        fraction = np.clip(
            raw_fraction,
            0.0,
            1.0,
        )

        volume = (
            fraction
            * tank.usable_capacity_m3
        )

        dt = np.diff(times)

        below_reserve_hours = float(
            (
                (
                    fraction[:-1] * 100
                    < RESERVE_THRESHOLD_PCT
                )
                * dt
            ).sum() / 3600
        )

        violation_count = int(
            (
                (
                    levels
                    < tank.minimum_level_m
                    - STORAGE_TOLERANCE_M
                )
                | (
                    levels
                    > tank.maximum_level_m
                    + STORAGE_TOLERANCE_M
                )
            ).sum()
        )

        rows.append({
            "tank_id": tank.tank_id,
            "zone_id": tank.zone_id,
            "minimum_storage_pct": float(
                fraction.min() * 100
            ),
            "final_storage_pct": float(
                fraction[-1] * 100
            ),
            "initial_storage_m3": float(
                volume[0]
            ),
            "final_storage_m3": float(
                volume[-1]
            ),
            "hours_below_reserve": (
                below_reserve_hours
            ),
            "tank_level_violations": (
                violation_count
            ),
        })

    table = pd.DataFrame(rows)

    summary = {
        "minimum_distribution_storage_pct": float(
            table[
                "minimum_storage_pct"
            ].min()
        ),
        "initial_distribution_storage_m3": float(
            table[
                "initial_storage_m3"
            ].sum()
        ),
        "final_distribution_storage_m3": float(
            table[
                "final_storage_m3"
            ].sum()
        ),
        "tank_hours_below_reserve": float(
            table[
                "hours_below_reserve"
            ].sum()
        ),
        "distribution_tank_level_violations": int(
            table[
                "tank_level_violations"
            ].sum()
        ),
    }

    return summary, table


def assess_source_flows(
    network,
    results,
    times,
):
    pump_ids = list(
        network.pump_name_list
    )

    if len(pump_ids) != 3:
        raise RuntimeError(
            "Unexpected source pump count."
        )

    flow = results.link[
        "flowrate"
    ].loc[
        times,
        pump_ids,
    ].to_numpy(dtype=np.float64)

    if not np.isfinite(flow).all():
        raise RuntimeError(
            "Nonfinite pump flows."
        )

    dt = np.diff(times)

    withdrawal = (
        flow[:-1] * dt[:, None]
    ).sum(axis=0)

    return {
        "total_source_withdrawal_m3": float(
            withdrawal.sum()
        ),
        "maximum_source_flow_lps": float(
            flow.max() * 1000
        ),
        "maximum_source_capacity_excess_lps": float(
            max(
                0.0,
                flow.max() * 1000 - 65.0,
            )
        ),
        "reverse_source_flow_observations": int(
            (
                flow * 1000
                < -FLOW_TOLERANCE_LPS
            ).sum()
        ),
    }


def evaluate_case(
    pipe_id,
    consumers,
    tanks,
    timestep,
    run_dir,
):
    case_start = time.perf_counter()

    case_id = (
        pipe_id
        if pipe_id is not None
        else "BASELINE"
    )

    case_dir = (
        run_dir / "cases" / case_id
    )

    case_dir.mkdir(
        parents=True,
        exist_ok=False,
    )

    temporary_dir = (
        case_dir / "epanet_temporary"
    )

    temporary_dir.mkdir()

    try:
        (
            network,
            source_configurations,
            valve_configurations,
        ) = prepare_network(
            pipe_id,
            timestep,
        )

        simulator = (
            wntr.sim.EpanetSimulator(
                network
            )
        )

        results = simulator.run_sim(
            file_prefix=str(
                temporary_dir
                / "simulation"
            ),
            version=2.2,
            convergence_error=True,
        )

        # Validate the report timestamps
        # independently of the earlier
        # fixed-timestep helper.

        times = np.asarray(
            results.node[
                "pressure"
            ].index,
            dtype=np.int64,
        )

        expected_times = np.arange(
            0,
            DURATION_HOURS * 3600 + 1,
            timestep,
            dtype=np.int64,
        )

        if not np.array_equal(
            times,
            expected_times,
        ):
            raise RuntimeError(
                "Unexpected report timestamps."
            )

        (
            service,
            zone_details,
            node_details,
        ) = assess_service(
            network,
            results,
            times,
            consumers,
        )

        (
            storage,
            tank_details,
        ) = assess_tanks(
            results,
            times,
            tanks,
        )

        source_flows = assess_source_flows(
            network,
            results,
            times,
        )

        # Reuse finite-source accounting.
        source_summary, source_series = (
            analyze_sources(
                network,
                results,
                source_configurations,
                times,
            )
        )

        closure_flow_lps = 0.0

        closure_status_passed = True

        if pipe_id is not None:
            closure_flow_lps = float(
                results.link[
                    "flowrate"
                ][pipe_id].abs().max()
                * 1000
            )

            closure_status_passed = bool(
                (
                    results.link[
                        "status"
                    ][pipe_id] == 0
                ).all()
            )

        # Check all junction flow balances.

        junction_ids = list(
            network.junction_name_list
        )

        junction_index = {
            node_id: index
            for index, node_id in enumerate(
                junction_ids
            )
        }

        residual = np.zeros(
            (
                len(times),
                len(junction_ids),
            ),
            dtype=np.float64,
        )

        for link_id, link in network.links():
            flow = results.link[
                "flowrate"
            ][link_id].to_numpy(
                dtype=np.float64
            )

            if link.start_node_name in junction_index:
                residual[
                    :,
                    junction_index[
                        link.start_node_name
                    ],
                ] -= flow

            if link.end_node_name in junction_index:
                residual[
                    :,
                    junction_index[
                        link.end_node_name
                    ],
                ] += flow

        residual -= results.node[
            "demand"
        ].loc[
            times,
            junction_ids,
        ].to_numpy(dtype=np.float64)

        max_residual_lps = float(
            np.abs(residual).max()
            * 1000
        )

        # Record all violating junction/time pairs, plus the worst pair.
        if not np.isfinite(residual).all():
            raise RuntimeError("Nonfinite junction residual")
        residual_lps = residual * 1000
        worst = np.unravel_index(np.abs(residual_lps).argmax(), residual.shape)
        bad = np.argwhere(np.abs(residual_lps) > 0.001)
        diagnostic_rows = []
        for ti, ji in bad:
            diagnostic_rows.append({"time_seconds": int(times[ti]),
                "junction_id": junction_ids[ji],
                "signed_residual_lps": float(residual_lps[ti, ji])})
        pd.DataFrame(diagnostic_rows, columns=["time_seconds", "junction_id",
            "signed_residual_lps"]).to_csv(case_dir / "mass_balance_violations.csv", index=False)
        worst_node = junction_ids[worst[1]]
        incident = []
        for lid, link in network.links():
            if worst_node in (link.start_node_name, link.end_node_name):
                incident.append({"link_id": lid, "start": link.start_node_name,
                    "end": link.end_node_name,
                    "flow_lps": float(results.link["flowrate"][lid].iloc[worst[0]] * 1000),
                    "status": float(results.link["status"][lid].iloc[worst[0]])})
        write_json(case_dir / "worst_mass_balance.json", {
            "junction_id": worst_node, "time_seconds": int(times[worst[0]]),
            "signed_residual_lps": float(residual_lps[worst]),
            "reported_demand_lps": float(results.node["demand"][worst_node].iloc[worst[0]] * 1000),
            "incident_links": incident})

        # Static structural accessibility, not a guarantee of hydraulic delivery.
        graph = nx.Graph()
        graph.add_nodes_from(network.node_name_list)
        for lid, link in network.links():
            if lid != pipe_id and link.initial_status != wntr.network.LinkStatus.Closed:
                graph.add_edge(link.start_node_name, link.end_node_name)
        reachable = set()
        for nid in consumers["node_id"]:
            reachable.update(nx.node_connected_component(graph, nid))
        source_nodes = {sid: network.get_link("PU_" + sid).start_node_name
                        for sid in source_summary["source_id"]}
        source_summary["structurally_accessible"] = source_summary["source_id"].map(
            lambda sid: source_nodes[sid] in reachable)
        tank_details["structurally_accessible"] = tank_details["tank_id"].isin(reachable)
        accessible_sources = source_summary[source_summary["structurally_accessible"]]
        accessible_tanks = tank_details[tank_details["structurally_accessible"]]
        accessible_initial = float(accessible_sources["initial_storage_m3"].sum()
                                   + accessible_tanks["initial_storage_m3"].sum())
        required = service["required_volume_m3"]
        # Use raw reported junction demands for conservation, not clipped service demand.
        raw_volume = float((results.node["demand"].loc[times, junction_ids].to_numpy(dtype=np.float64)[:-1]
                            * np.diff(times)[:, None]).sum())
        net_source = float(source_summary["net_withdrawal_m3"].sum())
        storage_change = storage["final_distribution_storage_m3"] - storage["initial_distribution_storage_m3"]
        balance = net_source - raw_volume - storage_change
        sampled_balance = source_flows["total_source_withdrawal_m3"] - raw_volume - storage_change
        # Provisional screening criteria, fixed before reruns; not solver accuracy claims.
        volume_limit = max(0.01, 0.001 * required)
        source_integration_limit = 0.001 * source_summary["initial_budget_m3"]
        accounting = {
            "worst_residual_junction": worst_node,
            "worst_residual_time_seconds": int(times[worst[0]]),
            "mass_balance_violation_count": int(len(bad)),
            "storage_derived_source_withdrawal_m3": net_source,
            "raw_junction_demand_volume_m3": raw_volume,
            "storage_derived_balance_residual_m3": balance,
            "sampled_balance_residual_m3": sampled_balance,
            "volume_screening_tolerance_m3": volume_limit,
            "accessible_initial_resource_m3": accessible_initial,
            "resource_deficit_lower_bound_m3": max(0.0, required-accessible_initial),
            "isolated_final_source_storage_m3": float(source_summary.loc[~source_summary["structurally_accessible"], "remaining_volume_m3"].sum()),
            "isolated_final_distribution_storage_m3": float(tank_details.loc[~tank_details["structurally_accessible"], "final_storage_m3"].sum()),
        }
        report = temporary_dir / "simulation.rpt"
        warnings = [line for line in report.read_text(errors="replace").splitlines()
                    if any(word in line.upper() for word in ("WARNING", "ERROR", "UNBALANCED"))] if report.exists() else []
        (case_dir / "epanet_warnings.txt").write_text("\n".join(warnings), encoding="utf-8")
        checks = {
            "source_budget_passed": bool(source_summary["budget_passed"].all()),
            "source_integration_passed": bool((source_summary["integration_residual_m3"].abs() <= source_integration_limit).all()),
            "storage_derived_balance_passed": bool(abs(balance) <= volume_limit),
            "sampled_balance_passed": bool(abs(sampled_balance) <= volume_limit),
            "resource_bound_passed": bool(service["unmet_volume_m3"] + volume_limit >= accounting["resource_deficit_lower_bound_m3"]),
            "closure_zero_flow": bool(
                closure_flow_lps
                <= FLOW_TOLERANCE_LPS
            ),
            "closure_status_passed": (
                closure_status_passed
            ),
            "mass_balance_passed": bool(
                max_residual_lps <= 0.001
            ),
            "volume_reconciliation_passed": bool(
                service[
                    "volume_reconciliation_error_m3"
                ] <= 0.01
            ),
            "distribution_storage_limits_passed": bool(
                storage[
                    "distribution_tank_level_violations"
                ] == 0
            ),
            "source_capacity_passed": bool(
                source_flows[
                    "maximum_source_capacity_excess_lps"
                ] <= CAPACITY_TOLERANCE_LPS
            ),
            "no_reverse_source_flow": bool(
                source_flows[
                    "reverse_source_flow_observations"
                ] == 0
            ),
            "consumer_demand_nonnegative": bool(
                service[
                    "minimum_raw_consumer_demand_lps"
                ] >= -DEMAND_TOLERANCE_LPS
            ),
            "consumer_demand_upper_bound": bool(
                service[
                    "maximum_raw_demand_excess_lps"
                ] <= DEMAND_TOLERANCE_LPS
            ),
        }

        validated = all(
            checks.values()
        )

        summary = {
            "case_id": case_id,
            "pipe_id": pipe_id,
            "status": (
                "SCREENING_PASSED"
                if validated
                else "SCREENING_FAILED"
            ),
            "screening_passed": validated,
            "is_synthetic": True,
            "timestep_seconds": timestep,
            "report_timestamps": len(times),
            **service,
            **storage,
            **source_flows,
            **accounting,
            "closed_pipe_max_flow_lps": (
                closure_flow_lps
            ),
            "maximum_junction_mass_residual_lps": (
                max_residual_lps
            ),
            "failed_checks": ",".join(
                key
                for key, value in checks.items()
                if not value
            ),
            "runtime_seconds": float(
                time.perf_counter()
                - case_start
            ),
        }

        zone_details.to_csv(
            case_dir / "zone_consequences.csv",
            index=False,
        )

        node_details.to_csv(
            case_dir / "consumer_consequences.csv",
            index=False,
        )

        tank_details.to_csv(
            case_dir / "storage_consequences.csv",
            index=False,
        )

        if isinstance(
            source_summary,
            pd.DataFrame,
        ):
            source_summary.to_csv(
                case_dir / "source_summary.csv",
                index=False,
            )

        write_json(
            case_dir / "case_summary.json",
            {
                **summary,
                "checks": checks,
            },
        )

        # Remove only this case's temporary
        # EPANET files after successful screening.

        del results, simulator, network
        del source_series
        gc.collect()

        if validated:
            shutil.rmtree(
                temporary_dir
            )

        return summary

    except Exception as error:
        diagnostic = {
            "case_id": case_id,
            "pipe_id": pipe_id,
            "status": "EXECUTION_FAILED",
            "screening_passed": False,
            "error": str(error),
            "runtime_seconds": float(
                time.perf_counter()
                - case_start
            ),
        }

        write_json(
            case_dir / "case_summary.json",
            diagnostic,
        )

        (
            case_dir / "error_traceback.txt"
        ).write_text(
            traceback.format_exc(),
            encoding="utf-8",
        )

        gc.collect()

        return diagnostic


def add_baseline_comparison(
    table,
    baseline,
):
    if not baseline[
        "screening_passed"
    ]:
        return table

    table["additional_unmet_volume_m3"] = (
        table["unmet_volume_m3"]
        - baseline["unmet_volume_m3"]
    )

    table["satisfaction_loss_pp"] = (
        baseline["satisfaction_pct"]
        - table["satisfaction_pct"]
    )

    table["minimum_pressure_reduction_m"] = (
        baseline[
            "minimum_consumer_pressure_m"
        ]
        - table[
            "minimum_consumer_pressure_m"
        ]
    )

    table["final_storage_reduction_m3"] = (
        baseline[
            "final_distribution_storage_m3"
        ]
        - table[
            "final_distribution_storage_m3"
        ]
    )

    return table


def main():
    parser = argparse.ArgumentParser()

    parser.add_argument(
        "--mode",
        choices=["smoke", "full", "targeted"],
        default="smoke",
    )

    parser.add_argument("--timestep", type=int, choices=[60, 300], default=300)
    parser.add_argument("--pipes", nargs="+")
    args = parser.parse_args()
    if (args.mode == "targeted") != bool(args.pipes):
        parser.error("--pipes is required only in targeted mode")

    start = time.perf_counter()

    timestep = args.timestep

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
        NETWORK_FILE,
        TOPOLOGY_FILE,
        DATA_DIR / "network_pipes.csv",
        DATA_DIR / "consumer_junctions.csv",
        DATA_DIR / "storage_tanks.csv",
        DATA_DIR / "water_sources.csv",
    ]

    hashes_before = {
        str(path.relative_to(ROOT_DIR)):
        file_hash(path)
        for path in input_files
    }

    (
        pipes,
        consumers,
        topology,
        tanks,
    ) = load_inputs()

    selected_pipes = choose_pipes(
        pipes,
        topology,
        args.mode,
    )

    if args.mode == "targeted":
        selected_pipes = args.pipes
        if len(set(selected_pipes)) != len(selected_pipes) or not set(selected_pipes) <= set(pipes["pipe_id"]):
            raise ValueError("Unknown or duplicate pipeline IDs")

    print("=" * 70)
    print("PIPELINE HYDRAULIC CRITICALITY")
    print("=" * 70)

    print("Mode:", args.mode)
    print("Timestep:", timestep)
    print("Closure cases:", len(selected_pipes))
    print("Selected pipes:", selected_pipes)

    baseline = evaluate_case(
        None,
        consumers,
        tanks,
        timestep,
        run_dir,
    )

    print("\nBASELINE")
    print(
        json.dumps(
            baseline,
            indent=2,
            allow_nan=False,
        )
    )

    if not baseline[
        "screening_passed"
    ]:
        raise RuntimeError(
            "Baseline screening failed. "
            "Review diagnostics before proceeding."
        )

    rows = []

    for index, pipe_id in enumerate(
        selected_pipes,
        start=1,
    ):
        result = evaluate_case(
            pipe_id,
            consumers,
            tanks,
            timestep,
            run_dir,
        )

        rows.append(result)

        print(
            f"[{index}/{len(selected_pipes)}]",
            pipe_id,
            result["status"],
            "Unmet m3:",
            round(
                result.get(
                    "unmet_volume_m3",
                    0.0,
                ),
                4,
            )
            if "unmet_volume_m3" in result
            else "Unavailable",
        )

        # Checkpoint after every case.

        pd.DataFrame(rows).to_csv(
            run_dir
            / "closure_checkpoint.csv",
            index=False,
        )

        gc.collect()

    table = pd.DataFrame(rows)

    if len(table) != len(selected_pipes):
        raise RuntimeError(
            "Incomplete case execution."
        )

    if table["pipe_id"].duplicated().any():
        raise RuntimeError(
            "Duplicate closure results."
        )

    table = table.merge(
        topology[[
            "pipe_id",
            "pipe_class",
            "is_structural_bridge",
            "total_source_access_paths_lost",
            "total_tank_access_paths_lost",
        ]],
        on="pipe_id",
        how="left",
        validate="one_to_one",
    )

    table = add_baseline_comparison(
        table,
        baseline,
    )

    passed = table.loc[
        table["screening_passed"]
    ].copy()

    failed = table.loc[
        ~table["screening_passed"]
    ].copy()

    # Descriptive ordering by service loss.
    # No arbitrary weighted risk score.

    if not passed.empty:
        passed = passed.sort_values(
            [
                "additional_unmet_volume_m3",
                "affected_population",
                "minimum_consumer_pressure_m",
                "pipe_id",
            ],
            ascending=[
                False,
                False,
                True,
                True,
            ],
        )

    hashes_after = {
        str(path.relative_to(ROOT_DIR)):
        file_hash(path)
        for path in input_files
    }

    if hashes_before != hashes_after:
        raise RuntimeError(
            "Original network inputs changed."
        )

    table.to_csv(
        run_dir / "all_closure_results.csv",
        index=False,
    )

    passed.to_csv(
        run_dir / "screened_consequence_ranking.csv",
        index=False,
    )

    failed.to_csv(
        run_dir / "failed_cases.csv",
        index=False,
    )

    summary = {
        "network_id": "custom_network_v1",
        "is_synthetic": True,
        "mode": args.mode,
        "duration_hours": DURATION_HOURS,
        "timestep_seconds": timestep,
        "attempted_closure_cases": len(table),
        "screening_passed_cases": len(passed),
        "failed_cases": len(failed),
        "baseline_screening_passed": True,
        "baseline": baseline,
        "original_inputs_unchanged": True,
        "input_sha256": hashes_before,
        "source_storage_accounting_fully_verified": False,
        "one_minute_verification_performed": timestep == 60,
        "one_minute_all_cases_passed": timestep == 60 and len(failed) == 0,
        "failure_probability_estimated": False,
        "physical_control_executed": False,
        "runtime_seconds": float(
            time.perf_counter() - start
        ),
    }

    write_json(
        run_dir / "experiment_summary.json",
        summary,
    )

    print("\nSCREENED CONSEQUENCE RANKING")

    if not passed.empty:
        columns = [
            "pipe_id",
            "pipe_class",
            "is_structural_bridge",
            "unmet_volume_m3",
            "additional_unmet_volume_m3",
            "satisfaction_pct",
            "minimum_consumer_pressure_m",
            "affected_population",
            "final_distribution_storage_m3",
        ]

        print(
            passed[columns].head(20)
            .to_string(index=False)
        )

    print("\nFAILED CASES")

    if failed.empty:
        print("None")
    else:
        print(
            failed[[
                "pipe_id",
                "status",
            ]].to_string(index=False)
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
        "Original network inputs unchanged."
    )

    print(
        "Screening complete; compare resolutions and review failed cases before accepting consequences."
    )


if __name__ == "__main__":
    main()
