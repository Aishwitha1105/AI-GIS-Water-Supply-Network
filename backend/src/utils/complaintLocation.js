const AppError = require("./AppError");

function districtName(value) {
    if (typeof value !== "string" || value !== value.trim() || !value.length || value.length > 120 ||
        /[\u0000-\u001f\u007f]/.test(value)) {
        throw new AppError("Invalid service district", 400, "INVALID_EVIDENCE_REQUEST");
    }
    return value;
}

// Exact stored district geometry, not the simplified display boundary.
async function verifyComplaintLocation(client, district, latitude, longitude) {
    if (latitude == null && longitude == null) return;
    districtName(district);
    if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
        !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
        throw new AppError("Invalid complaint coordinates", 400, "INVALID_COMPLAINT_LOCATION");
    }
    const { rows } = await client.query(`
        SELECT EXISTS (
            SELECT 1 FROM regional.districts d
            WHERE d.district_name=$1 AND d.geom IS NOT NULL
            AND NOT ST_IsEmpty(d.geom) AND ST_IsValid(d.geom)
        ) AS available,
        EXISTS (
            SELECT 1 FROM regional.districts d
            WHERE d.district_name=$1 AND d.geom IS NOT NULL
            AND NOT ST_IsEmpty(d.geom) AND ST_IsValid(d.geom)
            AND ST_Covers(ST_Transform(d.geom,4326),
                ST_SetSRID(ST_MakePoint($3,$2),4326))
        ) AS covered
    `, [district, latitude, longitude]);
    if (!rows[0].available) {
        throw new AppError("No verified district boundary is available; submit without a map point", 400, "DISTRICT_BOUNDARY_UNAVAILABLE");
    }
    if (!rows[0].covered) {
        throw new AppError("The selected point is outside the service district", 400, "LOCATION_OUTSIDE_DISTRICT");
    }
}

async function getDistrictBoundary(client, district) {
    const { rows } = await client.query(`
        SELECT c.district_name,
            d.source, d.boundary_license,
            CASE WHEN d.geom IS NOT NULL AND NOT ST_IsEmpty(d.geom) AND ST_IsValid(d.geom)
                THEN ST_AsGeoJSON(ST_SimplifyPreserveTopology(ST_Transform(d.geom,4326),0.00015),6,0)::json
                ELSE NULL END AS geometry
        FROM regional.district_catalogue c
        LEFT JOIN regional.districts d ON d.district_name=c.district_name
        WHERE c.district_name=$1
    `, [districtName(district)]);
    if (!rows.length) throw new AppError("Unknown service district", 404, "DISTRICT_NOT_FOUND");
    const usable = rows.filter(row => row.geometry !== null);
    // The existing regional catalogue has one boundary per district.
    // Reject an ambiguous source rather than silently picking one.
    if (usable.length > 1) throw new AppError("District boundary is ambiguous", 500, "DISTRICT_BOUNDARY_ERROR");
    const row = usable[0];
    return { district_name: district, available: Boolean(row), geometry: row?.geometry ?? null,
        source: row?.source ?? null, boundary_license: row?.boundary_license ?? null };
}

module.exports = { districtName, verifyComplaintLocation, getDistrictBoundary };