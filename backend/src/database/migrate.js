const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const pool = require('../config/db');
async function main() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const {rows:[db]} = await client.query('SELECT current_database() AS name');
    if (db.name !== 'water_network_db') throw new Error('Unexpected database');
    await client.query('SELECT pg_advisory_xact_lock(218343)');
    await client.query('CREATE TABLE IF NOT EXISTS public.project_schema_migrations (version text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())');
    const versions = fs.readdirSync(path.join(__dirname, 'migrations')).filter(n => /^\d{3}_.+\.sql$/.test(n)).sort();
    for (const version of versions) {
    const sql = fs.readFileSync(path.join(__dirname, 'migrations', version), 'utf8');
    const checksum = crypto.createHash('sha256').update(sql).digest('hex');
    const prior = await client.query('SELECT checksum FROM public.project_schema_migrations WHERE version=$1',[version]);
    if (prior.rowCount) {
      if (prior.rows[0].checksum !== checksum) throw new Error('Applied migration checksum differs');
      console.log('Already applied:',version);
    } else {
      await client.query(sql);
      await client.query('INSERT INTO public.project_schema_migrations(version,checksum) VALUES ($1,$2)',[version,checksum]);
    }
    }
    const tables = await client.query("SELECT schemaname,tablename FROM pg_tables WHERE schemaname IN ('auth','regional','network','monitoring','analytics','operations','citizen') ORDER BY 1,2");
    if (!tables.rows.some(r => r.schemaname === 'network' && r.tablename === 'pumps')) throw new Error('Missing pumps table');
    console.table(tables.rows);
    await client.query('COMMIT');
    console.log('PASS: network migrations committed');
  } catch(e) { await client.query('ROLLBACK'); throw e; }
  finally {client.release();}
}
main().catch(e=>{console.error('Migration failed:',e.message);process.exitCode=1;}).finally(()=>pool.end());
