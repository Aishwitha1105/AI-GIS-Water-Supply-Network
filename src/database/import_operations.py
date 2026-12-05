
from pathlib import Path
import hashlib
import json

import numpy as np
import pandas as pd
import psycopg2

from psycopg2 import sql
from psycopg2.extras import execute_values, Json

from src.database.import_monitoring import database_config


ROOT = Path(__file__).resolve().parents[2]

NETWORK_ID = "custom_network_v1"

V1_ID = "failure_history_v1_complaint_subset"
V3_ID = "failure_history_v3_reference_4301"

V1 = ROOT / "data/simulated/failure_history"

V3 = (
    ROOT
    / "data/simulated/failure_history_v3"
    / "run_20261130_192049_279999"
)

CITIZEN = (
    ROOT / "data/simulated/citizen_complaints/full"
)

EXPECTED = {
    "operations.history_sources": 2,
    "operations.failure_events": 1501,
    "operations.maintenance_history": 3663,
    "citizen.synthetic_profiles": 125,
    "citizen.historical_complaints": 723,
    "citizen.historical_status_history": 2562,
    "citizen.historical_maintenance_links": 8,
}

APPLICATION_TABLES = [
    "operations.work_orders",
    "operations.work_order_assignments",
    "operations.work_order_history",
    "operations.inspections",
    "operations.approvals",
    "operations.audit_log",
    "citizen.complaints",
    "citizen.complaint_attachments",
    "citizen.complaint_status_history",
    "citizen.complaint_work_orders",
]

STATUS_SEQUENCE = [
    "submitted",
    "under_review",
    "assigned",
    "in_progress",
    "closed",
]


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def sha256_file(path):
    digest = hashlib.sha256()

    with path.open("rb") as handle:
        for chunk in iter(
            lambda: handle.read(1024 * 1024), b""
        ):
            digest.update(chunk)

    return digest.hexdigest()


def relative_path(path):
    return path.relative_to(ROOT).as_posix()


def read_source(path, expected_count, hashes):
    require(path.is_file(), f"Missing source: {path}")

    hashes[path] = sha256_file(path)

    frame = pd.read_csv(path, low_memory=False)

    require(
        len(frame) == expected_count,
        f"Unexpected source count: {path.name}",
    )

    require(
        frame["is_synthetic"].notna().all()
        and frame["is_synthetic"].eq(True).all(),
        f"Invalid synthetic provenance: {path.name}",
    )

    print(
        f"Validated source: {relative_path(path)} "
        f"({len(frame):,} rows)"
    )

    return frame


def require_unique(frame, columns, label):
    require(
        frame[columns].notna().all().all(),
        f"Missing identity: {label}",
    )

    require(
        not frame.duplicated(columns).any(),
        f"Duplicate identity: {label}",
    )


def require_match(
    left,
    right,
    keys,
    fields,
    label,
):
    merged = left.merge(
        right[keys + fields],
        on=keys,
        how="left",
        suffixes=("_left", "_right"),
        indicator=True,
        validate="many_to_one",
    )

    require(
        merged["_merge"].eq("both").all(),
        f"Unmatched reference: {label}",
    )

    for field in fields:
        a = merged[f"{field}_left"]
        b = merged[f"{field}_right"]

        if pd.api.types.is_numeric_dtype(a):
            valid = np.isclose(
                a.to_numpy(dtype=float),
                b.to_numpy(dtype=float),
                rtol=0,
                atol=1e-6,
            ).all()
        else:
            valid = a.eq(b).fillna(False).all()

        require(
            valid,
            f"Relationship mismatch: {label}.{field}",
        )


def validate_failure_history(events, orders, label):
    require_unique(events, ["event_id"], label + " events")
    require_unique(orders, ["work_id"], label + " orders")

    require(
        events["event_type"].isin(
            ["leak", "burst", "blockage"]
        ).all(),
        f"Unknown failure type: {label}",
    )

    require(
        orders["work_type"].isin(
            ["preventive", "corrective"]
        ).all(),
        f"Unknown maintenance type: {label}",
    )

    require(
        events["pipe_id"].notna().all()
        and orders["pipe_id"].notna().all(),
        f"Missing pipeline reference: {label}",
    )

    onset = pd.to_datetime(
        events["start_date"], errors="raise"
    )

    recovery = pd.to_datetime(
        events["planned_recovery_date"], errors="raise"
    )

    require(
        (recovery >= onset).all(),
        f"Invalid recovery dates: {label}",
    )

    require(
        events["repair_days_after_onset"].ge(0).all(),
        f"Invalid repair duration: {label}",
    )

    start = pd.to_datetime(
        orders["start_date"], errors="raise"
    )

    completion = pd.to_datetime(
        orders["planned_completion_date"], errors="raise"
    )

    require(
        (completion >= start).all(),
        f"Invalid maintenance dates: {label}",
    )

    corrective = orders[
        orders["work_type"].eq("corrective")
    ].copy()

    preventive = orders[
        orders["work_type"].eq("preventive")
    ]

    require(
        corrective["event_id"].notna().all(),
        f"Missing corrective event: {label}",
    )

    require(
        preventive["event_id"].isna().all(),
        f"Unexpected preventive event: {label}",
    )

    require_match(
        corrective,
        events,
        ["event_id"],
        ["pipe_id"],
        label + " corrective maintenance",
    )

    print(f"PASS: {label} failure relationships")


def parse_ist(value):
    timestamp = pd.Timestamp(value)

    require(
        not pd.isna(timestamp),
        "Missing historical timestamp",
    )

    require(
        timestamp.tzinfo is not None,
        "Historical timestamp lacks timezone",
    )

    require(
        timestamp.utcoffset().total_seconds() == 19800,
        f"Unexpected timestamp offset: {value}",
    )

    return timestamp


def validate_complaints(profiles, complaints, history, links):
    require_unique(
        profiles, ["citizen_id"], "synthetic profiles"
    )

    require_unique(
        complaints, ["complaint_id"], "complaints"
    )

    require_unique(
        history,
        ["complaint_id", "sequence"],
        "complaint status history",
    )

    require_unique(
        links,
        ["complaint_id", "work_id"],
        "complaint maintenance links",
    )

    require_match(
        complaints,
        profiles,
        ["citizen_id"],
        [
            "node_id",
            "zone_id",
            "x_coordinate_m",
            "y_coordinate_m",
        ],
        "complaint citizen location",
    )

    require(
        complaints["category"].isin([
            "no_water",
            "low_pressure",
            "water_quality",
            "irregular_supply",
            "visible_leakage",
        ]).all(),
        "Unexpected complaint category",
    )

    require(
        complaints["priority_assumed"].isin(
            ["high", "medium"]
        ).all(),
        "Unexpected complaint priority",
    )

    require(
        complaints["split"].isin(
            ["train", "validation", "test"]
        ).all(),
        "Unexpected complaint split",
    )

    require(
        set(history["complaint_id"])
        == set(complaints["complaint_id"]),
        "Complaint history coverage mismatch",
    )

    complaint_index = complaints.set_index("complaint_id")

    for complaint_id, group in history.groupby(
        "complaint_id", sort=False
    ):
        group = group.sort_values("sequence")

        sequence = group["sequence"].tolist()

        require(
            sequence == list(
                range(sequence[0], sequence[0] + len(sequence))
            ),
            f"Non-contiguous sequence: {complaint_id}",
        )

        states = group["status"].tolist()

        require(
            states == STATUS_SEQUENCE[:len(states)],
            f"Invalid historical lifecycle: {complaint_id}",
        )

        timestamps = [
            parse_ist(value)
            for value in group["timestamp_ist"]
        ]

        require(
            all(
                a <= b
                for a, b in zip(
                    timestamps, timestamps[1:]
                )
            ),
            f"Non-chronological history: {complaint_id}",
        )

        complaint = complaint_index.loc[complaint_id]

        require(
            timestamps[0]
            == parse_ist(complaint["reported_at_ist"]),
            f"Submission timestamp mismatch: {complaint_id}",
        )

        require(
            states[-1] == complaint["status"],
            f"Final status mismatch: {complaint_id}",
        )

    linked = complaints[
        complaints["event_id"].notna()
    ].copy()

    require(
        complaints["event_id"].notna().eq(
            complaints["pipe_id"].notna()
        ).all(),
        "Incomplete complaint event reference",
    )

    require(
        len(linked) == 8,
        "Unexpected event-linked complaint count",
    )

    require(
        set(linked["complaint_id"])
        == set(links["complaint_id"]),
        "Complaint link coverage mismatch",
    )

    require_match(
        links,
        linked,
        ["complaint_id"],
        ["event_id"],
        "complaint event links",
    )

    print("PASS: all complaint lifecycles verified")


def prepare_records():
    hashes = {}

    v1_events = read_source(
        V1 / "pipeline_failure_events.csv",
        1344,
        hashes,
    )

    v1_orders = read_source(
        V1 / "pipeline_maintenance_orders.csv",
        3490,
        hashes,
    )

    v3_events = read_source(
        V3 / "pipeline_failure_events.csv",
        1494,
        hashes,
    )

    v3_orders = read_source(
        V3 / "pipeline_maintenance_orders.csv",
        3656,
        hashes,
    )

    profiles = read_source(
        CITIZEN / "synthetic_citizens.csv",
        125,
        hashes,
    )

    complaints = read_source(
        CITIZEN / "citizen_complaints.csv",
        723,
        hashes,
    )

    history = read_source(
        CITIZEN / "complaint_status_history.csv",
        2562,
        hashes,
    )

    links = read_source(
        CITIZEN / "complaint_maintenance_links.csv",
        8,
        hashes,
    )

    validate_failure_history(
        v1_events, v1_orders, "V1"
    )

    validate_failure_history(
        v3_events, v3_orders, "V3"
    )

    validate_complaints(
        profiles, complaints, history, links
    )

    require(
        links["event_id"].nunique() == 7
        and links["work_id"].nunique() == 7,
        "Expected eight distinct V1 event/work identities",
    )

    original_events = v1_events[
        v1_events["event_id"].isin(links["event_id"])
    ].copy()

    original_orders = v1_orders[
        v1_orders["work_id"].isin(links["work_id"])
    ].copy()

    require(
        len(original_events) == 7
        and len(original_orders) == 7,
        "Incomplete original V1 subset",
    )

    require_match(
        links,
        original_orders,
        ["work_id"],
        ["event_id"],
        "original V1 work-event pairs",
    )

    linked_complaints = complaints[
        complaints["event_id"].notna()
    ].copy()

    require_match(
        linked_complaints,
        original_events,
        ["event_id"],
        ["pipe_id"],
        "original V1 complaint pipelines",
    )

    print("PASS: eight original V1 complaint links verified" "across seven distinct events and work    orders")

    comparison = original_events.merge(
        v3_events,
        on="event_id",
        suffixes=("_v1", "_v3"),
        validate="one_to_one",
    )

    require(
        len(comparison) == 7,
        "Unexpected cross-version comparison count",
    )

    require(
        comparison["pipe_id_v1"].ne(
            comparison["pipe_id_v3"]
        ).all(),
        "Unexpected cross-version pipeline comparison",
    )

    require(
        comparison["start_date_v1"].ne(
            comparison["start_date_v3"]
        ).all(),
        "Unexpected cross-version onset comparison",
    )

    print("PASS: V1/V3 identifier collisions isolated")

    def provenance(folder, scope, extra=None):
        result = {
            "scope": scope,
            "source_sha256": {
                relative_path(path): digest
                for path, digest in hashes.items()
                if path.parent == folder
            },
            "real_world_validation": False,
            "physical_control_executed": False,
        }

        if extra:
            result.update(extra)

        return result

    sources = pd.DataFrame([
        {
            "source_id": V1_ID,
            "source_version": "V1",
            "source_path": relative_path(V1),
            "provenance": Json(provenance(
                V1,
                "complaint_linked_subset_only",
                {
                    "original_event_count": 1344,
                    "original_work_count": 3490,
                    "complaint_source_sha256": {
                        relative_path(path): digest
                        for path, digest in hashes.items()
                        if path.parent == CITIZEN
                    },
                },
            )),
            "is_synthetic": True,
            "real_world_validation": False,
        },
        {
            "source_id": V3_ID,
            "source_version": "V3",
            "source_path": relative_path(V3),
            "provenance": Json(provenance(
                V3,
                "complete_reference_history",
            )),
            "is_synthetic": True,
            "real_world_validation": False,
        },
    ])

    original_events["source_id"] = V1_ID
    original_orders["source_id"] = V1_ID

    v3_events["source_id"] = V3_ID
    v3_orders["source_id"] = V3_ID

    events = pd.concat(
        [original_events, v3_events],
        ignore_index=True,
    )

    orders = pd.concat(
        [original_orders, v3_orders],
        ignore_index=True,
    )

    for frame in [
        events, orders, profiles, complaints
    ]:
        frame["network_id"] = NETWORK_ID

    complaints["failure_source_id"] = [
        V1_ID if pd.notna(value) else None
        for value in complaints["event_id"]
    ]

    links["source_id"] = V1_ID

    tables = {
        "operations.history_sources": sources,
        "operations.failure_events": events,
        "operations.maintenance_history": orders,
        "citizen.synthetic_profiles": profiles,
        "citizen.historical_complaints": complaints,
        "citizen.historical_status_history": history,
        "citizen.historical_maintenance_links": links,
    }

    for table, frame in tables.items():
        require(
            len(frame) == EXPECTED[table],
            f"Prepared count mismatch: {table}",
        )

        print(f"Prepared {table}: {len(frame):,}")

    return tables, hashes


def clean_value(value):
    if isinstance(value, Json):
        return value

    if pd.isna(value):
        return None

    if isinstance(value, np.generic):
        return value.item()

    return value


def qualified_table(table):
    schema, name = table.split(".")

    return sql.Identifier(schema, name)


def table_count(cursor, table):
    cursor.execute(
        sql.SQL("SELECT count(*) FROM {}").format(
            qualified_table(table)
        )
    )

    return cursor.fetchone()[0]


def insert_frame(cursor, table, frame):
    columns = [
        sql.Identifier(column)
        for column in frame.columns
    ]

    statement = sql.SQL(
        "INSERT INTO {} ({}) VALUES %s"
    ).format(
        qualified_table(table),
        sql.SQL(", ").join(columns),
    )

    rows = [
        tuple(clean_value(value) for value in row)
        for row in frame.itertuples(
            index=False, name=None
        )
    ]

    execute_values(
        cursor,
        statement.as_string(cursor),
        rows,
        page_size=500,
    )

    print(f"Loaded {table}: {len(rows):,}")


def scalar(cursor, statement, params=None):
    cursor.execute(statement, params)
    return cursor.fetchone()[0]


def verify_operations(cursor,*,require_empty_application_tables=True,):
    for table, expected in EXPECTED.items():
        actual = table_count(cursor, table)

        require(
            actual == expected,
            f"Stored count mismatch: {table}",
        )

        print(f"Verified {table}: {actual:,}")
    if require_empty_application_tables:
        for table in APPLICATION_TABLES:
            require(
                table_count(cursor, table) == 0,
                f"Unexpected application records: {table}",
            )

        print(
            "PASS: application workflow tables remain empty"
        )

    else:
        print(
            "Application workflow table record counts:"
        )

        for table in APPLICATION_TABLES:
            actual = table_count(cursor, table)
            print(f"  {table}: {actual:,}")

        print(
            "INFO: application workflow records permitted "
            "during consolidated verification"
        )

    for table, v1_count, v3_count in [
        ("operations.failure_events", 7, 1494),
        ("operations.maintenance_history", 7, 3656),
    ]:
        cursor.execute(
            sql.SQL(
                "SELECT source_id, count(*) "
                "FROM {} GROUP BY source_id"
            ).format(qualified_table(table))
        )

        counts = dict(cursor.fetchall())

        require(
            counts == {
                V1_ID: v1_count,
                V3_ID: v3_count,
            },
            f"Source namespace mismatch: {table}",
        )

    print("PASS: historical source namespaces verified")

    invalid_links = scalar(cursor, """
        SELECT count(*)
        FROM citizen.historical_maintenance_links l
        JOIN citizen.historical_complaints c
          ON c.complaint_id = l.complaint_id
        JOIN operations.maintenance_history w
          ON w.source_id = l.source_id
         AND w.work_id = l.work_id
         AND w.event_id = l.event_id
        WHERE l.source_id <> %s
           OR c.failure_source_id
                IS DISTINCT FROM l.source_id
           OR c.event_id IS DISTINCT FROM l.event_id
           OR c.pipe_id IS DISTINCT FROM w.pipe_id
           OR c.network_id IS DISTINCT FROM w.network_id
    """, (V1_ID,))

    require(
        invalid_links == 0,
        "Stored complaint maintenance mismatch",
    )

    print("PASS: all eight V1 complaint links reconciled")

    invalid_profiles = scalar(cursor, """
        SELECT count(*)
        FROM citizen.historical_complaints c
        JOIN citizen.synthetic_profiles p
          ON p.citizen_id = c.citizen_id
        WHERE c.network_id IS DISTINCT FROM p.network_id
           OR c.node_id IS DISTINCT FROM p.node_id
           OR c.zone_id IS DISTINCT FROM p.zone_id
           OR abs(c.x_coordinate_m - p.x_coordinate_m)
                > 0.000001
           OR abs(c.y_coordinate_m - p.y_coordinate_m)
                > 0.000001
    """)

    require(
        invalid_profiles == 0,
        "Stored citizen location mismatch",
    )

    invalid_status = scalar(cursor, """
        WITH latest AS (
            SELECT DISTINCT ON (complaint_id)
                complaint_id, status
            FROM citizen.historical_status_history
            ORDER BY complaint_id, sequence DESC
        )
        SELECT count(*)
        FROM citizen.historical_complaints c
        LEFT JOIN latest h
          ON h.complaint_id = c.complaint_id
        WHERE c.status IS DISTINCT FROM h.status
    """)

    require(
        invalid_status == 0,
        "Stored complaint final status mismatch",
    )

    invalid_timestamps = scalar(cursor, """
        WITH ordered AS (
            SELECT
                complaint_id,
                timestamp_ist,
                lag(timestamp_ist) OVER (
                    PARTITION BY complaint_id
                    ORDER BY sequence
                ) AS previous_timestamp
            FROM citizen.historical_status_history
        )
        SELECT count(*)
        FROM ordered
        WHERE timestamp_ist < previous_timestamp
    """)

    require(
        invalid_timestamps == 0,
        "Stored complaint chronology mismatch",
    )

    print("PASS: all 723 complaint final states reconciled")
    print("PASS: historical complaint chronology verified")

    previous_counts = {
        "network.networks": 1,
        "network.zones": 5,
        "network.nodes": 136,
        "network.pipes": 217,
        "analytics.pipeline_risk": 217,
        "analytics.groundwater_predictions": 3564,
        "analytics.water_demand_predictions": 21920,
        "analytics.zone_decision_support": 155,
        "monitoring.sensor_inventory": 350,
        "monitoring.sensor_observations": 1008000,
        "monitoring.zone_monitoring_status": 14400,
        "monitoring.monitoring_incidents": 4959,
    }

    for table, expected in previous_counts.items():
        require(
            table_count(cursor, table) == expected,
            f"Previous milestone count changed: {table}",
        )

    print("PASS: previous milestone counts preserved")

    application_count = scalar(cursor, """
        SELECT count(*)
        FROM information_schema.tables
        WHERE table_type = 'BASE TABLE'
          AND table_schema IN (
            'auth', 'regional', 'network',
            'monitoring', 'analytics',
            'operations', 'citizen'
          )
    """)

    require(
        application_count == 57,
        f"Unexpected application table count: {application_count}",
    )

    print(f"Verified application tables: {application_count}")
    print("PASS: operations database integrity verified")


def verify_source_hashes(hashes):
    for path, expected in hashes.items():
        require(
            sha256_file(path) == expected,
            f"Source file changed: {relative_path(path)}",
        )

    print(f"PASS: all {len(hashes)} source hashes unchanged")


def import_records(tables, hashes):
    connection = psycopg2.connect(**database_config())

    try:
        with connection.cursor() as cursor:
            require(
                scalar(cursor, "SELECT current_database()")
                == "water_network_db",
                "Unexpected target database",
            )

            cursor.execute(
                "SELECT pg_advisory_xact_lock(%s)",
                (218343,),
            )

            cursor.execute(
                "SET LOCAL work_mem = '16MB'"
            )

            for table in EXPECTED:
                require(
                    table_count(cursor, table) == 0,
                    f"Existing historical records: {table}",
                )

            for table in APPLICATION_TABLES:
                require(
                    table_count(cursor, table) == 0,
                    f"Existing application records: {table}",
                )

            users_before = table_count(
                cursor, "auth.users"
            )

            for table, frame in tables.items():
                insert_frame(cursor, table, frame)

            verify_source_hashes(hashes)

            verify_operations(cursor)

            require(
                table_count(cursor, "auth.users")
                == users_before,
                "Authentication user count changed",
            )

            print("PASS: authentication accounts unchanged")

        connection.commit()

        print("PASS: operations transaction committed")

    except BaseException:
        connection.rollback()
        print("FAIL: operations transaction rolled back")
        raise

    finally:
        connection.close()


def main():
    print("Preparing historical operations evidence...")

    tables, hashes = prepare_records()

    print(
        "Total validated records:",
        f"{sum(len(frame) for frame in tables.values()):,}",
    )

    print("Starting local transactional ingestion...")

    import_records(tables, hashes)

    print("PASS: operations database ingestion completed")


if __name__ == "__main__":
    main()
