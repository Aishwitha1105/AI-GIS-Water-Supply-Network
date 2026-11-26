
from pathlib import Path
import hashlib
import json
import time

import networkx as nx
import numpy as np
import pandas as pd
import wntr


ROOT_DIR = Path(__file__).resolve().parents[2]

NETWORK_FILE = (
    ROOT_DIR
    / "data/simulated/custom_network/network.inp"
)

DATA_DIR = (
    ROOT_DIR
    / "data/processed/custom_network"
)

OUTPUT_DIR = DATA_DIR / "pipeline_topology"

EXPECTED_PIPES = 217
EXPECTED_CONSUMERS = 125
EXPECTED_POPULATION = 74000
EXPECTED_SOURCES = 3
EXPECTED_TANKS = 5


def file_hash(path):
    digest = hashlib.sha256()

    with path.open("rb") as file:
        for chunk in iter(
            lambda: file.read(1024 * 1024),
            b"",
        ):
            digest.update(chunk)

    return digest.hexdigest()


def load_inputs():
    network = wntr.network.WaterNetworkModel(
        str(NETWORK_FILE)
    )

    pipes = pd.read_csv(
        DATA_DIR / "network_pipes.csv"
    )

    consumers = pd.read_csv(
        DATA_DIR / "consumer_junctions.csv"
    )

    sources = pd.read_csv(
        DATA_DIR / "water_sources.csv"
    )

    tanks = pd.read_csv(
        DATA_DIR / "storage_tanks.csv"
    )

    if len(pipes) != EXPECTED_PIPES:
        raise RuntimeError(
            "Unexpected pipeline count."
        )

    if len(consumers) != EXPECTED_CONSUMERS:
        raise RuntimeError(
            "Unexpected consumer count."
        )

    if len(sources) != EXPECTED_SOURCES:
        raise RuntimeError(
            "Unexpected source count."
        )

    if len(tanks) != EXPECTED_TANKS:
        raise RuntimeError(
            "Unexpected tank count."
        )

    if int(consumers["population"].sum()) != (
        EXPECTED_POPULATION
    ):
        raise RuntimeError(
            "Population reconciliation failed."
        )

    if pipes["pipe_id"].duplicated().any():
        raise RuntimeError(
            "Duplicate pipeline identifiers."
        )

    if consumers["node_id"].duplicated().any():
        raise RuntimeError(
            "Duplicate consumer identifiers."
        )

    if set(pipes["pipe_id"]) != set(
        network.pipe_name_list
    ):
        raise RuntimeError(
            "Pipeline identifier mismatch."
        )

    if not set(consumers["node_id"]).issubset(
        network.junction_name_list
    ):
        raise RuntimeError(
            "Consumer identifier mismatch."
        )

    if set(sources["reservoir_id"]) != set(
        network.reservoir_name_list
    ):
        raise RuntimeError(
            "Source identifier mismatch."
        )

    if set(tanks["tank_id"]) != set(
        network.tank_name_list
    ):
        raise RuntimeError(
            "Tank identifier mismatch."
        )

    return (
        network,
        pipes,
        consumers,
        sources,
        tanks,
    )


def build_graph(network, pipes):
    # MultiGraph preserves parallel links
    # and individual pipe identifiers.

    graph = nx.MultiGraph()

    graph.add_nodes_from(
        network.node_name_list
    )

    for link_id, link in network.links():

        if str(
            link.initial_status
        ).upper() == "CLOSED":
            continue

        graph.add_edge(
            link.start_node_name,
            link.end_node_name,
            key=link_id,
            link_id=link_id,
            link_type=link.link_type,
        )

    for row in pipes.itertuples(index=False):

        pipe = network.get_link(
            row.pipe_id
        )

        if (
            pipe.start_node_name
            != row.start_node_id
            or pipe.end_node_name
            != row.end_node_id
        ):
            raise RuntimeError(
                f"Endpoint mismatch: {row.pipe_id}"
            )

        if not graph.has_edge(
            row.start_node_id,
            row.end_node_id,
            key=row.pipe_id,
        ):
            raise RuntimeError(
                f"Missing open pipe: {row.pipe_id}"
            )

    return graph


def build_directed_graph(graph):
    # Ordinary pipes permit bidirectional
    # structural connectivity.
    #
    # Pumps retain their original direction.

    directed = nx.DiGraph()

    directed.add_nodes_from(graph.nodes)

    for u, v, key, attributes in graph.edges(
        keys=True,
        data=True,
    ):
        if attributes["link_type"] != "Pump":
            directed.add_edge(u, v)
            directed.add_edge(v, u)

    return directed


def add_pump_directions(
    directed,
    graph,
    network,
):
    for pump_id, pump in network.pumps():

        if graph.has_edge(
            pump.start_node_name,
            pump.end_node_name,
            key=pump_id,
        ):
            directed.add_edge(
                pump.start_node_name,
                pump.end_node_name,
            )

    return directed


def reachable_nodes(graph, origin):
    return {
        origin,
        *nx.descendants(graph, origin),
    }


def calculate_accessibility(
    graph,
    network,
    consumer_ids,
    source_ids,
    tank_ids,
):
    directed = build_directed_graph(graph)

    directed = add_pump_directions(
        directed,
        graph,
        network,
    )

    source_access = {
        node_id: 0
        for node_id in consumer_ids
    }

    tank_access = {
        node_id: 0
        for node_id in consumer_ids
    }

    for source_id in source_ids:

        reachable = reachable_nodes(
            directed,
            source_id,
        )

        for node_id in (
            consumer_ids & reachable
        ):
            source_access[node_id] += 1

    for tank_id in tank_ids:

        reachable = reachable_nodes(
            directed,
            tank_id,
        )

        for node_id in (
            consumer_ids & reachable
        ):
            tank_access[node_id] += 1

    return source_access, tank_access


def population_total(consumers, node_ids):
    return int(
        consumers.loc[
            consumers["node_id"].isin(node_ids),
            "population",
        ].sum()
    )


def demand_total(consumers, node_ids):
    return float(
        consumers.loc[
            consumers["node_id"].isin(node_ids),
            "base_demand_lps",
        ].sum()
    )


def analyze_closure(
    graph,
    network,
    pipe,
    consumers,
    source_ids,
    tank_ids,
    baseline_source_access,
    baseline_tank_access,
    baseline_components,
):
    start_node = pipe.start_node_id
    end_node = pipe.end_node_id
    pipe_id = pipe.pipe_id

    consumer_ids = set(
        consumers["node_id"]
    )

    # Use an independent graph copy so
    # disruptions never accumulate.

    modified = graph.copy()

    modified.remove_edge(
        start_node,
        end_node,
        key=pipe_id,
    )

    components = (
        nx.number_connected_components(
            modified
        )
    )

    alternative_path_exists = nx.has_path(
        modified,
        start_node,
        end_node,
    )

    if alternative_path_exists:

        alternative_path_hops = int(
            nx.shortest_path_length(
                modified,
                start_node,
                end_node,
            )
        )

    else:
        alternative_path_hops = None

    source_access, tank_access = (
        calculate_accessibility(
            modified,
            network,
            consumer_ids,
            source_ids,
            tank_ids,
        )
    )

    no_source = {
        node_id
        for node_id in consumer_ids
        if source_access[node_id] == 0
    }

    no_tank = {
        node_id
        for node_id in consumer_ids
        if tank_access[node_id] == 0
    }

    reduced_source_access = {
        node_id
        for node_id in consumer_ids
        if (
            source_access[node_id]
            < baseline_source_access[node_id]
        )
    }

    reduced_tank_access = {
        node_id
        for node_id in consumer_ids
        if (
            tank_access[node_id]
            < baseline_tank_access[node_id]
        )
    }

    no_supply_path = no_source & no_tank

    if any(
        source_access[node_id]
        > baseline_source_access[node_id]
        for node_id in consumer_ids
    ):
        raise RuntimeError(
            "Unexpected source accessibility increase."
        )

    if any(
        tank_access[node_id]
        > baseline_tank_access[node_id]
        for node_id in consumer_ids
    ):
        raise RuntimeError(
            "Unexpected tank accessibility increase."
        )

    if modified.number_of_edges() != (
        graph.number_of_edges() - 1
    ):
        raise RuntimeError(
            "Incorrect closure edge count."
        )

    affected_zones = sorted(
        consumers.loc[
            consumers["node_id"].isin(
                reduced_source_access
                | reduced_tank_access
            ),
            "zone_id",
        ].unique()
    )

    summary = {
        "network_id": pipe.network_id,
        "pipe_id": pipe_id,
        "pipe_class": pipe.pipe_class,
        "zone_id": pipe.zone_id,
        "start_node_id": start_node,
        "end_node_id": end_node,
        "length_m": float(pipe.length_m),
        "diameter_m": float(pipe.diameter_m),
        "connected_components": components,
        "component_increase": (
            components - baseline_components
        ),
        "is_structural_bridge": (
            components > baseline_components
        ),
        "alternative_path_exists": (
            alternative_path_exists
        ),
        "alternative_path_hops": (
            alternative_path_hops
        ),
        "consumers_without_source_path": (
            len(no_source)
        ),
        "population_without_source_path": (
            population_total(
                consumers,
                no_source,
            )
        ),
        "base_demand_without_source_lps": (
            demand_total(
                consumers,
                no_source,
            )
        ),
        "consumers_without_tank_path": (
            len(no_tank)
        ),
        "consumers_without_any_supply_path": (
            len(no_supply_path)
        ),
        "population_without_any_supply_path": (
            population_total(
                consumers,
                no_supply_path,
            )
        ),
        "base_demand_without_any_supply_lps": (
            demand_total(
                consumers,
                no_supply_path,
            )
        ),
        "consumers_with_reduced_source_access": (
            len(reduced_source_access)
        ),
        "population_with_reduced_source_access": (
            population_total(
                consumers,
                reduced_source_access,
            )
        ),
        "consumers_with_reduced_tank_access": (
            len(reduced_tank_access)
        ),
        "total_source_access_paths_lost": int(
            sum(
                baseline_source_access[node_id]
                - source_access[node_id]
                for node_id in consumer_ids
            )
        ),
        "total_tank_access_paths_lost": int(
            sum(
                baseline_tank_access[node_id]
                - tank_access[node_id]
                for node_id in consumer_ids
            )
        ),
        "affected_zone_count": len(
            affected_zones
        ),
        "affected_zones": ",".join(
            affected_zones
        ),
        "is_synthetic": True,
        "hydraulic_consequence_verified": False,
    }

    details = []

    for node_id in sorted(consumer_ids):

        if (
            source_access[node_id]
            != baseline_source_access[node_id]
            or tank_access[node_id]
            != baseline_tank_access[node_id]
        ):
            details.append({
                "pipe_id": pipe_id,
                "consumer_id": node_id,
                "baseline_accessible_sources": (
                    baseline_source_access[node_id]
                ),
                "remaining_accessible_sources": (
                    source_access[node_id]
                ),
                "baseline_accessible_tanks": (
                    baseline_tank_access[node_id]
                ),
                "remaining_accessible_tanks": (
                    tank_access[node_id]
                ),
            })

    return summary, details


def main():
    start = time.perf_counter()

    OUTPUT_DIR.mkdir(
        parents=True,
        exist_ok=True,
    )

    print("=" * 70)
    print("PIPELINE STRUCTURAL CRITICALITY ANALYSIS")
    print("=" * 70)

    input_files = [
        NETWORK_FILE,
        DATA_DIR / "network_pipes.csv",
        DATA_DIR / "consumer_junctions.csv",
        DATA_DIR / "water_sources.csv",
        DATA_DIR / "storage_tanks.csv",
    ]

    hashes_before = {
        str(path.relative_to(ROOT_DIR)):
        file_hash(path)
        for path in input_files
    }

    (
        network,
        pipes,
        consumers,
        sources,
        tanks,
    ) = load_inputs()

    graph = build_graph(
        network,
        pipes,
    )

    source_ids = set(
        sources["reservoir_id"]
    )

    tank_ids = set(
        tanks["tank_id"]
    )

    consumer_ids = set(
        consumers["node_id"]
    )

    baseline_components = (
        nx.number_connected_components(graph)
    )

    (
        baseline_source_access,
        baseline_tank_access,
    ) = calculate_accessibility(
        graph,
        network,
        consumer_ids,
        source_ids,
        tank_ids,
    )

    if baseline_components != 1:
        raise RuntimeError(
            "Baseline network is disconnected."
        )

    if any(
        count == 0
        for count in baseline_source_access.values()
    ):
        raise RuntimeError(
            "Baseline consumer lacks source access."
        )

    print("Network nodes:", graph.number_of_nodes())
    print("Network links:", graph.number_of_edges())
    print("Pipelines:", len(pipes))
    print("Consumers:", len(consumers))
    print("Sources:", len(source_ids))
    print("Storage tanks:", len(tank_ids))
    print("Baseline components:", baseline_components)

    results = []
    detail_rows = []

    for index, pipe in enumerate(
        pipes.itertuples(index=False),
        start=1,
    ):
        result, details = analyze_closure(
            graph,
            network,
            pipe,
            consumers,
            source_ids,
            tank_ids,
            baseline_source_access,
            baseline_tank_access,
            baseline_components,
        )

        results.append(result)
        detail_rows.extend(details)

        if index % 25 == 0 or index == len(pipes):
            print(
                f"Analyzed {index}/{len(pipes)} pipes"
            )

    results_df = pd.DataFrame(results)

    detail_columns = [
        "pipe_id",
        "consumer_id",
        "baseline_accessible_sources",
        "remaining_accessible_sources",
        "baseline_accessible_tanks",
        "remaining_accessible_tanks",
    ]

    details_df = pd.DataFrame(
        detail_rows,
        columns=detail_columns,
    )

    if len(results_df) != EXPECTED_PIPES:
        raise RuntimeError(
            "Incomplete closure assessment."
        )

    if results_df["pipe_id"].duplicated().any():
        raise RuntimeError(
            "Duplicate closure results."
        )

    if graph.number_of_edges() != (
        network.num_links
    ):
        raise RuntimeError(
            "Baseline graph integrity failed."
        )

    # Independent bridge verification.
    # Parallel edges must not be classified
    # as individual structural bridges.

    simple_graph = nx.Graph(graph)

    expected_bridges = set()

    for u, v in nx.bridges(simple_graph):

        if graph.number_of_edges(u, v) == 1:

            key = next(
                iter(graph[u][v])
            )

            if key in set(
                network.pipe_name_list
            ):
                expected_bridges.add(key)

    observed_bridges = set(
        results_df.loc[
            results_df["is_structural_bridge"],
            "pipe_id",
        ]
    )

    if expected_bridges != observed_bridges:
        raise RuntimeError(
            "Independent bridge check failed."
        )

    # Descriptive ordering, not a calibrated
    # risk score or hydraulic criticality rank.

    results_df = results_df.sort_values(
        [
            "population_without_any_supply_path",
            "population_without_source_path",
            "total_source_access_paths_lost",
            "total_tank_access_paths_lost",
            "is_structural_bridge",
            "pipe_id",
        ],
        ascending=[
            False,
            False,
            False,
            False,
            False,
            True,
        ],
    ).reset_index(drop=True)

    class_summary = (
        results_df.groupby("pipe_class")
        .agg(
            pipe_count=("pipe_id", "size"),
            structural_bridges=(
                "is_structural_bridge",
                "sum",
            ),
            max_source_access_loss=(
                "total_source_access_paths_lost",
                "max",
            ),
            max_tank_access_loss=(
                "total_tank_access_paths_lost",
                "max",
            ),
            max_consumers_without_source=(
                "consumers_without_source_path",
                "max",
            ),
        )
        .reset_index()
    )

    hashes_after = {
        str(path.relative_to(ROOT_DIR)):
        file_hash(path)
        for path in input_files
    }

    if hashes_before != hashes_after:
        raise RuntimeError(
            "Original network files changed."
        )

    results_df.to_csv(
        OUTPUT_DIR / "pipeline_topology_results.csv",
        index=False,
    )

    details_df.to_csv(
        OUTPUT_DIR / "consumer_accessibility_changes.csv",
        index=False,
    )

    class_summary.to_csv(
        OUTPUT_DIR / "pipeline_class_summary.csv",
        index=False,
    )

    summary = {
        "network_id": "custom_network_v1",
        "is_synthetic": True,
        "network_nodes": graph.number_of_nodes(),
        "network_links": graph.number_of_edges(),
        "consumer_count": len(consumers),
        "population": int(
            consumers["population"].sum()
        ),
        "pipeline_count": len(pipes),
        "completed_closure_cases": len(results_df),
        "baseline_connected_components": (
            baseline_components
        ),
        "baseline_min_accessible_sources": min(
            baseline_source_access.values()
        ),
        "baseline_min_accessible_tanks": min(
            baseline_tank_access.values()
        ),
        "structural_bridge_count": int(
            results_df[
                "is_structural_bridge"
            ].sum()
        ),
        "structural_bridge_ids": sorted(
            observed_bridges
        ),
        "closures_causing_source_isolation": int(
            (
                results_df[
                    "consumers_without_source_path"
                ] > 0
            ).sum()
        ),
        "closures_causing_complete_supply_isolation": int(
            (
                results_df[
                    "consumers_without_any_supply_path"
                ] > 0
            ).sum()
        ),
        "closures_reducing_source_access": int(
            (
                results_df[
                    "consumers_with_reduced_source_access"
                ] > 0
            ).sum()
        ),
        "closures_reducing_tank_access": int(
            (
                results_df[
                    "consumers_with_reduced_tank_access"
                ] > 0
            ).sum()
        ),
        "independent_bridge_check_passed": True,
        "original_files_unchanged": True,
        "input_sha256": hashes_before,
        "hydraulic_simulations_performed": False,
        "failure_probabilities_estimated": False,
        "physical_control_executed": False,
        "runtime_seconds": float(
            time.perf_counter() - start
        ),
    }

    with (
        OUTPUT_DIR / "topology_summary.json"
    ).open("w", encoding="utf-8") as file:

        json.dump(
            summary,
            file,
            indent=2,
            allow_nan=False,
        )

    print("\nPIPELINE CLASS SUMMARY")

    print(
        class_summary.to_string(index=False)
    )

    print("\nSTRUCTURAL BRIDGES")

    display_columns = [
        "pipe_id",
        "pipe_class",
        "connected_components",
        "consumers_without_source_path",
        "total_source_access_paths_lost",
        "total_tank_access_paths_lost",
    ]

    print(
        results_df.loc[
            results_df["is_structural_bridge"],
            display_columns,
        ].to_string(index=False)
    )

    print("\nTOPOLOGY SUMMARY")

    print(
        json.dumps(
            summary,
            indent=2,
            allow_nan=False,
        )
    )

    print("\nReports saved to:", OUTPUT_DIR)
    print("Original network files unchanged.")
    print("No hydraulic simulations performed.")
    print("No failure probabilities estimated.")


if __name__ == "__main__":
    main()
