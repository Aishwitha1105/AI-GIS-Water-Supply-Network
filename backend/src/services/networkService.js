const pool = require("../config/db");
const AppError = require("../utils/AppError");
const { validateId, validateQuery } = require("../utils/networkValidation");

// All spatial coordinates remain in the original local Cartesian system.
// These geometry objects are not RFC 7946 geographic GeoJSON.
const metadata = n => ({ ...n, srid: 0, coordinate_units: "metres", geographic: false, live_monitoring: false });

async function read(work) {
    const client = await pool.connect();
    try {
        await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
        const result = await work(client);
        await client.query("COMMIT");
        return result;
    } catch (error) {
        try { await client.query("ROLLBACK"); } catch { /* preserve original error */ }
        throw error;
    } finally { client.release(); }
}

async function requireNetwork(client, id) {
    const { rows } = await client.query(
        "SELECT network_id, coordinate_system, is_synthetic FROM network.networks WHERE network_id = $1", [id]);
    if (!rows.length) throw new AppError("Network not found", 404, "NETWORK_NOT_FOUND");
    if (!rows[0].is_synthetic || rows[0].coordinate_system !== "Local Cartesian metres") {
        throw new AppError("Unsupported network coordinate system", 409, "UNSUPPORTED_COORDINATE_SYSTEM");
    }
    return metadata(rows[0]);
}

// SQL identifiers and expressions below are fixed source constants, never user input.
const layers = Object.freeze({
    zones: { sql: `SELECT z.zone_id, z.zone_name, z.land_use, z.population FROM network.zones z`, alias: "z", order: "zone_id", filters: ["zone_id"] },
    nodes: { sql: `SELECT n.node_id, n.zone_id, n.node_type, n.elevation_m, n.population, n.base_demand_lps,
        ST_AsGeoJSON(n.geom, 15, 0)::json AS geometry FROM network.nodes n`, alias: "n", order: "node_id", filters: ["zone_id", "node_type"], geometry: "stored_node" },
    pipes: { sql: `SELECT p.pipe_id, p.start_node_id, p.end_node_id, p.zone_id, p.pipe_class, p.length_m, p.diameter_m, p.roughness, p.initial_status,
        ST_AsGeoJSON(p.geom, 15, 0)::json AS geometry FROM network.pipes p`, alias: "p", order: "pipe_id", filters: ["zone_id", "pipe_class"], geometry: "stored_pipe" },
    pumps: { sql: `SELECT p.pump_id, p.start_node_id, p.end_node_id, p.initial_status, p.base_speed,
        ST_AsGeoJSON(ST_MakeLine(a.geom,b.geom), 15, 0)::json AS geometry FROM network.pumps p
        JOIN network.nodes a ON a.network_id=p.network_id AND a.node_id=p.start_node_id
        JOIN network.nodes b ON b.network_id=p.network_id AND b.node_id=p.end_node_id`, alias: "p", order: "pump_id", filters: [], geometry: "derived_straight_connection" },
    tanks: { sql: `SELECT t.tank_id, t.zone_id, t.diameter_m, t.bottom_elevation_m, t.minimum_level_m, t.maximum_level_m, t.initial_level_m, t.usable_capacity_m3,
        ST_AsGeoJSON(n.geom, 15, 0)::json AS geometry FROM network.tanks t
        JOIN network.nodes n ON n.network_id=t.network_id AND n.node_id=t.tank_id`, alias: "t", order: "tank_id", filters: ["zone_id"], geometry: "associated_node" },
    sources: { sql: `SELECT s.source_id, s.reservoir_id, s.supply_node_id, s.pump_id, s.base_head_m,
        ST_AsGeoJSON(n.geom, 15, 0)::json AS geometry FROM network.sources s
        JOIN network.nodes n ON n.network_id=s.network_id AND n.node_id=s.reservoir_id`, alias: "s", order: "source_id", filters: [], geometry: "associated_reservoir" },
    interzone_connections: { sql: `SELECT c.connection_id, c.zone_a, c.zone_b,
        ST_AsGeoJSON(p.geom, 15, 0)::json AS geometry FROM network.interzone_connections c
        JOIN network.pipes p ON p.network_id=c.network_id AND p.pipe_id=c.connection_id`, alias: "c", order: "connection_id", filters: [], geometry: "associated_pipe" }
});

async function fetchLayer(client, id, key, filters) {
    const spec = layers[key];
    const params = [id];
    const conditions = [`${spec.alias}.network_id = $1`];
    for (const field of spec.filters) {
        if (Object.hasOwn(filters, field)) {
            params.push(filters[field]);
            conditions.push(`${spec.alias}.${field} = $${params.length}`);
        }
    }
    const { rows } = await client.query(`${spec.sql} WHERE ${conditions.join(" AND ")} ORDER BY ${spec.alias}.${spec.order}`, params);
    return { count: rows.length, geometry_source: spec.geometry || null, records: rows };
}

function layerMethod(key) {
    return async (networkId, query = {}) => {
        const id = validateId(networkId);
        const filters = validateQuery(query, layers[key].filters);
        return read(async client => ({ network: await requireNetwork(client, id), ...await fetchLayer(client, id, key, filters) }));
    };
}

async function listNetworks(query = {}) {
    validateQuery(query);
    return read(async client => {
        const { rows } = await client.query("SELECT network_id, coordinate_system, is_synthetic FROM network.networks ORDER BY network_id");
        return { networks: rows, count: rows.length };
    });
}

async function getOverview(networkId, query = {}) {
    const id = validateId(networkId);
    validateQuery(query);
    return read(async client => {
        const network = await requireNetwork(client, id);
        const counts = {};
        for (const key of Object.keys(layers)) {
            const { rows } = await client.query(`SELECT COUNT(*)::integer AS count FROM network.${key} WHERE network_id = $1`, [id]);
            counts[key] = rows[0].count;
        }
        const { rows } = await client.query(`SELECT MIN(ST_X(geom)) AS min_x, MIN(ST_Y(geom)) AS min_y,
            MAX(ST_X(geom)) AS max_x, MAX(ST_Y(geom)) AS max_y FROM network.nodes WHERE network_id = $1`, [id]);
        return { network, counts, node_extent: rows[0] };
    });
}

async function getNetworkMap(networkId, query = {}) {
    const id = validateId(networkId);
    validateQuery(query);
    return read(async client => {
        const network = await requireNetwork(client, id);
        const result = {};
        for (const key of Object.keys(layers)) result[key] = await fetchLayer(client, id, key, {});
        return { network, layers: result };
    });
}

module.exports = { listNetworks, getOverview, getNetworkMap,
    getZones: layerMethod("zones"), getNodes: layerMethod("nodes"), getPipes: layerMethod("pipes"),
    getPumps: layerMethod("pumps"), getTanks: layerMethod("tanks"), getSources: layerMethod("sources"),
    getInterzoneConnections: layerMethod("interzone_connections") };
