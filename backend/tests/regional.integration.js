
const assert = require("node:assert/strict");

const pool = require("../src/config/db");

const service = require(
    "../src/services/regionalService"
);

let passed = 0;

async function check(name, work) {
    await work();

    passed += 1;

    console.log(`PASS ${passed}: ${name}`);
}

function verifyMetadata(metadata) {
    assert.equal(metadata.region, "Telangana");
    assert.equal(metadata.country, "India");
    assert.equal(metadata.srid, 4326);
    assert.equal(metadata.geographic, true);
    assert.equal(metadata.live_monitoring, false);

    assert.equal(
        metadata.data_mode,
        "HISTORICAL_REGIONAL_DATA"
    );
}

function verifyPosition(position) {
    assert.ok(Array.isArray(position));
    assert.equal(position.length, 2);

    const [longitude, latitude] = position;

    assert.ok(Number.isFinite(longitude));
    assert.ok(Number.isFinite(latitude));

    assert.ok(longitude >= -180);
    assert.ok(longitude <= 180);
    assert.ok(latitude >= -90);
    assert.ok(latitude <= 90);
}

function verifyMultiPolygon(geometry) {
    assert.equal(geometry.type, "MultiPolygon");

    assert.ok(
        Array.isArray(geometry.coordinates)
    );

    assert.ok(geometry.coordinates.length > 0);

    for (const polygon of geometry.coordinates) {
        assert.ok(Array.isArray(polygon));
        assert.ok(polygon.length > 0);

        for (const ring of polygon) {
            assert.ok(Array.isArray(ring));
            assert.ok(ring.length >= 4);

            for (const position of ring) {
                verifyPosition(position);
            }

            assert.deepEqual(
                ring[0],
                ring[ring.length - 1]
            );
        }
    }
}

function verifyDatasets(datasets) {
    assert.ok(Array.isArray(datasets));
    assert.equal(datasets.length, 8);

    const names = new Set();

    for (const dataset of datasets) {
        assert.ok(!names.has(dataset.dataset));

        names.add(dataset.dataset);

        assert.ok(
            Number.isInteger(dataset.record_count)
        );

        assert.ok(dataset.record_count >= 0);

        assert.equal(
            dataset.available,
            dataset.record_count > 0
        );

        if (dataset.available) {
            assert.match(
                dataset.start_date,
                /^\d{4}-\d{2}-\d{2}$/
            );

            assert.match(
                dataset.end_date,
                /^\d{4}-\d{2}-\d{2}$/
            );

            assert.ok(
                dataset.start_date <= dataset.end_date
            );
        } else {
            assert.equal(dataset.start_date, null);
            assert.equal(dataset.end_date, null);
        }
    }
}

async function main() {
    let districtList;
    let boundaries;
    let stationList;

    await check("Database connection available", async () => {
        const result = await pool.query(
            "SELECT current_database() AS name"
        );

        assert.equal(
            result.rows[0].name,
            "water_network_db"
        );
    });

    await check("All 33 districts retrieved", async () => {
        districtList = await service.listDistricts();

        verifyMetadata(districtList.metadata);

        assert.equal(districtList.count, 33);
        assert.equal(districtList.districts.length, 33);
    });

    await check("District names are unique", async () => {
        const names = districtList.districts.map(
            district => district.district_name
        );

        assert.equal(new Set(names).size, 33);
    });

    await check("Boundary coverage is correct", async () => {
        assert.equal(districtList.boundary_count, 32);

        assert.equal(
            districtList.missing_boundary_count,
            1
        );
    });

    await check("Missing district remains selectable", async () => {
        const district = districtList.districts.find(
            item =>
                item.district_name ===
                "Bhadradri Kothagudem"
        );

        assert.ok(district);
        assert.equal(district.has_boundary, false);
        assert.equal(district.boundary_id, null);
        assert.equal(district.has_groundwater_data, true);
        assert.equal(district.has_climate_data, false);

        assert.equal(
            district.has_groundwater_model_data,
            true
        );
    });

    await check("All 32 district polygons retrieved", async () => {
        boundaries = await service.getBoundaries();

        verifyMetadata(boundaries.metadata);

        assert.equal(boundaries.count, 32);

        assert.equal(
            boundaries.feature_collection.type,
            "FeatureCollection"
        );

        assert.equal(
            boundaries.feature_collection.features.length,
            32
        );
    });

    await check("Missing boundary correctly reported", async () => {
        assert.deepEqual(
            boundaries.missing_districts,
            ["Bhadradri Kothagudem"]
        );
    });

    await check("All boundary geometries are structured correctly", async () => {
        for (const feature of
            boundaries.feature_collection.features) {

            assert.equal(feature.type, "Feature");

            verifyMultiPolygon(feature.geometry);
        }
    });

    await check("Boundary identifiers match district catalogue", async () => {
        const districts = new Map(
            districtList.districts.map(
                district => [
                    district.district_name,
                    district
                ]
            )
        );

        const ids = new Set();

        for (const feature of
            boundaries.feature_collection.features) {

            const properties = feature.properties;

            const district = districts.get(
                properties.district_name
            );

            assert.ok(district);
            assert.equal(district.has_boundary, true);

            assert.equal(
                feature.id,
                district.boundary_id
            );

            assert.equal(
                feature.id,
                properties.boundary_id
            );

            assert.ok(!ids.has(feature.id));
            ids.add(feature.id);
        }
    });

    await check("Boundary provenance retained", async () => {
        for (const feature of
            boundaries.feature_collection.features) {

            const properties = feature.properties;

            assert.equal(
                properties.boundary_license,
                "ODbL 1.0"
            );

            assert.equal(
                properties.boundary_reference_year,
                2021
            );

            assert.equal(
                properties.filter_boundary_license,
                "CC BY 2.5 India"
            );

            assert.ok(properties.source);
            assert.ok(properties.filter_boundary_source);
        }
    });

    await check("Five actual monitoring stations retrieved", async () => {
        stationList = await service.getStations();

        verifyMetadata(stationList.metadata);

        assert.equal(stationList.count, 5);
        assert.equal(stationList.stations.length, 5);
    });

    await check("Station coordinates and metadata are correct", async () => {
        const codes = new Set();

        for (const station of stationList.stations) {
            assert.equal(station.is_synthetic, false);

            assert.equal(
                station.has_valid_coordinates,
                true
            );

            assert.equal(station.geometry.type, "Point");

            verifyPosition(
                station.geometry.coordinates
            );

            assert.deepEqual(
                station.geometry.coordinates,
                [
                    station.longitude,
                    station.latitude
                ]
            );

            assert.ok(!codes.has(station.station_code));
            codes.add(station.station_code);
        }
    });

    for (const [district, expected] of [
        ["Nirmal", 2],
        ["Karimnagar", 2],
        ["Nizamabad", 1],
        ["Hyderabad", 0]
    ]) {
        await check(
            `Station filtering: ${district}`,
            async () => {
                const result = await service.getStations({
                    district_name: district
                });

                assert.equal(result.count, expected);

                assert.equal(
                    result.district_name,
                    district
                );

                for (const station of result.stations) {
                    assert.equal(
                        station.district.trim().toLowerCase(),
                        district.toLowerCase()
                    );
                }
            }
        );
    }

    await check("Hyderabad overview retrieves historical observations", async () => {
        const result = await service.getOverview({
            district_name: "Hyderabad"
        });

        verifyMetadata(result.metadata);

        assert.equal(
            result.district.district_name,
            "Hyderabad"
        );

        assert.equal(result.district.has_boundary, true);

        assert.ok(
            result.latest_groundwater_observation
        );

        assert.ok(
            result.latest_climate_observation
        );

        assert.equal(
            result.limitations
                .groundwater_depth_is_water_volume,
            false
        );

        assert.equal(
            result.limitations
                .actual_pipeline_network_available,
            false
        );

        assert.equal(
            result.limitations.physical_control_enabled,
            false
        );

        verifyDatasets(result.datasets);
    });

    await check("Missing-boundary district returns available data", async () => {
        const result = await service.getOverview({
            district_name: "Bhadradri Kothagudem"
        });

        assert.equal(result.district.has_boundary, false);
        assert.equal(result.district.boundary_id, null);

        assert.ok(
            result.latest_groundwater_observation
        );

        assert.equal(
            result.latest_climate_observation,
            null
        );

        verifyDatasets(result.datasets);
    });

    await check("All 33 districts support availability queries", async () => {
        for (const district of districtList.districts) {
            const result = await service.getAvailability({
                district_name: district.district_name
            });

            assert.equal(
                result.district_name,
                district.district_name
            );

            assert.equal(
                result.has_boundary,
                district.has_boundary
            );

            verifyDatasets(result.datasets);
        }
    });

    await check("Dataset availability agrees with database totals", async () => {
        const totals = {
            groundwater_monthly: 0,
            climate_daily: 0,
            climate_monthly: 0,
            surface_water_daily: 0,
            surface_water_hourly: 0
        };

        for (const district of districtList.districts) {
            const result = await service.getAvailability({
                district_name: district.district_name
            });

            for (const dataset of result.datasets) {
                if (Object.hasOwn(totals, dataset.dataset)) {
                    totals[dataset.dataset] +=
                        dataset.record_count;
                }
            }
        }

        assert.deepEqual(totals, {
            groundwater_monthly: 7543,
            climate_daily: 116896,
            climate_monthly: 3840,
            surface_water_daily: 4153,
            surface_water_hourly: 63292
        });
    });

    await check("Groundwater predictions are labelled retrospective", async () => {
        const result = await service.getAvailability({
            district_name: "Hyderabad"
        });

        const predictions = result.datasets.find(
            dataset =>
                dataset.dataset === "groundwater_predictions"
        );

        assert.ok(predictions);

        assert.equal(
            predictions.data_mode,
            "RETROSPECTIVE_FORECAST_EVALUATION"
        );
    });

    for (const method of [
        "getOverview",
        "getAvailability",
        "getStations"
    ]) {
        await check(
            `Unknown district rejected by ${method}`,
            async () => {
                await assert.rejects(
                    () => service[method]({
                        district_name: "Unknown District"
                    }),
                    error =>
                        error.code === "DISTRICT_NOT_FOUND"
                );
            }
        );
    }

    await check("Missing required district rejected", async () => {
        await assert.rejects(
            () => service.getOverview(),
            error =>
                error.code === "INVALID_REGIONAL_QUERY"
        );
    });

    await check("Unsupported query rejected", async () => {
        await assert.rejects(
            () => service.getBoundaries({
                extra: "invalid"
            }),
            error =>
                error.code === "INVALID_REGIONAL_QUERY"
        );
    });

    await check("SQL injection input rejected", async () => {
        await assert.rejects(
            () => service.getOverview({
                district_name: "' OR 1=1"
            }),
            error =>
                error.code === "INVALID_REGIONAL_QUERY"
        );
    });

    console.log("\nREGIONAL INTEGRATION SUMMARY");
    console.log(`Total passed: ${passed}`);
    console.log("All regional service checks passed.");
}

main()
    .catch(error => {
        console.error("\nFAIL:", error);
        process.exitCode = 1;
    })
    .finally(async () => {
        await pool.end();
    });
