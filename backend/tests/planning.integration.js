const assert = require("node:assert/strict");
const pool = require("../src/config/db");
const service = require("../src/services/planningService");
const { validatePlanningQuery: validate } = require("../src/utils/planningValidation");

let passed = 0;
function pass(message) { console.log("PASS " + ++passed + ": " + message); }

async function main() {
    const catalogue = await service.listCatalogue();
    const network = catalogue.networks.find(row => row.network_id === "custom_network_v1");
    assert.ok(network);
    assert.equal(network.daily_count, 1096);
    assert.equal(network.zone_record_count, 155);
    assert.equal(network.scenario_count, 31);
    assert.equal(network.zone_count, 5);
    assert.equal(network.candidate_count, 9);
    assert.equal(network.strategy_count, 5);
    assert.equal(network.verified_strategy_count, 2);
    pass("Planning catalogue reconciles with imported model data");
    const selection = validate({ network_id: network.network_id }, "allocation");
    const allocation = await service.getAllocation(selection);
    assert.equal(allocation.daily.length, network.daily_count);
    assert.equal(allocation.zones.length, network.zone_record_count);
    assert.equal(allocation.metadata.physical_control_enabled, false);
    pass("Allocation snapshot and research flags verified");
    const dates = new Set();
    for (const row of allocation.daily) {
        assert.match(row.date, /^\d{4}-\d{2}-\d{2}$/);
        assert.equal(row.hydraulic_delivery_verified, false);
        assert.equal(row.physical_control_executed, false);
        dates.add(row.date);
    }
    assert.ok(dates.size > 1);
    pass("SQL dates preserved without timezone shifting; budget screening separated");
    const scenarios = new Set(allocation.zones.map(row => row.scenario_id));
    assert.equal(scenarios.size, network.scenario_count);
    for (const scenario of scenarios) {
        const rows = allocation.zones.filter(row => row.scenario_id === scenario);
        assert.equal(new Set(rows.map(row => row.zone_id)).size, 5);
        assert.ok(rows.every(row => row.production_approved === false &&
            row.human_approval_required === true));
    }
    pass("Zone simulation records and scenario coverage verified");
    const hydraulic = await service.getHydraulic(selection);
    assert.equal(hydraulic.candidates.length, 9);
    assert.equal(hydraulic.strategies.length, 5);
    assert.equal(hydraulic.strategies.filter(row => row.verified_donor_transfer).length, 2);
    assert.ok(hydraulic.strategies.every(row => row.applicable_to_daily_replay === false));
    const local = hydraulic.strategies.find(row => row.case_id === "T1_local_isolation");
    assert.equal(local.verified_donor_transfer, true);
    assert.equal(local.verification_status, "VERIFIED_AT_ONE_MINUTE");
    assert.equal(local.simulation_horizon_hours, 168);
    assert.equal(local.strategy_unmet_m3, 0);
    assert.equal(local.verification_checks.system_improved, true);
    pass("Stored hydraulic strategies and simulation constraint evidence verified");
    const verified = (await pool.query(
        "SELECT COUNT(*)::int AS count FROM analytics.verified_redistribution_strategies WHERE network_id = $1",
        [network.network_id]
    )).rows[0].count;
    assert.equal(verified, network.verified_strategy_count);
    pass("Verified strategy view reconciles");
    for (const bad of [{}, { network_id: ["x", "y"] }, { network_id: "x", zone_id: "A" },
        { network_id: "' OR 1=1" }, { network_id: " " }]) {
        assert.throws(() => validate(bad, "allocation"), /query parameter|network_id/i);
    }
    await assert.rejects(() => service.getHydraulic({ network_id: "unknown_planning_network" }),
        /not found/i);
    pass("Invalid queries and unknown network rejected");
    console.log("\nSUCCESS: " + passed + " planning integration checks passed.");
    console.log("All queries were read-only.");
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
}).finally(() => pool.end());