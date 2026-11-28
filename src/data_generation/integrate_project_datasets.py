"""Read-only dataset integrity audit and local manifest; no data duplication."""
import hashlib
import json
from pathlib import Path
import pandas as pd
from src.data_generation import generation_config as cfg

ROOT = cfg.ROOT_DIR
S = 'data/simulated/'
P = 'data/processed/'
V = S+'sensor_monitoring/virtual_sensors/'
C = S+'citizen_complaints/full/'


def main():
    manifest = {}
    checks = {}
    def check(name, condition):
        checks[name] = bool(condition)
        if not condition:
            raise ValueError('Validation failed: '+name)
    def read(name, path, count, key, refs=None, synthetic=True, keep=None):
        p = ROOT/path
        keys = set()
        rows = 0
        parts = []
        for d in pd.read_csv(p, chunksize=100000):
            rows += len(d)
            if synthetic:
                check(name+'_synthetic', d.is_synthetic.eq(True).all())
            if key:
                check(name+'_non_null_key', d[key].notna().all().all())
                k = set(d[key].itertuples(index=False, name=None))
                check(name+'_unique_key', len(k)==len(d) and not keys.intersection(k))
                keys.update(k)
            for col, allowed in (refs or {}).items():
                check(name+'_ref_'+col, d[col].isin(allowed).all())
            if 'split' in d and 'date' in d:
                dates = pd.to_datetime(d.date).dt.date
                check(name+'_chronology', d.split.eq(dates.map(cfg.split_for)).all())
            if keep is not None:
                parts.append(d[keep])
        check(name+'_count', rows==count)
        with p.open('rb') as f:
            sha = hashlib.file_digest(f,'sha256').hexdigest()
        manifest[name] = dict(path=path, rows=rows, bytes=p.stat().st_size, sha256=sha, is_synthetic=synthetic, key=key)
        print(name, rows, 'PASS', flush=True)
        return pd.concat(parts,ignore_index=True) if parts else None
    def ids(d,c): return set(d[c])
    nodes=read('nodes',P+'custom_network/consumer_junctions.csv',125,['node_id'],keep=['node_id','zone_id'])
    pipes=read('pipes',P+'custom_network/network_pipes.csv',217,['pipe_id'],keep=['pipe_id'])
    n=ids(nodes,'node_id'); z=ids(nodes,'zone_id'); p=ids(pipes,'pipe_id')
    read('attributes',S+'asset_attributes/pipeline_attributes.csv',217,['pipe_id'],{'pipe_id':p})
    read('demand_hourly',S+'water_demand/zone_demand_hourly.csv.gz',438360,['zone_id','timestamp_ist'],{'zone_id':z})
    read('demand_daily',S+'water_demand/zone_demand_daily.csv',18265,['zone_id','date'],{'zone_id':z})
    read('source_daily',S+'source_availability/source_availability_daily.csv',10959,['source_id','date'],{'source_id':set(cfg.SOURCE_ZONES)})
    read('pipeline_history',S+'failure_history/pipeline_daily_history.csv.gz',792701,['pipe_id','date'],{'pipe_id':p})
    events=read('failures',S+'failure_history/pipeline_failure_events.csv',1344,['event_id'],{'pipe_id':p},keep=['event_id','pipe_id'])
    work=read('maintenance',S+'failure_history/pipeline_maintenance_orders.csv',3490,['work_id'],{'pipe_id':p},keep=['work_id','pipe_id','event_id'])
    scenarios=read('scenarios',V+'scenario_manifest.csv',31,['scenario_id'],keep=['scenario_id','split','date'])
    sensors=read('sensors',V+'sensor_inventory.csv',350,['sensor_id'],keep=['sensor_id','asset_id','sensor_type'])
    check('pressure_assets',set(sensors.loc[sensors.sensor_type=='pressure','asset_id'])==n)
    check('pipeline_flow_assets',p.issubset(set(sensors.asset_id)))
    sr=ids(scenarios,'scenario_id'); si=ids(sensors,'sensor_id')
    # Stream paired files in their original order: avoids storing millions of keys.
    paths=[V+'sensor_observations.csv.gz',V+'sensor_reference_labels.csv.gz']
    from itertools import zip_longest
    total=0; counts={}; last=None; seen=set()
    key=['scenario_id','sensor_id','timestamp_ist']
    dates=scenarios.set_index('scenario_id').date.to_dict()
    for a,b in zip_longest(*(pd.read_csv(ROOT/x,chunksize=100800) for x in paths)):
        check('paired_chunks',a is not None and b is not None)
        check('paired_sensor_keys',a[key].equals(b[key]))
        check('sensor_synthetic',a.is_synthetic.eq(True).all() and b.is_synthetic.eq(True).all())
        check('sensor_references',a.scenario_id.isin(sr).all() and a.sensor_id.isin(si).all())
        check('sensor_chunk_unique',not a.duplicated(key).any())
        # One complete case per chunk, with exactly the expected daily grid.
        check('one_case_per_chunk',len(a)==100800 and a.scenario_id.nunique()==1)
        case=a.scenario_id.iloc[0]
        check('case_not_repeated',case not in seen); seen.add(case)
        expected=set(pd.date_range(dates[case],periods=288,freq='5min',tz=cfg.TIME_ZONE))
        check('sensor_time_grid',set(pd.to_datetime(a.timestamp_ist))==expected and a.sensor_id.value_counts().eq(288).all() and a.sensor_id.nunique()==350)
        check('missing_measurement_labels',a.observed_value.isna().equals(b.sensor_fault.isin(['missing','communication_outage'])))
        total+=len(a)
        for k,v in b.sensor_fault.value_counts().items(): counts[k]=counts.get(k,0)+int(v)
    check('sensor_total',total==3124800 and seen==sr)
    for path in paths:
        with (ROOT/path).open('rb') as f: sha=hashlib.file_digest(f,'sha256').hexdigest()
        manifest[Path(path).name]=dict(path=path,rows=total,sha256=sha,bytes=(ROOT/path).stat().st_size,is_synthetic=True,key=key)
    faults=read('fault_events',V+'sensor_fault_events.csv',6570,['scenario_id','sensor_id','start_ist'],{'scenario_id':sr,'sensor_id':si},keep=['fault_type','sample_count'])
    check('fault_counts',faults.groupby('fault_type').sample_count.sum().to_dict()=={k:v for k,v in counts.items() if k!='none'})
    citizens=read('citizens',C+'synthetic_citizens.csv',125,['citizen_id'],{'node_id':n,'zone_id':z},keep=['citizen_id','node_id','zone_id'])
    complaints=read('complaints',C+'citizen_complaints.csv',723,['complaint_id'],{'citizen_id':ids(citizens,'citizen_id'),'node_id':n,'zone_id':z,'scenario_id':sr},keep=['complaint_id','citizen_id','node_id','zone_id','scenario_id','split','status','event_id','pipe_id'])
    check('complaint_split',complaints.split.eq(complaints.scenario_id.map(scenarios.set_index('scenario_id').split)).all())
    for col in ['node_id','zone_id']:
        check('citizen_location_'+col,complaints[col].eq(complaints.citizen_id.map(citizens.set_index('citizen_id')[col])).all())
    cr=ids(complaints,'complaint_id')
    h=read('complaint_history',C+'complaint_status_history.csv',2562,['complaint_id','sequence'],{'complaint_id':cr},keep=['complaint_id','sequence','status','timestamp_ist'])
    check('final_status',h.sort_values('sequence').groupby('complaint_id').status.last().sort_index().equals(complaints.set_index('complaint_id').status.sort_index()))
    read('complaint_links',C+'complaint_maintenance_links.csv',8,['complaint_id','work_id'],{'complaint_id':cr,'work_id':ids(work,'work_id'),'event_id':ids(events,'event_id')})
    regional={}
    for name,path in {'groundwater':P+'forecasting/groundwater_model_monthly.csv','climate':P+'climate/nasa_power_daily.csv','surface_water':P+'surface_water/surface_water_daily.csv','district_gis':P+'geoboundaries/telangana_districts.geojson'}.items():
        f=ROOT/path
        check('regional_exists_'+name,f.is_file())
        with f.open('rb') as stream: sha=hashlib.file_digest(stream,'sha256').hexdigest()
        regional[name]=dict(path=path,sha256=sha,scope='Telangana regional context',public_release_approved=False)
    out=ROOT/'data/processed/project_integration'; out.mkdir(parents=True,exist_ok=True)
    result=dict(datasets=manifest,regional_context=regional,checks=checks,passed=True,real_world_validation=False,notes='Local audit of frozen dataset counts and selected relationships, not exhaustive validation. Regional source permissions require separate review. Synthetic network coordinates are not geographic household locations. Reference labels and future workflow information excluded from predictive features. No data copied or uploaded.')
    (out/'dataset_manifest.json').write_text(json.dumps(result,indent=2),encoding='utf-8')
    print(json.dumps(dict(datasets=len(manifest),regional_sources=len(regional),checks_passed=sum(checks.values()),sensor_rows=total,output=str(out/'dataset_manifest.json')),indent=2))

if __name__=='__main__': main()
