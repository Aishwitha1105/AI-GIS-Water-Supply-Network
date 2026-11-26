
"""Finite source availability experiments for the synthetic network."""

import ctypes
from ctypes import wintypes
import gc
import hashlib
import json
import math
import time
import traceback

import numpy as np
import pandas as pd
import wntr

from network_config import (
    NETWORK_ID,
    NETWORK_FILE,
    OUTPUT_DIR,
)


# ==================================================
# EXPERIMENT CONFIGURATION
# ==================================================

EXPERIMENT_DIR = OUTPUT_DIR / "finite_sources"

DURATION_HOURS = 168

TIMESTEP_SECONDS = 300
PATTERN_TIMESTEP_SECONDS = 3600
RULE_TIMESTEP_SECONDS = 60

REQUIRED_PRESSURE_M = 25.0
MINIMUM_PRESSURE_M = 0.0
PRESSURE_EXPONENT = 0.5

PUMP_SPEED = 0.95

SOURCE_INITIAL_HEAD_M = 20.0
SOURCE_LEVEL_RANGE_M = 0.1
SOURCE_NEAR_EXHAUSTION_PCT = 1.0

SOURCE_FLOW_TOLERANCE_LPS = 0.001

NOMINAL_DAILY_DEMAND_M3 = 9990.0

NOMINAL_WEEKLY_DEMAND_M3 = (
    NOMINAL_DAILY_DEMAND_M3 * 7
)

DEMAND_TOLERANCE_LPS = 0.001

LEVEL_TOLERANCE_M = 0.001

MASS_BALANCE_TOLERANCE_LPS = 0.001

SOURCE_IDS = ["S1", "S2", "S3"]

SCENARIOS = [
    ("F0_normal", 1.25),
    ("F1_balanced", 1.00),
    ("F2_mild_scarcity", 0.90),
    ("F3_moderate_scarcity", 0.75),
    ("F4_severe_scarcity", 0.50),
]


# ==================================================
# WINDOWS MEMORY MONITORING
# ==================================================

class ProcessMemoryCounters(ctypes.Structure):

    _fields_ = [
        ("cb", wintypes.DWORD),
        ("PageFaultCount", wintypes.DWORD),
        ("PeakWorkingSetSize", ctypes.c_size_t),
        ("WorkingSetSize", ctypes.c_size_t),
        ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
        ("QuotaPagedPoolUsage", ctypes.c_size_t),
        ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
        ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
        ("PagefileUsage", ctypes.c_size_t),
        ("PeakPagefileUsage", ctypes.c_size_t),
    ]


def get_memory_usage():

    try:

        counters = ProcessMemoryCounters()

        counters.cb = ctypes.sizeof(counters)

        kernel32 = ctypes.windll.kernel32
        psapi = ctypes.windll.psapi

        kernel32.GetCurrentProcess.restype = (
            wintypes.HANDLE
        )

        function = psapi.GetProcessMemoryInfo

        function.argtypes = [
            wintypes.HANDLE,
            ctypes.POINTER(ProcessMemoryCounters),
            wintypes.DWORD,
        ]

        function.restype = wintypes.BOOL

        success = function(
            kernel32.GetCurrentProcess(),
            ctypes.byref(counters),
            counters.cb,
        )

        if not success:
            return {}

        return {
            "current_working_set_mb": (
                counters.WorkingSetSize / 1024**2
            ),
            "process_peak_working_set_mb": (
                counters.PeakWorkingSetSize / 1024**2
            ),
        }

    except Exception:
        return {}


# ==================================================
# NETWORK CONFIGURATION
# ==================================================

def load_network():

    network = wntr.network.WaterNetworkModel(
        str(NETWORK_FILE)
    )

    network.options.time.duration = (
        DURATION_HOURS * 3600
    )

    network.options.time.hydraulic_timestep = (
        TIMESTEP_SECONDS
    )

    network.options.time.report_timestep = (
        TIMESTEP_SECONDS
    )

    network.options.time.pattern_timestep = (
        PATTERN_TIMESTEP_SECONDS
    )

    network.options.time.rule_timestep = (
        RULE_TIMESTEP_SECONDS
    )

    network.options.time.report_start = 0

    network.options.hydraulic.demand_model = "PDA"

    network.options.hydraulic.minimum_pressure = (
        MINIMUM_PRESSURE_M
    )

    network.options.hydraulic.required_pressure = (
        REQUIRED_PRESSURE_M
    )

    network.options.hydraulic.pressure_exponent = (
        PRESSURE_EXPONENT
    )

    return network


# ==================================================
# FINITE SOURCE REPLACEMENT
# ==================================================

def configure_finite_sources(network, multiplier):

    total_budget = (
        NOMINAL_WEEKLY_DEMAND_M3 * multiplier
    )

    individual_budget = (
        total_budget / len(SOURCE_IDS)
    )

    configurations = []

    for source_id in SOURCE_IDS:

        reservoir_id = f"R_{source_id}"

        pump_id = f"PU_{source_id}"

        source_tank_id = f"FS_{source_id}"

        reservoir = network.get_node(
            reservoir_id
        )

        pump = network.get_link(pump_id)

        coordinates = reservoir.coordinates

        end_node = pump.end_node_name

        curve_name = pump.pump_curve_name

        diameter = math.sqrt(
            4 * individual_budget
            / (math.pi * SOURCE_LEVEL_RANGE_M)
        )

        area = math.pi * diameter**2 / 4

        network.remove_link(pump_id)

        network.remove_node(reservoir_id)

        network.add_tank(
            source_tank_id,
            elevation=(
                SOURCE_INITIAL_HEAD_M
                - SOURCE_LEVEL_RANGE_M
            ),
            init_level=SOURCE_LEVEL_RANGE_M,
            min_level=0.0,
            max_level=SOURCE_LEVEL_RANGE_M,
            diameter=diameter,
            min_vol=0.0,
            overflow=False,
            coordinates=coordinates,
        )

        network.add_pump(
            pump_id,
            source_tank_id,
            end_node,
            pump_type="HEAD",
            pump_parameter=curve_name,
            speed=PUMP_SPEED,
            initial_status="OPEN",
        )

        configurations.append({
            "source_id": source_id,
            "source_tank_id": source_tank_id,
            "pump_id": pump_id,
            "initial_budget_m3": individual_budget,
            "equivalent_diameter_m": diameter,
            "area_m2": area,
            "initial_head_m": SOURCE_INITIAL_HEAD_M,
            "minimum_head_m": (
                SOURCE_INITIAL_HEAD_M
                - SOURCE_LEVEL_RANGE_M
            ),
            "is_synthetic": True,
        })

    if network.reservoir_name_list:

        raise ValueError(
            "Unlimited reservoirs remain in network."
        )

    return configurations


# ==================================================
# RESULT MATRIX VALIDATION
# ==================================================

def validate_results(network, results):

    expected_times = np.arange(
        0,
        DURATION_HOURS * 3600 + 1,
        TIMESTEP_SECONDS,
    )

    matrices = [
        (results.node["head"], network.node_name_list),
        (results.node["pressure"], network.node_name_list),
        (results.node["demand"], network.node_name_list),
        (results.link["flowrate"], network.link_name_list),
        (results.link["velocity"], network.link_name_list),
        (results.link["status"], network.link_name_list),
    ]

    for frame, expected_ids in matrices:

        if not np.array_equal(
            frame.index.to_numpy(),
            expected_times,
        ):
            raise ValueError(
                "Unexpected simulation timestamps."
            )

        if set(frame.columns) != set(expected_ids):

            raise ValueError(
                "Unexpected simulation asset IDs."
            )

        if frame.columns.has_duplicates:

            raise ValueError(
                "Duplicate simulation asset IDs."
            )

        if not np.isfinite(
            frame.to_numpy()
        ).all():

            raise ValueError(
                "Non-finite hydraulic results."
            )

    return expected_times


# ==================================================
# CONSUMER DEMAND ACCOUNTING
# ==================================================

def analyze_consumers(network, results, times):

    metadata = pd.read_csv(
        OUTPUT_DIR / "consumer_junctions.csv",
        usecols=["node_id", "zone_id"],
    )

    if metadata["node_id"].duplicated().any():

        raise ValueError(
            "Duplicate consumer metadata."
        )

    consumer_ids = metadata["node_id"].tolist()

    expected = wntr.metrics.expected_demand(
        network,
        start_time=0,
        end_time=DURATION_HOURS * 3600,
        timestep=TIMESTEP_SECONDS,
    )

    if not np.array_equal(
        expected.index.to_numpy(),
        times,
    ):

        raise ValueError(
            "Expected demand timestamps mismatch."
        )

    required = expected[
        consumer_ids
    ].to_numpy(dtype=np.float64)

    raw = results.node["demand"][
        consumer_ids
    ].to_numpy(dtype=np.float64)

    pressure = results.node["pressure"][
        consumer_ids
    ].to_numpy(dtype=np.float64)

    if (required < 0).any():

        raise ValueError(
            "Unexpected negative required demand."
        )

    delivered = np.minimum(
        required,
        np.maximum(raw, 0.0),
    )

    tolerance = (
        DEMAND_TOLERANCE_LPS / 1000
    )

    delivered = np.where(
        np.abs(required - delivered) <= tolerance,
        required,
        delivered,
    )

    unmet = required - delivered

    intervals = np.diff(
        times,
        append=times[-1],
    ).astype(np.float64)

    required_volume = np.sum(
        required.sum(axis=1) * intervals
    )

    delivered_volume = np.sum(
        delivered.sum(axis=1) * intervals
    )

    unmet_volume = np.sum(
        unmet.sum(axis=1) * intervals
    )

    shortages = unmet > tolerance

    system = pd.DataFrame({
        "time_seconds": times,
        "time_hours": times / 3600,
        "interval_seconds": intervals,
        "required_demand_lps": (
            required.sum(axis=1) * 1000
        ),
        "delivered_demand_lps": (
            delivered.sum(axis=1) * 1000
        ),
        "unmet_demand_lps": (
            unmet.sum(axis=1) * 1000
        ),
        "minimum_pressure_m": (
            pressure.min(axis=1)
        ),
        "affected_consumers": (
            shortages.sum(axis=1)
        ),
    })

    zone_records = []

    for zone_id in sorted(
        metadata["zone_id"].unique()
    ):

        mask = (
            metadata["zone_id"].to_numpy()
            == zone_id
        )

        zone_required = np.sum(
            required[:, mask].sum(axis=1)
            * intervals
        )

        zone_delivered = np.sum(
            delivered[:, mask].sum(axis=1)
            * intervals
        )

        zone_unmet = np.sum(
            unmet[:, mask].sum(axis=1)
            * intervals
        )

        zone_records.append({
            "zone_id": zone_id,
            "required_volume_m3": zone_required,
            "delivered_volume_m3": zone_delivered,
            "unmet_volume_m3": zone_unmet,
            "satisfaction_pct": (
                100 * zone_delivered / zone_required
            ),
            "minimum_pressure_m": float(
                pressure[:, mask].min()
            ),
            "affected_consumers": int(
                shortages[:, mask].any(axis=0).sum()
            ),
        })

    summary = {
        "required_volume_m3": float(
            required_volume
        ),
        "delivered_volume_m3": float(
            delivered_volume
        ),
        "unmet_volume_m3": float(
            unmet_volume
        ),
        "demand_satisfaction_pct": float(
            delivered_volume / required_volume * 100
        ),
        "minimum_consumer_pressure_m": float(
            pressure.min()
        ),
        "affected_consumer_nodes": int(
            shortages.any(axis=0).sum()
        ),
        "shortage_observations": int(
            shortages.sum()
        ),
        "maximum_numerical_adjustment_lps": float(
            np.abs(delivered - raw).max() * 1000
        ),
        "raw_delivered_volume_m3": float(
            np.sum(raw.sum(axis=1) * intervals)
        ),
    }

    return (
        system,
        pd.DataFrame(zone_records),
        summary,
    )


# ==================================================
# SOURCE DEPLETION ACCOUNTING
# ==================================================

def analyze_sources(
    network,
    results,
    configurations,
    times,
):

    intervals = np.diff(
        times,
        append=times[-1],
    ).astype(np.float64)

    records = []
    time_series = []

    for config in configurations:

        tank_id = config["source_tank_id"]

        pump_id = config["pump_id"]

        tank = network.get_node(tank_id)

        area = config["area_m2"]

        budget = config["initial_budget_m3"]

        level = (
            results.node["head"][tank_id]
            .to_numpy(dtype=np.float64)
            - tank.elevation
        )

        # Preserve raw levels for validation.
        remaining_raw = (
            level - tank.min_level
        ) * area

        remaining = np.clip(
            remaining_raw,
            0.0,
            budget,
        )

        flow = results.link["flowrate"][
            pump_id
        ].to_numpy(dtype=np.float64)

        status = results.link["status"][
            pump_id
        ].to_numpy(dtype=np.float64)

        withdrawal = (
            remaining[0] - remaining[-1]
        )

        sampled_withdrawal = np.sum(
            flow * intervals
        )

        # Small tolerance for EPANET float precision.
        source_level_tolerance = 0.00001

        volume_tolerance = (
            area * source_level_tolerance
        )

        depleted = (
            remaining <= volume_tolerance
        )

        depleted_indices = np.flatnonzero(
            depleted
        )

        first_depletion = (
            float(times[depleted_indices[0]] / 3600)
            if depleted_indices.size
            else None
        )

        level_violation = bool(
            (level < tank.min_level
             - source_level_tolerance).any()
            or
            (level > tank.max_level
             + source_level_tolerance).any()
        )

        reverse_flow = bool(
            (flow < -1e-6).any()
        )

        storage_increase = bool(
            (
                np.diff(remaining_raw)
                > volume_tolerance
            ).any()
        )

        flow_at_depletion = bool(
            (
                depleted
                & (flow > 1e-6)
            ).any()
        )
        remaining_pct = remaining / budget * 100
        active_withdrawal = flow * 1000 > SOURCE_FLOW_TOLERANCE_LPS
        nearly_exhausted = remaining_pct <= SOURCE_NEAR_EXHAUSTION_PCT
        operationally_exhausted = (
            nearly_exhausted & ~active_withdrawal & (status == 0)
        )
        active_indices = np.flatnonzero(active_withdrawal)
        last_active_hour = (
            float(times[active_indices[-1]] / 3600)
            if active_indices.size else None
        )
        terminal_exhaustion_hour = None
        if operationally_exhausted[-1]:
            previous_available = np.flatnonzero(~operationally_exhausted)
            terminal_start_index = (
                previous_available[-1] + 1 if previous_available.size else 0
            )
            terminal_exhaustion_hour = float(times[terminal_start_index] / 3600)

        records.append({
            "source_id": config["source_id"],
            "initial_budget_m3": budget,
            "initial_storage_m3": float(
                remaining[0]
            ),
            "remaining_volume_m3": float(
                remaining[-1]
            ),
            "net_withdrawal_m3": float(
                withdrawal
            ),
            "sampled_withdrawal_m3": float(
                sampled_withdrawal
            ),
            "integration_residual_m3": float(
                sampled_withdrawal - withdrawal
            ),
            "first_depletion_hour": first_depletion,
            "minimum_raw_volume_m3": float(
                remaining_raw.min()
            ),
            "numerical_depletion_observed": bool(depleted.any()),
            "final_remaining_pct": float(remaining_pct[-1]),

            "source_utilization_pct": float(
    withdrawal / budget * 100
),

            "last_active_withdrawal_hour": (
    last_active_hour
),

            "terminal_operational_exhaustion_hour": (
    terminal_exhaustion_hour
),

            "operationally_exhausted_at_end": bool(
    operationally_exhausted[-1]
),

            "final_pump_status": float(
    status[-1]
),

            "final_withdrawal_rate_lps": float(
    flow[-1] * 1000
),
            "maximum_withdrawal_rate_lps": float(
                flow.max() * 1000
            ),
            "level_violation": level_violation,
            "reverse_flow_detected": reverse_flow,
            "storage_increase_detected": (
                storage_increase
            ),
            "flow_at_sampled_depletion": (
                flow_at_depletion
            ),
            "volume_tolerance_m3": (
                volume_tolerance
            ),
            "budget_passed": bool(
                not level_violation
                and not reverse_flow
                and not storage_increase
                and withdrawal <= (
                    budget + volume_tolerance
                )
            ),
        })

        time_series.append(
            pd.DataFrame({
                "source_id": config["source_id"],
                "time_seconds": times,
                "time_hours": times / 3600,
                "remaining_volume_m3": remaining,
                "raw_remaining_volume_m3": (
                    remaining_raw
                ),
                "withdrawal_rate_lps": flow * 1000,
                "pump_status": status,
                "depleted": depleted,
                "remaining_pct": remaining_pct,
                "active_withdrawal": active_withdrawal,
                "nearly_exhausted": nearly_exhausted,
                "operationally_exhausted": ( operationally_exhausted),
            })
        )

    return (
        pd.DataFrame(records),
        pd.concat(time_series, ignore_index=True),
    )


# ==================================================
# DISTRIBUTION STORAGE ACCOUNTING
# ==================================================

def analyze_distribution_storage(
    network,
    results,
    times,
):

    total_storage = np.zeros(
        len(times),
        dtype=np.float64,
    )

    records = []

    for tank_id in network.tank_name_list:

        if tank_id.startswith("FS_"):
            continue

        tank = network.get_node(tank_id)

        level = (
            results.node["head"][tank_id]
            .to_numpy(dtype=np.float64)
            - tank.elevation
        )

        area = math.pi * tank.diameter**2 / 4

        capacity = (
            tank.max_level - tank.min_level
        ) * area

        storage = (
            level - tank.min_level
        ) * area

        total_storage += storage

        violations = (
            (level < tank.min_level - LEVEL_TOLERANCE_M)
            |
            (level > tank.max_level + LEVEL_TOLERANCE_M)
        )

        records.append({
            "tank_id": tank_id,
            "initial_storage_m3": float(storage[0]),
            "final_storage_m3": float(storage[-1]),
            "minimum_storage_m3": float(storage.min()),
            "usable_capacity_m3": capacity,
            "minimum_storage_pct": float(
                storage.min() / capacity * 100
            ),
            "level_violations": int(
                violations.sum()
            ),
        })

    return (
        pd.DataFrame(records),
        total_storage,
    )


# ==================================================
# SAVE VERIFIED RESULTS
# ==================================================

def write_json(path, content):

    with open(
        path,
        "w",
        encoding="utf-8",
    ) as file:

        json.dump(
            content,
            file,
            indent=4,
            allow_nan=False,
        )


def remove_binary_if_valid(
    scenario_dir,
    validation_passed,
):

    binary = scenario_dir / "simulation.bin"

    required_files = [
        "source_configuration.csv",
        "source_summary.csv",
        "source_timeseries.csv",
        "zone_summary.csv",
        "distribution_storage_summary.csv",
        "system_timeseries.csv",
        "scenario_summary.json",
    ]

    outputs_exist = all(
        (scenario_dir / name).is_file()
        and (scenario_dir / name).stat().st_size > 0
        for name in required_files
    )

    if (
        validation_passed
        and outputs_exist
        and binary.is_file()
    ):

        size = binary.stat().st_size

        binary.unlink()

        return size / 1024**2

    return 0.0


# ==================================================
# EXECUTE ONE SCENARIO
# ==================================================

def execute_scenario(
    scenario_id,
    multiplier,
    scenario_dir,
):

    start = time.perf_counter()

    scenario_dir.mkdir(
        parents=True,
        exist_ok=False,
    )

    network = load_network()

    configurations = configure_finite_sources(
        network,
        multiplier,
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

    times = validate_results(
        network,
        results,
    )

    system, zones, summary = analyze_consumers(
        network,
        results,
        times,
    )

    sources, source_series = analyze_sources(
        network,
        results,
        configurations,
        times,
    )

    tanks, total_storage = (
        analyze_distribution_storage(
            network,
            results,
            times,
        )
    )

    system["distribution_storage_m3"] = (
        total_storage
    )

    system["total_source_remaining_m3"] = (
        source_series.groupby(
            "time_seconds"
        )["remaining_volume_m3"]
        .sum()
        .reindex(times)
        .to_numpy()
    )

    mass_residual = (
        results.node["demand"]
        .to_numpy(dtype=np.float64)
        .sum(axis=1) * 1000
    )

    system["mass_balance_residual_lps"] = (
        mass_residual
    )

    initial_source = float(
        sources["initial_storage_m3"].sum()
    )

    final_source = float(
        sources["remaining_volume_m3"].sum()
    )

    initial_distribution = float(
        total_storage[0]
    )

    final_distribution = float(
        total_storage[-1]
    )

    storage_based_supply = (
        initial_source
        - final_source
        + initial_distribution
        - final_distribution
    )

    volume_residual = (
        storage_based_supply
        - summary["raw_delivered_volume_m3"]
    )

    consumer_volume_residual = abs(
        summary["required_volume_m3"]
        - summary["delivered_volume_m3"]
        - summary["unmet_volume_m3"]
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
            <= MASS_BALANCE_TOLERANCE_LPS
        ),
        "consumer_accounting_passed": bool(
            consumer_volume_residual <= 1e-6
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

    summary.update({
        "network_id": NETWORK_ID,
        "scenario_id": scenario_id,
        "availability_multiplier": multiplier,
        "total_source_budget_m3": float(
            sources["initial_budget_m3"].sum()
        ),
        "initial_source_storage_m3": initial_source,
        "final_source_storage_m3": final_source,
        "source_withdrawal_m3": (
            initial_source - final_source
        ),
        "initial_distribution_storage_m3": (
            initial_distribution
        ),
        "final_distribution_storage_m3": (
            final_distribution
        ),
        "storage_based_supply_m3": (
            storage_based_supply
        ),
        "storage_volume_residual_m3": float(
            volume_residual
        ),
        "maximum_mass_balance_residual_lps": float(
            np.abs(mass_residual).max()
        ),
        "negative_junction_pressure_observations": int(
            (
                results.node["pressure"][
                    network.junction_name_list
                ].to_numpy() < 0
            ).sum()
        ),
        "reporting_timestamps": len(times),
        "pump_speed": PUMP_SPEED,
        "is_synthetic": True,
        "numerical_validation_passed": (
            all(checks.values())
        ),
        "full_service_passed": bool(
            summary["affected_consumer_nodes"] == 0
            and summary[
                "minimum_consumer_pressure_m"
            ] >= REQUIRED_PRESSURE_M
        ),
        "validation_checks": checks,
        "runtime_seconds": (
            time.perf_counter() - start
        ),
    })

    summary.update(get_memory_usage())

    pd.DataFrame(configurations).to_csv(
        scenario_dir / "source_configuration.csv",
        index=False,
    )

    sources.to_csv(
        scenario_dir / "source_summary.csv",
        index=False,
    )

    source_series.to_csv(
        scenario_dir / "source_timeseries.csv",
        index=False,
    )

    zones.to_csv(
        scenario_dir / "zone_summary.csv",
        index=False,
    )

    tanks.to_csv(
        scenario_dir / "distribution_storage_summary.csv",
        index=False,
    )

    system.to_csv(
        scenario_dir / "system_timeseries.csv",
        index=False,
    )

    write_json(
        scenario_dir / "scenario_summary.json",
        summary,
    )

    recovered = remove_binary_if_valid(
        scenario_dir,
        summary["numerical_validation_passed"],
    )

    summary["binary_cleanup_recovered_mb"] = (
        recovered
    )

    write_json(
        scenario_dir / "scenario_summary.json",
        summary,
    )

    print("\nSCENARIO:", scenario_id)

    print(
        "Source budget:",
        round(summary["total_source_budget_m3"], 3),
        "m3",
    )

    print(
        "Remaining source water:",
        round(summary["final_source_storage_m3"], 3),
        "m3",
    )

    print(
        "Unmet demand:",
        round(summary["unmet_volume_m3"], 3),
        "m3",
    )

    print(
        "Demand satisfaction:",
        round(summary["demand_satisfaction_pct"], 6),
        "%",
    )

    print(
        "Storage volume residual:",
        round(summary["storage_volume_residual_m3"], 6),
        "m3",
    )

    print(
        "Numerical validation:",
        summary["numerical_validation_passed"],
    )

    print(
        "Validation checks:",
        checks,
    )

    print(
        "Process peak RAM:",
        summary.get(
            "process_peak_working_set_mb",
            "Unavailable",
        ),
        "MB",
    )

    print(
        "Binary cleanup:",
        round(recovered, 2),
        "MB",
    )

    return summary


# ==================================================
# MAIN EXPERIMENT
# ==================================================

def main():

    start = time.perf_counter()

    run_id = time.strftime(
        "run_%Y%m%d_%H%M%S"
    )

    run_dir = EXPERIMENT_DIR / run_id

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
    print("FINITE SOURCE AVAILABILITY EXPERIMENTS")
    print("=" * 65)

    print("Initial memory:", get_memory_usage())

    for scenario_id, multiplier in SCENARIOS:

        try:

            summary = execute_scenario(
                scenario_id,
                multiplier,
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
                "FAILED:",
                scenario_id,
                str(error),
            )

        finally:

            gc.collect()

    write_json(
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
            "No finite source scenarios completed."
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
        "duration_hours": DURATION_HOURS,
        "timestep_seconds": TIMESTEP_SECONDS,
        "source_level_range_m": SOURCE_LEVEL_RANGE_M,
        "nominal_weekly_demand_m3": (
            NOMINAL_WEEKLY_DEMAND_M3
        ),
        "attempted_scenarios": len(SCENARIOS),
        "completed_scenarios": len(summaries),
        "failed_scenarios": len(failures),
        "numerically_validated_scenarios": int(
            comparison[
                "numerical_validation_passed"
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
        "memory": get_memory_usage(),
        "limitations": [
            "Independently generated synthetic network.",
            "Synthetic source availability budgets.",
            "Equivalent shallow source tanks.",
            "Equal source budget allocation.",
            "No source replenishment during simulation.",
            "Independent maximum withdrawal rate not enforced.",
            "Distribution reserve policy not enforced yet.",
            "Sampled flow integration is approximate.",
            "Source depletion requires sensitivity validation.",
            "Process peak RAM is cumulative across scenarios.",
        ],
    }

    write_json(
        run_dir / "experiment_metadata.json",
        metadata,
    )

    columns = [
        "scenario_id",
        "total_source_budget_m3",
        "final_source_storage_m3",
        "unmet_volume_m3",
        "demand_satisfaction_pct",
        "numerical_validation_passed",
        "full_service_passed",
    ]

    print("\nFINITE SOURCE COMPARISON")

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
