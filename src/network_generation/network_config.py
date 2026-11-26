
"""Configuration for an independently generated water distribution network."""

from pathlib import Path

# Project directories
ROOT_DIR = Path(__file__).resolve().parents[2]

NETWORK_DIR = ROOT_DIR / "data" / "simulated" / "custom_network"
OUTPUT_DIR = ROOT_DIR / "data" / "processed" / "custom_network"

NETWORK_ID = "custom_network_v1"
NETWORK_FILE = NETWORK_DIR / "network.inp"

# Reproducibility
RANDOM_SEED = 42

# Network topology
GRID_ROWS = 5
GRID_COLUMNS = 5
JUNCTION_SPACING_M = 200.0

# Simulation settings
SIMULATION_DURATION_HOURS = 168
HYDRAULIC_TIMESTEP_SECONDS = 3600
REPORT_TIMESTEP_SECONDS = 3600
PATTERN_TIMESTEP_SECONDS = 3600

HEADLOSS_MODEL = "H-W"
DEMAND_MODEL = "PDA"

# Experimental pressure requirements
MINIMUM_PRESSURE_M = 0.0
REQUIRED_PRESSURE_M = 25.0
PRESSURE_EXPONENT = 0.5

# Experimental screening thresholds
VELOCITY_THRESHOLDS_MPS = [1.5, 2.0, 2.5, 3.0]
TANK_STORAGE_THRESHOLDS_PCT = [5, 10, 15, 20]

# Independently designed synthetic supply zones
ZONES = {
    "A": {
        "name": "Residential North",
        "land_use": "residential",
        "origin": (0.0, 1500.0),
        "population": 18000,
        "elevation_range_m": (20.0, 26.0),
    },
    "B": {
        "name": "Commercial Central",
        "land_use": "commercial",
        "origin": (1500.0, 1500.0),
        "population": 12000,
        "elevation_range_m": (22.0, 28.0),
    },
    "C": {
        "name": "Industrial East",
        "land_use": "industrial",
        "origin": (3000.0, 1500.0),
        "population": 8000,
        "elevation_range_m": (18.0, 24.0),
    },
    "D": {
        "name": "Mixed-use South",
        "land_use": "mixed",
        "origin": (750.0, 0.0),
        "population": 16000,
        "elevation_range_m": (24.0, 30.0),
    },
    "E": {
        "name": "Residential Southeast",
        "land_use": "residential",
        "origin": (2250.0, 0.0),
        "population": 20000,
        "elevation_range_m": (26.0, 32.0),
    },
}

# Proposed inter-zone connections
ZONE_CONNECTIONS = [
    ("A", "B"),
    ("B", "C"),
    ("A", "D"),
    ("B", "D"),
    ("B", "E"),
    ("C", "E"),
    ("D", "E"),
]

# Proposed source-to-zone assignments
SOURCE_ZONES = {
    "S1": ["A", "D"],
    "S2": ["B"],
    "S3": ["C", "E"],
}

# Initial synthetic pipe design assumptions
PIPE_DIAMETERS_M = {
    "transmission": 0.450,
    "primary": 0.300,
    "secondary": 0.200,
    "local": 0.150,
    "interzone": 0.300,
    "tank_connection": 0.300,
}

PIPE_ROUGHNESS = {
    "transmission": 130.0,
    "primary": 130.0,
    "secondary": 125.0,
    "local": 120.0,
    "interzone": 130.0,
    "tank_connection": 130.0,
}

# Numerical validation tolerances
DEMAND_TOLERANCE_LPS = 0.001
TANK_LEVEL_TOLERANCE_M = 0.001

# Data provenance
NETWORK_SOURCE = "Independently generated synthetic network"
IS_SYNTHETIC = True
COORDINATE_SYSTEM = "Local Cartesian coordinates in metres"


def print_configuration():
    total_population = sum(
        zone["population"] for zone in ZONES.values()
    )

    total_consumer_junctions = (
        len(ZONES) * GRID_ROWS * GRID_COLUMNS
    )

    print("=" * 60)
    print("CUSTOM WATER DISTRIBUTION NETWORK CONFIGURATION")
    print("=" * 60)

    print("Network ID:", NETWORK_ID)
    print("Random seed:", RANDOM_SEED)
    print("Supply zones:", len(ZONES))
    print("Consumer junctions:", total_consumer_junctions)
    print("Synthetic population:", total_population)
    print("Water sources:", len(SOURCE_ZONES))
    print("Inter-zone connections:", len(ZONE_CONNECTIONS))
    print("Simulation duration:", SIMULATION_DURATION_HOURS, "hours")
    print("Coordinate system:", COORDINATE_SYSTEM)
    print("Synthetic network:", IS_SYNTHETIC)

    print("\nZONE CONFIGURATION")

    for zone_id, zone in ZONES.items():
        print(
            zone_id,
            "|", zone["name"],
            "| Population:", zone["population"],
            "| Land use:", zone["land_use"],
            "| Elevation:", zone["elevation_range_m"],
        )

    print("\nConfiguration loaded successfully.")


if __name__ == "__main__":
    print_configuration()
