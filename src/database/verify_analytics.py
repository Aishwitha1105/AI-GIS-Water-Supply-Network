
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

                # 1. Verify database identity.

                cursor.execute(
                    "SELECT current_database()"
                )

                require(
                    cursor.fetchone()[0]
                    == "water_network_db",
                    "Unexpected database",
                )

                cursor.execute(
                    "SHOW transaction_read_only"
                )

                require(
                    cursor.fetchone()[0] == "on",
                    "Verification session is not read-only",
                )

                print(
                    "Verifying committed analytics records..."
                )

                # 2. Verify analytics records and relationships.

                verify_database(cursor)

                # 3. Verify source file integrity.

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

                # 4. Verify forecasting model artifacts.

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

                    artifact_path = ROOT / path

                    require(
                        artifact_path.is_file(),
                        f"Missing model artifact: {model_id}",
                    )

                    require(
                        sha256_file(artifact_path)
                        == expected,
                        f"Model hash mismatch: {model_id}",
                    )

                    print(
                        f"Verified model hash: {model_id}"
                    )

                # 5. Verify analytics schema inventory.
                # Check analytics tables only, not all
                # application tables.

                cursor.execute("""
                    SELECT count(*)
                    FROM information_schema.tables
                    WHERE table_type = 'BASE TABLE'
                      AND table_schema = 'analytics'
                """)

                table_count = cursor.fetchone()[0]

                require(
                    table_count == 14,
                    "Unexpected analytics table count",
                )

                print(
                    f"Verified analytics tables: {table_count}"
                )

                # 6. Verify hydraulic screening coverage.

                cursor.execute("""
                    SELECT count(*)
                    FROM analytics.pipeline_criticality
                    WHERE hydraulic_screening_accepted
                """)

                hydraulic_accepted = cursor.fetchone()[0]

                require(
                    hydraulic_accepted == 202,
                    "Hydraulic acceptance mismatch",
                )

                # 7. Verify susceptibility coverage.

                cursor.execute("""
                    SELECT count(*)
                    FROM analytics.pipeline_susceptibility
                    WHERE snapshot_eligible
                """)

                susceptibility_coverage = cursor.fetchone()[0]

                require(
                    susceptibility_coverage == 216,
                    "Susceptibility coverage mismatch",
                )

                # 8. Verify production approval restrictions.

                cursor.execute("""
                    SELECT count(*)
                    FROM analytics.model_registry
                    WHERE production_approved
                """)

                production_approved = cursor.fetchone()[0]

                require(
                    production_approved == 0,
                    "Unexpected production approval",
                )

                print(
                    "Verified hydraulic acceptance: "
                    f"{hydraulic_accepted}"
                )

                print(
                    "Verified susceptibility coverage: "
                    f"{susceptibility_coverage}"
                )

                print(
                    "Verified production-approved models: "
                    f"{production_approved}"
                )

                print(
                    f"Verified source files: {len(sources)}"
                )

                print(
                    f"Verified model artifacts: {len(artifacts)}"
                )

        print(
            "PASS: final analytics database verification"
        )

    finally:
        connection.close()


if __name__ == "__main__":
    main()
