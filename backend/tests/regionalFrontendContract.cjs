
const assert = require("node:assert/strict");

const service = require("../src/services/regionalService");
const pool = require("../src/config/db");

async function main() {
    const {
        validateDistrictList,
        validateBoundaries,
        validateStations,
        validateAvailability,
        validateDistrictOverview
    } = await import(
        "../../frontend/src/features/regional/regionalValidation.js"
    );

    let passed = 0;

    function pass(message) {
        passed += 1;
        console.log(`PASS ${passed}: ${message}`);
    }

    // Reproduce JSON serialization across the API boundary.
    function serialize(value) {
        return JSON.parse(JSON.stringify(value));
    }

    console.log("=== Statewide regional responses ===");

    const catalogue = serialize(
        await service.listDistricts()
    );

    validateDistrictList(catalogue);

    pass("Actual district catalogue accepted");

    const boundaries = serialize(
        await service.getBoundaries()
    );

    validateBoundaries(boundaries);

    pass("Actual geographical boundaries accepted");

    const stations = serialize(
        await service.getStations()
    );

    validateStations(stations);

    pass("Actual statewide station records accepted");

    assert.equal(
        catalogue.boundary_count,
        boundaries.count
    );

    assert.equal(
        catalogue.missing_boundary_count,
        boundaries.missing_districts.length
    );

    pass("Statewide geographical coverage consistent");

    const mapped = new Map(
        boundaries.feature_collection.features.map(
            feature => [
                feature.properties.district_name,
                feature.id
            ]
        )
    );

    const missing = new Set(
        boundaries.missing_districts
    );

    for (const district of catalogue.districts) {
        const name = district.district_name;

        if (district.has_boundary) {
            assert.equal(
                mapped.get(name),
                district.boundary_id
            );

            assert.equal(missing.has(name), false);
        } else {
            assert.equal(mapped.has(name), false);
            assert.equal(missing.has(name), true);
        }
    }

    pass("All district boundary references consistent");

    console.log("\n=== Individual district responses ===");

    for (const district of catalogue.districts) {
        const name = district.district_name;

        const query = {
            district_name: name
        };

        const overview = serialize(
            await service.getOverview(query)
        );

        validateDistrictOverview(overview, name);

        assert.equal(
            overview.district.has_boundary,
            district.has_boundary
        );

        pass(`${name}: overview accepted`);

        const availability = serialize(
            await service.getAvailability(query)
        );

        validateAvailability(availability, name);

        assert.equal(
            availability.has_boundary,
            district.has_boundary
        );

        pass(`${name}: availability accepted`);

        const districtStations = serialize(
            await service.getStations(query)
        );

        validateStations(districtStations, name);

        assert.equal(
            districtStations.count,
            overview.station_count
        );

        const overviewCodes = overview.stations
            .map(station => station.station_code)
            .sort();

        const filteredCodes = districtStations.stations
            .map(station => station.station_code)
            .sort();

        assert.deepEqual(
            overviewCodes,
            filteredCodes
        );

        pass(`${name}: station records accepted`);
    }

    console.log("\n=== Missing geographical coverage ===");

    for (const name of missing) {
        const overview = serialize(
            await service.getOverview({
                district_name: name
            })
        );

        validateDistrictOverview(overview, name);

        assert.equal(
            overview.district.has_boundary,
            false
        );

        assert.equal(
            overview.district.boundary_id,
            null
        );

        assert.equal(
            overview.district.latitude,
            null
        );

        assert.equal(
            overview.district.longitude,
            null
        );

        pass(`${name}: missing boundary preserved`);
    }

    console.log("\n=== Verification summary ===");

    console.log("Districts:", catalogue.count);
    console.log("Boundaries:", boundaries.count);
    console.log("Stations:", stations.count);
    console.log("Passed checks:", passed);
    console.log("Failed checks: 0");

    console.log(
        "\nPASS: Actual regional data satisfies frontend contracts"
    );
}

main()
    .catch(error => {
        console.error(
            "\nFAIL:",
            error.code || error.name,
            error.message
        );

        process.exitCode = 1;
    })
    .finally(async () => {
        await pool.end();
    });
