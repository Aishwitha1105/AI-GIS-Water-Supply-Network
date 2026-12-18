
const pool = require("../config/db");
const AppError = require("../utils/AppError");
const {
    validateQuery
} = require("../utils/regionalValidation");

const METADATA = Object.freeze({
    region: "Telangana",
    country: "India",
    coordinate_system: "WGS 84",
    srid: 4326,
    geographic: true,
    live_monitoring: false,
    data_mode: "HISTORICAL_REGIONAL_DATA"
});

async function read(work) {
    const client = await pool.connect();

    try {
        await client.query(
            "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY"
        );

        const result = await work(client);

        await client.query("COMMIT");

        return result;
    } catch (error) {
        try {
            await client.query("ROLLBACK");
        } catch {
            // Preserve the original error.
        }

        throw error;
    } finally {
        client.release();
    }
}

async function requireDistrict(client, districtName) {
    const { rows } = await client.query(
        `
        SELECT
            c.district_name,
            d.boundary_id,
            d.latitude,
            d.longitude,
            d.source,
            d.boundary_license,
            d.boundary_reference_year,
            d.filter_boundary_source,
            d.filter_boundary_license,
            d.district_area_sq_km,
            d.overlap_pct,
            d.shape_name,
            (d.boundary_id IS NOT NULL) AS has_boundary
        FROM regional.district_catalogue c
        LEFT JOIN regional.districts d
            ON d.district_name = c.district_name
        WHERE c.district_name = $1
        `,
        [districtName]
    );

    if (!rows.length) {
        throw new AppError(
            "District not found",
            404,
            "DISTRICT_NOT_FOUND"
        );
    }

    return rows[0];
}

async function listDistricts(query = {}) {
    validateQuery(query);

    return read(async client => {
        const { rows } = await client.query(`
            SELECT
                c.district_name,
                d.boundary_id,
                d.latitude,
                d.longitude,
                d.boundary_reference_year,

                (d.boundary_id IS NOT NULL)
                    AS has_boundary,

                EXISTS (
                    SELECT 1
                    FROM regional.groundwater_monthly g
                    WHERE g.district_name = c.district_name
                ) AS has_groundwater_data,

                EXISTS (
                    SELECT 1
                    FROM regional.climate_monthly w
                    WHERE w.district_name = c.district_name
                ) AS has_climate_data,

                EXISTS (
                    SELECT 1
                    FROM regional.groundwater_model_monthly m
                    WHERE m.district_name = c.district_name
                ) AS has_groundwater_model_data

            FROM regional.district_catalogue c
            LEFT JOIN regional.districts d
                ON d.district_name = c.district_name

            ORDER BY c.district_name
        `);

        const boundaryCount = rows.filter(
            district => district.has_boundary
        ).length;

        return {
            metadata: METADATA,
            count: rows.length,
            boundary_count: boundaryCount,
            missing_boundary_count:
                rows.length - boundaryCount,
            districts: rows
        };
    });
}

async function getBoundaries(query = {}) {
    validateQuery(query);

    return read(async client => {
        const { rows } = await client.query(`
            SELECT
                boundary_id,
                district_name,
                latitude,
                longitude,
                source,
                boundary_license,
                boundary_reference_year,
                filter_boundary_source,
                filter_boundary_license,
                district_area_sq_km,

                ST_AsGeoJSON(
                    ST_ForcePolygonCCW(geom),
                    15,
                    0
                )::json AS geometry

            FROM regional.districts
            ORDER BY district_name
        `);

        const { rows: missing } = await client.query(`
            SELECT c.district_name
            FROM regional.district_catalogue c
            LEFT JOIN regional.districts d
                ON d.district_name = c.district_name
            WHERE d.boundary_id IS NULL
            ORDER BY c.district_name
        `);

        const features = rows.map(row => {
            const {
                geometry,
                ...properties
            } = row;

            return {
                type: "Feature",
                id: row.boundary_id,
                geometry,
                properties
            };
        });

        return {
            metadata: METADATA,
            count: features.length,
            missing_districts: missing.map(
                row => row.district_name
            ),
            feature_collection: {
                type: "FeatureCollection",
                features
            }
        };
    });
}

async function fetchAvailability(client, districtName) {
    const { rows } = await client.query(
        `
        SELECT
            'groundwater_monthly' AS dataset,
            COUNT(*)::integer AS record_count,
            MIN(month)::text AS start_date,
            MAX(month)::text AS end_date
        FROM regional.groundwater_monthly
        WHERE district_name = $1

        UNION ALL

        SELECT
            'groundwater_well_monthly',
            COUNT(*)::integer,
            MIN(month)::text,
            MAX(month)::text
        FROM regional.groundwater_well_monthly
        WHERE district_name = $1

        UNION ALL

        SELECT
            'groundwater_model_monthly',
            COUNT(*)::integer,
            MIN(month)::text,
            MAX(month)::text
        FROM regional.groundwater_model_monthly
        WHERE district_name = $1

        UNION ALL

        SELECT
            'climate_daily',
            COUNT(*)::integer,
            MIN(date)::text,
            MAX(date)::text
        FROM regional.climate_daily
        WHERE district_name = $1

        UNION ALL

        SELECT
            'climate_monthly',
            COUNT(*)::integer,
            MIN(month)::text,
            MAX(month)::text
        FROM regional.climate_monthly
        WHERE district_name = $1

        UNION ALL

        SELECT
            'groundwater_predictions',
            COUNT(*)::integer,
            MIN(month)::text,
            MAX(month)::text
        FROM analytics.selected_groundwater_predictions
        WHERE district_name = $1

        UNION ALL

        SELECT
            'surface_water_daily',
            COUNT(*)::integer,
            MIN(o.date)::text,
            MAX(o.date)::text
        FROM regional.surface_water_daily o
        JOIN regional.surface_water_stations s
            ON s.station_code = o.station_code
        WHERE LOWER(TRIM(s.district)) = LOWER($1)

        UNION ALL

        SELECT
            'surface_water_hourly',
            COUNT(*)::integer,
            MIN(o.date)::text,
            MAX(o.date)::text
        FROM regional.surface_water_hourly o
        JOIN regional.surface_water_stations s
            ON s.station_code = o.station_code
        WHERE LOWER(TRIM(s.district)) = LOWER($1)
        `,
        [districtName]
    );

    return rows.map(row => ({
        ...row,
        available: row.record_count > 0,
        data_mode:
            row.dataset === "groundwater_predictions"
                ? "RETROSPECTIVE_FORECAST_EVALUATION"
                : row.dataset === "groundwater_model_monthly"
                    ? "PREPARED_HISTORICAL_DATA"
                    : "HISTORICAL_OBSERVATIONS"
    }));
}

async function fetchStations(client, districtName = null) {
    const { rows } = await client.query(
        `
        SELECT
            station_code,
            station_name,
            station_type,
            latitude,
            longitude,
            state,
            district,
            reservoir,
            is_synthetic
        FROM regional.surface_water_stations
        WHERE (
            $1::text IS NULL
            OR LOWER(TRIM(district)) = LOWER($1)
        )
        ORDER BY station_name, station_code
        `,
        [districtName]
    );

    return rows.map(row => {
        const validCoordinates =
            Number.isFinite(row.latitude) &&
            Number.isFinite(row.longitude) &&
            row.latitude >= -90 &&
            row.latitude <= 90 &&
            row.longitude >= -180 &&
            row.longitude <= 180;

        return {
            ...row,
            has_valid_coordinates: validCoordinates,
            geometry: validCoordinates
                ? {
                    type: "Point",
                    coordinates: [
                        row.longitude,
                        row.latitude
                    ]
                }
                : null
        };
    });
}

async function getAvailability(query = {}) {
    const { district_name } = validateQuery(query, {
        allowDistrict: true,
        requireDistrict: true
    });

    return read(async client => {
        const district = await requireDistrict(
            client,
            district_name
        );

        const datasets = await fetchAvailability(
            client,
            district_name
        );

        return {
            metadata: METADATA,
            district_name,
            has_boundary: district.has_boundary,
            datasets
        };
    });
}

async function getOverview(query = {}) {
    const { district_name } = validateQuery(query, {
        allowDistrict: true,
        requireDistrict: true
    });

    return read(async client => {
        const district = await requireDistrict(
            client,
            district_name
        );

        const datasets = await fetchAvailability(
            client,
            district_name
        );

        const stations = await fetchStations(
            client,
            district_name
        );

        const { rows: groundwater } = await client.query(
            `
            SELECT
                month::text AS month,
                mean_groundwater_depth_m,
                median_groundwater_depth_m,
                min_groundwater_depth_m,
                max_groundwater_depth_m,
                well_count,
                observation_count,
                source
            FROM regional.groundwater_monthly
            WHERE district_name = $1
            ORDER BY month DESC
            LIMIT 1
            `,
            [district_name]
        );

        const { rows: climate } = await client.query(
            `
            SELECT
                month::text AS month,
                temperature_mean_c,
                temperature_max_c,
                temperature_min_c,
                relative_humidity_pct,
                precipitation_total_mm,
                rainy_days,
                observed_days,
                coverage_pct,
                source
            FROM regional.climate_monthly
            WHERE district_name = $1
            ORDER BY month DESC
            LIMIT 1
            `,
            [district_name]
        );

        return {
            metadata: METADATA,
            district,
            latest_groundwater_observation:
                groundwater[0] || null,
            latest_climate_observation:
                climate[0] || null,
            station_count: stations.length,
            stations,
            datasets,
            limitations: {
                groundwater_depth_is_water_volume: false,
                live_observations_available: false,
                actual_pipeline_network_available: false,
                physical_control_enabled: false
            }
        };
    });
}

async function getStations(query = {}) {
    const filters = validateQuery(query, {
        allowDistrict: true
    });

    const districtName =
        filters.district_name || null;

    return read(async client => {
        if (districtName !== null) {
            await requireDistrict(client, districtName);
        }

        const stations = await fetchStations(
            client,
            districtName
        );

        return {
            metadata: METADATA,
            district_name: districtName,
            count: stations.length,
            stations
        };
    });
}

module.exports = {
    listDistricts,
    getBoundaries,
    getAvailability,
    getOverview,
    getStations
};
