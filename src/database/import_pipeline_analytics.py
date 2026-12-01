
"""Import frozen pipeline analytics with transactional validation."""

import hashlib
import json
import math
from pathlib import Path

import pandas as pd
import psycopg2
from psycopg2 import sql
from psycopg2.extras import Json, execute_values


ROOT = Path(__file__).resolve().parents[2]
PROCESSED = ROOT / "data" / "processed"

NETWORK_ID = "custom_network_v1"
ASSESSMENT_DATE = "2025-12-31"

CRITICALITY_DIR = (
    PROCESSED / "custom_network"
    / "pipeline_criticality"
    / "run_20261126_092426_025941"
)

RISK_DIR = (
    PROCESSED / "integrated_pipeline_risk_v3"
    / "2025-12-31_20261130_202744_163613"
)

CRITICALITY_FILE = (
    CRITICALITY_DIR / "consolidated_pipeline_criticality.csv"
)

EXPECTED_CATEGORIES = {
    "ROUTINE_MONITORING": 196,
    "ENGINEERING_REVIEW_REQUIRED": 15,
    "STRUCTURAL_DEPENDENCY": 5,
    "SERVICE_CRITICAL": 1,
}

EXPECTED_STATUS = {
    "ACCEPTED_300S": 186,
    "ACCEPTED_60S": 16,
    "NUMERICALLY_UNVERIFIED": 15,
}

CRITICALITY_SOURCE = "pipeline_criticality_v1"
RISK_SOURCE = "integrated_pipeline_risk_v3"
SHORTLIST_SOURCE = "pipeline_inspection_shortlist_v3"

CRITICALITY_COLUMNS = [
    "is_structural_bridge",
    "alternative_path_exists",
    "consumers_without_source_path",
    "population_without_source_path",
    "consumers_without_any_supply_path",
    "population_without_any_supply_path",
    "hydraulic_screening_accepted",
    "hydraulic_validation_status",
    "hydraulic_consequence_verified",
    "hydraulic_required_volume_m3",
    "hydraulic_delivered_volume_m3",
    "hydraulic_unmet_volume_m3",
    "hydraulic_additional_unmet_volume_m3",
    "hydraulic_satisfaction_pct",
    "hydraulic_minimum_consumer_pressure_m",
    "hydraulic_maximum_consumer_pressure_m",
    "hydraulic_affected_population",
    "hydraulic_population_hours_of_shortage",
]

SUSCEPTIBILITY_COLUMNS = [
    "snapshot_eligible",
    "hydraulic_exposure_available",
    "asset_rate_1d",
    "asset_rank_1d",
    "experimental_ai_score_1d",
    "asset_rate_7d",
    "asset_rank_7d",
    "experimental_ai_score_7d",
    "asset_rate_30d",
    "asset_rank_30d",
    "supplementary_inspection_flag",
    "susceptibility_status",
]

RISK_COLUMNS = [
    "structural_dependency_flag",
    "observed_shortage_flag",
    "maintenance_category",
    "recommended_action",
    "recommendation_reason",
    "susceptibility_model_applicability",
]

ASSET_COLUMNS = [
    "roughness",
    "initial_status",
    "material_assumed",
    "installation_year_assumed",
    "age_years_at_start",
    "baseline_date",
    "burial_depth_m_assumed",
    "soil_corrosivity_index_assumed",
    "external_load_index_assumed",
    "installation_quality_index_assumed",
    "initial_condition_index_assumed",
    "attribute_provenance",
]

INTEGER_COLUMNS = {
    "consumers_without_source_path",
    "population_without_source_path",
    "consumers_without_any_supply_path",
    "population_without_any_supply_path",
    "hydraulic_affected_population",
    "asset_rank_1d",
    "asset_rank_7d",
    "asset_rank_30d",
}

BOOLEAN_COLUMNS = {
    "is_structural_bridge",
    "alternative_path_exists",
    "hydraulic_screening_accepted",
    "hydraulic_consequence_verified",
    "snapshot_eligible",
    "hydraulic_exposure_available",
    "supplementary_inspection_flag",
    "structural_dependency_flag",
    "observed_shortage_flag",
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def sha256_file(path):
    digest = hashlib.sha256()

    with path.open("rb") as handle:
        for block in iter(
            lambda: handle.read(1024 * 1024), b""
        ):
            digest.update(block)

    return digest.hexdigest()


def clean(value):
    if pd.isna(value):
        return None

    if hasattr(value, "item"):
        value = value.item()

    if isinstance(value, float):
        require(
            math.isfinite(value),
            "Nonfinite numeric value",
        )

    return value


def boolean(value):
    value = clean(value)

    if value is None:
        return None

    if isinstance(value, bool):
        return value

    if isinstance(value, str):
        if value.strip().lower() == "true":
            return True

        if value.strip().lower() == "false":
            return False

    raise ValueError(f"Invalid boolean: {value}")


def field(record, column):
    value = clean(record[column])

    if value is None:
        return None

    if column in BOOLEAN_COLUMNS:
        return boolean(value)

    if column in INTEGER_COLUMNS:
        number = float(value)

        require(
            number.is_integer(),
            f"Invalid integer in {column}",
        )

        return int(number)

    return value


def json_object(record, columns):
    return {
        column: clean(record[column])
        for column in columns
    }


def read_csv(path, expected_rows, required_columns):
    require(path.is_file(), f"Missing file: {path}")

    frame = pd.read_csv(path)

    require(
        len(frame) == expected_rows,
        f"Unexpected row count: {path.name}",
    )

    missing = set(required_columns) - set(frame.columns)

    require(
        not missing,
        f"Missing columns in {path.name}: {missing}",
    )

    require(
        not frame[["network_id", "pipe_id"]]
        .isna().any().any(),
        f"Missing asset identity: {path.name}",
    )

    require(
        not frame.duplicated(
            ["network_id", "pipe_id"]
        ).any(),
        f"Duplicate pipeline: {path.name}",
    )

    require(
        set(frame["network_id"]) == {NETWORK_ID},
        f"Unexpected network: {path.name}",
    )

    return frame


def read_summary(path):
    with path.open("r", encoding="utf-8") as handle:
        return json.load(handle)


def check_flag(frame, column, expected):
    require(
        column in frame.columns,
        f"Missing provenance flag: {column}",
    )

    require(
        all(
            boolean(value) is expected
            for value in frame[column]
        ),
        f"Unexpected provenance flag: {column}",
    )


def discover_risk_files():
    # Identify the two CSVs by their verified row counts
    # and required columns, rather than guessing filenames.

    candidates = {}

    for path in sorted(RISK_DIR.glob("*.csv")):
        frame = pd.read_csv(path)

        if {
            "network_id",
            "pipe_id",
            "assessment_date",
            "maintenance_category",
            "asset_rank_30d",
        }.issubset(frame.columns):

            count = len(frame)

            if count in {217, 20}:
                require(
                    count not in candidates,
                    f"Ambiguous risk CSV with {count} rows",
                )

                candidates[count] = path

    require(
        set(candidates) == {217, 20},
        "Could not uniquely identify risk and shortlist CSVs",
    )

    return candidates[217], candidates[20]


def source_row(source_id, path, frame, metadata):
    return [
        source_id,
        path.relative_to(ROOT).as_posix(),
        sha256_file(path),
        len(frame),
        True,
        Json(metadata),
    ]


def prepare_records():
    risk_file, shortlist_file = discover_risk_files()

    criticality_summary = read_summary(
        CRITICALITY_DIR / "consolidation_summary.json"
    )

    risk_summary = read_summary(
        RISK_DIR / "summary.json"
    )

    require(
        criticality_summary["accepted_pipelines"] == 202,
        "Criticality summary mismatch",
    )

    require(
        criticality_summary["classification_counts"]
        == EXPECTED_STATUS,
        "Criticality classification mismatch",
    )

    require(
        criticality_summary[
            "source_storage_accounting_fully_verified"
        ] is False,
        "Unexpected source accounting claim",
    )

    require(
        risk_summary["primary_ranking"]
        == "frozen_30d_asset_rate",
        "Unexpected susceptibility ranking",
    )

    require(
        risk_summary["ai_usage"]
        == "experimental_uncalibrated_scores_only",
        "Unexpected AI applicability",
    )

    require(
        risk_summary["assessment_date"] == ASSESSMENT_DATE,
        "Unexpected assessment date",
    )

    criticality = read_csv(
        CRITICALITY_FILE,
        217,
        [
            "network_id",
            "pipe_id",
            "is_synthetic",
            *CRITICALITY_COLUMNS,
        ],
    )

    risk = read_csv(
        risk_file,
        217,
        [
            "network_id",
            "pipe_id",
            "assessment_date",
            "failure_probability",
            "ai_susceptibility_score",
            *SUSCEPTIBILITY_COLUMNS,
            *RISK_COLUMNS,
            *ASSET_COLUMNS,
        ],
    )

    shortlist = read_csv(
        shortlist_file,
        20,
        [
            "network_id",
            "pipe_id",
            "assessment_date",
            "asset_rank_30d",
            "maintenance_category",
        ],
    )

    require(
        set(criticality["pipe_id"])
        == set(risk["pipe_id"]),
        "Criticality and risk asset identities differ",
    )

    require(
        set(shortlist["pipe_id"])
        .issubset(set(risk["pipe_id"])),
        "Unknown shortlist pipeline",
    )

    for frame in (risk, shortlist):
        require(
            set(frame["assessment_date"])
            == {ASSESSMENT_DATE},
            "Unexpected snapshot date",
        )

        for column, expected in (
            ("is_synthetic", True),
            ("real_world_validation", False),
            ("production_approved", False),
            ("live_monitoring", False),
            ("human_approval_required", True),
            ("physical_control_executed", False),
        ):
            check_flag(frame, column, expected)

    check_flag(criticality, "is_synthetic", True)

    require(
        risk["failure_probability"].isna().all(),
        "Unapproved failure probability present",
    )

    require(
        risk["ai_susceptibility_score"].isna().all(),
        "Unexpected legacy AI score present",
    )

    require(
        criticality[
            "hydraulic_validation_status"
        ].value_counts().to_dict()
        == EXPECTED_STATUS,
        "Hydraulic status counts mismatch",
    )

    require(
        risk["maintenance_category"]
        .value_counts().to_dict()
        == EXPECTED_CATEGORIES,
        "Maintenance categories mismatch",
    )

    eligible = risk["snapshot_eligible"].map(boolean)

    require(
        int(eligible.sum()) == 216,
        "Susceptibility eligibility mismatch",
    )

    require(
        set(risk.loc[~eligible, "pipe_id"])
        == {"P_A_V_3_1"},
        "Missing susceptibility snapshot mismatch",
    )

    accepted = criticality[
        "hydraulic_screening_accepted"
    ].map(boolean)

    require(
        int(accepted.sum()) == 202,
        "Accepted hydraulic count mismatch",
    )

    require(
        int(
            criticality[
                "is_structural_bridge"
            ].map(boolean).sum()
        ) == 6,
        "Structural bridge count mismatch",
    )

    # Check shared criticality evidence against the
    # integrated risk file before normalizing it.

    shared = [
        column for column in CRITICALITY_COLUMNS
        if column in risk.columns
    ]

    c_index = criticality.set_index("pipe_id").sort_index()
    r_index = risk.set_index("pipe_id").sort_index()

    for column in shared:
        pd.testing.assert_series_equal(
            c_index[column],
            r_index[column],
            check_dtype=False,
            check_exact=False,
            rtol=1e-9,
            atol=1e-9,
        )

    # Verify shortlist evidence matches its parent record.

    for record in shortlist.to_dict("records"):
        parent = r_index.loc[record["pipe_id"]]

        for column in (
            "asset_rank_30d",
            "maintenance_category",
        ):
            require(
                clean(record[column])
                == clean(parent[column]),
                f"Shortlist mismatch: {record['pipe_id']}",
            )

    sources = [
        source_row(
            CRITICALITY_SOURCE,
            CRITICALITY_FILE,
            criticality,
            criticality_summary,
        ),
        source_row(
            RISK_SOURCE,
            risk_file,
            risk,
            risk_summary,
        ),
        source_row(
            SHORTLIST_SOURCE,
            shortlist_file,
            shortlist,
            {
                "assessment_date": ASSESSMENT_DATE,
                "primary_ranking": "frozen_30d_asset_rate",
                "ordering": "original_csv_order",
                "production_approved": False,
                "human_approval_required": True,
            },
        ),
    ]

    criticality_rows = []
    susceptibility_rows = []
    risk_rows = []
    shortlist_rows = []

    typed = set(CRITICALITY_COLUMNS)

    topology_columns = [
        column for column in criticality.columns
        if column not in typed
        and column not in {
            "network_id",
            "pipe_id",
            "is_synthetic",
        }
        and not column.startswith("hydraulic_")
        and not column.startswith("diagnostic_")
    ]

    hydraulic_columns = [
        column for column in criticality.columns
        if column.startswith("hydraulic_")
        and column not in typed
    ]

    diagnostic_columns = [
        column for column in criticality.columns
        if column.startswith("diagnostic_")
    ]

    for record in criticality.to_dict("records"):
        verified = boolean(
            record["hydraulic_screening_accepted"]
        )

        hydraulic_details = (
            json_object(record, hydraulic_columns)
            if verified else {}
        )

        diagnostics = json_object(
            record,
            diagnostic_columns,
        )

        if not verified:
            diagnostics["unverified_hydraulic_metadata"] = (
                json_object(record, hydraulic_columns)
            )

        criticality_rows.append([
            record["network_id"],
            record["pipe_id"],
            CRITICALITY_SOURCE,
            *[
                field(record, column)
                for column in CRITICALITY_COLUMNS
            ],
            Json(json_object(record, topology_columns)),
            Json(hydraulic_details),
            Json(diagnostics),
        ])

    for record in risk.to_dict("records"):
        susceptibility_rows.append([
            record["network_id"],
            record["pipe_id"],
            ASSESSMENT_DATE,
            RISK_SOURCE,
            *[
                field(record, column)
                for column in SUSCEPTIBILITY_COLUMNS
            ],
            Json(json_object(record, ASSET_COLUMNS)),
        ])

        risk_rows.append([
            record["network_id"],
            record["pipe_id"],
            ASSESSMENT_DATE,
            RISK_SOURCE,
            *[
                field(record, column)
                for column in RISK_COLUMNS
            ],
        ])

    for position, record in enumerate(
        shortlist.to_dict("records"),
        start=1,
    ):
        shortlist_rows.append([
            record["network_id"],
            record["pipe_id"],
            ASSESSMENT_DATE,
            SHORTLIST_SOURCE,
            position,
        ])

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

        "pipeline_criticality": (
            [
                "network_id",
                "pipe_id",
                "source_id",
                *CRITICALITY_COLUMNS,
                "topology_details",
                "hydraulic_details",
                "diagnostic_details",
            ],
            criticality_rows,
        ),

        "pipeline_susceptibility": (
            [
                "network_id",
                "pipe_id",
                "assessment_date",
                "source_id",
                *SUSCEPTIBILITY_COLUMNS,
                "asset_attributes",
            ],
            susceptibility_rows,
        ),

        "pipeline_risk": (
            [
                "network_id",
                "pipe_id",
                "assessment_date",
                "source_id",
                *RISK_COLUMNS,
            ],
            risk_rows,
        ),

        "pipeline_inspection_shortlist": (
            [
                "network_id",
                "pipe_id",
                "assessment_date",
                "source_id",
                "shortlist_position",
            ],
            shortlist_rows,
        ),
    }

    for table, (_, rows) in tables.items():
        print(f"Validated {table}: {len(rows)}")

    return tables


def database_config():
    # Read the existing backend configuration locally.
    # Never print database credentials.

    path = ROOT / "backend" / ".env"

    require(path.is_file(), "Backend .env not found")

    values = {}

    for line in path.read_text(
        encoding="utf-8-sig"
    ).splitlines():

        line = line.strip()

        if not line or line.startswith("#"):
            continue

        if "=" not in line:
            continue

        key, value = line.split("=", 1)

        values[key.strip()] = value.strip().strip(
            "\"'"
        )

    required = [
        "DB_HOST",
        "DB_PORT",
        "DB_NAME",
        "DB_USER",
        "DB_PASSWORD",
    ]

    require(
        all(key in values for key in required),
        "Unexpected database environment configuration",
    )

    require(
        values["DB_NAME"] == "water_network_db",
        "Unexpected database name",
    )

    require(
        values["DB_HOST"] in {
            "localhost",
            "127.0.0.1",
            "::1",
        },
        "Only local database connections are permitted",
    )

    return {
        "host": values["DB_HOST"],
        "port": int(values["DB_PORT"]),
        "dbname": values["DB_NAME"],
        "user": values["DB_USER"],
        "password": values["DB_PASSWORD"],
        "connect_timeout": 10,
    }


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

                cursor.execute(
                    """
                    SELECT pipe_id
                    FROM network.pipes
                    WHERE network_id = %s
                    """,
                    (NETWORK_ID,),
                )

                database_pipes = {
                    row[0] for row in cursor.fetchall()
                }

                source_pipes = {
                    row[1]
                    for row in tables[
                        "pipeline_criticality"
                    ][1]
                }

                require(
                    database_pipes == source_pipes,
                    "Database pipeline identities differ",
                )

                for table in tables:
                    if table == "import_sources":
                        continue

                    cursor.execute(
                        sql.SQL(
                            "SELECT count(*) FROM analytics.{}"
                        ).format(sql.Identifier(table))
                    )

                    require(
                        cursor.fetchone()[0] == 0,
                        f"Existing analytics records: {table}",
                    )

                cursor.execute(
                    """
                    SELECT count(*)
                    FROM analytics.import_sources
                    WHERE source_id = ANY(%s)
                    """,
                    ([
                        CRITICALITY_SOURCE,
                        RISK_SOURCE,
                        SHORTLIST_SOURCE,
                    ],),
                )

                require(
                    cursor.fetchone()[0] == 0,
                    "Pipeline source records already exist",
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
                        page_size=100,
                    )

                verify_database(cursor)

        print("PASS: pipeline analytics import committed")

    finally:
        connection.close()


def verify_database(cursor):
    expected = {
        "pipeline_criticality": 217,
        "pipeline_susceptibility": 217,
        "pipeline_risk": 217,
        "pipeline_inspection_shortlist": 20,
        "pipeline_risk_overview": 217,
        "import_sources": 10,
        "model_registry": 7,
        "groundwater_predictions": 3564,
        "water_demand_predictions": 21920,
        "model_evaluations": 836,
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

        print(f"Verified {table}: {actual}")

    cursor.execute("""
        SELECT hydraulic_validation_status, count(*)
        FROM analytics.pipeline_criticality
        GROUP BY hydraulic_validation_status
    """)

    require(
        dict(cursor.fetchall()) == EXPECTED_STATUS,
        "Database hydraulic status mismatch",
    )

    cursor.execute("""
        SELECT maintenance_category, count(*)
        FROM analytics.pipeline_risk
        GROUP BY maintenance_category
    """)

    require(
        dict(cursor.fetchall()) == EXPECTED_CATEGORIES,
        "Database maintenance category mismatch",
    )

    cursor.execute("""
        SELECT count(*)
        FROM analytics.pipeline_susceptibility
        WHERE snapshot_eligible
    """)

    require(
        cursor.fetchone()[0] == 216,
        "Database susceptibility coverage mismatch",
    )

    cursor.execute("""
        SELECT count(*)
        FROM analytics.pipeline_criticality
        WHERE NOT hydraulic_screening_accepted
          AND hydraulic_unmet_volume_m3 IS NOT NULL
    """)

    require(
        cursor.fetchone()[0] == 0,
        "Unverified hydraulic consequence exposed",
    )

    cursor.execute("""
        SELECT count(*)
        FROM analytics.pipeline_risk_overview
        WHERE production_approved
           OR real_world_validation
           OR live_monitoring
           OR physical_control_executed
           OR NOT human_approval_required
    """)

    require(
        cursor.fetchone()[0] == 0,
        "Unsafe operational claims detected",
    )

    print("PASS: pipeline evidence integrity verified")


def main():
    print("Preparing frozen pipeline analytics...")

    tables = prepare_records()

    print("Starting local transactional ingestion...")

    import_records(tables)

    print("PASS: pipeline analytics ingestion completed")


if __name__ == "__main__":
    main()
