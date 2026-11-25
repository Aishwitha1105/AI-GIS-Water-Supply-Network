from pathlib import Path

import numpy as np
import pandas as pd
import matplotlib

matplotlib.use("Agg")

import matplotlib.pyplot as plt

from matplotlib.collections import LineCollection
from matplotlib.colors import Normalize

from inspect_network import load_network


# --------------------------------------------------
# 1. Configuration
# --------------------------------------------------

ROOT_DIR = Path(__file__).resolve().parents[2]

NETWORK_DIR = (
    ROOT_DIR / "data" / "processed"
    / "hydraulic_network"
)

BASELINE_DIR = NETWORK_DIR / "baseline"

OUTPUT_DIR = NETWORK_DIR / "visualizations"

OUTPUT_DIR.mkdir(parents=True, exist_ok=True)

DPI = 200


# --------------------------------------------------
# 2. Load network and simulation datasets
# --------------------------------------------------

def load_datasets():

    nodes = pd.read_csv(
        NETWORK_DIR / "network_nodes.csv",
        dtype={"node_id": str}
    )

    links = pd.read_csv(
        NETWORK_DIR / "network_links.csv",
        dtype={
            "link_id": str,
            "start_node_id": str,
            "end_node_id": str
        }
    )

    node_results = pd.read_csv(
        BASELINE_DIR / "node_timeseries.csv",
        dtype={"node_id": str}
    )

    link_results = pd.read_csv(
        BASELINE_DIR / "link_timeseries.csv",
        dtype={"link_id": str}
    )

    hourly = pd.read_csv(
        BASELINE_DIR / "hourly_system_summary.csv"
    )

    tanks = pd.read_csv(
        BASELINE_DIR / "tank_timeseries.csv",
        dtype={"node_id": str}
    )

    return (
        nodes, links, node_results,
        link_results, hourly, tanks
    )


# --------------------------------------------------
# 3. Validate visualization inputs
# --------------------------------------------------

def validate_inputs(
    nodes, links, node_results, link_results
):

    if nodes["node_id"].duplicated().any():

        raise ValueError("Duplicate node IDs.")

    if links["link_id"].duplicated().any():

        raise ValueError("Duplicate link IDs.")

    if not np.isfinite(
        nodes[
            ["x_coordinate", "y_coordinate"]
        ].to_numpy(dtype=float)
    ).all():

        raise ValueError(
            "Invalid network coordinates."
        )

    if node_results.duplicated(
        ["time_seconds", "node_id"]
    ).any():

        raise ValueError(
            "Duplicate node measurements."
        )

    if link_results.duplicated(
        ["time_seconds", "link_id"]
    ).any():

        raise ValueError(
            "Duplicate link measurements."
        )

    if set(nodes["node_id"]) != set(
        node_results["node_id"]
    ):

        raise ValueError(
            "Node measurement ID mismatch."
        )

    if set(links["link_id"]) != set(
        link_results["link_id"]
    ):

        raise ValueError(
            "Link measurement ID mismatch."
        )

    print("Visualization input validation passed.")


# --------------------------------------------------
# 4. Extract network drawing geometry
# --------------------------------------------------

def create_link_geometry(network):

    geometry = {}

    for link_id, link in network.links():

        start = network.get_node(
            link.start_node_name
        ).coordinates

        end = network.get_node(
            link.end_node_name
        ).coordinates

        vertices = getattr(
            link, "vertices", []
        ) or []

        geometry[str(link_id)] = np.asarray(
            [start] + list(vertices) + [end],
            dtype=float
        )

    return geometry


# --------------------------------------------------
# 5. Shared plotting functions
# --------------------------------------------------

def draw_links(
    ax, links, geometry,
    color="lightgray", linewidth=1.0
):

    segments = [
        geometry[link_id]
        for link_id in links["link_id"]
    ]

    collection = LineCollection(
        segments,
        colors=color,
        linewidths=linewidth,
        zorder=1
    )

    ax.add_collection(collection)

    ax.autoscale_view()


def draw_special_nodes(ax, nodes):

    reservoirs = nodes[
        nodes["node_type"] == "Reservoir"
    ]

    tanks = nodes[
        nodes["node_type"] == "Tank"
    ]

    ax.scatter(
        reservoirs["x_coordinate"],
        reservoirs["y_coordinate"],
        marker="s",
        s=110,
        color="royalblue",
        edgecolors="black",
        label="Reservoir",
        zorder=5
    )

    ax.scatter(
        tanks["x_coordinate"],
        tanks["y_coordinate"],
        marker="^",
        s=100,
        color="orange",
        edgecolors="black",
        label="Tank",
        zorder=5
    )

    for row in pd.concat(
        [reservoirs, tanks]
    ).itertuples(index=False):

        ax.annotate(
            row.node_id,
            (
                row.x_coordinate,
                row.y_coordinate
            ),
            xytext=(6, 6),
            textcoords="offset points",
            fontsize=8
        )


def configure_network_axes(ax, title):

    ax.set_title(title, fontsize=13)

    ax.set_aspect("equal")

    ax.set_xlabel("Local network X coordinate")

    ax.set_ylabel("Local network Y coordinate")

    ax.margins(0.08)

    ax.grid(alpha=0.15)


def save_figure(fig, filename):

    path = OUTPUT_DIR / filename

    fig.tight_layout()

    fig.savefig(
        path,
        dpi=DPI,
        bbox_inches="tight"
    )

    plt.close(fig)

    print("Saved:", path)


# --------------------------------------------------
# 6. Network infrastructure topology
# --------------------------------------------------

def plot_topology(nodes, links, geometry):

    fig, ax = plt.subplots(
        figsize=(11, 8)
    )

    pipes = links[
        links["link_type"] == "Pipe"
    ]

    pumps = links[
        links["link_type"] == "Pump"
    ]

    junctions = nodes[
        nodes["node_type"] == "Junction"
    ]

    draw_links(
        ax, pipes, geometry,
        color="steelblue",
        linewidth=1.3
    )

    draw_links(
        ax, pumps, geometry,
        color="purple",
        linewidth=3
    )

    ax.scatter(
        junctions["x_coordinate"],
        junctions["y_coordinate"],
        color="seagreen",
        s=18,
        label="Junction",
        zorder=3
    )

    ax.plot(
        [], [],
        color="steelblue",
        label="Pipe"
    )

    ax.plot(
        [], [],
        color="purple",
        linewidth=3,
        label="Pump"
    )

    draw_special_nodes(ax, nodes)

    configure_network_axes(
        ax,
        "Net3 Water Distribution Network"
    )

    ax.legend(loc="best")

    save_figure(
        fig, "network_topology.png"
    )


# --------------------------------------------------
# 7. Minimum pressure distribution
# --------------------------------------------------

def plot_minimum_pressure(
    nodes, links, node_results, geometry
):

    junction_results = node_results[
        node_results["node_type"] == "Junction"
    ]

    minimum_pressure = (
        junction_results.groupby(
            "node_id",
            as_index=False
        )["pressure_m"].min()
    )

    junctions = nodes[
        nodes["node_type"] == "Junction"
    ].merge(
        minimum_pressure,
        on="node_id",
        validate="one_to_one"
    )

    fig, ax = plt.subplots(
        figsize=(11, 8)
    )

    draw_links(ax, links, geometry)

    points = ax.scatter(
        junctions["x_coordinate"],
        junctions["y_coordinate"],
        c=junctions["pressure_m"],
        cmap="RdYlBu",
        s=45,
        edgecolors="black",
        linewidths=0.3,
        zorder=3
    )

    fig.colorbar(
        points,
        ax=ax,
        label="Minimum pressure head (m)"
    )

    # Label the five lowest-pressure junctions.

    lowest = junctions.nsmallest(
        5, "pressure_m"
    )

    for row in lowest.itertuples(index=False):

        ax.annotate(
            f"{row.node_id}: "
            f"{row.pressure_m:.1f} m",
            (
                row.x_coordinate,
                row.y_coordinate
            ),
            xytext=(5, -10),
            textcoords="offset points",
            fontsize=8
        )

    draw_special_nodes(ax, nodes)

    configure_network_axes(
        ax,
        "Minimum Junction Pressure "
        "During 168-Hour Simulation"
    )

    ax.legend(loc="best")

    save_figure(
        fig, "minimum_pressure_map.png"
    )


# --------------------------------------------------
# 8. Pipeline flow distribution
# --------------------------------------------------

def plot_pipe_flow(
    nodes, links, link_results, geometry
):

    pipes = links[
        links["link_type"] == "Pipe"
    ].copy()

    pipe_results = link_results[
        link_results["link_type"] == "Pipe"
    ]

    flow_summary = (
        pipe_results.groupby(
            "link_id",
            as_index=False
        )["absolute_flow_lps"].mean()
    )

    pipes = pipes.merge(
        flow_summary,
        on="link_id",
        validate="one_to_one"
    )

    segments = [
        geometry[link_id]
        for link_id in pipes["link_id"]
    ]

    flow_values = pipes[
        "absolute_flow_lps"
    ].to_numpy()

    fig, ax = plt.subplots(
        figsize=(11, 8)
    )

    collection = LineCollection(
        segments,
        cmap="viridis",
        norm=Normalize(
            vmin=0,
            vmax=max(flow_values.max(), 1)
        ),
        linewidths=2.5
    )

    collection.set_array(flow_values)

    ax.add_collection(collection)

    ax.autoscale_view()

    fig.colorbar(
        collection,
        ax=ax,
        label="Mean absolute pipe flow (L/s)"
    )

    pumps = links[
        links["link_type"] == "Pump"
    ]

    draw_links(
        ax, pumps, geometry,
        color="purple",
        linewidth=3
    )

    draw_special_nodes(ax, nodes)

    configure_network_axes(
        ax,
        "Average Pipeline Flow Magnitude"
    )

    ax.legend(loc="best")

    save_figure(
        fig, "pipeline_flow_map.png"
    )


# --------------------------------------------------
# 9. System demand and supply trends
# --------------------------------------------------

def plot_system_trends(hourly):

    hourly = hourly.sort_values(
        "time_seconds"
    )

    fig, ax = plt.subplots(
        figsize=(13, 6)
    )

    ax.plot(
        hourly["time_hours"],
        hourly["junction_demand_lps"],
        label="Junction demand",
        linewidth=1.8
    )

    ax.plot(
        hourly["time_hours"],
        hourly["net_reservoir_supply_lps"],
        label="Net reservoir supply",
        linewidth=1.5
    )

    ax.plot(
        hourly["time_hours"],
        hourly["net_tank_supply_lps"],
        label="Net tank supply",
        linewidth=1.3
    )

    ax.axhline(
        0,
        color="black",
        linewidth=0.8
    )

    ax.set_title(
        "Seven-Day Hydraulic Supply "
        "and Demand Trends"
    )

    ax.set_xlabel("Simulation hour")

    ax.set_ylabel("Flow rate (L/s)")

    ax.set_xticks(
        np.arange(0, 169, 24)
    )

    ax.grid(alpha=0.25)

    ax.legend()

    save_figure(
        fig, "system_supply_demand.png"
    )


# --------------------------------------------------
# 10. Junction pressure trends
# --------------------------------------------------

def plot_pressure_trends(hourly):

    hourly = hourly.sort_values(
        "time_seconds"
    )

    fig, ax = plt.subplots(
        figsize=(13, 6)
    )

    ax.fill_between(
        hourly["time_hours"],
        hourly["minimum_pressure_m"],
        hourly["maximum_pressure_m"],
        alpha=0.15,
        label="Junction pressure range"
    )

    ax.plot(
        hourly["time_hours"],
        hourly["average_pressure_m"],
        label="Average pressure"
    )

    ax.plot(
        hourly["time_hours"],
        hourly["minimum_pressure_m"],
        color="darkorange",
        label="Minimum pressure"
    )

    ax.axhline(
        0,
        color="red",
        linestyle="--",
        linewidth=1,
        label="Zero pressure"
    )

    ax.set_title(
        "Network Junction Pressure Trends"
    )

    ax.set_xlabel("Simulation hour")

    ax.set_ylabel("Pressure head (m)")

    ax.set_xticks(
        np.arange(0, 169, 24)
    )

    ax.grid(alpha=0.25)

    ax.legend()

    save_figure(
        fig, "junction_pressure_trends.png"
    )


# --------------------------------------------------
# 11. Tank water-level trends
# --------------------------------------------------

def plot_tank_levels(tanks):

    tank_ids = sorted(
        tanks["node_id"].unique()
    )

    fig, axes = plt.subplots(
        len(tank_ids),
        1,
        figsize=(12, 3 * len(tank_ids)),
        sharex=True,
        squeeze=False
    )

    for ax, tank_id in zip(
        axes.ravel(), tank_ids
    ):

        data = tanks[
            tanks["node_id"] == tank_id
        ].sort_values("time_seconds")

        ax.plot(
            data["time_hours"],
            data["water_level_m"],
            label="Water level"
        )

        ax.axhline(
            data["minimum_level_m"].iloc[0],
            color="darkorange",
            linestyle="--",
            label="Minimum level"
        )

        ax.axhline(
            data["maximum_level_m"].iloc[0],
            color="red",
            linestyle="--",
            label="Maximum level"
        )

        ax.set_title(f"Tank {tank_id}")

        ax.set_ylabel("Water level (m)")

        ax.grid(alpha=0.25)

        ax.legend(loc="best")

    axes[-1, 0].set_xlabel(
        "Simulation hour"
    )

    axes[-1, 0].set_xticks(
        np.arange(0, 169, 24)
    )

    fig.suptitle(
        "Seven-Day Storage Tank Behaviour"
    )

    save_figure(
        fig, "tank_water_levels.png"
    )


# --------------------------------------------------
# 12. Main execution
# --------------------------------------------------

def main():

    print("=" * 60)
    print("HYDRAULIC NETWORK VISUALIZATION")
    print("=" * 60)

    network = load_network()

    (
        nodes, links, node_results,
        link_results, hourly, tanks
    ) = load_datasets()

    validate_inputs(
        nodes, links,
        node_results, link_results
    )

    geometry = create_link_geometry(
        network
    )

    plot_topology(
        nodes, links, geometry
    )

    plot_minimum_pressure(
        nodes, links,
        node_results, geometry
    )

    plot_pipe_flow(
        nodes, links,
        link_results, geometry
    )

    plot_system_trends(hourly)

    plot_pressure_trends(hourly)

    plot_tank_levels(tanks)

    print("\nVisualization completed.")

    print("Output directory:", OUTPUT_DIR)


if __name__ == "__main__":

    main()