const fs = require('node:fs');
const pool = require('../config/db');
const specs = {
 networks:'network_id coordinate_system is_synthetic',
 zones:'network_id zone_id zone_name land_use population',
 nodes:'network_id node_id zone_id node_type geom elevation_m population base_demand_lps',
 pipes:'network_id pipe_id start_node_id end_node_id zone_id pipe_class length_m diameter_m roughness initial_status geom',
 pumps:'network_id pump_id start_node_id end_node_id initial_status base_speed',
 sources:'network_id source_id reservoir_id supply_node_id pump_id base_head_m',
 tanks:'network_id tank_id zone_id diameter_m bottom_elevation_m minimum_level_m maximum_level_m initial_level_m usable_capacity_m3',
 interzone_connections:'network_id connection_id zone_a zone_b'
};
async function main(){
 const data=JSON.parse(fs.readFileSync(0,'utf8'));
 const id='custom_network_v1';
 const expected=[1,5,136,217,3,3,5,7];
 const c=await pool.connect();
 try {
  await c.query('BEGIN');
  if((await c.query('SELECT current_database() AS name')).rows[0].name!=='water_network_db') throw Error('Unexpected database');
  await c.query('SELECT pg_advisory_xact_lock(218343)');
  const prior=await c.query('SELECT 1 FROM network.networks WHERE network_id=$1',[id]);
  if(prior.rowCount) throw Error('Network already exists; refusing to overwrite. Existing records unchanged.');
  let index=0;
  for(const [table, spec] of Object.entries(specs)){
   const cols=spec.split(' '), rows=data[table];
   if(rows.length!==expected[index++] || rows.some(r=>r.length!==cols.length||r[0]!==id)) throw Error('Invalid payload '+table);
   const values=cols.map((col,i)=>col==='geom'?`public.ST_GeomFromText($${i+1},0)`:`$${i+1}`).join(',');
   for(const row of rows) await c.query(`INSERT INTO network.${table} (${cols.join(',')}) VALUES (${values})`,row);
  }
  const counts=[]; index=0;
  for(const table of Object.keys(specs)){
   const count=Number((await c.query(`SELECT count(*) AS n FROM network.${table} WHERE network_id=$1`,[id])).rows[0].n);
   if(count!==expected[index++]) throw Error('Count mismatch '+table);
   counts.push({table,count});
  }
  const stats=(await c.query('SELECT sum(population) AS population,sum(base_demand_lps) AS demand,count(*) FILTER (WHERE node_type=\'consumer\') AS consumers FROM network.nodes WHERE network_id=$1',[id])).rows[0];
  if(Number(stats.population)!==74000||Number(stats.consumers)!==125||Math.abs(Number(stats.demand)-115.625)>.001) throw Error('Population or demand mismatch');
  const invalid=(await c.query('SELECT count(*) AS n FROM network.pipes p JOIN network.nodes a ON (a.network_id,a.node_id)=(p.network_id,p.start_node_id) JOIN network.nodes b ON (b.network_id,b.node_id)=(p.network_id,p.end_node_id) WHERE p.network_id=$1 AND (NOT public.ST_IsValid(p.geom) OR NOT public.ST_Equals(public.ST_StartPoint(p.geom),a.geom) OR NOT public.ST_Equals(public.ST_EndPoint(p.geom),b.geom))',[id])).rows[0];
  if(Number(invalid.n)!==0) throw Error('Invalid pipe geometry');
  await c.query('COMMIT'); console.table(counts); console.table([stats]); console.log('PASS: synthetic network import committed');
 } catch(e){await c.query('ROLLBACK');throw e;} finally{c.release();}
}
main().catch(e=>{console.error('Import failed:',e.message);process.exitCode=1;}).finally(()=>pool.end());
