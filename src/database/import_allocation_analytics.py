
"""Import frozen Allocation V2 analytics into local PostgreSQL."""

import json
import math

import pandas as pd
import psycopg2
from psycopg2 import sql
from psycopg2.extras import Json, execute_values

from src.database.import_pipeline_analytics import (
    ROOT,
    NETWORK_ID,
    require,
    clean,
    boolean,
    sha256_file,
    database_config,
)


DATA_DIR = (
    ROOT / "data" / "processed"
    / "allocation_application_v2"
)

MODEL_ID = "water_demand_forecasting:climate_xgb:v1"

MONITORING_RUN = (
    "sensor_anomaly_v2/"
    "reference_4401_20261130_203617_499242/"
    "cost_sensitive_20261130_210638_111489/"
    "integrated_monitoring_v2"
)

EXPECTED_DECISIONS = {
    "NO_MEANINGFUL_SHORTAGE": 92,
    "NO_DIRECT_CANDIDATE_IDENTIFIED": 60,
    "ENGINEERING_FEASIBILITY_REVIEW": 3,
}

EXPECTED_MONITORING = {
    "observed_low_samples": 73192,
    "screened_low_samples": 72007,
    "uncertain_low_samples": 1185,
    "unavailable_pressure_samples": 3465,
}

DAILY_COLUMNS = [
    "date",
    "split",
    "forecast_demand_m3",
    "available_volume_m3",
    "max_withdrawal_lps",
    "withdrawal_upper_bound_m3",
    "forecast_source_balance_m3",
    "potential_source_deficit_m3",
    "potential_source_surplus_m3",
    "resource_state",
    "is_synthetic",
    "hydraulic_delivery_verified",
    "source_availability_assumed_known",
    "human_review_required",
    "physical_control_executed",
    "assessment_mode",
]

FORECAST_COLUMNS = [
    "date",
    "zone_id",
    "split",
    "prediction_m3",
    "is_synthetic",
]

ZONE_COLUMNS = [
    "scenario_id",
    "scenario_family",
    "date",
    "zone_id",
    "required_m3",
    "delivered_m3",
    "unmet_m3",
    "service_satisfaction_pct",
    "minimum_pressure_m",
    "shortage_minutes",
    "affected_population",
    "initial_storage_m3",
    "final_storage_m3",
    "minimum_storage_m3",
    "usable_capacity_m3",
    "final_storage_pct",
    "is_synthetic",
    "real_world_validation",
    "transferable_surplus_verified",
    "physical_control_executed",
    "direct_candidate_count",
    "decision",
    "monitoring_intervals",
    "pressure_sensor_samples",
    "observed_low_samples",
    "screened_low_samples",
    "uncertain_low_samples",
    "unavailable_pressure_samples",
    "pressure_sensor_alert_samples",
    "monitoring_review_required",
    "monitoring_available",
    "monitoring_version",
    "monitoring_run",
    "monitoring_reliability_established",
    "human_approval_required",
    "daily_transfer_verified",
    "production_approved",
    "assessment_mode",
    "recommended_action",
    "monitoring_action",
]

CANDIDATE_COLUMNS = [
    "scenario_id",
    "donor",
    "receiver",
    "connection_id",
    "open_minutes",
    "receiver_unmet_m3",
    "donor_minimum_storage_m3",
    "donor_final_storage_m3",
    "screening_state",
    "verified_transfer",
    "transferable_volume_m3",
    "is_synthetic",
    "human_approval_required",
    "physical_control_executed",
]

MONITORING_FIELDS = [
    "monitoring_intervals",
    "pressure_sensor_samples",
    "observed_low_samples",
    "screened_low_samples",
    "uncertain_low_samples",
    "unavailable_pressure_samples",
    "pressure_sensor_alert_samples",
    "monitoring_review_required",
    "monitoring_version",
    "monitoring_run",
]

INTEGER_FIELDS = {
    "shortage_minutes",
    "affected_population",
    "direct_candidate_count",
    "monitoring_intervals",
    "pressure_sensor_samples",
    "observed_low_samples",
    "screened_low_samples",
    "uncertain_low_samples",
    "unavailable_pressure_samples",
    "pressure_sensor_alert_samples",
    "open_minutes",
}

BOOLEAN_FIELDS = {
    "is_synthetic",
    "hydraulic_delivery_verified",
    "source_availability_assumed_known",
    "human_review_required",
    "physical_control_executed",
    "real_world_validation",
    "transferable_surplus_verified",
    "monitoring_review_required",
    "monitoring_available",
    "monitoring_reliability_established",
    "human_approval_required",
    "daily_transfer_verified",
    "production_approved",
    "verified_transfer",
}

SOURCE_IDS = {
    "daily_resource_assessments": "allocation_v2_daily_resources",
    "zone_demand_forecasts": "allocation_v2_zone_forecasts",
    "zone_decision_support": "allocation_v2_zone_decisions",
    "transfer_candidates": "allocation_v2_transfer_candidates",
    "redistribution_strategies": "allocation_v2_strategy_catalogue",
}

EXPECTED_COUNTS = {
    "daily_resource_assessments": 1096,
    "zone_demand_forecasts": 5480,
    "zone_decision_support": 155,
    "transfer_candidates": 9,
    "redistribution_strategies": 5,
}


def read_json(path):
    require(path.is_file(), f"Missing file: {path}")

    with path.open("r", encoding="utf-8") as handle:
        return json.load(handle)


def read_csv(filename, columns, count, keys):
    path = DATA_DIR / filename

    require(path.is_file(), f"Missing file: {path}")

    frame = pd.read_csv(path)

    missing = set(columns) - set(frame.columns)

    require(
        not missing,
        f"Missing columns in {filename}: {missing}",
    )

    require(
        len(frame) == count,
        f"Unexpected row count: {filename}",
    )

    require(
        not frame[keys].isna().any().any(),
        f"Missing primary identity: {filename}",
    )

    require(
        not frame.duplicated(keys).any(),
        f"Duplicate records: {filename}",
    )

    return path, frame


def field(record, column):
    value = clean(record[column])

    if value is None:
        return None

    if column in BOOLEAN_FIELDS:
        return boolean(value)

    if column in INTEGER_FIELDS:
        number = float(value)

        require(
            number.is_integer(),
            f"Noninteger value in {column}",
        )

        return int(number)

    return value


def check_flag(frame, column, expected):
    require(
        all(
            boolean(value) is expected
            for value in frame[column]
        ),
        f"Unexpected flag: {column}",
    )


def source_record(table, path, count, metadata):
    return [
        SOURCE_IDS[table],
        path.relative_to(ROOT).as_posix(),
        sha256_file(path),
        count,
        True,
        Json(metadata),
    ]


def close_enough(a, b, tolerance=0.000001):
    return math.isclose(
        float(a),
        float(b),
        rel_tol=0,
        abs_tol=tolerance,
    )


def validate_summary(summary):
    expected = {
        "allocation_version": "V2",
        "monitoring_version": "V2",
        "monitoring_run": MONITORING_RUN,
        "zone_assessments": 155,
        "monitoring_joined": 50,
        "monitoring_not_available": 105,
        "candidate_pairs": 9,
        "daily_resource_days": 1096,
        "zone_forecasts": 5480,
        "verified_catalogue_strategies": 2,
        "daily_verified_transfers": 0,
        "independent_fault_realization_tested": False,
        "is_synthetic": True,
        "real_world_validation": False,
        "production_approved": False,
        "human_approval_required": True,
        "physical_control_executed": False,
    }

    expected.update(EXPECTED_MONITORING)

    for key, value in expected.items():
        require(
            summary.get(key) == value,
            f"Allocation summary mismatch: {key}",
        )

    require(
        summary["decisions"] == EXPECTED_DECISIONS,
        "Allocation decision summary mismatch",
    )

    monitoring_path = (
        ROOT / "data" / "processed"
        / MONITORING_RUN
        / "zone_monitoring_status.csv"
    )

    require(
        monitoring_path.is_file(),
        "Original monitoring evidence not found",
    )

    require(
        sha256_file(monitoring_path)
        == summary["monitoring_source_sha256"],
        "Monitoring evidence hash mismatch",
    )


def validate_daily(daily, forecasts):
    for frame in (daily, forecasts):
        check_flag(frame, "is_synthetic", True)

        require(
            set(frame["split"]) == {"validation", "test"},
            "Unexpected forecast split",
        )

    for column, expected in (
        ("hydraulic_delivery_verified", False),
        ("source_availability_assumed_known", True),
        ("human_review_required", True),
        ("physical_control_executed", False),
    ):
        check_flag(daily, column, expected)

    expected_dates = {
        date.date().isoformat()
        for date in pd.date_range(
            "2023-01-01",
            "2025-12-31",
            freq="D",
        )
    }

    require(
        set(daily["date"]) == expected_dates,
        "Daily resource date coverage mismatch",
    )

    require(
        set(forecasts["zone_id"])
        == {"A", "B", "C", "D", "E"},
        "Unexpected zone identifiers",
    )

    require(
        set(forecasts["date"]) == expected_dates,
        "Zone forecast date coverage mismatch",
    )

    require(
        (forecasts.groupby("date").size() == 5).all(),
        "Incomplete daily zone forecasts",
    )

    require(
        not daily[DAILY_COLUMNS].isna().any().any(),
        "Missing daily resource fields",
    )

    require(
        not forecasts[FORECAST_COLUMNS].isna().any().any(),
        "Missing zone forecast fields",
    )

    grouped = forecasts.groupby("date")[
        "prediction_m3"
    ].sum()

    for record in daily.to_dict("records"):
        date = record["date"]

        require(
            close_enough(
                record["forecast_demand_m3"],
                grouped.loc[date],
            ),
            f"Daily forecast aggregation mismatch: {date}",
        )

        require(
            close_enough(
                record["forecast_source_balance_m3"],
                record["withdrawal_upper_bound_m3"]
                - record["forecast_demand_m3"],
            ),
            f"Resource balance mismatch: {date}",
        )

        require(
            close_enough(
                record["forecast_source_balance_m3"],
                record["potential_source_surplus_m3"]
                - record["potential_source_deficit_m3"],
            ),
            f"Deficit/surplus mismatch: {date}",
        )

    for frame in (daily, forecasts):
        dates = pd.to_datetime(frame["date"])

        expected_split = dates.dt.year.map(
            lambda year:
                "validation" if year == 2023 else "test"
        )

        require(
            (frame["split"] == expected_split).all(),
            "Forecast date/split mismatch",
        )


def validate_zones(zones, candidates):
    require(
        zones["scenario_id"].nunique() == 31,
        "Unexpected scenario count",
    )

    require(
        set(zones["zone_id"])
        == {"A", "B", "C", "D", "E"},
        "Unexpected hydraulic zone identifiers",
    )

    require(
        (zones.groupby("scenario_id").size() == 5).all(),
        "Incomplete scenario zone coverage",
    )

    require(
        zones["decision"].value_counts().to_dict()
        == EXPECTED_DECISIONS,
        "Zone decision counts mismatch",
    )

    for column, expected in (
        ("is_synthetic", True),
        ("real_world_validation", False),
        ("transferable_surplus_verified", False),
        ("physical_control_executed", False),
        ("monitoring_reliability_established", False),
        ("human_approval_required", True),
        ("daily_transfer_verified", False),
        ("production_approved", False),
    ):
        check_flag(zones, column, expected)

    available = zones["monitoring_available"].map(boolean)

    require(
        not available.isna().any(),
        "Missing monitoring availability flag",
    )

    require(
        int(available.sum()) == 50,
        "Monitoring coverage mismatch",
    )

    require(
        zones.loc[~available, MONITORING_FIELDS]
        .isna().all().all(),
        "Unavailable monitoring must remain null",
    )

    require(
        not zones.loc[available, MONITORING_FIELDS]
        .isna().any().any(),
        "Incomplete available monitoring evidence",
    )

    observed = zones.loc[available]

    require(
        (observed["monitoring_intervals"] == 288).all(),
        "Unexpected monitoring interval count",
    )

    require(
        (observed["pressure_sensor_samples"] == 7200).all(),
        "Unexpected pressure sensor sample count",
    )

    require(
        set(observed["monitoring_version"]) == {"V2"},
        "Unexpected monitoring version",
    )

    require(
        set(observed["monitoring_run"]) == {MONITORING_RUN},
        "Unexpected monitoring run",
    )

    for column, expected in EXPECTED_MONITORING.items():
        require(
            int(observed[column].sum()) == expected,
            f"Monitoring total mismatch: {column}",
        )

    require(
        (
            observed["observed_low_samples"]
            == observed["screened_low_samples"]
            + observed["uncertain_low_samples"]
        ).all(),
        "Low-pressure evidence mismatch",
    )

    require(
        int((zones["unmet_m3"] > 1).sum()) == 63,
        "Meaningful shortage count mismatch",
    )

    for column, expected in (
        ("is_synthetic", True),
        ("verified_transfer", False),
        ("human_approval_required", True),
        ("physical_control_executed", False),
    ):
        check_flag(candidates, column, expected)

    require(
        candidates["transferable_volume_m3"].isna().all(),
        "Unverified transferable volume present",
    )

    require(
        set(candidates["screening_state"])
        == {"CLOSED_TIE_REVIEW"},
        "Unexpected candidate screening state",
    )

    counts = candidates.groupby(
        ["scenario_id", "receiver"]
    ).size().to_dict()

    zone_index = zones.set_index(
        ["scenario_id", "zone_id"]
    )

    for record in zones.to_dict("records"):
        key = (
            record["scenario_id"],
            record["zone_id"],
        )

        require(
            int(record["direct_candidate_count"])
            == counts.get(key, 0),
            f"Candidate count mismatch: {key}",
        )

    for record in candidates.to_dict("records"):
        donor = (
            record["scenario_id"],
            record["donor"],
        )

        receiver = (
            record["scenario_id"],
            record["receiver"],
        )

        require(
            donor in zone_index.index
            and receiver in zone_index.index,
            "Unknown candidate scenario/zone",
        )

        require(
            donor != receiver,
            "Invalid self-transfer candidate",
        )

        require(
            close_enough(
                record["receiver_unmet_m3"],
                zone_index.loc[receiver, "unmet_m3"],
            ),
            "Candidate receiver shortage mismatch",
        )


def prepare_strategies(catalogue):
    # Accept a list or a single enclosing catalogue object.
    if isinstance(catalogue, dict):
        possible = [
            value for value in catalogue.values()
            if isinstance(value, list)
            and len(value) == 5
            and all(
                isinstance(item, dict)
                and "case_id" in item
                for item in value
            )
        ]

        require(
            len(possible) == 1,
            "Unrecognized strategy catalogue structure",
        )

        catalogue = possible[0]

    require(
        isinstance(catalogue, list)
        and len(catalogue) == 5,
        "Unexpected strategy catalogue count",
    )

    expected_cases = {
        "T0_normal",
        "T1_local_isolation",
        "T2_local_stress",
        "T3_capacity_scarcity",
        "T4_unavailable_paths",
    }

    require(
        {case["case_id"] for case in catalogue}
        == expected_cases,
        "Unexpected strategy case identifiers",
    )

    columns = [
        "network_id",
        "case_id",
        "source_id",
        "receiver_zones",
        "baseline_unmet_m3",
        "verified_donor_transfer",
        "decision",
        "verification_status",
        "verification_baseline_unmet_m3",
        "selected_connection_id",
        "selected_donor",
        "selected_receiver",
        "net_transfer_m3",
        "shortage_reduction_m3",
        "strategy_unmet_m3",
        "energy_kwh",
        "simulation_horizon_hours",
        "applicable_to_daily_replay",
        "strategy_details",
        "is_synthetic",
        "human_approval_required",
        "physical_control_executed",
    ]

    rows = []
    verified_cases = set()

    for case in catalogue:
        for key, expected in (
            ("is_synthetic", True),
            ("human_approval_required", True),
            ("physical_control_executed", False),
            ("applicable_to_daily_replay", False),
            ("simulation_horizon_hours", 168),
        ):
            require(
                case.get(key) == expected,
                f"Invalid strategy provenance: {key}",
            )

        verified = boolean(
            case["verified_donor_transfer"]
        )

        require(
            verified is not None,
            "Missing strategy verification flag",
        )

        selected = case.get("selected")

        if verified:
            verified_cases.add(case["case_id"])

            require(
                isinstance(selected, dict),
                "Missing verified strategy details",
            )

            require(
                case["verification_status"]
                == "VERIFIED_AT_ONE_MINUTE",
                "Unexpected verification resolution",
            )

            checks = selected["checks"]

            require(
                isinstance(checks, dict)
                and len(checks) == 20
                and all(
                    value is True
                    for value in checks.values()
                ),
                "Verified strategy failed engineering checks",
            )

            require(
                selected["feasible"] is True
                and not selected["failed_constraints"],
                "Infeasible strategy marked verified",
            )

            require(
                selected["donor"] == "C"
                and selected["receiver"] == "E"
                and selected["connection_id"] == "IZ_C_E",
                "Unexpected verified transfer route",
            )

            require(
                selected["net_transfer_m3"] > 0
                and selected["shortage_reduction_m3"] > 0,
                "Invalid verified transfer benefit",
            )

            require(
                close_enough(
                    selected["net_transfer_m3"],
                    selected["forward_volume_m3"]
                    - selected["reverse_volume_m3"],
                ),
                "Strategy net volume mismatch",
            )

        else:
            # Do not expose unverified candidate values
            # as verified operational quantities.
            selected = {}

        rows.append([
            NETWORK_ID,
            case["case_id"],
            SOURCE_IDS["redistribution_strategies"],
            case["receiver_zones"],
            case["baseline_unmet_m3"],
            verified,
            case["decision"],
            case.get("verification_status"),
            case.get("verification_baseline_unmet_m3"),
            selected.get("connection_id"),
            selected.get("donor"),
            selected.get("receiver"),
            selected.get("net_transfer_m3"),
            selected.get("shortage_reduction_m3"),
            selected.get("unmet_volume_m3"),
            selected.get("energy_kwh"),
            case["simulation_horizon_hours"],
            case["applicable_to_daily_replay"],
            Json(case),
            case["is_synthetic"],
            case["human_approval_required"],
            case["physical_control_executed"],
        ])

    require(
        verified_cases == {
            "T1_local_isolation",
            "T2_local_stress",
        },
        "Verified strategy identities mismatch",
    )

    return columns, rows


def prepare_records():
    summary = read_json(DATA_DIR / "summary.json")

    validate_summary(summary)

    daily_path, daily = read_csv(
        "daily_resource_assessment.csv",
        DAILY_COLUMNS,
        1096,
        ["date"],
    )

    forecast_path, forecasts = read_csv(
        "zone_demand_forecasts.csv",
        FORECAST_COLUMNS,
        5480,
        ["date", "zone_id"],
    )

    zone_path, zones = read_csv(
        "zone_decision_support.csv",
        ZONE_COLUMNS,
        155,
        ["scenario_id", "zone_id"],
    )

    candidate_path, candidates = read_csv(
        "transfer_candidates.csv",
        CANDIDATE_COLUMNS,
        9,
        [
            "scenario_id",
            "donor",
            "receiver",
            "connection_id",
        ],
    )

    strategy_path = DATA_DIR / "strategy_catalogue.json"

    catalogue = read_json(strategy_path)

    validate_daily(daily, forecasts)
    validate_zones(zones, candidates)

    strategy_columns, strategy_rows = (
        prepare_strategies(catalogue)
    )

    sources = []

    for table, path, count in (
        (
            "daily_resource_assessments",
            daily_path,
            len(daily),
        ),
        (
            "zone_demand_forecasts",
            forecast_path,
            len(forecasts),
        ),
        (
            "zone_decision_support",
            zone_path,
            len(zones),
        ),
        (
            "transfer_candidates",
            candidate_path,
            len(candidates),
        ),
        (
            "redistribution_strategies",
            strategy_path,
            len(strategy_rows),
        ),
    ):
        sources.append(
            source_record(
                table,
                path,
                count,
                {
                    "allocation_version": "V2",
                    "allocation_summary": summary,
                    "production_approved": False,
                    "physical_control_executed": False,
                },
            )
        )

    def rows_for(table, frame, columns):
        return [
            [
                NETWORK_ID,
                SOURCE_IDS[table],
                *[
                    field(record, column)
                    for column in columns
                ],
            ]
            for record in frame.to_dict("records")
        ]

    forecast_rows = [
        [
            NETWORK_ID,
            SOURCE_IDS["zone_demand_forecasts"],
            MODEL_ID,
            *[
                field(record, column)
                for column in FORECAST_COLUMNS
            ],
        ]
        for record in forecasts.to_dict("records")
    ]

    tables = {
        "import_sources": (
            [
                "source_id",
                "relative_path",
                "sha256",
                "record_count",
                "is_synthetic",
                "metadata",
            ],
            sources,
        ),

        "daily_resource_assessments": (
            [
                "network_id",
                "source_id",
                *DAILY_COLUMNS,
            ],
            rows_for(
                "daily_resource_assessments",
                daily,
                DAILY_COLUMNS,
            ),
        ),

        "zone_demand_forecasts": (
            [
                "network_id",
                "source_id",
                "model_id",
                *FORECAST_COLUMNS,
            ],
            forecast_rows,
        ),

        "zone_decision_support": (
            [
                "network_id",
                "source_id",
                *ZONE_COLUMNS,
            ],
            rows_for(
                "zone_decision_support",
                zones,
                ZONE_COLUMNS,
            ),
        ),

        "transfer_candidates": (
            [
                "network_id",
                "source_id",
                *CANDIDATE_COLUMNS,
            ],
            rows_for(
                "transfer_candidates",
                candidates,
                CANDIDATE_COLUMNS,
            ),
        ),

        "redistribution_strategies": (
            strategy_columns,
            strategy_rows,
        ),
    }

    for table, (_, rows) in tables.items():
        expected = (
            5 if table == "import_sources"
            else EXPECTED_COUNTS[table]
        )

        require(
            len(rows) == expected,
            f"Prepared count mismatch: {table}",
        )

        print(f"Validated {table}: {len(rows):,}")

    for source in sources:
        require(
            sha256_file(ROOT / source[1]) == source[2],
            "Source changed during preparation",
        )

    return tables


def verify_database(cursor):
    expected = {
        **EXPECTED_COUNTS,
        "import_sources": 15,
        "zone_shortage_overview": 63,
        "verified_redistribution_strategies": 2,
        "model_registry": 7,
        "model_evaluations": 836,
        "groundwater_predictions": 3564,
        "water_demand_predictions": 21920,
        "selected_groundwater_predictions": 1188,
        "selected_water_demand_predictions": 5480,
        "pipeline_criticality": 217,
        "pipeline_susceptibility": 217,
        "pipeline_risk": 217,
        "pipeline_inspection_shortlist": 20,
        "pipeline_risk_overview": 217,
    }

    for table, count in expected.items():
        cursor.execute(
            sql.SQL(
                "SELECT count(*) FROM analytics.{}"
            ).format(sql.Identifier(table))
        )

        actual = cursor.fetchone()[0]

        require(
            actual == count,
            f"Database count mismatch: {table}",
        )

        print(f"Verified {table}: {actual:,}")

    cursor.execute("""
        SELECT decision, count(*)
        FROM analytics.zone_decision_support
        GROUP BY decision
    """)

    require(
        dict(cursor.fetchall()) == EXPECTED_DECISIONS,
        "Database decision distribution mismatch",
    )

    cursor.execute("""
        SELECT
            count(*) FILTER (WHERE monitoring_available),
            count(*) FILTER (WHERE NOT monitoring_available),
            sum(observed_low_samples),
            sum(screened_low_samples),
            sum(uncertain_low_samples),
            sum(unavailable_pressure_samples)
        FROM analytics.zone_decision_support
    """)

    require(
        cursor.fetchone()
        == (50, 105, 73192, 72007, 1185, 3465),
        "Database monitoring evidence mismatch",
    )

    # Verify imported allocation forecasts against
    # the already stored selected forecasting model.

    cursor.execute("""
        SELECT count(*)
        FROM analytics.zone_demand_forecasts z
        JOIN analytics.selected_water_demand_predictions p
          ON p.model_id = z.model_id
         AND p.network_id = z.network_id
         AND p.zone_id = z.zone_id
         AND p.date = z.date
        WHERE abs(z.prediction_m3 - p.prediction_m3)
              <= 0.000001
          AND z.split = p.split
    """)

    require(
        cursor.fetchone()[0] == 5480,
        "Allocation and forecasting predictions differ",
    )

    # Verify that candidate connections actually
    # connect their stated donor and receiver zones.

    cursor.execute("""
        SELECT count(*)
        FROM analytics.transfer_candidates t
        JOIN network.interzone_connections c
          ON c.network_id = t.network_id
         AND c.connection_id = t.connection_id
        WHERE
            (c.zone_a = t.donor AND c.zone_b = t.receiver)
            OR
            (c.zone_b = t.donor AND c.zone_a = t.receiver)
    """)

    require(
        cursor.fetchone()[0] == 9,
        "Candidate connection topology mismatch",
    )

    cursor.execute("""
        SELECT count(*)
        FROM analytics.zone_decision_support
        WHERE daily_transfer_verified
           OR transferable_surplus_verified
           OR production_approved
           OR real_world_validation
           OR physical_control_executed
           OR monitoring_reliability_established
           OR NOT human_approval_required
    """)

    require(
        cursor.fetchone()[0] == 0,
        "Unsafe allocation claims detected",
    )

    cursor.execute("""
        SELECT count(*)
        FROM analytics.redistribution_strategies
        WHERE applicable_to_daily_replay
           OR physical_control_executed
           OR NOT human_approval_required
    """)

    require(
        cursor.fetchone()[0] == 0,
        "Unsafe strategy applicability detected",
    )

    print("PASS: allocation evidence integrity verified")


def import_records(tables):
    connection = psycopg2.connect(
        **database_config()
    )

    try:
        with connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    "SELECT current_database()"
                )

                require(
                    cursor.fetchone()[0]
                    == "water_network_db",
                    "Unexpected connected database",
                )

                cursor.execute(
                    "SELECT pg_advisory_xact_lock(%s)",
                    (218343,),
                )

                for table in EXPECTED_COUNTS:
                    cursor.execute(
                        sql.SQL(
                            "SELECT count(*) FROM analytics.{}"
                        ).format(sql.Identifier(table))
                    )

                    require(
                        cursor.fetchone()[0] == 0,
                        f"Existing allocation records: {table}",
                    )

                cursor.execute(
                    """
                    SELECT count(*)
                    FROM analytics.import_sources
                    WHERE source_id = ANY(%s)
                    """,
                    (list(SOURCE_IDS.values()),),
                )

                require(
                    cursor.fetchone()[0] == 0,
                    "Allocation source records already exist",
                )

                for table, (columns, rows) in tables.items():
                    statement = sql.SQL(
                        "INSERT INTO analytics.{} ({}) VALUES %s"
                    ).format(
                        sql.Identifier(table),
                        sql.SQL(", ").join(
                            map(sql.Identifier, columns)
                        ),
                    )

                    execute_values(
                        cursor,
                        statement.as_string(connection),
                        rows,
                        page_size=500,
                    )

                verify_database(cursor)

        print("PASS: allocation analytics import committed")

    finally:
        connection.close()


def main():
    print("Preparing frozen Allocation V2 analytics...")

    tables = prepare_records()

    print(
        "Total validated records:",
        f"{sum(len(rows) for _, rows in tables.values()):,}",
    )

    print("Starting local transactional ingestion...")

    import_records(tables)

    print("PASS: allocation analytics ingestion completed")


if __name__ == "__main__":
    main()
