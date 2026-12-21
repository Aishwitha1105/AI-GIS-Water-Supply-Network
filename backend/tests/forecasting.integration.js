const assert = require("node:assert/strict");
const pool = require("../src/config/db");
const service = require("../src/services/forecastingService");
const { validateForecastingQuery: validate } =
    require("../src/utils/forecastingValidation");

let passed = 0;

function pass(message) {
    console.log(`PASS ${++passed}: ${message}`);
}

function demandSelection(period) {
    return {
        model_id: period.model_id,
        network_id: period.network_id,
        zone_id: period.zone_id,
        split: period.split,
        start_date: period.start_date,
        end_date: period.end_date
    };
}

function groundwaterSelection(period) {
    return {
        model_id: period.model_id,
        district_name: period.district_name,
        split: period.split,
        start_date: period.start_date,
        end_date: period.end_date
    };
}

function observationSelection(period, start = period.start_date,
    end = period.end_date) {
    return {
        district_name: period.district_name,
        source: period.source,
        start_date: start,
        end_date: end
    };
}

function checkHistoricalFlags(metadata, synthetic) {
    assert.equal(metadata.is_synthetic, synthetic);
    assert.equal(metadata.live_forecast, false);
    assert.equal(metadata.production_approved, false);
    assert.equal(metadata.real_world_validation, false);
    assert.equal(metadata.physical_control_enabled, false);
    assert.equal(metadata.human_review_required, true);
}

async function main() {
    await pool.query("SELECT 1");
    pass("Database connection available");

    const demand = await service.listDemandCatalogue(validate({}, "demandCatalogue"));
    checkHistoricalFlags(demand.metadata, true);
    assert.equal(demand.metadata.data_mode, "RETROSPECTIVE_FORECAST_EVALUATION");
    assert.equal(new Set(demand.periods.map(p => p.zone_id)).size, 5);
    assert.equal(demand.periods.reduce((n, p) => n + p.record_count, 0), 5480);
    assert.equal(demand.periods.filter(p => p.split === "test")
        .reduce((n, p) => n + p.record_count, 0), 3655);
    assert.equal(demand.periods.filter(p => p.split === "validation")
        .reduce((n, p) => n + p.record_count, 0), 1825);
    assert.ok(demand.models.every(m => m.is_selected && m.is_synthetic));
    assert.ok(demand.models.every(m => !Object.hasOwn(m, "artifact_path")));
    pass("Demand catalogue: all five zones and 5,480 retrospective predictions");

    for (const period of demand.periods) {
        const query = validate(demandSelection(period), "demandSeries");
        const series = await service.getDemandSeries(query);
        checkHistoricalFlags(series.metadata, true);
        assert.equal(series.forecast_horizon_days, 1);
        assert.equal(series.count, period.record_count);
        assert.equal(series.rows[0].date, period.start_date);
        assert.equal(series.rows.at(-1).date, period.end_date);
        assert.equal(new Set(series.rows.map(r => r.date)).size, series.count);
        assert.ok(series.rows.every(r =>
            Number.isFinite(r.required_volume_m3) &&
            Number.isFinite(r.prediction_m3)
        ));
    }
    pass("All demand series reconcile with the stored catalogue");

    const demandPeriod = demand.periods.find(p => p.split === "test");
    const demandMetrics = await service.getEvaluations(validate({
        model_id: demandPeriod.model_id, split: "test"
    }, "evaluations"));
    checkHistoricalFlags(demandMetrics.metadata, true);
    for (const metric of ["mae", "rmse", "r2", "wape"]) {
        assert.ok(demandMetrics.rows.some(r => r.metric_name === metric));
    }
    assert.ok(demandMetrics.rows.every(r => r.split === "test"));
    pass("Stored demand model evaluation metrics retrieved");

    const groundwater = await service.listGroundwaterCatalogue(validate({}, "groundwaterCatalogue"));
    checkHistoricalFlags(groundwater.metadata, false);
    assert.equal(new Set(groundwater.periods.map(p => p.district_name)).size, 33);
    assert.equal(groundwater.periods.reduce((n, p) => n + p.record_count, 0), 1188);
    assert.equal(groundwater.periods.filter(p => p.split === "test")
        .reduce((n, p) => n + p.record_count, 0), 792);
    assert.equal(groundwater.periods.filter(p => p.split === "validation")
        .reduce((n, p) => n + p.record_count, 0), 396);
    assert.ok(groundwater.models.every(m => !Object.hasOwn(m, "artifact_path")));
    pass("Groundwater catalogue: all 33 districts and 1,188 retrospective predictions");

    for (const period of groundwater.periods) {
        const series = await service.getGroundwaterSeries(
            validate(groundwaterSelection(period), "groundwaterSeries")
        );
        checkHistoricalFlags(series.metadata, false);
        assert.equal(series.forecast_horizon_months, 1);
        assert.equal(series.count, period.record_count);
        assert.equal(series.rows[0].month, period.start_date);
        assert.equal(series.rows.at(-1).month, period.end_date);
        assert.equal(new Set(series.rows.map(r => r.month)).size, series.count);
    }
    pass("All district groundwater series reconcile with the stored catalogue");

    const groundwaterPeriod = groundwater.periods.find(p => p.split === "test");
    const groundwaterMetrics = await service.getEvaluations(validate({
        model_id: groundwaterPeriod.model_id, split: "test"
    }, "evaluations"));
    for (const metric of ["mae", "rmse", "r2"]) {
        assert.ok(groundwaterMetrics.rows.some(r => r.metric_name === metric));
    }
    pass("Stored groundwater evaluation metrics retrieved");

    const observationPeriod = groundwater.observation_periods.find(p =>
        typeof p.source === "string" && p.source.length > 0
    );
    assert.ok(observationPeriod);
    const observations = await service.getGroundwaterObservations(validate(
        observationSelection(observationPeriod, observationPeriod.end_date, observationPeriod.end_date),
        "groundwaterObservations"
    ));
    assert.equal(observations.metadata.data_mode, "HISTORICAL_OBSERVATIONS");
    assert.equal(observations.count, 1);
    pass("Historical groundwater observations retrieved");

    const climate = await service.listClimateCatalogue(validate({}, "climateCatalogue"));
    const monthly = climate.periods.filter(p => p.frequency === "monthly");
    assert.equal(new Set(monthly.map(p => p.district_name)).size, 32);
    assert.equal(monthly.reduce((n, p) => n + p.record_count, 0), 3840);
    assert.equal(climate.metadata.live_monitoring, false);
    pass("Climate catalogue: 32 districts and 3,840 monthly records");

    for (const period of monthly) {
        const series = await service.getClimateMonthly(
            validate(observationSelection(period), "climateMonthly")
        );
        assert.equal(series.count, period.record_count);
        assert.equal(series.rows[0].month, period.start_date);
        assert.equal(series.rows.at(-1).month, period.end_date);
        assert.equal(series.metadata.data_mode, "HISTORICAL_OBSERVATIONS");
        assert.ok(series.rows.every(r =>
            r.coverage_pct === null ||
            (Number.isFinite(r.coverage_pct) && r.coverage_pct >= 0 && r.coverage_pct <= 100)
        ));
    }
    pass("All monthly climate series and coverage values verified");

    const dailyPeriod = climate.periods.find(p => p.frequency === "daily");
    assert.ok(dailyPeriod);
    const daily = await service.getClimateDaily(validate(
        observationSelection(dailyPeriod, dailyPeriod.start_date, dailyPeriod.start_date),
        "climateDaily"
    ));
    assert.equal(daily.count, 1);
    assert.equal(daily.frequency, "daily");
    assert.equal(daily.rows[0].date, dailyPeriod.start_date);
    pass("Daily climate retrieval verified");

    const valid = demandSelection(demandPeriod);
    for (const bad of [
        { ...valid, extra: "x" },
        { ...valid, zone_id: ["A", "B"] },
        { ...valid, start_date: "2024-02-30" },
        { ...valid, start_date: "2025-01-01", end_date: "2024-01-01" },
        { ...valid, start_date: "2020-01-01", end_date: "2025-12-31" },
        { ...valid, split: "future" },
        { ...valid, network_id: "' OR 1=1" },
        { ...valid, model_id: "../escape" },
        { ...valid, zone_id: undefined },
        null,
        []
    ]) {
        assert.throws(
            () => validate(bad, "demandSeries"),
            error => error.code === "INVALID_FORECASTING_QUERY"
        );
    }
    assert.throws(() => validate({ district_name: "Hyderabad" }, "climateCatalogue"));
    assert.throws(() => validate({
        district_name: "Hyderabad",
        source: "example",
        start_date: "2024-01-02",
        end_date: "2024-02-01"
    }, "climateMonthly"));
    assert.throws(() => validate({
        district_name: "Hyderabad",
        source: "example",
        start_date: "2024-01-01",
        end_date: "2025-12-31"
    }, "climateDaily"));
    pass("Strict query, date-range and duplicate-parameter validation verified");

    await assert.rejects(
        service.getDemandSeries(validate({
            ...valid, model_id: "unknown_model"
        }, "demandSeries")),
        error => error.code === "FORECASTING_DATA_NOT_FOUND"
    );
    pass("Unknown forecasting model rejected");

    console.log(`\nSUCCESS: ${passed} forecasting and climate checks passed.`);
    console.log("All forecasting service data queries were read-only.");
}
main()
    .catch(error => {
        console.error("Forecasting verification failed:", error.message);
        process.exitCode = 1;
    })
    .finally(() => pool.end());