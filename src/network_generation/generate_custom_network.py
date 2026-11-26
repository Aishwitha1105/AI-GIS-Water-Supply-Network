
"""Generate an independent synthetic water distribution network."""

import json
import math

import numpy as np
import pandas as pd
import networkx as nx
import wntr

from network_config import (
    NETWORK_ID,
    NETWORK_FILE,
    NETWORK_DIR,
    OUTPUT_DIR,
    RANDOM_SEED,
    GRID_ROWS,
    GRID_COLUMNS,
    JUNCTION_SPACING_M,
    ZONES,
    ZONE_CONNECTIONS,
    SOURCE_ZONES,
    PIPE_DIAMETERS_M,
    PIPE_ROUGHNESS,
    SIMULATION_DURATION_HOURS,
    HYDRAULIC_TIMESTEP_SECONDS,
    REPORT_TIMESTEP_SECONDS,
    PATTERN_TIMESTEP_SECONDS,
    HEADLOSS_MODEL,
    DEMAND_MODEL,
    MINIMUM_PRESSURE_M,
    REQUIRED_PRESSURE_M,
    PRESSURE_EXPONENT,
    NETWORK_SOURCE,
    COORDINATE_SYSTEM,
)


# --------------------------------------------------
# PROVISIONAL DESIGN PARAMETERS
# --------------------------------------------------

PER_CAPITA_DEMAND_LPD = 135.0

SOURCE_HEAD_M = 20.0

TANK_DIAMETER_M = 25.0
TANK_INITIAL_LEVEL_M = 5.0
TANK_MINIMUM_LEVEL_M = 1.0
TANK_MAXIMUM_LEVEL_M = 9.0

TANK_BOTTOM_ELEVATION_M = 60.0

PUMP_CURVE_POINTS = [
    (0.000, 65.0),
    (0.050, 55.0),
    (0.100, 35.0),
]

DEMAND_PATTERNS = {
    "residential": [
        0.45, 0.35, 0.30, 0.30,
        0.45, 0.80, 1.40, 1.70,
        1.50, 1.20, 1.00, 0.95,
        1.05, 1.00, 0.90, 0.95,
        1.10, 1.35, 1.65, 1.70,
        1.45, 1.10, 0.75, 0.55,
    ],
    "commercial": [
        0.25, 0.20, 0.20, 0.20,
        0.25, 0.40, 0.65, 1.00,
        1.40, 1.65, 1.70, 1.70,
        1.65, 1.60, 1.60, 1.55,
        1.50, 1.35, 1.10, 0.80,
        0.60, 0.45, 0.35, 0.30,
    ],
    "industrial": [
        0.70, 0.70, 0.70, 0.70,
        0.75, 0.85, 1.00, 1.20,
        1.30, 1.35, 1.35, 1.30,
        1.25, 1.30, 1.30, 1.25,
        1.20, 1.10, 1.00, 0.90,
        0.85, 0.80, 0.75, 0.70,
    ],
}


def junction_id(zone_id, row, column):
    return f"J_{zone_id}_{row + 1:02d}_{column + 1:02d}"


def zone_center(zone_id):
    return junction_id(
        zone_id,
        GRID_ROWS // 2,
        GRID_COLUMNS // 2,
    )


def distance_between_nodes(network, start, end):
    x1, y1 = network.get_node(start).coordinates
    x2, y2 = network.get_node(end).coordinates

    distance = math.hypot(x2 - x1, y2 - y1)

    if distance <= 0:
        raise ValueError(
            f"Invalid pipe length: {start} -> {end}"
        )

    return distance


def configure_simulation(network):
    network.options.time.duration = (
        SIMULATION_DURATION_HOURS * 3600
    )

    network.options.time.hydraulic_timestep = (
        HYDRAULIC_TIMESTEP_SECONDS
    )

    network.options.time.report_timestep = (
        REPORT_TIMESTEP_SECONDS
    )

    network.options.time.pattern_timestep = (
        PATTERN_TIMESTEP_SECONDS
    )

    network.options.hydraulic.headloss = HEADLOSS_MODEL
    network.options.hydraulic.demand_model = DEMAND_MODEL

    network.options.hydraulic.minimum_pressure = (
        MINIMUM_PRESSURE_M
    )

    network.options.hydraulic.required_pressure = (
        REQUIRED_PRESSURE_M
    )

    network.options.hydraulic.pressure_exponent = (
        PRESSURE_EXPONENT
    )

    network.options.hydraulic.inpfile_units = "LPS"


def add_demand_patterns(network):
    patterns = {
        name: np.asarray(values, dtype=float)
        for name, values in DEMAND_PATTERNS.items()
    }

    patterns["mixed"] = (
        0.6 * patterns["residential"]
        + 0.4 * patterns["commercial"]
    )

    for name, values in patterns.items():
        if len(values) != 24:
            raise ValueError(
                f"Invalid hourly pattern: {name}"
            )

        if np.any(values <= 0):
            raise ValueError(
                f"Nonpositive demand pattern: {name}"
            )

        normalized = values / values.mean()

        network.add_pattern(
            f"PAT_{name.upper()}",
            normalized.tolist(),
        )

    print("Normalized demand patterns created.")


def add_pipe(network, pipe_records, name, start, end,
             pipe_class, zone_id=None, status="OPEN"):

    length = distance_between_nodes(
        network, start, end
    )

    diameter = PIPE_DIAMETERS_M[pipe_class]
    roughness = PIPE_ROUGHNESS[pipe_class]

    network.add_pipe(
        name,
        start,
        end,
        length=length,
        diameter=diameter,
        roughness=roughness,
        minor_loss=0.0,
        initial_status=status,
    )

    pipe_records.append({
        "network_id": NETWORK_ID,
        "pipe_id": name,
        "start_node_id": start,
        "end_node_id": end,
        "zone_id": zone_id,
        "pipe_class": pipe_class,
        "length_m": length,
        "diameter_m": diameter,
        "roughness": roughness,
        "initial_status": status,
        "is_synthetic": True,
    })


def create_consumer_junctions(network, rng):
    records = []

    for zone_id, zone in ZONES.items():
        origin_x, origin_y = zone["origin"]

        count = GRID_ROWS * GRID_COLUMNS

        # Independently generated population allocation.
        weights = rng.uniform(0.75, 1.25, count)
        weights = weights / weights.sum()

        population = zone["population"]

        allocated = np.floor(
            population * weights
        ).astype(int)

        remainder = population - allocated.sum()

        allocated[:remainder] += 1

        index = 0

        for row in range(GRID_ROWS):
            for column in range(GRID_COLUMNS):

                name = junction_id(
                    zone_id, row, column
                )

                x = (
                    origin_x
                    + column * JUNCTION_SPACING_M
                )

                y = (
                    origin_y
                    + row * JUNCTION_SPACING_M
                )

                elevation = float(
                    rng.uniform(
                        *zone["elevation_range_m"]
                    )
                )

                node_population = int(
                    allocated[index]
                )

                demand_lpd = (
                    node_population
                    * PER_CAPITA_DEMAND_LPD
                )

                demand_m3s = (
                    demand_lpd / 1000 / 86400
                )

                pattern = (
                    f"PAT_{zone['land_use'].upper()}"
                )

                network.add_junction(
                    name,
                    base_demand=demand_m3s,
                    demand_pattern=pattern,
                    elevation=elevation,
                    coordinates=(x, y),
                )

                records.append({
                    "network_id": NETWORK_ID,
                    "node_id": name,
                    "zone_id": zone_id,
                    "land_use": zone["land_use"],
                    "population": node_population,
                    "x_coordinate_m": x,
                    "y_coordinate_m": y,
                    "elevation_m": elevation,
                    "base_demand_m3s": demand_m3s,
                    "base_demand_lps": demand_m3s * 1000,
                    "demand_pattern": pattern,
                    "is_synthetic": True,
                })

                index += 1

    return records


def create_distribution_pipes(network, pipe_records):

    for zone_id in ZONES:

        for row in range(GRID_ROWS):
            for column in range(GRID_COLUMNS):

                start = junction_id(
                    zone_id, row, column
                )

                # Horizontal grid connection
                if column < GRID_COLUMNS - 1:

                    end = junction_id(
                        zone_id, row, column + 1
                    )

                    pipe_class = (
                        "primary"
                        if row == GRID_ROWS // 2
                        else "secondary"
                        if row in (0, GRID_ROWS - 1)
                        else "local"
                    )

                    add_pipe(
                        network,
                        pipe_records,
                        f"P_{zone_id}_H_{row+1}_{column+1}",
                        start,
                        end,
                        pipe_class,
                        zone_id,
                    )

                # Vertical grid connection
                if row < GRID_ROWS - 1:

                    end = junction_id(
                        zone_id, row + 1, column
                    )

                    pipe_class = (
                        "primary"
                        if column == GRID_COLUMNS // 2
                        else "secondary"
                        if column in (0, GRID_COLUMNS - 1)
                        else "local"
                    )

                    add_pipe(
                        network,
                        pipe_records,
                        f"P_{zone_id}_V_{row+1}_{column+1}",
                        start,
                        end,
                        pipe_class,
                        zone_id,
                    )


def create_sources(network, pipe_records):
    source_records = []

    network.add_curve(
        "SOURCE_PUMP_CURVE",
        "HEAD",
        PUMP_CURVE_POINTS,
    )

    for source_id, assigned_zones in SOURCE_ZONES.items():

        first_zone = assigned_zones[0]

        center = zone_center(first_zone)

        cx, cy = network.get_node(center).coordinates

        reservoir_id = f"R_{source_id}"
        supply_node_id = f"SUP_{source_id}"
        pump_id = f"PU_{source_id}"

        network.add_reservoir(
            reservoir_id,
            base_head=SOURCE_HEAD_M,
            coordinates=(cx - 300, cy + 1000),
        )

        network.add_junction(
            supply_node_id,
            base_demand=0.0,
            elevation=20.0,
            coordinates=(cx - 300, cy + 800),
        )

        network.add_pump(
            pump_id,
            reservoir_id,
            supply_node_id,
            pump_type="HEAD",
            pump_parameter="SOURCE_PUMP_CURVE",
            speed=1.0,
            initial_status="OPEN",
        )

        for zone_id in assigned_zones:

            add_pipe(
                network,
                pipe_records,
                f"MAIN_{source_id}_{zone_id}",
                supply_node_id,
                zone_center(zone_id),
                "transmission",
                zone_id,
            )

        source_records.append({
            "network_id": NETWORK_ID,
            "source_id": source_id,
            "reservoir_id": reservoir_id,
            "pump_id": pump_id,
            "supply_node_id": supply_node_id,
            "base_head_m": SOURCE_HEAD_M,
            "assigned_zones": ",".join(assigned_zones),
            "is_synthetic": True,
        })

    return source_records


def create_tanks(network, pipe_records):
    records = []

    for zone_id in ZONES:

        center = zone_center(zone_id)

        cx, cy = network.get_node(center).coordinates

        tank_id = f"T_{zone_id}"

        network.add_tank(
            tank_id,
            elevation=TANK_BOTTOM_ELEVATION_M,
            init_level=TANK_INITIAL_LEVEL_M,
            min_level=TANK_MINIMUM_LEVEL_M,
            max_level=TANK_MAXIMUM_LEVEL_M,
            diameter=TANK_DIAMETER_M,
            min_vol=0.0,
            overflow=False,
            coordinates=(cx + 100, cy + 100),
        )

        add_pipe(
            network,
            pipe_records,
            f"TP_{zone_id}",
            tank_id,
            center,
            "tank_connection",
            zone_id,
        )

        usable_capacity = (
            math.pi
            * TANK_DIAMETER_M ** 2
            / 4
            * (
                TANK_MAXIMUM_LEVEL_M
                - TANK_MINIMUM_LEVEL_M
            )
        )

        records.append({
            "network_id": NETWORK_ID,
            "tank_id": tank_id,
            "zone_id": zone_id,
            "diameter_m": TANK_DIAMETER_M,
            "bottom_elevation_m": TANK_BOTTOM_ELEVATION_M,
            "initial_level_m": TANK_INITIAL_LEVEL_M,
            "minimum_level_m": TANK_MINIMUM_LEVEL_M,
            "maximum_level_m": TANK_MAXIMUM_LEVEL_M,
            "usable_capacity_m3": usable_capacity,
            "is_synthetic": True,
        })

    return records


def closest_zone_junctions(network, zone_a, zone_b):

    nodes_a = [
        junction_id(zone_a, r, c)
        for r in range(GRID_ROWS)
        for c in range(GRID_COLUMNS)
    ]

    nodes_b = [
        junction_id(zone_b, r, c)
        for r in range(GRID_ROWS)
        for c in range(GRID_COLUMNS)
    ]

    return min(
        (
            (a, b)
            for a in nodes_a
            for b in nodes_b
        ),
        key=lambda pair: distance_between_nodes(
            network, pair[0], pair[1]
        ),
    )


def create_interzone_connections(network, pipe_records):

    records = []

    for zone_a, zone_b in ZONE_CONNECTIONS:

        start, end = closest_zone_junctions(
            network, zone_a, zone_b
        )

        pipe_id = f"IZ_{zone_a}_{zone_b}"

        add_pipe(
            network,
            pipe_records,
            pipe_id,
            start,
            end,
            "interzone",
            f"{zone_a}-{zone_b}",
            status="OPEN",
        )

        records.append({
            "network_id": NETWORK_ID,
            "connection_id": pipe_id,
            "zone_a": zone_a,
            "zone_b": zone_b,
            "start_node_id": start,
            "end_node_id": end,
            "initial_status": "OPEN",
            "is_synthetic": True,
        })

    return records


def validate_structure(network, consumer_records,
                       pipe_records):

    expected_consumers = (
        len(ZONES) * GRID_ROWS * GRID_COLUMNS
    )

    if len(consumer_records) != expected_consumers:
        raise ValueError(
            "Unexpected consumer junction count."
        )

    graph = nx.Graph()

    graph.add_nodes_from(network.node_name_list)

    for link_id, link in network.links():
        graph.add_edge(
            link.start_node_name,
            link.end_node_name,
        )

    components = nx.number_connected_components(graph)

    if components != 1:
        raise ValueError(
            f"Network has {components} components."
        )

    isolated_nodes = list(nx.isolates(graph))

    if isolated_nodes:
        raise ValueError(
            f"Isolated nodes: {isolated_nodes}"
        )

    for pipe in pipe_records:

        if pipe["length_m"] <= 0:
            raise ValueError("Invalid pipe length.")

        if pipe["diameter_m"] <= 0:
            raise ValueError("Invalid pipe diameter.")

    population = sum(
        record["population"]
        for record in consumer_records
    )

    expected_population = sum(
        zone["population"]
        for zone in ZONES.values()
    )

    if population != expected_population:
        raise ValueError(
            "Population accounting mismatch."
        )

    total_demand_m3s = sum(
        record["base_demand_m3s"]
        for record in consumer_records
    )

    expected_demand_m3s = (
        expected_population
        * PER_CAPITA_DEMAND_LPD
        / 1000
        / 86400
    )

    if not np.isclose(
        total_demand_m3s,
        expected_demand_m3s,
        rtol=1e-10,
    ):
        raise ValueError(
            "Demand accounting mismatch."
        )

    return {
        "connected_components": components,
        "isolated_nodes": len(isolated_nodes),
        "consumer_junctions": expected_consumers,
        "population": population,
        "base_demand_lps": total_demand_m3s * 1000,
        "base_demand_mld": total_demand_m3s * 86.4,
        "structural_validation_passed": True,
    }


def save_outputs(network, consumers, pipes,
                 sources, tanks, connections,
                 validation):

    NETWORK_DIR.mkdir(
        parents=True, exist_ok=True
    )

    OUTPUT_DIR.mkdir(
        parents=True, exist_ok=True
    )

    wntr.network.write_inpfile(
        network,
        str(NETWORK_FILE),
        units="LPS",
        version=2.2,
    )

    datasets = {
        "consumer_junctions.csv": consumers,
        "network_pipes.csv": pipes,
        "water_sources.csv": sources,
        "storage_tanks.csv": tanks,
        "interzone_connections.csv": connections,
    }

    for filename, records in datasets.items():

        pd.DataFrame(records).to_csv(
            OUTPUT_DIR / filename,
            index=False,
        )

        print("Saved:", filename)

    metadata = {
        "network_id": NETWORK_ID,
        "source": NETWORK_SOURCE,
        "is_synthetic": True,
        "random_seed": RANDOM_SEED,
        "coordinate_system": COORDINATE_SYSTEM,
        "supply_zones": len(ZONES),
        "total_nodes": network.num_nodes,
        "total_links": network.num_links,
        "junctions": network.num_junctions,
        "reservoirs": network.num_reservoirs,
        "tanks": network.num_tanks,
        "pipes": network.num_pipes,
        "pumps": network.num_pumps,
        "valves": network.num_valves,
        "per_capita_demand_lpd": PER_CAPITA_DEMAND_LPD,
        "simulation_duration_hours": (
            SIMULATION_DURATION_HOURS
        ),
        "validation": validation,
        "hydraulic_validation_completed": False,
        "limitations": [
            "All infrastructure is independently synthetic.",
            "Coordinates are not geographic coordinates.",
            "Demand is based on provisional assumptions.",
            "Pump curves require hydraulic validation.",
            "Finite source availability is not yet enforced.",
            "Dedicated control valves are not yet installed.",
            "No actual municipal infrastructure is represented.",
        ],
    }

    with open(
        OUTPUT_DIR / "network_metadata.json",
        "w",
        encoding="utf-8",
    ) as file:

        json.dump(
            metadata,
            file,
            indent=4,
        )

    print("Saved: network_metadata.json")
    print("Saved network:", NETWORK_FILE)


def main():

    print("=" * 65)
    print("INDEPENDENT WATER DISTRIBUTION NETWORK GENERATION")
    print("=" * 65)

    rng = np.random.default_rng(RANDOM_SEED)

    network = wntr.network.WaterNetworkModel()

    pipe_records = []

    configure_simulation(network)

    add_demand_patterns(network)

    consumers = create_consumer_junctions(
        network, rng
    )

    print("Consumer junctions created:", len(consumers))

    create_distribution_pipes(
        network, pipe_records
    )

    print("Distribution pipes created:", len(pipe_records))

    sources = create_sources(
        network, pipe_records
    )

    print("Water sources created:", len(sources))

    tanks = create_tanks(
        network, pipe_records
    )

    print("Storage tanks created:", len(tanks))

    connections = create_interzone_connections(
        network, pipe_records
    )

    print("Inter-zone connections:", len(connections))

    validation = validate_structure(
        network,
        consumers,
        pipe_records,
    )

    print("\nSTRUCTURAL VALIDATION")

    for key, value in validation.items():
        print(f"{key}: {value}")

    save_outputs(
        network,
        consumers,
        pipe_records,
        sources,
        tanks,
        connections,
        validation,
    )

    print("\nNETWORK SUMMARY")
    print("Total nodes:", network.num_nodes)
    print("Total links:", network.num_links)
    print("Junctions:", network.num_junctions)
    print("Reservoirs:", network.num_reservoirs)
    print("Tanks:", network.num_tanks)
    print("Pipes:", network.num_pipes)
    print("Pumps:", network.num_pumps)
    print("Valves:", network.num_valves)

    print("\nNetwork generation completed successfully.")
    print("Hydraulic validation is required next.")


if __name__ == "__main__":
    main()
