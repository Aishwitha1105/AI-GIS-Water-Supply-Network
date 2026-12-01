
"""Import frozen V2 monitoring evidence into local PostgreSQL."""

import io
import json
from collections import Counter

import pandas as pd
import psycopg2
from psycopg2 import sql

from src.database.import_pipeline_analytics import (
    ROOT,
    NETWORK_ID,
    require,
    sha256_file,
    database_config,
)

from src.database.import_allocation_analytics import (
    verify_database as verify_analytics,
)


REFERENCE = "reference_4401_20261130_203617_499242"

RUN_ID = (
    f"sensor_anomaly_v2/{REFERENCE}/"
    "cost_sensitive_20261130_210638_111489/"
    "integrated_monitoring_v2"
)

RAW = (
    ROOT / "data" / "simulated" / "sensor_monitoring"
    / "virtual_sensors_v2" / REFERENCE
)

PROCESSED = ROOT / "data" / "processed" / RUN_ID

CHUNK_SIZE = 10000

EXPECTED_COUNTS = {
    "monitoring_runs": 1,
    "sensor_inventory": 350,
    "scenarios": 10,
    "sensor_observations": 1008000,
    "zone_monitoring_status": 14400,
    "monitoring_incidents": 4959,
}

EXPECTED_SENSOR_TYPES = {
    "pressure": 125,
    "pipe_flow": 217,
    "tank_level": 5,
    "pump_flow": 3,
}

EXPECTED_TOTALS = {
    "sensor_rows": 1008000,
    "pressure_rows": 360000,
    "zone_rows": 14400,
    "sensor_alert_samples": 22234,
    "sensor_alert_incidents": 4959,
    "observed_low_samples": 73192,
    "screened_low_samples": 72007,
    "uncertain_low_samples": 1185,
    "unavailable_pressure_samples": 3465,
}

OBSERVATION_COLUMNS = [
    "scenario_id",
    "sensor_id",
    "timestamp_ist",
    "sensor_type",
    "observed_value",
    "is_synthetic",
    "predicted_state",
    "asset_id",
    "node_id",
    "zone_id",
    "sensor_alert",
    "observed_low",
    "screened_low",
    "uncertain_low",
    "pressure_state",
    "human_review_required",
    "recommended_action",
    "physical_control_executed",
    "production_approved",
    "real_world_validation",
]

OBSERVATION_DB_COLUMNS = [
    "run_id",
    "scenario_id",
    "sensor_id",
    "observed_at",
    "observed_value",
    "predicted_state",
    "sensor_alert",
    "observed_low",
    "screened_low",
    "uncertain_low",
    "pressure_state",
    "human_review_required",
    "recommended_action",
    "is_synthetic",
    "real_world_validation",
    "production_approved",
    "physical_control_executed",
]

ZONE_COLUMNS = [
    "scenario_id",
    "zone_id",
    "timestamp_ist",
    "sensor_count",
    "available_count",
    "unavailable_count",
    "sensor_alert_count",
    "observed_low_count",
    "screened_low_count",
    "uncertain_low_count",
    "human_review_required",
    "is_synthetic",
    "physical_control_executed",
    "production_approved",
]

INCIDENT_COLUMNS = [
    "run",
    "scenario_id",
    "sensor_id",
    "asset_id",
    "predicted_state",
    "start_ist",
    "last_alert_ist",
    "sample_count",
    "any_observed_low",
    "human_review_required",
    "is_synthetic",
    "physical_control_executed",
]


def read_json(path):
    require(path.is_file(), f"Missing file: {path}")

    with path.open("r", encoding="utf-8") as handle:
        return json.load(handle)


def check_columns(frame, columns, label):
    require(
        set(frame.columns) == set(columns),
        f"Unexpected columns: {label}",
    )


def check_flag(frame, column, expected):
    require(
        frame[column].notna().all()
        and frame[column].isin([expected]).all(),
        f"Invalid flag: {column}",
    )


def check_identity(frame, columns, label):
    require(
        not frame[columns].isna().any().any(),
        f"Missing identity: {label}",
    )

    require(
        not frame.duplicated(columns).any(),
        f"Duplicate identity: {label}",
    )


def copy_frame(cursor, table, frame):
    """Bulk load a bounded DataFrame using PostgreSQL COPY."""

    buffer = io.StringIO()

    frame.to_csv(
        buffer,
        index=False,
        header=False,
        na_rep="",
        lineterminator="\n",
    )

    buffer.seek(0)

    statement = sql.SQL(
        "COPY monitoring.{} ({}) "
        "FROM STDIN WITH (FORMAT CSV, NULL '')"
    ).format(
        sql.Identifier(table),
        sql.SQL(", ").join(
            map(sql.Identifier, frame.columns)
        ),
    )

    cursor.copy_expert(
        statement.as_string(cursor.connection),
        buffer,
    )

    buffer.close()


def validate_timestamps(values, dates):
    require(
        values.notna().all(),
        "Missing timestamp",
    )

    require(
        values.str.endswith("+05:30").all(),
        "Timestamp is not explicitly IST",
    )

    timestamps = pd.to_datetime(
        values,
        utc=True,
        errors="raise",
    ).dt.tz_convert("Asia/Kolkata")

    require(
        (
            timestamps.dt.strftime("%Y-%m-%d")
            == dates
        ).all(),
        "Timestamp outside scenario date",
    )

    require(
        (
            (timestamps.dt.minute % 5 == 0)
            & (timestamps.dt.second == 0)
            & (timestamps.dt.microsecond == 0)
            & (timestamps.dt.nanosecond == 0)
        ).all(),
        "Timestamp outside five-minute grid",
    )


def prepare_sources():
    summary = read_json(PROCESSED / "summary.json")

    for key, expected in EXPECTED_TOTALS.items():
        require(
            summary.get(key) == expected,
            f"Monitoring summary mismatch: {key}",
        )

    for key, expected in {
        "threshold_m": 25,
        "independent_fault_realization_tested": False,
        "is_synthetic": True,
        "real_world_validation": False,
        "production_approved": False,
        "physical_control_executed": False,
    }.items():
        require(
            summary.get(key) == expected,
            f"Monitoring provenance mismatch: {key}",
        )

    files = sorted(
        PROCESSED.glob("*_monitoring.csv.gz")
    )

    require(
        len(files) == 10,
        "Expected ten monitoring scenario files",
    )

    scenario_ids = {
        path.name.removesuffix("_monitoring.csv.gz")
        for path in files
    }

    inventory = pd.read_csv(
        RAW / "sensor_inventory.csv"
    )

    check_columns(
        inventory,
        [
            "sensor_id",
            "asset_id",
            "sensor_type",
            "unit",
            "is_synthetic",
        ],
        "sensor inventory",
    )

    require(
        len(inventory) == 350,
        "Unexpected sensor inventory size",
    )

    check_identity(
        inventory,
        ["sensor_id"],
        "sensor inventory",
    )

    check_identity(
        inventory,
        ["sensor_type", "asset_id"],
        "sensor assets",
    )

    check_flag(inventory, "is_synthetic", True)

    require(
        not inventory.isna().any().any(),
        "Incomplete sensor inventory",
    )

    require(
        inventory.sensor_type.value_counts().to_dict()
        == EXPECTED_SENSOR_TYPES,
        "Unexpected sensor type distribution",
    )

    manifest = pd.read_csv(
        RAW / "scenario_manifest.csv"
    )

    check_columns(
        manifest,
        [
            "scenario_id",
            "scenario_family",
            "original_case",
            "date",
            "split",
            "required_m3",
            "unmet_m3",
            "is_synthetic",
        ],
        "scenario manifest",
    )

    require(
        len(manifest) == 31,
        "Unexpected original scenario count",
    )

    check_identity(
        manifest,
        ["scenario_id"],
        "scenario manifest",
    )

    scenarios = manifest.loc[
        manifest.scenario_id.isin(scenario_ids)
    ].copy()

    require(
        len(scenarios) == 10
        and set(scenarios.scenario_id) == scenario_ids,
        "Monitoring scenario identity mismatch",
    )

    require(
        set(scenarios.split) == {"test"},
        "Non-test monitoring scenario selected",
    )

    require(
        not scenarios.isna().any().any(),
        "Incomplete monitoring scenario",
    )

    check_flag(scenarios, "is_synthetic", True)

    zones = pd.read_csv(
        PROCESSED / "zone_monitoring_status.csv"
    )

    check_columns(zones, ZONE_COLUMNS, "zone monitoring")

    require(
        len(zones) == 14400,
        "Unexpected zone monitoring count",
    )

    check_identity(
        zones,
        ["scenario_id", "zone_id", "timestamp_ist"],
        "zone monitoring",
    )

    require(
        not zones.isna().any().any(),
        "Incomplete zone monitoring record",
    )

    require(
        set(zones.scenario_id) == scenario_ids,
        "Zone scenario identity mismatch",
    )

    require(
        set(zones.zone_id) == {"A", "B", "C", "D", "E"},
        "Unexpected monitoring zone",
    )

    require(
        (
            zones.groupby(
                ["scenario_id", "zone_id"]
            ).size() == 288
        ).all(),
        "Incomplete zone timeline",
    )

    require(
        (zones.sensor_count == 25).all(),
        "Unexpected zone sensor count",
    )

    for column, expected in (
        ("is_synthetic", True),
        ("physical_control_executed", False),
        ("production_approved", False),
    ):
        check_flag(zones, column, expected)

    scenario_dates = scenarios.set_index(
        "scenario_id"
    ).date

    validate_timestamps(
        zones.timestamp_ist,
        zones.scenario_id.map(scenario_dates),
    )

    incidents = pd.read_csv(
        PROCESSED / "monitoring_incidents.csv"
    )

    check_columns(
        incidents,
        INCIDENT_COLUMNS,
        "monitoring incidents",
    )

    require(
        len(incidents) == 4959,
        "Unexpected incident count",
    )

    require(
        not incidents.isna().any().any(),
        "Incomplete incident record",
    )

    check_identity(
        incidents,
        ["scenario_id", "sensor_id", "start_ist"],
        "monitoring incidents",
    )

    require(
        set(incidents.scenario_id) <= scenario_ids,
        "Unknown incident scenario",
    )

    require(
        set(incidents.sensor_id)
        <= set(inventory.sensor_id),
        "Unknown incident sensor",
    )

    asset_map = inventory.set_index("sensor_id").asset_id

    require(
        (
            incidents.asset_id
            == incidents.sensor_id.map(asset_map)
        ).all(),
        "Incident asset identity mismatch",
    )

    for column, expected in (
        ("is_synthetic", True),
        ("human_review_required", True),
        ("physical_control_executed", False),
    ):
        check_flag(incidents, column, expected)

    for column in ("start_ist", "last_alert_ist"):
        validate_timestamps(
            incidents[column],
            incidents.scenario_id.map(scenario_dates),
        )

    paths = [
        RAW / "sensor_inventory.csv",
        RAW / "scenario_manifest.csv",
        PROCESSED / "summary.json",
        PROCESSED / "zone_monitoring_status.csv",
        PROCESSED / "monitoring_incidents.csv",
        *files,
    ]

    hashes = {
        path.relative_to(ROOT).as_posix():
            sha256_file(path)
        for path in paths
    }

    require(
        len(hashes) == 15,
        "Unexpected monitoring source count",
    )

    print("Validated source inventory: 350")
    print("Validated selected scenarios: 10")
    print("Validated zone monitoring: 14,400")
    print("Validated incidents: 4,959")
    print("Recorded source hashes: 15")

    return (
        summary,
        files,
        inventory,
        scenarios,
        zones,
        incidents,
        hashes,
    )


def prepare_inventory(cursor, inventory):
    cursor.execute(
        """
        SELECT node_id, zone_id
        FROM network.nodes
        WHERE network_id = %s
        """,
        (NETWORK_ID,),
    )

    node_zones = dict(cursor.fetchall())

    frame = inventory.copy()

    frame["run_id"] = RUN_ID
    frame["network_id"] = NETWORK_ID

    mapping = {
        "pressure": "node_id",
        "pipe_flow": "pipe_id",
        "tank_level": "tank_id",
        "pump_flow": "pump_id",
    }

    for sensor_type, column in mapping.items():
        frame[column] = frame.asset_id.where(
            frame.sensor_type == sensor_type
        )

    frame["zone_id"] = frame.node_id.map(node_zones)

    pressure = frame.sensor_type == "pressure"

    require(
        frame.loc[pressure, "zone_id"].notna().all(),
        "Pressure sensor has no network zone",
    )

    require(
        frame.loc[pressure, "zone_id"]
        .value_counts().to_dict()
        == {
            "A": 25,
            "B": 25,
            "C": 25,
            "D": 25,
            "E": 25,
        },
        "Unexpected pressure sensor zone distribution",
    )

    return frame


def import_observations(
    cursor,
    files,
    inventory,
    scenarios,
):
    indexed = inventory.set_index("sensor_id")

    scenario_dates = scenarios.set_index(
        "scenario_id"
    ).date

    totals = Counter()

    for path in files:
        scenario_id = path.name.removesuffix(
            "_monitoring.csv.gz"
        )

        scenario_count = 0

        sensor_counts = Counter()

        reader = pd.read_csv(
            path,
            chunksize=CHUNK_SIZE,
            dtype={
                "node_id": "string",
                "zone_id": "string",
                "sensor_id": "string",
                "scenario_id": "string",
                "asset_id": "string",
                "timestamp_ist": "string",
            },
        )

        for chunk in reader:
            check_columns(
                chunk,
                OBSERVATION_COLUMNS,
                path.name,
            )

            required = [
                column
                for column in OBSERVATION_COLUMNS
                if column not in {
                    "observed_value",
                    "node_id",
                    "zone_id",
                }
            ]

            require(
                not chunk[required].isna().any().any(),
                "Incomplete observation record",
            )

            require(
                set(chunk.scenario_id) == {scenario_id},
                "Scenario file identity mismatch",
            )

            require(
                set(chunk.sensor_id) <= set(indexed.index),
                "Unknown observation sensor",
            )

            for column in ("asset_id", "sensor_type"):
                require(
                    (
                        chunk[column]
                        == chunk.sensor_id.map(indexed[column])
                    ).all(),
                    f"Observation {column} mismatch",
                )

            pressure = chunk.sensor_type == "pressure"

            for column in ("node_id", "zone_id"):
                expected = chunk.sensor_id.map(
                    indexed[column]
                )

                require(
                    (
                        chunk[column].fillna("")
                        == expected.fillna("")
                    ).all(),
                    f"Observation {column} mismatch",
                )

            require(
                (
                    chunk.loc[~pressure, "pressure_state"]
                    == "NOT_APPLICABLE"
                ).all(),
                "Pressure state on non-pressure sensor",
            )

            require(
                not chunk.loc[
                    ~pressure,
                    [
                        "observed_low",
                        "screened_low",
                        "uncertain_low",
                    ],
                ].any().any(),
                "Low-pressure flag on non-pressure sensor",
            )

            expected_low = (
                pressure
                & chunk.observed_value.notna()
                & (chunk.observed_value < 25)
            )

            require(
                (
                    chunk.observed_low == expected_low
                ).all(),
                "Observed low-pressure threshold mismatch",
            )

            for column, expected in (
                ("is_synthetic", True),
                ("real_world_validation", False),
                ("production_approved", False),
                ("physical_control_executed", False),
            ):
                check_flag(chunk, column, expected)

            validate_timestamps(
                chunk.timestamp_ist,
                chunk.scenario_id.map(scenario_dates),
            )

            totals["sensor_rows"] += len(chunk)

            totals["pressure_rows"] += int(
                pressure.sum()
            )

            totals["sensor_alert_samples"] += int(
                chunk.sensor_alert.sum()
            )

            for column in (
                "observed_low",
                "screened_low",
                "uncertain_low",
            ):
                totals[f"{column}_samples"] += int(
                    chunk[column].sum()
                )

            totals["unavailable_pressure_samples"] += int(
                (
                    pressure
                    & chunk.observed_value.isna()
                ).sum()
            )

            sensor_counts.update(
                chunk.sensor_id.value_counts().to_dict()
            )

            chunk["run_id"] = RUN_ID

            chunk = chunk.rename(
                columns={"timestamp_ist": "observed_at"}
            )

            copy_frame(
                cursor,
                "sensor_observations",
                chunk[OBSERVATION_DB_COLUMNS],
            )

            scenario_count += len(chunk)

        require(
            scenario_count == 100800,
            f"Unexpected scenario count: {scenario_id}",
        )

        require(
            len(sensor_counts) == 350
            and all(
                count == 288
                for count in sensor_counts.values()
            ),
            f"Incomplete sensor timeline: {scenario_id}",
        )

        print(
            f"Loaded {scenario_id}: "
            f"{scenario_count:,} observations"
        )

    for key, actual in totals.items():
        require(
            actual == EXPECTED_TOTALS[key],
            f"Observation total mismatch: {key}",
        )

    print("PASS: source observation totals verified")


def verify_monitoring(cursor):
    for table, expected in EXPECTED_COUNTS.items():
        cursor.execute(
            sql.SQL(
                "SELECT count(*) FROM monitoring.{}"
            ).format(sql.Identifier(table))
        )

        actual = cursor.fetchone()[0]

        require(
            actual == expected,
            f"Database count mismatch: {table}",
        )

        print(f"Verified {table}: {actual:,}")

    cursor.execute("""
        SELECT
            count(*),
            count(*) FILTER (
                WHERE sensor_type = 'pressure'
            ),
            count(*) FILTER (WHERE sensor_alert),
            count(*) FILTER (WHERE observed_low),
            count(*) FILTER (WHERE screened_low),
            count(*) FILTER (WHERE uncertain_low),
            count(*) FILTER (
                WHERE sensor_type = 'pressure'
                  AND observed_value IS NULL
            )
        FROM monitoring.sensor_observation_details
    """)

    require(
        cursor.fetchone() == (
            1008000,
            360000,
            22234,
            73192,
            72007,
            1185,
            3465,
        ),
        "Stored observation evidence mismatch",
    )

    print("PASS: stored observation totals verified")

    # Recalculate every zone interval directly
    # from stored pressure observations.

    cursor.execute("""
        WITH calculated AS (
            SELECT
                run_id,
                scenario_id,
                zone_id,
                observed_at,
                count(*) AS sensor_count,
                count(observed_value) AS available_count,
                count(*) FILTER (
                    WHERE observed_value IS NULL
                ) AS unavailable_count,
                count(*) FILTER (
                    WHERE sensor_alert
                ) AS sensor_alert_count,
                count(*) FILTER (
                    WHERE observed_low
                ) AS observed_low_count,
                count(*) FILTER (
                    WHERE screened_low
                ) AS screened_low_count,
                count(*) FILTER (
                    WHERE uncertain_low
                ) AS uncertain_low_count,
                bool_or(
                    human_review_required
                ) AS human_review_required
            FROM monitoring.sensor_observation_details
            WHERE sensor_type = 'pressure'
            GROUP BY
                run_id,
                scenario_id,
                zone_id,
                observed_at
        )
        SELECT count(*)
        FROM calculated c
        FULL JOIN monitoring.zone_monitoring_status z
        USING (
            run_id,
            scenario_id,
            zone_id,
            observed_at
        )
        WHERE c.sensor_count IS NULL
           OR z.sensor_count IS NULL
           OR ROW(
                c.sensor_count,
                c.available_count,
                c.unavailable_count,
                c.sensor_alert_count,
                c.observed_low_count,
                c.screened_low_count,
                c.uncertain_low_count,
                c.human_review_required
           ) IS DISTINCT FROM ROW(
                z.sensor_count,
                z.available_count,
                z.unavailable_count,
                z.sensor_alert_count,
                z.observed_low_count,
                z.screened_low_count,
                z.uncertain_low_count,
                z.human_review_required
           )
    """)

    require(
        cursor.fetchone()[0] == 0,
        "Zone summaries differ from observations",
    )

    print("PASS: all 14,400 zone intervals reconciled")

    # Reconstruct continuous alert incidents using
    # state changes and gaps in the five-minute grid.

    cursor.execute("""
        WITH previous AS (
            SELECT
                run_id,
                scenario_id,
                sensor_id,
                observed_at,
                predicted_state,
                observed_low,
                lag(observed_at) OVER w AS previous_time,
                lag(predicted_state) OVER w AS previous_state
            FROM monitoring.sensor_observations
            WHERE sensor_alert
            WINDOW w AS (
                PARTITION BY
                    run_id, scenario_id, sensor_id
                ORDER BY observed_at
            )
        ),
        numbered AS (
            SELECT *,
                sum(
                    CASE
                        WHEN previous_time IS NULL
                          OR previous_state
                             IS DISTINCT FROM predicted_state
                          OR observed_at - previous_time
                             <> INTERVAL '5 minutes'
                        THEN 1 ELSE 0
                    END
                ) OVER (
                    PARTITION BY
                        run_id, scenario_id, sensor_id
                    ORDER BY observed_at
                ) AS incident_group
            FROM previous
        ),
        calculated AS (
            SELECT
                run_id,
                scenario_id,
                sensor_id,
                predicted_state,
                min(observed_at) AS started_at,
                max(observed_at) AS last_alert_at,
                count(*) AS sample_count,
                bool_or(observed_low) AS any_observed_low
            FROM numbered
            GROUP BY
                run_id,
                scenario_id,
                sensor_id,
                predicted_state,
                incident_group
        )
        SELECT count(*)
        FROM calculated c
        FULL JOIN monitoring.monitoring_incidents i
        USING (
            run_id,
            scenario_id,
            sensor_id,
            started_at
        )
        WHERE c.sample_count IS NULL
           OR i.sample_count IS NULL
           OR ROW(
                c.predicted_state,
                c.last_alert_at,
                c.sample_count,
                c.any_observed_low
           ) IS DISTINCT FROM ROW(
                i.predicted_state,
                i.last_alert_at,
                i.sample_count,
                i.any_observed_low
           )
    """)

    require(
        cursor.fetchone()[0] == 0,
        "Stored incidents differ from alert observations",
    )

    print("PASS: all 4,959 incidents reconciled")

    # Reconcile monitoring evidence with previously
    # imported Allocation V2 scenario-zone assessments.

    cursor.execute("""
        WITH calculated AS (
            SELECT
                run_id,
                network_id,
                scenario_id,
                zone_id,
                count(*) AS monitoring_intervals,
                sum(sensor_count) AS pressure_sensor_samples,
                sum(observed_low_count) AS observed_low_samples,
                sum(screened_low_count) AS screened_low_samples,
                sum(uncertain_low_count) AS uncertain_low_samples,
                sum(unavailable_count)
                    AS unavailable_pressure_samples,
                sum(sensor_alert_count)
                    AS pressure_sensor_alert_samples,
                bool_or(human_review_required)
                    AS monitoring_review_required
            FROM monitoring.zone_monitoring_status
            GROUP BY
                run_id, network_id, scenario_id, zone_id
        )
        SELECT count(*)
        FROM calculated c
        JOIN analytics.zone_decision_support a
          ON a.network_id = c.network_id
         AND a.scenario_id = c.scenario_id
         AND a.zone_id = c.zone_id
         AND a.monitoring_run = c.run_id
        WHERE a.monitoring_available
          AND ROW(
                c.monitoring_intervals,
                c.pressure_sensor_samples,
                c.observed_low_samples,
                c.screened_low_samples,
                c.uncertain_low_samples,
                c.unavailable_pressure_samples,
                c.pressure_sensor_alert_samples,
                c.monitoring_review_required
          ) IS NOT DISTINCT FROM ROW(
                a.monitoring_intervals,
                a.pressure_sensor_samples,
                a.observed_low_samples,
                a.screened_low_samples,
                a.uncertain_low_samples,
                a.unavailable_pressure_samples,
                a.pressure_sensor_alert_samples,
                a.monitoring_review_required
          )
    """)

    require(
        cursor.fetchone()[0] == 50,
        "Allocation and monitoring evidence differ",
    )

    print("PASS: 50 allocation zone assessments reconciled")

    cursor.execute("""
        SELECT count(*)
        FROM monitoring.scenario_monitoring_overview
        WHERE observation_count = 100800
    """)

    require(
        cursor.fetchone()[0] == 10,
        "Incomplete scenario overview",
    )

    cursor.execute("""
        SELECT count(*)
        FROM monitoring.incident_details
    """)

    require(
        cursor.fetchone()[0] == 4959,
        "Incomplete incident details",
    )

    cursor.execute("""
        SELECT count(*)
        FROM information_schema.tables
        WHERE table_type = 'BASE TABLE'
          AND table_schema IN (
              'auth',
              'regional',
              'network',
              'analytics',
              'monitoring',
              'operations',
              'citizen'
          )
    """)

    require(
        cursor.fetchone()[0] == 40,
        "Unexpected application table count",
    )

    print("Verified application tables: 40")
    print("PASS: monitoring database integrity verified")


def import_records(prepared):
    (
        summary,
        files,
        inventory,
        scenarios,
        zones,
        incidents,
        hashes,
    ) = prepared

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

                # Limit memory used by SQL verification
                # operations within this transaction.
                cursor.execute(
                    "SET LOCAL work_mem = '16MB'"
                )

                for table in EXPECTED_COUNTS:
                    cursor.execute(
                        sql.SQL(
                            "SELECT count(*) "
                            "FROM monitoring.{}"
                        ).format(sql.Identifier(table))
                    )

                    require(
                        cursor.fetchone()[0] == 0,
                        f"Existing monitoring records: {table}",
                    )

                cursor.execute("""
                    SELECT sha256
                    FROM analytics.import_sources
                    WHERE source_id =
                        'allocation_v2_zone_decisions'
                """)

                source = cursor.fetchone()

                require(
                    source is not None,
                    "Allocation V2 provenance not found",
                )

                cursor.execute("""
                    SELECT metadata
                    FROM analytics.import_sources
                    WHERE source_id =
                        'allocation_v2_zone_decisions'
                """)

                metadata = cursor.fetchone()[0]

                expected_zone_hash = metadata[
                    "allocation_summary"
                ]["monitoring_source_sha256"]

                actual_zone_hash = hashes[
                    (
                        PROCESSED
                        / "zone_monitoring_status.csv"
                    ).relative_to(ROOT).as_posix()
                ]

                require(
                    expected_zone_hash == actual_zone_hash,
                    "Allocation monitoring hash mismatch",
                )

                cursor.execute("""
                    INSERT INTO monitoring.monitoring_runs (
                        run_id,
                        network_id,
                        monitoring_version,
                        source_directory,
                        pressure_threshold_m,
                        sampling_interval_seconds,
                        source_manifest,
                        evaluation_summary,
                        independent_fault_realization_tested,
                        is_synthetic,
                        real_world_validation,
                        production_approved,
                        physical_control_executed
                    )
                    VALUES (
                        %s, %s, %s, %s, %s, %s,
                        %s::jsonb, %s::jsonb,
                        %s, %s, %s, %s, %s
                    )
                """, (
                    RUN_ID,
                    NETWORK_ID,
                    "V2",
                    PROCESSED.relative_to(ROOT).as_posix(),
                    25,
                    300,
                    json.dumps(hashes),
                    json.dumps(summary),
                    False,
                    True,
                    False,
                    False,
                    False,
                ))

                inventory = prepare_inventory(
                    cursor,
                    inventory,
                )

                copy_frame(
                    cursor,
                    "sensor_inventory",
                    inventory,
                )

                scenario_frame = scenarios.rename(
                    columns={"date": "scenario_date"}
                ).copy()

                scenario_frame["run_id"] = RUN_ID

                copy_frame(
                    cursor,
                    "scenarios",
                    scenario_frame,
                )

                print("Loaded monitoring run and inventory")

                import_observations(
                    cursor,
                    files,
                    inventory,
                    scenarios,
                )

                zone_frame = zones.rename(
                    columns={
                        "timestamp_ist": "observed_at"
                    }
                ).copy()

                zone_frame["run_id"] = RUN_ID
                zone_frame["network_id"] = NETWORK_ID

                copy_frame(
                    cursor,
                    "zone_monitoring_status",
                    zone_frame,
                )

                incident_frame = incidents.rename(
                    columns={
                        "run": "source_incident_run",
                        "start_ist": "started_at",
                        "last_alert_ist": "last_alert_at",
                    }
                ).drop(columns=["asset_id"])

                incident_frame["run_id"] = RUN_ID

                copy_frame(
                    cursor,
                    "monitoring_incidents",
                    incident_frame,
                )

                print("Loaded zone summaries and incidents")

                for relative_path, expected in hashes.items():
                    require(
                        sha256_file(ROOT / relative_path)
                        == expected,
                        f"Source changed: {relative_path}",
                    )

                print("PASS: source hashes unchanged")

                print("Verifying stored monitoring evidence...")

                verify_monitoring(cursor)

                print("Verifying previous analytics records...")

                verify_analytics(cursor)

        print("PASS: monitoring transaction committed")

    finally:
        connection.close()


def main():
    print("Preparing frozen V2 monitoring evidence...")

    prepared = prepare_sources()

    print("Starting local PostgreSQL bulk ingestion...")

    import_records(prepared)

    print("PASS: monitoring database ingestion completed")


if __name__ == "__main__":
    main()
