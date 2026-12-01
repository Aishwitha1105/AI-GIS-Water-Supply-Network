
"""Read-only verification of committed analytics datasets."""

import psycopg2

from src.database.import_pipeline_analytics import (
    ROOT,
    require,
    sha256_file,
    database_config,
)

from src.database.import_allocation_analytics import (
    verify_database,
)


def main():
    connection = psycopg2.connect(
        **database_config()
    )

    try:
        connection.set_session(
            readonly=True,
            autocommit=False,
        )

        with connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    "SELECT current_database()"
                )

                require(
                    cursor.fetchone()[0]
                    == "water_network_db",
                    "Unexpected database",
                )

                print(
                    "Verifying committed analytics records..."
                )

                verify_database(cursor)

                cursor.execute("""
                    SELECT
                        source_id,
                        relative_path,
                        sha256
                    FROM analytics.import_sources
                    ORDER BY source_id
                """)

                sources = cursor.fetchall()

                require(
                    len(sources) == 15,
                    "Unexpected source count",
                )

                for source_id, path, expected in sources:
                    source_path = ROOT / path

                    require(
                        source_path.is_file(),
                        f"Missing source: {source_id}",
                    )

                    require(
                        sha256_file(source_path)
                        == expected,
                        f"Source hash mismatch: {source_id}",
                    )

                    print(
                        f"Verified source hash: {source_id}"
                    )

                cursor.execute("""
                    SELECT
                        model_id,
                        artifact_path,
                        artifact_sha256
                    FROM analytics.model_registry
                    WHERE artifact_path IS NOT NULL
                    ORDER BY model_id
                """)

                artifacts = cursor.fetchall()

                require(
                    len(artifacts) == 3,
                    "Unexpected model artifact count",
                )

                for model_id, path, expected in artifacts:
                    require(
                        sha256_file(ROOT / path)
                        == expected,
                        f"Model hash mismatch: {model_id}",
                    )

                    print(
                        f"Verified model hash: {model_id}"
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

                table_count = cursor.fetchone()[0]

                require(
                    table_count == 34,
                    "Unexpected application table count",
                )

                print(
                    f"Verified application tables: {table_count}"
                )

                cursor.execute("""
                    SELECT count(*)
                    FROM analytics.pipeline_criticality
                    WHERE hydraulic_screening_accepted
                """)

                require(
                    cursor.fetchone()[0] == 202,
                    "Hydraulic acceptance mismatch",
                )

                cursor.execute("""
                    SELECT count(*)
                    FROM analytics.pipeline_susceptibility
                    WHERE snapshot_eligible
                """)

                require(
                    cursor.fetchone()[0] == 216,
                    "Susceptibility coverage mismatch",
                )

                cursor.execute("""
                    SELECT count(*)
                    FROM analytics.model_registry
                    WHERE production_approved
                """)

                require(
                    cursor.fetchone()[0] == 0,
                    "Unexpected production approval",
                )

                print("Verified hydraulic acceptance: 202")
                print("Verified susceptibility coverage: 216")
                print("Verified production-approved models: 0")
                print("Verified source files: 15")
                print("Verified model artifacts: 3")

        print(
            "PASS: final analytics database verification"
        )

    finally:
        connection.close()


if __name__ == "__main__":
    main()
