
"""Read-only consolidated application database verification.

Validates database structure, migrations 001-010,
historical reference datasets, analytics evidence,
and existing evidence safeguards.

Permits application workflow records while preserving
historical dataset integrity checks.

Does not insert, update, delete or regenerate any records.
"""

from pathlib import Path
import hashlib
import re

import psycopg2
from psycopg2 import sql

from src.database.import_monitoring import (
    database_config,
    verify_monitoring,
)

from src.database.import_operations import (
    verify_operations,
)

from src.database.import_allocation_analytics import (
    verify_database as verify_allocation,
)


ROOT = Path(__file__).resolve().parents[2]

MIGRATIONS = (
    ROOT / "backend/src/database/migrations"
)

EXPECTED_MIGRATIONS = [
    "001_foundation.sql",
    "002_network_assets.sql",
    "003_regional_data.sql",
    "004_analytics_forecasting.sql",
    "005_analytics_pipeline.sql",
    "006_analytics_allocation.sql",
    "007_sensor_monitoring.sql",
    "008_operations_citizen_services.sql",
    "009_auth_token_versioning.sql",
    "010_user_identity.sql",
]
EXPECTED_TABLES = {
    "auth": {
        "roles",
        "users",
    },
    "network": {
        "networks",
        "zones",
        "nodes",
        "pipes",
        "pumps",
        "sources",
        "tanks",
        "interzone_connections",
    },
    "regional": {
        "district_catalogue",
        "districts",
        "groundwater_monthly",
        "groundwater_well_monthly",
        "groundwater_model_monthly",
        "climate_daily",
        "climate_monthly",
        "surface_water_stations",
        "surface_water_daily",
        "surface_water_hourly",
    },
    "analytics": {
        "model_registry",
        "import_sources",
        "model_evaluations",
        "groundwater_predictions",
        "water_demand_predictions",
        "pipeline_criticality",
        "pipeline_susceptibility",
        "pipeline_risk",
        "pipeline_inspection_shortlist",
        "daily_resource_assessments",
        "zone_demand_forecasts",
        "zone_decision_support",
        "transfer_candidates",
        "redistribution_strategies",
    },
    "monitoring": {
        "monitoring_runs",
        "scenarios",
        "sensor_inventory",
        "sensor_observations",
        "zone_monitoring_status",
        "monitoring_incidents",
    },
    "operations": {
        "history_sources",
        "failure_events",
        "maintenance_history",
        "work_orders",
        "work_order_assignments",
        "work_order_history",
        "inspections",
        "approvals",
        "audit_log",
    },
    "citizen": {
        "synthetic_profiles",
        "historical_complaints",
        "historical_status_history",
        "historical_maintenance_links",
        "complaints",
        "complaint_attachments",
        "complaint_status_history",
        "complaint_work_orders",
    },
}

NETWORK_COUNTS = {
    "networks": 1,
    "zones": 5,
    "nodes": 136,
    "pipes": 217,
    "pumps": 3,
    "sources": 3,
    "tanks": 5,
    "interzone_connections": 7,
}

REGIONAL_COUNTS = {
    "district_catalogue": 33,
    "districts": 32,
    "groundwater_monthly": 7543,
    "groundwater_well_monthly": 188829,
    "groundwater_model_monthly": 3960,
    "climate_daily": 116896,
    "climate_monthly": 3840,
    "surface_water_stations": 5,
    "surface_water_daily": 4153,
    "surface_water_hourly": 63292,
}

EXPECTED_ROLES = {
    "admin",
    "municipality_officer",
    "field_engineer",
    "citizen",
}


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def scalar(cursor, statement, params=None):
    cursor.execute(statement, params)
    return cursor.fetchone()[0]


def sha256_file(path):
    digest = hashlib.sha256()

    with path.open("rb") as handle:
        for chunk in iter(
            lambda: handle.read(1024 * 1024),
            b"",
        ):
            digest.update(chunk)

    return digest.hexdigest()


def verify_environment(cursor):
    require(
        scalar(cursor, "SELECT current_database()")
        == "water_network_db",
        "Unexpected target database",
    )

    require(
        scalar(cursor, "SHOW transaction_read_only")
        == "on",
        "Verification session is not read-only",
    )

    postgis = scalar(
        cursor, "SELECT PostGIS_Version()"
    )

    print("Verified database: water_network_db")
    print(f"Verified PostGIS: {postgis}")
    print("PASS: read-only verification session")


def verify_migrations(cursor):
    local_files = sorted(
        path.name
        for path in MIGRATIONS.iterdir()
        if path.is_file()
        and re.fullmatch(
            r"\d{3}_.+\.sql", path.name
        )
    )

    require(
        local_files == EXPECTED_MIGRATIONS,
        "Unexpected local migration files",
    )

    cursor.execute("""
        SELECT version, checksum
        FROM public.project_schema_migrations
        ORDER BY version
    """)

    applied = dict(cursor.fetchall())

    require(
        set(applied) == set(EXPECTED_MIGRATIONS),
        "Applied migration set mismatch",
    )

    for name in EXPECTED_MIGRATIONS:
        actual = sha256_file(MIGRATIONS / name)

        require(
            actual == applied[name],
            f"Migration checksum mismatch: {name}",
        )

        print(f"Verified migration checksum: {name}")

    print(
    f"PASS: all {len(EXPECTED_MIGRATIONS)} "
    "migrations verified"
)

def verify_schema(cursor):
    cursor.execute("""
        SELECT table_schema, table_name
        FROM information_schema.tables
        WHERE table_type = 'BASE TABLE'
          AND table_schema = ANY(%s)
        ORDER BY table_schema, table_name
    """, (list(EXPECTED_TABLES),))

    actual = {
        schema: set()
        for schema in EXPECTED_TABLES
    }

    for schema, table in cursor.fetchall():
        actual[schema].add(table)

    for schema, expected in EXPECTED_TABLES.items():
        missing = expected - actual[schema]
        unexpected = actual[schema] - expected

        require(
            not missing and not unexpected,
            f"Schema mismatch: {schema}; "
            f"missing={sorted(missing)}; "
            f"unexpected={sorted(unexpected)}",
        )

        print(
            f"Verified schema {schema}: "
            f"{len(expected)} tables"
        )

    total = sum(
        len(tables)
        for tables in actual.values()
    )

    require(
        total == 57,
        "Unexpected total application tables",
    )

    print("PASS: all 57 application tables verified")


def verify_counts(cursor, schema, expected):
    total = 0

    for table, count in expected.items():
        statement = sql.SQL(
            "SELECT count(*) FROM {}"
        ).format(
            sql.Identifier(schema, table)
        )

        actual = scalar(cursor, statement)

        require(
            actual == count,
            f"Count mismatch: {schema}.{table}; "
            f"expected={count}; actual={actual}",
        )

        total += actual

        print(
            f"Verified {schema}.{table}: "
            f"{actual:,}"
        )

    print(
        f"PASS: {schema} records verified: "
        f"{total:,}"
    )

    return total



def verify_authentication(cursor):
    cursor.execute("""
        SELECT role_code
        FROM auth.roles
    """)

    roles = {
        row[0]
        for row in cursor.fetchall()
    }

    require(
        roles == EXPECTED_ROLES,
        "Authentication role catalogue mismatch",
    )

    invalid_users = scalar(cursor, """
        SELECT count(*)
        FROM auth.users u
        LEFT JOIN auth.roles r
          ON r.role_code = u.role_code
        WHERE r.role_code IS NULL
    """)

    require(
        invalid_users == 0,
        "Invalid authentication role references",
    )

    users = scalar(
        cursor,
        "SELECT count(*) FROM auth.users",
    )

    active_admins = scalar(cursor, """
        SELECT count(*)
        FROM auth.users
        WHERE role_code = 'admin'
          AND active IS TRUE
    """)

    require(
        active_admins >= 1,
        "No active administrator account",
    )

    print("Verified authentication roles: 4")
    print(f"Existing authentication accounts: {users}")
    print(f"Active administrators: {active_admins}")
    print("PASS: authentication role integrity")

    # Verify token version column metadata.

    cursor.execute("""
        SELECT
            data_type,
            is_nullable,
            column_default,
            is_identity
        FROM information_schema.columns
        WHERE table_schema = 'auth'
          AND table_name = 'users'
          AND column_name = 'token_version'
    """)

    columns = cursor.fetchall()

    require(
        len(columns) == 1,
        "Token version column missing or ambiguous",
    )

    require(
        columns[0] == (
            "integer",
            "NO",
            "1",
            "NO",
        ),
        "Unexpected token version column definition",
    )

    print("PASS: token version column verified")

    # Verify the positive token version constraint.

    cursor.execute("""
        SELECT
            contype,
            convalidated,
            pg_get_constraintdef(oid)
        FROM pg_constraint
        WHERE conrelid = 'auth.users'::regclass
          AND conname = 'users_token_version_positive'
    """)

    constraints = cursor.fetchall()

    require(
        len(constraints) == 1,
        "Token version constraint missing",
    )

    constraint_type, validated, definition = (
        constraints[0]
    )

    require(
        constraint_type == "c"
        and validated is True,
        "Token version constraint is invalid",
    )

    normalized = re.sub(
        r"[\s()]",
        "",
        definition,
    ).lower()

    require(
        normalized == "checktoken_version>=1",
        "Unexpected token version constraint definition",
    )

    print("PASS: positive token version constraint verified")

    # Verify trigger identity, event and function binding.

    cursor.execute("""
        SELECT
            t.tgenabled,
            t.tgtype,
            n.nspname,
            p.proname,
            p.pronargs,
            t.tgqual IS NULL
        FROM pg_trigger t
        JOIN pg_proc p
          ON p.oid = t.tgfoid
        JOIN pg_namespace n
          ON n.oid = p.pronamespace
        WHERE t.tgrelid = 'auth.users'::regclass
          AND t.tgname = 'users_enforce_token_version'
          AND NOT t.tgisinternal
    """)

    triggers = cursor.fetchall()

    require(
        len(triggers) == 1,
        "Token version trigger missing or ambiguous",
    )

    require(
        triggers[0] == (
            "O",
            19,
            "auth",
            "enforce_token_version",
            0,
            True,
        ),
        "Unexpected token version trigger configuration",
    )

    print("PASS: enabled token version trigger verified")

    # Verify existing account version values.

    invalid_versions = scalar(cursor, """
        SELECT count(*)
        FROM auth.users
        WHERE token_version IS NULL
           OR token_version < 1
    """)

    require(
        invalid_versions == 0,
        "Invalid account token versions found",
    )

    print(f"Valid account token versions: {users}")
    print("PASS: account token version integrity")
    print("PASS: authentication security safeguards")


def verify_user_identity(cursor):
    # Verify identity column metadata.

    cursor.execute("""
        SELECT
            column_name,
            data_type,
            is_nullable,
            column_default,
            is_identity
        FROM information_schema.columns
        WHERE table_schema = 'auth'
          AND table_name = 'users'
          AND column_name IN (
              'first_name',
              'last_name'
          )
        ORDER BY column_name
    """)

    columns = cursor.fetchall()

    require(
        columns == [
            ("first_name", "text", "YES", None, "NO"),
            ("last_name", "text", "YES", None, "NO"),
        ],
        "Unexpected user identity column definitions",
    )

    print("PASS: user identity columns verified")

    # Verify identity check constraints.

    cursor.execute("""
        SELECT
            conname,
            contype,
            convalidated,
            pg_get_constraintdef(oid)
        FROM pg_constraint
        WHERE conrelid = 'auth.users'::regclass
          AND conname IN (
              'users_first_name_valid',
              'users_last_name_valid'
          )
        ORDER BY conname
    """)

    constraints = cursor.fetchall()

    expected_constraints = {
        "users_first_name_valid": "first_name",
        "users_last_name_valid": "last_name",
    }

    require(
        len(constraints) == 2,
        "User identity constraints missing",
    )

    for name, kind, validated, definition in constraints:
        require(
            name in expected_constraints
            and kind == "c"
            and validated is True,
            "Invalid user identity constraint",
        )

        column = expected_constraints[name]

        normalized = re.sub(
            r"\s+",
            "",
            definition,
        ).lower()

        expected_fragments = [
            f"{column}isnull",
            f"char_length({column})",
            f"{column}=btrim({column})",
            f"{column}~",
            f"{column}!~",
            "[^[:space:]]",
            "[[:cntrl:]]",
        ]

        require(
            all(
                fragment in normalized
                for fragment in expected_fragments
            ),
            f"Unexpected identity constraint: {name}",
        )

        require(
            ">=1" in normalized
            and "<=100" in normalized,
            f"Unexpected name length limits: {name}",
        )

        print(f"Verified identity constraint: {name}")

    print("PASS: user identity constraints verified")

    # Verify existing identity values without
    # retrieving or displaying personal information.

    invalid_names = scalar(cursor, """
        SELECT count(*)
        FROM auth.users
        WHERE (
            first_name IS NOT NULL
            AND (
                char_length(first_name)
                    NOT BETWEEN 1 AND 100
                OR first_name <> btrim(first_name)
                OR first_name !~ '[^[:space:]]'
                OR first_name ~ '[[:cntrl:]]'
            )
        )
        OR (
            last_name IS NOT NULL
            AND (
                char_length(last_name)
                    NOT BETWEEN 1 AND 100
                OR last_name <> btrim(last_name)
                OR last_name !~ '[^[:space:]]'
                OR last_name ~ '[[:cntrl:]]'
            )
        )
    """)

    require(
        invalid_names == 0,
        "Invalid stored user identity values",
    )

    incomplete_profiles = scalar(cursor, """
        SELECT count(*)
        FROM auth.users
        WHERE first_name IS NULL
    """)

    complete_profiles = scalar(cursor, """
        SELECT count(*)
        FROM auth.users
        WHERE first_name IS NOT NULL
    """)

    print(
        f"Accounts with first names: "
        f"{complete_profiles}"
    )

    print(
        f"Accounts awaiting profile completion: "
        f"{incomplete_profiles}"
    )

    print("PASS: stored user identity integrity")


def verify_constraints(cursor):
    cursor.execute("""
        SELECT
            n.nspname,
            t.relname,
            c.conname
        FROM pg_constraint c
        JOIN pg_class t
          ON t.oid = c.conrelid
        JOIN pg_namespace n
          ON n.oid = t.relnamespace
        WHERE n.nspname = ANY(%s)
          AND NOT c.convalidated
        ORDER BY 1, 2, 3
    """, (list(EXPECTED_TABLES),))

    unvalidated = cursor.fetchall()

    require(
        not unvalidated,
        f"Unvalidated constraints: {unvalidated}",
    )

    cursor.execute("""
        SELECT
            c.contype,
            count(*)
        FROM pg_constraint c
        JOIN pg_class t
          ON t.oid = c.conrelid
        JOIN pg_namespace n
          ON n.oid = t.relnamespace
        WHERE n.nspname = ANY(%s)
        GROUP BY c.contype
        ORDER BY c.contype
    """, (list(EXPECTED_TABLES),))

    counts = dict(cursor.fetchall())

    for code, label in [
        ("p", "Primary keys"),
        ("f", "Foreign keys"),
        ("u", "Unique constraints"),
        ("c", "Check constraints"),
    ]:
        print(
            f"Verified {label}: "
            f"{counts.get(code, 0)}"
        )

    require(
        counts.get("p", 0) > 0
        and counts.get("f", 0) > 0
        and counts.get("c", 0) > 0,
        "Expected database constraints missing",
    )

    print("PASS: declared constraints validated")


def verify_analytics_artifacts(cursor):
    cursor.execute("""
        SELECT source_id, relative_path, sha256
        FROM analytics.import_sources
        ORDER BY source_id
    """)

    sources = cursor.fetchall()

    require(
        len(sources) == 15,
        "Analytics source count mismatch",
    )

    for source_id, path, expected in sources:
        file = ROOT / path

        require(
            file.is_file(),
            f"Missing analytics source: {source_id}",
        )

        require(
            sha256_file(file) == expected,
            f"Analytics source hash mismatch: {source_id}",
        )

        print(f"Verified source hash: {source_id}")

    cursor.execute("""
        SELECT
            model_id,
            artifact_path,
            artifact_sha256
        FROM analytics.model_registry
        WHERE artifact_path IS NOT NULL
        ORDER BY model_id
    """)

    models = cursor.fetchall()

    require(
        len(models) == 3,
        "Forecasting artifact count mismatch",
    )

    for model_id, path, expected in models:
        file = ROOT / path

        require(
            file.is_file(),
            f"Missing model artifact: {model_id}",
        )

        require(
            sha256_file(file) == expected,
            f"Model hash mismatch: {model_id}",
        )

        print(f"Verified model hash: {model_id}")

    print("PASS: analytics artifact integrity")


def verify_operations_artifacts(cursor):
    cursor.execute("""
        SELECT source_id, provenance
        FROM operations.history_sources
        ORDER BY source_id
    """)

    sources = cursor.fetchall()

    require(
        len(sources) == 2,
        "Operations history source mismatch",
    )

    hashes = {}

    for source_id, provenance in sources:
        require(
            isinstance(provenance, dict),
            f"Invalid provenance: {source_id}",
        )

        for key in [
            "source_sha256",
            "complaint_source_sha256",
        ]:
            for path, expected in (
                provenance.get(key, {}).items()
            ):
                require(
                    path not in hashes
                    or hashes[path] == expected,
                    f"Conflicting source hashes: {path}",
                )

                hashes[path] = expected

    require(
        len(hashes) == 8,
        "Operations source hash count mismatch",
    )

    for path, expected in sorted(hashes.items()):
        file = ROOT / path

        require(
            file.is_file(),
            f"Missing operations source: {path}",
        )

        require(
            sha256_file(file) == expected,
            f"Operations source hash mismatch: {path}",
        )

        print(f"Verified operations source: {path}")

    print("PASS: eight operations source hashes verified")


def verify_evidence_flags(cursor):
    checks = [
        (
            "analytics.model_registry",
            "production_approved",
            0,
        ),
        (
            "analytics.pipeline_criticality",
            "hydraulic_screening_accepted",
            202,
        ),
        (
            "analytics.pipeline_susceptibility",
            "snapshot_eligible",
            216,
        ),
    ]

    for table, column, expected in checks:
        schema, name = table.split(".")

        statement = sql.SQL("""
            SELECT count(*)
            FROM {}
            WHERE {} IS TRUE
        """).format(
            sql.Identifier(schema, name),
            sql.Identifier(column),
        )

        actual = scalar(cursor, statement)

        require(
            actual == expected,
            f"Evidence flag mismatch: {table}.{column}",
        )

        print(
            f"Verified {table}.{column}: "
            f"{actual}"
        )

    cursor.execute("""
        SELECT table_schema, table_name
        FROM information_schema.columns
        WHERE column_name = 'physical_control_executed'
          AND table_schema = ANY(%s)
          AND table_name IN (
              SELECT table_name
              FROM information_schema.tables t
              WHERE t.table_schema =
                    columns.table_schema
                AND t.table_type = 'BASE TABLE'
          )
        ORDER BY table_schema, table_name
    """, (list(EXPECTED_TABLES),))

    control_tables = cursor.fetchall()

    require(
        len(control_tables) > 0,
        "No physical control provenance fields found",
    )

    for schema, table in control_tables:
        statement = sql.SQL("""
            SELECT count(*)
            FROM {}
            WHERE physical_control_executed IS TRUE
        """).format(
            sql.Identifier(schema, table)
        )

        require(
            scalar(cursor, statement) == 0,
            f"Unexpected physical control: "
            f"{schema}.{table}",
        )

    print("PASS: no recorded physical control execution")
    print("PASS: experimental evidence flags preserved")


def main():
    connection = psycopg2.connect(
        **database_config()
    )

    try:
        connection.set_session(
            readonly=True,
            autocommit=False,
            isolation_level="REPEATABLE READ",
        )

        with connection.cursor() as cursor:
            cursor.execute(
                "SET LOCAL work_mem = '16MB'"
            )

            print("\n=== 1. Database environment ===")
            verify_environment(cursor)

            print("\n=== 2. Migration integrity ===")
            verify_migrations(cursor)

            print("\n=== 3. Application schema ===")
            verify_schema(cursor)

            print("\n=== 4. Database constraints ===")
            verify_constraints(cursor)

            print("\n=== 5. Authentication ===")
            verify_authentication(cursor)
            verify_user_identity(cursor)
            print("\n=== 6. Network assets ===")
            network_total = verify_counts(
                cursor,
                "network",
                NETWORK_COUNTS,
            )

            require(
                network_total == 377,
                "Network total mismatch",
            )

            print("\n=== 7. Regional datasets ===")
            regional_total = verify_counts(
                cursor,
                "regional",
                REGIONAL_COUNTS,
            )

            require(
                regional_total == 388583,
                "Regional total mismatch",
            )

            print("\n=== 8. Analytics evidence ===")
            verify_allocation(cursor)
            verify_analytics_artifacts(cursor)

            print("\n=== 9. Sensor monitoring ===")
            verify_monitoring(cursor)

            print("\n=== 10. Operations and citizen services ===")

            verify_operations(
                cursor,
                require_empty_application_tables=False,
            )

            verify_operations_artifacts(cursor)

            print("\n=== 11. Evidence safeguards ===")
            verify_evidence_flags(cursor)

        connection.rollback()

        print("\n" + "=" * 60)
        print("PASS: FINAL CONSOLIDATED DATABASE VERIFICATION")
        print(f"Applied migrations: {len(EXPECTED_MIGRATIONS)}")
        print("Application schemas: 7")
        print("Application tables: 57")
        print("Consolidated verification sections: 11/11")
        print("Database records modified: 0")
        print("Production approval: NOT ESTABLISHED")
        print("=" * 60)

    except BaseException:
        connection.rollback()
        print("FAIL: consolidated database verification")
        raise

    finally:
        connection.close()


if __name__ == "__main__":
    main()
