const pool=require('../config/db');
const readline=require('node:readline');
const columns={"district_catalogue": ["district_name"], "districts": ["boundary_id", "district_name", "geom", "source", "latitude", "longitude", "boundary_license", "boundary_reference_year", "filter_boundary_source", "filter_boundary_license", "district_area_sq_km", "overlap_pct", "shape_name"], "groundwater_monthly": ["district_name", "month", "mean_groundwater_depth_m", "median_groundwater_depth_m", "min_groundwater_depth_m", "max_groundwater_depth_m", "std_groundwater_depth_m", "well_count", "observation_count", "source"], "groundwater_well_monthly": ["district_name", "well_id", "month", "groundwater_depth_m", "observation_count", "negative_depth_flag", "exceeds_well_depth_flag"], "groundwater_model_monthly": ["district_name", "month", "groundwater_depth_m", "well_count"], "climate_daily": ["boundary_id", "district_name", "date", "temperature_mean_c", "temperature_max_c", "temperature_min_c", "relative_humidity_pct", "precipitation_mm", "latitude", "longitude", "source", "time_standard", "climate_grid_latitude", "climate_grid_longitude", "spatial_method"], "climate_monthly": ["boundary_id", "district_name", "month", "temperature_mean_c", "temperature_max_c", "temperature_min_c", "relative_humidity_pct", "precipitation_total_mm", "rainy_days", "observed_days", "climate_grid_latitude", "climate_grid_longitude", "expected_days", "coverage_pct", "source"], "surface_water_stations": ["station_code", "station_name", "station_type", "latitude", "longitude", "state", "district", "reservoir", "is_synthetic"], "surface_water_daily": ["station_code", "data_type", "description", "parameter_type", "unit", "measurement_kind", "unit_si", "date", "mean_value", "min_value", "max_value", "observed_hours", "coverage_fraction", "is_synthetic"], "surface_water_hourly": ["station_code", "data_type", "description", "parameter_type", "unit", "timestamp", "measurement_kind", "original_value", "value_si", "unit_si", "date", "is_synthetic", "year"]};
async function main(){
 const client=await pool.connect();
 try{
 await client.query('BEGIN');
 if((await client.query('SELECT current_database() AS name')).rows[0].name!=='water_network_db') throw Error('Wrong database');
 await client.query('SELECT pg_advisory_xact_lock(218343)');
 const counts={};
 for(const table of Object.keys(columns)){
 if((await client.query(`SELECT EXISTS(SELECT 1 FROM regional.${table}) AS occupied`)).rows[0].occupied) throw Error('Existing regional data: '+table);
 counts[table]=0;
 }
 let complete=false;
 for await(const line of readline.createInterface({input:process.stdin,crlfDelay:Infinity})){
 if(complete) throw Error('Unexpected input after completion');
 const msg=JSON.parse(line); if(msg.complete===true){complete=true;continue;}
 const table=msg.table; if(!Object.hasOwn(columns,table)) throw Error('Unknown table');
 const cols=columns[table]; const values=[];
 const tuples=msg.rows.map(row=>{if(row.length!==cols.length) throw Error('Wrong row width');return '('+row.map((v,i)=>{values.push(v);const param='$'+values.length;return table==='districts'&&i===2?`public.ST_Multi(public.ST_GeomFromText(${param},4326))`:param;}).join(',')+')';});
 if(tuples.length) await client.query(`INSERT INTO regional.${table} (${cols.map(c=>'"'+c+'"').join(',')}) VALUES ${tuples.join(',')}`,values);
 counts[table]+=msg.rows.length;
 }
 if(!complete) throw Error('Incomplete input');
 for(const [table,count] of Object.entries(counts)){
 const actual=Number((await client.query(`SELECT count(*) FROM regional.${table}`)).rows[0].count); if(!count||actual!==count) throw Error('Count mismatch '+table);
 }
 console.table(counts); await client.query('COMMIT'); console.log('PASS: regional data import committed');
 }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
}
main().catch(e=>{console.error('Regional import failed:',e.message);process.exitCode=1;process.stdin.destroy();}).finally(()=>pool.end());