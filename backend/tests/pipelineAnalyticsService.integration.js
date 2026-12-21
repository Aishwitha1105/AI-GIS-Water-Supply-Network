
const assert = require("node:assert/strict");

const pool = require("../src/config/db");

const service = require(
    "../src/services/pipelineAnalyticsService"
);

const {
    validatePipelineAnalyticsQuery
} = require(
    "../src/utils/pipelineAnalyticsValidation"
);

let passed = 0;

function pass(message) {
    passed += 1;
    console.log(`PASS ${passed}: ${message}`);
}

function checkMetadata(result) {
    const metadata = result.metadata;

    assert.equal(metadata.is_synthetic, true);
    assert.equal(metadata.live_monitoring, false);
    assert.equal(metadata.real_world_validation, false);
    assert.equal(metadata.production_approved, false);
    assert.equal(metadata.human_approval_required, true);
    assert.equal(metadata.physical_control_enabled, false);

    assert.equal(
        metadata.ai_scores_are_failure_probabilities,
        false
    );

    assert.equal(
        metadata.shortlist_is_work_order,
        false
    );
}

async function expectNotFound(operation) {
    await assert.rejects(
        operation,
        error =>
            error.statusCode === 404 ||
            error.status === 404 ||
            error.code === "PIPELINE_ANALYTICS_NOT_FOUND"
    );
}

async function main() {
    const networks = await pool.query(`
        SELECT DISTINCT network_id
        FROM analytics.pipeline_risk
        ORDER BY network_id
    `);

    assert.ok(networks.rowCount > 0);

    const networkId = networks.rows[0].network_id;

    console.log("Network ID:", networkId);

    pass("Existing pipeline assessment network identified");

    const query = {
        network_id: networkId
    };

    const assessments =
        await service.listAssessments(query);

    checkMetadata(assessments);

    assert.ok(assessments.count > 0);
    assert.ok(assessments.latest_assessment_date);

    pass("Assessment dates retrieved");

    const date = assessments.latest_assessment_date;

    console.log("Latest assessment date:", date);

    const validated =
        validatePipelineAnalyticsQuery({
            network_id: networkId,
            assessment_date: date,
            limit: "250",
            offset: "0"
        }, "risks");

    assert.equal(validated.limit, 250);

    pass("Actual network identifier and date accepted");

    const overview = await service.getOverview(query);

    checkMetadata(overview);

    assert.equal(
        overview.assessment_date,
        date
    );

    assert.ok(
        overview.summary.assessed_pipes > 0
    );

    pass("Latest assessment resolved automatically");

    const totals = overview.summary;

    assert.equal(
        totals.hydraulic_screening_accepted +
        totals.hydraulic_screening_unverified,
        totals.assessed_pipes
    );

    pass("Hydraulic screening coverage reconciled");

    assert.equal(
        totals.snapshot_eligible +
        totals.snapshot_ineligible,
        totals.assessed_pipes
    );

    pass("Susceptibility eligibility reconciled");

    assert.equal(
        overview.categories.reduce(
            (sum, row) => sum + row.pipe_count,
            0
        ),
        totals.assessed_pipes
    );

    pass("Maintenance category totals reconciled");

    assert.equal(
        overview.zones.reduce(
            (sum, row) => sum + row.pipe_count,
            0
        ),
        totals.assessed_pipes
    );

    pass("Zone category totals reconciled");

    console.table(overview.categories);
    console.table(totals);

    const risks = await service.getRisks({
        ...query,
        limit: 250,
        offset: 0
    });

    checkMetadata(risks);

    assert.equal(
        risks.total,
        totals.assessed_pipes
    );

    pass("Pipeline risk inventory reconciled");

    assert.ok(
        risks.rows.every(row =>
            row.is_synthetic === true &&
            row.real_world_validation === false &&
            row.production_approved === false &&
            row.live_monitoring === false &&
            row.human_approval_required === true &&
            row.physical_control_executed === false
        )
    );

    pass("Pipeline research safety flags verified");

    const firstPage = await service.getRisks({
        ...query,
        limit: 10,
        offset: 0
    });

    const secondPage = await service.getRisks({
        ...query,
        limit: 10,
        offset: 10
    });

    const firstIds = new Set(
        firstPage.rows.map(row => row.pipe_id)
    );

    assert.ok(
        secondPage.rows.every(
            row => !firstIds.has(row.pipe_id)
        )
    );

    pass("Deterministic pagination verified");

    for (const category of overview.categories) {
        const result = await service.getRisks({
            ...query,
            maintenance_category:
                category.maintenance_category,
            limit: 250,
            offset: 0
        });

        assert.equal(
            result.total,
            category.pipe_count
        );

        assert.ok(
            result.rows.every(row =>
                row.maintenance_category ===
                category.maintenance_category
            )
        );

        pass(
            `Category filter: ${category.maintenance_category}`
        );
    }

    const zoneIds = [
        ...new Set(
            overview.zones
                .map(row => row.zone_id)
                .filter(Boolean)
        )
    ];

    for (const zoneId of zoneIds) {
        const result = await service.getRisks({
            ...query,
            zone_id: zoneId,
            limit: 250,
            offset: 0
        });

        const expected = overview.zones
            .filter(row => row.zone_id === zoneId)
            .reduce(
                (sum, row) => sum + row.pipe_count,
                0
            );

        assert.equal(result.total, expected);

        assert.ok(
            result.rows.every(
                row => row.zone_id === zoneId
            )
        );

        pass(`Zone filter: ${zoneId}`);
    }

    const pipe = risks.rows[0];

    const details = await service.getDetails({
        ...query,
        pipe_id: pipe.pipe_id
    });

    checkMetadata(details);

    assert.equal(
        details.pipeline.pipe_id,
        pipe.pipe_id
    );

    assert.equal(
        details.pipeline.maintenance_category,
        pipe.maintenance_category
    );

    pass("Individual pipeline evidence retrieved");

    const unverified = risks.rows.find(
        row => !row.hydraulic_screening_accepted
    );

    if (unverified) {
        const result = await service.getDetails({
            ...query,
            pipe_id: unverified.pipe_id
        });

        assert.equal(
            result.pipeline.hydraulic_unmet_volume_m3,
            null
        );

        assert.equal(
            result.pipeline.hydraulic_consequence_verified,
            false
        );

        pass("Unverified hydraulic evidence preserved");
    }

    const ineligible = risks.rows.find(
        row => !row.snapshot_eligible
    );

    if (ineligible) {
        assert.equal(
            ineligible.asset_rate_30d,
            null
        );

        assert.equal(
            ineligible.asset_rank_30d,
            null
        );

        pass("Unavailable susceptibility evidence preserved");
    }

    const shortlist = await service.getShortlist(query);

    checkMetadata(shortlist);

    assert.equal(
        shortlist.count,
        totals.shortlisted_pipes
    );

    pass("Inspection shortlist reconciled");

    for (
        let index = 0;
        index < shortlist.shortlist.length;
        index++
    ) {
        const row = shortlist.shortlist[index];

        assert.equal(
            row.human_approval_required,
            true
        );

        assert.equal(
            row.physical_control_executed,
            false
        );

        if (index > 0) {
            assert.ok(
                row.shortlist_position >
                shortlist.shortlist[index - 1]
                    .shortlist_position
            );
        }
    }

    pass("Original inspection ranking preserved");

    const explicit = await service.getOverview({
        ...query,
        assessment_date: date
    });

    assert.deepEqual(
        explicit.summary,
        overview.summary
    );

    pass("Explicit assessment date verified");

    const invalidQueries = [
        {},
        { network_id: ["a", "b"] },
        { network_id: "../network" },
        { network_id: "a' OR '1'='1" },
        { network_id: "network\n" },
        { network_id: "a".repeat(151) },
        { ...query, limit: "251" },
        { ...query, limit: "0" },
        { ...query, limit: "10\n" },
        { ...query, offset: "-1" },
        { ...query, assessment_date: "2025-02-30" },
        { ...query, assessment_date: "2025-13-01" },
        { ...query, assessment_date: "0000-01-01" },
        { ...query, maintenance_category: "UNKNOWN" },
        { ...query, unexpected: "value" }
    ];

    for (const invalid of invalidQueries) {
        assert.throws(
            () => validatePipelineAnalyticsQuery(
                invalid,
                "risks"
            )
        );
    }

    pass("Malformed analytics queries rejected");

    await expectNotFound(
        () => service.getOverview({
            network_id: "nonexistent-network"
        })
    );

    pass("Unknown network rejected");

    await expectNotFound(
        () => service.getDetails({
            ...query,
            pipe_id: "nonexistent-pipeline"
        })
    );

    pass("Unknown pipeline rejected");

    await expectNotFound(
        () => service.getOverview({
            ...query,
            assessment_date: "1900-01-01"
        })
    );

    pass("Unavailable assessment date rejected");

    console.log(
        `\nSUCCESS: ${passed} pipeline analytics checks passed.`
    );

    console.log(
        "No application data was modified."
    );
}

main()
    .catch(error => {
        console.error(
            "Pipeline analytics verification failed:",
            error.message
        );

        process.exitCode = 1;
    })
    .finally(async () => {
        await pool.end();
    });
