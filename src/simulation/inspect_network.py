from pathlib import Path
import json

import pandas as pd
import networkx as nx
import wntr


# --------------------------------------------------
# 1. Project configuration
# --------------------------------------------------

ROOT_DIR = Path(__file__).resolve().parents[2]

NETWORK_FILE = (
    ROOT_DIR
    / "data"
    / "raw"
    / "hydraulic_network"
    / "Net3.inp"
)

OUTPUT_DIR = (
    ROOT_DIR
    / "data"
    / "processed"
    / "hydraulic_network"
)

OUTPUT_DIR.mkdir(parents=True, exist_ok=True)

NETWORK_ID = "net3"

NETWORK_SOURCE = "EPA EPANET / WNTR benchmark"


# --------------------------------------------------
# 2. Load hydraulic network
# --------------------------------------------------

def load_network():

    if not NETWORK_FILE.is_file():

        raise FileNotFoundError(
            f"Network file not found: {NETWORK_FILE}"
        )

    network = wntr.network.WaterNetworkModel(
        str(NETWORK_FILE)
    )

    print("\nNETWORK LOADED SUCCESSFULLY")

    print("Network ID:", NETWORK_ID)
    print("Source:", NETWORK_SOURCE)
    print("WNTR version:", wntr.__version__)
    print("Input file:", NETWORK_FILE)

    return network


# --------------------------------------------------
# 3. Inspect network inventory
# --------------------------------------------------

def inspect_inventory(network):

    inventory = {
        "total_nodes": network.num_nodes,
        "junctions": network.num_junctions,
        "reservoirs": network.num_reservoirs,
        "tanks": network.num_tanks,
        "total_links": network.num_links,
        "pipes": network.num_pipes,
        "pumps": network.num_pumps,
        "valves": network.num_valves
    }

    print("\nNETWORK INVENTORY")

    for name, value in inventory.items():

        print(f"{name}: {value}")

    return inventory


# --------------------------------------------------
# 4. Extract network nodes
# --------------------------------------------------

def extract_nodes(network):

    records = []

    for node_id, node in network.nodes():

        coordinates = node.coordinates

        x = None
        y = None

        if coordinates is not None:

            x, y = coordinates

        record = {
            "network_id": NETWORK_ID,
            "node_id": str(node_id),
            "node_type": node.node_type,
            "x_coordinate": x,
            "y_coordinate": y,
            "elevation_m": None,
            "base_demand_m3s": None,
            "base_head_m": None,
            "tank_diameter_m": None,
            "initial_level_m": None,
            "minimum_level_m": None,
            "maximum_level_m": None,
            "source": NETWORK_SOURCE
        }

        if node.node_type == "Junction":

            record["elevation_m"] = node.elevation

            record["base_demand_m3s"] = sum(
                demand.base_value
                for demand in node.demand_timeseries_list
            )

        elif node.node_type == "Reservoir":

            record["base_head_m"] = node.base_head

        elif node.node_type == "Tank":

            record["elevation_m"] = node.elevation

            record["tank_diameter_m"] = node.diameter

            record["initial_level_m"] = node.init_level

            record["minimum_level_m"] = node.min_level

            record["maximum_level_m"] = node.max_level

        records.append(record)

    nodes = pd.DataFrame(records)

    print("\nNODE EXTRACTION")

    print("Extracted nodes:", len(nodes))

    print(
        nodes["node_type"].value_counts().to_string()
    )

    return nodes


# --------------------------------------------------
# 5. Extract network links
# --------------------------------------------------

def extract_links(network):

    records = []

    for link_id, link in network.links():

        record = {
            "network_id": NETWORK_ID,
            "link_id": str(link_id),
            "link_type": link.link_type,
            "start_node_id": str(
                link.start_node_name
            ),
            "end_node_id": str(
                link.end_node_name
            ),
            "length_m": None,
            "diameter_m": None,
            "roughness": None,
            "minor_loss": None,
            "initial_status": str(
                link.initial_status
            ),
            "pump_type": None,
            "valve_type": None,
            "source": NETWORK_SOURCE
        }

        if link.link_type == "Pipe":

            record["length_m"] = link.length

            record["diameter_m"] = link.diameter

            record["roughness"] = link.roughness

            record["minor_loss"] = link.minor_loss

        elif link.link_type == "Pump":

            record["pump_type"] = link.pump_type

        elif link.link_type == "Valve":

            record["diameter_m"] = link.diameter

            record["minor_loss"] = link.minor_loss

            record["valve_type"] = link.valve_type

        records.append(record)

    links = pd.DataFrame(records)

    print("\nLINK EXTRACTION")

    print("Extracted links:", len(links))

    print(
        links["link_type"].value_counts().to_string()
    )

    return links


# --------------------------------------------------
# 6. Validate network assets
# --------------------------------------------------

def validate_assets(network, nodes, links):

    duplicate_nodes = int(
        nodes["node_id"].duplicated().sum()
    )

    duplicate_links = int(
        links["link_id"].duplicated().sum()
    )

    node_ids = set(nodes["node_id"])

    invalid_start_nodes = int(
        (~links["start_node_id"].isin(node_ids)).sum()
    )

    invalid_end_nodes = int(
        (~links["end_node_id"].isin(node_ids)).sum()
    )

    pipes = links[
        links["link_type"] == "Pipe"
    ]

    invalid_pipe_lengths = int(
        (
            pipes["length_m"].isna()
            | (pipes["length_m"] <= 0)
        ).sum()
    )

    invalid_pipe_diameters = int(
        (
            pipes["diameter_m"].isna()
            | (pipes["diameter_m"] <= 0)
        ).sum()
    )

    missing_coordinates = int(
        nodes[
            ["x_coordinate", "y_coordinate"]
        ].isna().any(axis=1).sum()
    )

    checks = {
        "duplicate_node_ids": duplicate_nodes,
        "duplicate_link_ids": duplicate_links,
        "invalid_start_nodes": invalid_start_nodes,
        "invalid_end_nodes": invalid_end_nodes,
        "invalid_pipe_lengths": invalid_pipe_lengths,
        "invalid_pipe_diameters": invalid_pipe_diameters,
        "missing_node_coordinates": missing_coordinates
    }

    print("\nASSET QUALITY VALIDATION")

    for name, value in checks.items():

        print(f"{name}: {value}")

    critical_checks = [
        duplicate_nodes,
        duplicate_links,
        invalid_start_nodes,
        invalid_end_nodes,
        invalid_pipe_lengths,
        invalid_pipe_diameters
    ]

    if any(critical_checks):

        raise ValueError(
            "Critical network asset validation failed."
        )

    if len(nodes) != network.num_nodes:

        raise ValueError(
            "Extracted node count mismatch."
        )

    if len(links) != network.num_links:

        raise ValueError(
            "Extracted link count mismatch."
        )

    print("Critical asset validation passed.")

    return checks


# --------------------------------------------------
# 7. Analyse structural connectivity
# --------------------------------------------------

def analyse_topology(nodes, links):

    graph = nx.MultiGraph()

    graph.add_nodes_from(
        nodes["node_id"].tolist()
    )

    for row in links.itertuples(index=False):

        graph.add_edge(
            row.start_node_id,
            row.end_node_id,
            key=row.link_id,
            link_type=row.link_type
        )

    components = list(
        nx.connected_components(graph)
    )

    isolated_nodes = list(
        nx.isolates(graph)
    )

    reservoirs = nodes.loc[
        nodes["node_type"] == "Reservoir",
        "node_id"
    ].tolist()

    tanks = nodes.loc[
        nodes["node_type"] == "Tank",
        "node_id"
    ].tolist()

    sources = reservoirs + tanks

    reachable_nodes = set()

    for source in sources:

        reachable_nodes.update(
            nx.node_connected_component(
                graph,
                source
            )
        )

    junction_ids = set(
        nodes.loc[
            nodes["node_type"] == "Junction",
            "node_id"
        ]
    )

    unreachable_junctions = sorted(
        junction_ids - reachable_nodes
    )

    topology = {
        "graph_nodes": graph.number_of_nodes(),
        "graph_edges": graph.number_of_edges(),
        "connected_components": len(components),
        "isolated_nodes": isolated_nodes,
        "reservoir_ids": reservoirs,
        "tank_ids": tanks,
        "junctions_without_structural_source_path": (
            unreachable_junctions
        )
    }

    print("\nNETWORK TOPOLOGY")

    for name, value in topology.items():

        print(f"{name}: {value}")

    node_degrees = pd.DataFrame([
        {
            "node_id": node_id,
            "degree": int(degree)
        }
        for node_id, degree in graph.degree()
    ])

    return topology, node_degrees


# --------------------------------------------------
# 8. Inspect engineering properties
# --------------------------------------------------

def inspect_engineering_properties(nodes, links):

    pipes = links[
        links["link_type"] == "Pipe"
    ]

    junctions = nodes[
        nodes["node_type"] == "Junction"
    ]

    total_base_demand = float(
        junctions["base_demand_m3s"].sum()
    )

    engineering = {
        "total_pipe_length_km": float(
            pipes["length_m"].sum() / 1000
        ),

        "minimum_pipe_diameter_mm": float(
            pipes["diameter_m"].min() * 1000
        ),

        "maximum_pipe_diameter_mm": float(
            pipes["diameter_m"].max() * 1000
        ),

        "average_pipe_diameter_mm": float(
            pipes["diameter_m"].mean() * 1000
        ),

        "total_base_demand_m3s": total_base_demand,

        "total_base_demand_mld": (
            total_base_demand * 86.4
        )
    }

    print("\nENGINEERING PROPERTIES")

    for name, value in engineering.items():

        print(f"{name}: {value:.4f}")

    return engineering


# --------------------------------------------------
# 9. Inspect simulation configuration
# --------------------------------------------------

def inspect_simulation_settings(network):

    time_options = network.options.time

    hydraulic_options = network.options.hydraulic

    settings = {
        "duration_seconds": int(
            time_options.duration
        ),

        "duration_hours": float(
            time_options.duration / 3600
        ),

        "hydraulic_timestep_seconds": int(
            time_options.hydraulic_timestep
        ),

        "report_timestep_seconds": int(
            time_options.report_timestep
        ),

        "pattern_timestep_seconds": int(
            time_options.pattern_timestep
        ),

        "headloss_formula": str(
            hydraulic_options.headloss
        ),

        "demand_model": str(
            hydraulic_options.demand_model
        ),

        "minimum_pressure_m": float(
            hydraulic_options.minimum_pressure
        ),

        "required_pressure_m": float(
            hydraulic_options.required_pressure
        ),

        "demand_multiplier": float(
            hydraulic_options.demand_multiplier
        ),

        "demand_patterns": list(
            network.pattern_name_list
        ),

        "controls": list(
            network.control_name_list
        )
    }

    print("\nSIMULATION CONFIGURATION")

    for name, value in settings.items():

        print(f"{name}: {value}")

    return settings


# --------------------------------------------------
# 10. Main execution
# --------------------------------------------------

def main():

    print("=" * 60)
    print("HYDRAULIC NETWORK INSPECTION")
    print("=" * 60)

    network = load_network()

    inventory = inspect_inventory(network)

    nodes = extract_nodes(network)

    links = extract_links(network)

    validation = validate_assets(
        network,
        nodes,
        links
    )

    topology, node_degrees = analyse_topology(
        nodes,
        links
    )

    engineering = inspect_engineering_properties(
        nodes,
        links
    )

    settings = inspect_simulation_settings(
        network
    )

    nodes = nodes.merge(
        node_degrees,
        on="node_id",
        how="left",
        validate="one_to_one"
    )

    nodes.to_csv(
        OUTPUT_DIR / "network_nodes.csv",
        index=False
    )

    links.to_csv(
        OUTPUT_DIR / "network_links.csv",
        index=False
    )

    metadata = {
        "network_id": NETWORK_ID,
        "network_source": NETWORK_SOURCE,
        "network_classification": (
            "Benchmark water distribution network"
        ),
        "wntr_version": wntr.__version__,
        "inventory": inventory,
        "validation": validation,
        "topology": topology,
        "engineering": engineering,
        "simulation_settings": settings,
        "limitations": [
            "Not actual Telangana infrastructure.",
            "Coordinates are not verified geographic "
            "latitude and longitude.",
            "Structural connectivity does not "
            "guarantee hydraulic feasibility.",
            "Base demand is not measured consumption."
        ]
    }

    metadata_path = (
        OUTPUT_DIR / "network_metadata.json"
    )

    metadata_path.write_text(
        json.dumps(
            metadata,
            indent=4,
            allow_nan=False
        ),
        encoding="utf-8"
    )

    print("\nNODE SAMPLE")

    print(
        nodes.head(5).to_string(index=False)
    )

    print("\nLINK SAMPLE")

    print(
        links.head(5).to_string(index=False)
    )

    print("\nSAVED OUTPUTS")

    print(OUTPUT_DIR / "network_nodes.csv")

    print(OUTPUT_DIR / "network_links.csv")

    print(metadata_path)

    print("\nHydraulic network inspection completed.")


if __name__ == "__main__":

    main()