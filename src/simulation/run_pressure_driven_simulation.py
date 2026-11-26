from pathlib import Path
import json

import numpy as np
import pandas as pd
import wntr

from inspect_network import load_network

from run_baseline_simulation import (
    validate_results
)


# --------------------------------------------------
# 1. Configuration
# --------------------------------------------------

ROOT_DIR = Path(__file__).resolve().parents[2]

NETWORK_DIR = (
    ROOT_DIR / "data" / "processed"
    / "hydraulic_network"
)

BASELINE_DIR = NETWORK_DIR / "baseline"

OUTPUT_DIR = NETWORK_DIR / "pressure_driven"

OUTPUT_DIR.mkdir(parents=True, exist_ok=True)

REQUIRED_PRESSURES = [15, 20, 25, 30]

MINIMUM_PRESSURE = 0.0

PRESSURE_EXPONENT = 0.5

DEMAND_TOLERANCE_LPS = 0.001


# --------------------------------------------------
# 2. Load reference demand
# --------------------------------------------------

def load_reference_demand():

    baseline = pd.read_csv(
        BASELINE_DIR / "node_timeseries.csv",
        dtype={"node_id": str}
    )

    baseline = baseline[
        baseline["node_type"] == "Junction"
    ].copy()

    reference = baseline[
        [
            "time_seconds",
            "node_id",
            "demand_lps",
            "pressure_m"
        ]
    ].rename(
        columns={
            "demand_lps": "required_demand_lps",
            "pressure_m": "dda_pressure_m"
        }
    )

    if reference.duplicated(
        ["time_seconds", "node_id"]
    ).any():

        raise ValueError(
            "Duplicate reference demand records."
        )

    if not np.isfinite(
        reference[
            ["required_demand_lps", "dda_pressure_m"]
        ].to_numpy(dtype=float)
    ).all():

        raise ValueError(
            "Invalid reference measurements."
        )

    if (
        reference["required_demand_lps"]
        < -DEMAND_TOLERANCE_LPS
    ).any():

        raise ValueError(
            "Negative reference junction demand "
            "requires separate investigation."
        )

    print("\nREFERENCE DEMAND LOADED")

    print("Records:", len(reference))

    print(
        "Junctions:",
        reference["node_id"].nunique()
    )

    print(
        "Reporting timestamps:",
        reference["time_seconds"].nunique()
    )

    return reference


# --------------------------------------------------
# 3. Convert result matrices
# --------------------------------------------------

def to_long(frame, value_column):

    output = (
        frame.rename_axis("time_seconds")
        .reset_index()
        .melt(
            id_vars="time_seconds",
            var_name="node_id",
            value_name=value_column
        )
    )

    output["node_id"] = (
        output["node_id"].astype(str)
    )

    return output


# --------------------------------------------------
# 4. Run pressure-driven simulation
# --------------------------------------------------

def run_pda(required_pressure):

    scenario_id = f"pda_{required_pressure}m"

    scenario_dir = OUTPUT_DIR / scenario_id

    scenario_dir.mkdir(
        parents=True,
        exist_ok=True
    )

    # Load a fresh network for every experiment.
    network = load_network()

    options = network.options.hydraulic

    options.demand_model = "PDA"

    options.minimum_pressure = MINIMUM_PRESSURE

    options.required_pressure = float(
        required_pressure
    )

    options.pressure_exponent = PRESSURE_EXPONENT

    print("\nRUNNING SCENARIO:", scenario_id)

    print(
        "Minimum pressure:",
        options.minimum_pressure
    )

    print(
        "Required pressure:",
        options.required_pressure
    )

    print(
        "Pressure exponent:",
        options.pressure_exponent
    )

    simulator = wntr.sim.EpanetSimulator(
        network
    )

    results = simulator.run_sim(
        file_prefix=str(
            scenario_dir / "simulation"
        ),
        version=2.2,
        convergence_error=True
    )

    validate_results(network, results)

    return network, results, scenario_dir


# --------------------------------------------------
# 5. Extract delivered demand and pressure
# --------------------------------------------------

def extract_junction_results(network, results):

    junction_ids = network.junction_name_list

    pressure = to_long(
        results.node["pressure"][junction_ids],
        "pda_pressure_m"
    )

    demand = to_long(
        results.node["demand"][junction_ids],
        "delivered_demand_m3s"
    )

    combined = pressure.merge(
        demand,
        on=["time_seconds", "node_id"],
        validate="one_to_one"
    )

    combined["delivered_demand_lps"] = (
        combined["delivered_demand_m3s"] * 1000
    )

    return combined


# --------------------------------------------------
# 6. Calculate water shortages
# --------------------------------------------------

def calculate_shortages(
    reference, delivered, required_pressure
):

    data = reference.merge(
        delivered,
        on=["time_seconds", "node_id"],
        how="outer",
        validate="one_to_one",
        indicator=True
    )

    if not data["_merge"].eq("both").all():
        raise ValueError(
            "Reference and PDA records do not match."
        )

    data = data.drop(columns="_merge")

    data["scenario_id"] = (
        f"pda_{required_pressure}m"
    )

    data["required_pressure_m"] = required_pressure

    data["time_hours"] = (
        data["time_seconds"] / 3600
    )

    data["is_simulated"] = True

    # Validate demand values.

    demand_columns = [
        "required_demand_lps",
        "delivered_demand_lps"
    ]

    if not np.isfinite(
        data[demand_columns].to_numpy(dtype=float)
    ).all():
        raise ValueError(
            "Non-finite demand values detected."
        )

    if (data["required_demand_lps"] < 0).any():
        raise ValueError(
            "Negative reference demand detected."
        )

    data["has_consumer_demand"] = (
        data["required_demand_lps"]
        > DEMAND_TOLERANCE_LPS
    )

    data["raw_demand_difference_lps"] = (
        data["required_demand_lps"]
        - data["delivered_demand_lps"]
    )

    excessive_delivery = (
        data["raw_demand_difference_lps"]
        < -DEMAND_TOLERANCE_LPS
    )

    negative_delivery = (
        data["delivered_demand_lps"]
        < -DEMAND_TOLERANCE_LPS
    )

    if excessive_delivery.any():
        raise ValueError(
            "Delivered demand exceeds reference "
            "demand beyond numerical tolerance."
        )

    if negative_delivery.any():
        raise ValueError(
            "Negative delivered demand detected."
        )

    # Calculate effective delivery.

    data["effective_delivered_demand_lps"] = np.minimum(
        data["required_demand_lps"],
        data["delivered_demand_lps"].clip(lower=0)
    )

    # Correct differences within numerical tolerance.

    within_tolerance = (
        data["raw_demand_difference_lps"].abs()
        <= DEMAND_TOLERANCE_LPS
    )

    data.loc[
        within_tolerance,
        "effective_delivered_demand_lps"
    ] = data.loc[
        within_tolerance,
        "required_demand_lps"
    ]

    # Calculate unmet demand.

    data["unmet_demand_lps"] = (
        data["required_demand_lps"]
        - data["effective_delivered_demand_lps"]
    )

    # Preserve numerical adjustments.

    data["numerical_adjustment_lps"] = (
        data["effective_delivered_demand_lps"]
        - data["delivered_demand_lps"]
    )

    # Validate demand accounting.

    accounted_demand = (
        data["effective_delivered_demand_lps"]
        + data["unmet_demand_lps"]
    )

    if not np.allclose(
        accounted_demand,
        data["required_demand_lps"],
        rtol=0,
        atol=1e-9
    ):
        raise ValueError(
            "Junction demand accounting failed."
        )

    # Calculate demand satisfaction.

    data["demand_satisfaction_pct"] = np.nan

    mask = data["has_consumer_demand"]

    data.loc[
        mask, "demand_satisfaction_pct"
    ] = (
        data.loc[
            mask, "effective_delivered_demand_lps"
        ]
        / data.loc[mask, "required_demand_lps"]
        * 100
    )

    # Identify shortage and pressure conditions.

    data["has_shortage"] = (
        data["has_consumer_demand"]
        & (data["unmet_demand_lps"] > 0)
    )

    data["low_pressure"] = (
        data["pda_pressure_m"]
        < required_pressure
    )

    data["negative_pressure"] = (
        data["pda_pressure_m"] < 0
    )

    data["consumer_low_pressure"] = (
        data["has_consumer_demand"]
        & data["low_pressure"]
    )

    return data.sort_values(
        ["time_seconds", "node_id"]
    ).reset_index(drop=True)



# --------------------------------------------------
# 7. Create hourly shortage summary
# --------------------------------------------------


def create_hourly_summary(data):

    hourly = data.groupby(
        "time_seconds",
        as_index=False
    ).agg(
        required_demand_lps=(
            "required_demand_lps", "sum"
        ),
        delivered_demand_lps=(
            "delivered_demand_lps", "sum"
        ),
        effective_delivered_demand_lps=(
            "effective_delivered_demand_lps", "sum"
        ),
        unmet_demand_lps=(
            "unmet_demand_lps", "sum"
        ),
        numerical_adjustment_lps=(
            "numerical_adjustment_lps", "sum"
        ),
        affected_consumer_nodes=(
            "has_shortage", "sum"
        ),
        low_pressure_nodes=(
            "low_pressure", "sum"
        ),
        consumer_low_pressure_nodes=(
            "consumer_low_pressure", "sum"
        ),
        negative_pressure_nodes=(
            "negative_pressure", "sum"
        ),
        minimum_pressure_m=(
            "pda_pressure_m", "min"
        ),
        average_pressure_m=(
            "pda_pressure_m", "mean"
        )
    )

    hourly["time_hours"] = (
        hourly["time_seconds"] / 3600
    )

    denominator = hourly[
        "required_demand_lps"
    ].replace(0, np.nan)

    hourly["demand_satisfaction_pct"] = (
        hourly["effective_delivered_demand_lps"]
        / denominator * 100
    )

    hourly["demand_accounting_residual_lps"] = (
        hourly["required_demand_lps"]
        - hourly["effective_delivered_demand_lps"]
        - hourly["unmet_demand_lps"]
    )

    if not np.allclose(
        hourly["demand_accounting_residual_lps"],
        0,
        rtol=0,
        atol=1e-8
    ):

        raise ValueError(
            "Hourly demand accounting failed."
        )

    return hourly.sort_values(
        "time_seconds"
    ).reset_index(drop=True)
# --------------------------------------------------
# 8. Estimate water volumes
# --------------------------------------------------


def add_interval_volumes(hourly):

    hourly = hourly.copy()

    hourly = hourly.sort_values(
        "time_seconds"
    ).reset_index(drop=True)

    if hourly["time_seconds"].duplicated().any():

        raise ValueError(
            "Duplicate reporting timestamps."
        )

    hourly["interval_seconds"] = (
        hourly["time_seconds"].shift(-1)
        - hourly["time_seconds"]
    ).fillna(0)

    if (hourly["interval_seconds"] < 0).any():

        raise ValueError(
            "Invalid reporting intervals."
        )

    for name in [
        "required_demand",
        "delivered_demand",
        "effective_delivered_demand",
        "unmet_demand",
        "numerical_adjustment"
    ]:

        hourly[f"{name}_volume_m3"] = (
            hourly[f"{name}_lps"]
            * hourly["interval_seconds"]
            / 1000
        )

    hourly["volume_accounting_residual_m3"] = (
        hourly["required_demand_volume_m3"]
        - hourly["effective_delivered_demand_volume_m3"]
        - hourly["unmet_demand_volume_m3"]
    )

    if not np.allclose(
        hourly["volume_accounting_residual_m3"],
        0,
        rtol=0,
        atol=1e-8
    ):

        raise ValueError(
            "Volume demand accounting failed."
        )

    return hourly


# --------------------------------------------------
# 9. Create junction-level summary
# --------------------------------------------------

def create_junction_summary(data):

    summary = data.groupby(
        "node_id",
        as_index=False
    ).agg(
        minimum_pressure_m=(
            "pda_pressure_m", "min"
        ),
        average_pressure_m=(
            "pda_pressure_m", "mean"
        ),
        average_required_demand_lps=(
            "required_demand_lps", "mean"
        ),
        average_delivered_demand_lps=(
            "delivered_demand_lps", "mean"
        ),
        maximum_unmet_demand_lps=(
            "unmet_demand_lps", "max"
        ),
        shortage_observations=(
            "has_shortage", "sum"
        ),
        low_pressure_observations=(
            "low_pressure", "sum"
        ),
        consumer_demand_observations=(
            "has_consumer_demand", "sum"
        )
    )

    return summary.sort_values(
        "maximum_unmet_demand_lps",
        ascending=False
    )


# --------------------------------------------------
# 10. Check hydraulic consistency
# --------------------------------------------------

def check_hydraulics(network, results):

    demand = results.node["demand"]

    residual = demand.astype(float).sum(
        axis=1
    ) * 1000

    tank_violations = 0

    for tank_id, tank in network.tanks():

        level = (
            results.node["head"][tank_id]
            - tank.elevation
        )

        tank_violations += int(
            (
                (level < tank.min_level - 0.001)
                | (level > tank.max_level + 0.001)
            ).sum()
        )

    return {
        "max_mass_balance_residual_lps": float(
            residual.abs().max()
        ),
        "tank_level_violations": tank_violations
    }


# --------------------------------------------------
# 11. Evaluate scenario
# --------------------------------------------------


def evaluate_scenario(
    data, hourly, required_pressure,
    hydraulic_checks
):

    required_volume = float(
        hourly["required_demand_volume_m3"].sum()
    )

    raw_delivered_volume = float(
        hourly["delivered_demand_volume_m3"].sum()
    )

    effective_delivered_volume = float(
        hourly[
            "effective_delivered_demand_volume_m3"
        ].sum()
    )

    unmet_volume = float(
        hourly["unmet_demand_volume_m3"].sum()
    )

    numerical_adjustment_volume = float(
        hourly["numerical_adjustment_volume_m3"].sum()
    )

    volume_residual = (
        required_volume
        - effective_delivered_volume
        - unmet_volume
    )

    if not np.isclose(
        volume_residual,
        0,
        rtol=0,
        atol=1e-6
    ):

        raise ValueError(
            "Scenario volume accounting failed."
        )

    satisfaction = (
        effective_delivered_volume
        / required_volume * 100
        if required_volume > 0
        else None
    )

    if satisfaction is not None:

        if not -1e-9 <= satisfaction <= 100 + 1e-9:

            raise ValueError(
                "Invalid demand satisfaction."
            )

        # Remove floating-point boundary noise only.
        satisfaction = float(
            np.clip(satisfaction, 0, 100)
        )

    summary = {
        "scenario_id": f"pda_{required_pressure}m",

        "required_pressure_m": required_pressure,

        "minimum_pressure_m": MINIMUM_PRESSURE,

        "pressure_exponent": PRESSURE_EXPONENT,

        "demand_tolerance_lps":
            DEMAND_TOLERANCE_LPS,

        "reporting_timestamps": len(hourly),

        "simulation_duration_hours": float(
            hourly["interval_seconds"].sum() / 3600
        ),

        "minimum_junction_pressure_m": float(
            data["pda_pressure_m"].min()
        ),

        "negative_pressure_observations": int(
            data["negative_pressure"].sum()
        ),

        "consumer_shortage_observations": int(
            data["has_shortage"].sum()
        ),

        "affected_consumer_nodes": int(
            data.loc[
                data["has_shortage"], "node_id"
            ].nunique()
        ),

        "maximum_hourly_unmet_demand_lps": float(
            hourly["unmet_demand_lps"].max()
        ),

        "estimated_required_volume_m3":
            required_volume,

        "estimated_raw_delivered_volume_m3":
            raw_delivered_volume,

        "estimated_delivered_volume_m3":
            effective_delivered_volume,

        "estimated_unmet_volume_m3":
            unmet_volume,

        "numerical_adjustment_volume_m3":
            numerical_adjustment_volume,

        "max_absolute_numerical_adjustment_lps":
            float(
                data["numerical_adjustment_lps"]
                .abs().max()
            ),

        "volume_accounting_residual_m3":
            volume_residual,

        "volume_weighted_satisfaction_pct":
            satisfaction,

        **hydraulic_checks
    }

    return summary


# --------------------------------------------------
# 12. Main execution
# --------------------------------------------------

def main():

    print("=" * 60)

    print("PRESSURE-DRIVEN DEMAND ANALYSIS")

    print("=" * 60)

    reference = load_reference_demand()

    scenario_summaries = []

    for required_pressure in REQUIRED_PRESSURES:

        network, results, scenario_dir = run_pda(
            required_pressure
        )

        delivered = extract_junction_results(
            network, results
        )

        data = calculate_shortages(
            reference,
            delivered,
            required_pressure
        )

        hourly = create_hourly_summary(data)

        hourly = add_interval_volumes(hourly)

        junction_summary = (
            create_junction_summary(data)
        )

        hydraulic_checks = check_hydraulics(
            network, results
        )

        summary = evaluate_scenario(
            data,
            hourly,
            required_pressure,
            hydraulic_checks
        )

        scenario_summaries.append(summary)

        data.to_csv(
            scenario_dir
            / "junction_timeseries.csv",
            index=False
        )

        hourly.to_csv(
            scenario_dir
            / "hourly_shortage_summary.csv",
            index=False
        )

        junction_summary.to_csv(
            scenario_dir
            / "junction_shortage_summary.csv",
            index=False
        )

        print("\nSCENARIO SUMMARY")

        print(json.dumps(summary, indent=4))

    comparison = pd.DataFrame(
        scenario_summaries
    )

    comparison.to_csv(
        OUTPUT_DIR / "scenario_comparison.csv",
        index=False
    )

    metadata = {
        "network_id": "net3",
        "simulation_engine": "EPANET 2.2",
        "wntr_version": wntr.__version__,
        "demand_model": "PDA",
        "required_pressures_m": REQUIRED_PRESSURES,
        "minimum_pressure_m": MINIMUM_PRESSURE,
        "pressure_exponent": PRESSURE_EXPONENT,
        "reference_scenario": "baseline_dda",
        "demand_tolerance_lps":
            DEMAND_TOLERANCE_LPS,
        "is_simulated": True,
        "limitations": [
            "Experimental pressure thresholds, "
            "not verified regulatory standards.",
            "DDA reference represents prescribed "
            "benchmark demand, not measured demand.",
            "Water volumes estimated from hourly "
            "reporting intervals.",
            "Benchmark network is not actual "
            "Telangana infrastructure."
        ]
    }

    (OUTPUT_DIR / "experiment_metadata.json").write_text(
        json.dumps(metadata, indent=4),
        encoding="utf-8"
    )

    print("\nFINAL SCENARIO COMPARISON")

    print(
        comparison[
            [
                "scenario_id",
                "affected_consumer_nodes",
                "consumer_shortage_observations",
                "maximum_hourly_unmet_demand_lps",
                "estimated_unmet_volume_m3",
                "volume_weighted_satisfaction_pct",
                "max_mass_balance_residual_lps",
                "tank_level_violations"
            ]
        ].to_string(index=False)
    )

    print("\nOUTPUT DIRECTORY")

    print(OUTPUT_DIR)

    print(
        "\nPressure-driven demand analysis completed."
    )


if __name__ == "__main__":

    main()