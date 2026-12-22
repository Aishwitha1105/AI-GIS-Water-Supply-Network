"use strict";
// Local CLI only. Receives a prepared JSON payload from the Python validator.
const fs = require("node:fs");
const crypto = require("node:crypto");

const SNAPSHOT = "climate_research_v1";
const SPECS = Object.freeze({
    climate_research_snapshots: [1, "snapshot_id source_sha256 source_manifest"],
    climate_research_enso: [420, "snapshot_id month season oni_c oni_condition oni_lag_3m oni_lag_6m oni_lag_12m"],
    climate_research_experiments: [2, "snapshot_id experiment_id district_count model_count"],
    climate_research_models: [10, "snapshot_id experiment_id model_key model_family feature_names artifact_sha256"],
    climate_research_samples: [2340, "snapshot_id experiment_id district_name month split actual_depth_m"],
    climate_research_predictions: [11664, "snapshot_id experiment_id district_name month model_key predicted_depth_m"],
    climate_research_feature_importance: [202, "snapshot_id experiment_id model_key feature_name importance"],
});
const CHUNK = 500;
const MAX_BYTES = 8 * 1024 * 1024;
function requireCondition(ok, message) {
    if (!ok) throw new Error(message);
}
function close(a, b) {
    return Number.isFinite(a) && Number.isFinite(b) &&
        Math.abs(a - b) <= Math.max(1e-7, 1e-6 * Math.abs(b));
}
function validatePayload(payload) {
    requireCondition(payload && payload.snapshot_id === SNAPSHOT && payload.tables &&
        Object.keys(payload.tables).sort().join() === Object.keys(SPECS).sort().join(), "Unknown snapshot or tables");
    for (const [table, [count, columns]] of Object.entries(SPECS)) {
        const rows = payload.tables[table];
        requireCondition(Array.isArray(rows) && rows.length === count, "Count mismatch: " + table);
        for (const row of rows) {
            requireCondition(Array.isArray(row) && row.length === columns.split(" ").length &&
                row[0] === SNAPSHOT, "Invalid row for " + table);
        }
    }
    const [, hash, manifest] = payload.tables.climate_research_snapshots[0];
    requireCondition(manifest && typeof manifest === "object" && !Array.isArray(manifest), "Invalid manifest");
    const names = Object.keys(manifest).sort();
    requireCondition(names.length === 19 && names.every(name => /^[a-zA-Z0-9_./-]+$/.test(name) &&
        !name.startsWith("/") && !name.split("/").includes("..") && /^[0-9a-f]{64}$/.test(manifest[name])),
        "Invalid source manifest");
    const computed = crypto.createHash("sha256").update(names.map(n => n + "\t" + manifest[n] + "\n").join("")).digest("hex");
    requireCondition(computed === hash, "Manifest fingerprint mismatch");
    const rows = payload.expected_pooled;
    requireCondition(Array.isArray(rows) && rows.length === 20, "Invalid expected pooled rows");
    const keys = new Set();
    for (const r of rows) {
        requireCondition(Array.isArray(r) && r.length === 7 && r.slice(0,3).every(x=>typeof x==="string") &&
            ["validation","test"].includes(r[2]) && Number.isInteger(r[3]) && r[3]>0 &&
            r.slice(4).every(Number.isFinite), "Malformed expected pooled metric");
        const key = JSON.stringify(r.slice(0,3));
        requireCondition(!keys.has(key), "Duplicate expected pooled metric");
        keys.add(key);
    }
}
async function insertRows(client, table, columns, rows) {
    const cols = columns.split(" ");
    for (let start=0; start<rows.length; start+=CHUNK) {
        const values = [];
        const tuples = rows.slice(start,start+CHUNK).map(row => "(" + row.map((v,i)=>{
            // pg arrays are not automatically JSON encoded, so explicitly encode JSON columns.
            values.push(["source_manifest","feature_names"].includes(cols[i]) && v !== null ? JSON.stringify(v) : v);
            return "$"+values.length;
        }).join(",") + ")");
        await client.query(`INSERT INTO analytics.${table} (${cols.join(",")}) VALUES ${tuples.join(",")}`, values);
    }
}
async function importPayload(pool, payload) {
    validatePayload(payload);
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        await client.query("SET LOCAL statement_timeout = '60000ms'");
        const db = await client.query("SELECT current_database() AS name");
        requireCondition(db.rows[0].name === "water_network_db", "Unexpected database");
        await client.query("SELECT pg_advisory_xact_lock(218343)");
        const existing = await client.query("SELECT 1 FROM analytics.climate_research_snapshots WHERE snapshot_id=$1", [SNAPSHOT]);
        requireCondition(existing.rowCount === 0, "Snapshot already exists; refusing to overwrite existing research");
        for (const [table,[count,columns]] of Object.entries(SPECS)) {
            await insertRows(client, table, columns, payload.tables[table]);
            const check = await client.query(`SELECT count(*)::int AS n FROM analytics.${table} WHERE snapshot_id=$1`, [SNAPSHOT]);
            requireCondition(check.rows[0].n === count, "Database count mismatch: " + table);
            console.log("PASS:", table, count);
        }
        const actual = await client.query(`
            SELECT experiment_id, model_key, split, sample_count, mae_m, rmse_m, r2
            FROM analytics.climate_research_metrics
            WHERE snapshot_id=$1 AND scope='pooled'
        `,[SNAPSHOT]);
        requireCondition(actual.rowCount === 20, "Expected 20 recalculated pooled rows");
        const expected = new Map(payload.expected_pooled.map(r=>[JSON.stringify(r.slice(0,3)),r]));
        for (const r of actual.rows) {
            const k = JSON.stringify([r.experiment_id,r.model_key,r.split]);
            const e = expected.get(k);
            requireCondition(e && r.sample_count === e[3] &&
                close(r.mae_m,e[4]) && close(r.rmse_m,e[5]) && close(r.r2,e[6]),
                "Database metric reconciliation failed: "+k);
            expected.delete(k);
        }
        requireCondition(expected.size === 0,"Missing pooled metric");
        console.log("PASS: all 20 pooled metric rows independently recalculated in PostgreSQL");
        // The per-district grid is 2 periods * (32*6 + 33*4).
        const district = await client.query(`
            SELECT count(*)::int AS n FROM analytics.climate_research_metrics
            WHERE snapshot_id=$1 AND scope='district'
        `,[SNAPSHOT]);
        requireCondition(district.rows[0].n===648,"District metric grid mismatch");
        await client.query("COMMIT");
        console.log("PASS: immutable research snapshot committed:", SNAPSHOT);
    } catch (error) {
        try { await client.query("ROLLBACK"); } catch {}
        throw error;
    } finally {
        client.release();
    }
}
async function main() {
    const data = fs.readFileSync(0);
    requireCondition(data.length > 0 && data.length <= MAX_BYTES, "Invalid payload size");
    const payload = JSON.parse(data.toString("utf8"));
    const pool = require("../config/db");
    try { await importPayload(pool,payload); } finally { await pool.end(); }
}
if (require.main === module) {
    main().catch(error=>{console.error("Climate import failed:",error.message);process.exitCode=1;});
}
module.exports = {validatePayload,importPayload};