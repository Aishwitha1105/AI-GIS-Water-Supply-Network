"""Build synthetic monitoring recommendations from frozen test predictions."""
from pathlib import Path
import json
import pandas as pd
import numpy as np
ROOT = Path(__file__).resolve().parents[2]
BASE = ROOT/'data/processed/sensor_anomaly'
RAW = ROOT/'data/simulated/sensor_monitoring/virtual_sensors'
KEY = ['scenario_id','sensor_id','timestamp_ist']
ACTIONS = {'none':'Continue routine monitoring','spike':'Verify abnormal measurement','drift':'Inspect sensor calibration','stuck':'Inspect sensor functionality','unavailable':'Check equipment and connectivity'}
def require(ok, msg):
    if not ok: raise ValueError(msg)
def main():
    manifest = pd.read_csv(RAW/'scenario_manifest.csv')
    cases = manifest.loc[manifest.split.eq('test'),'scenario_id'].tolist()
    require(len(cases)==len(set(cases))==10,'Expected ten test cases')
    inventory = pd.read_csv(RAW/'sensor_inventory.csv')[['sensor_id','asset_id','sensor_type']]
    require(len(inventory)==350 and inventory.sensor_id.is_unique,'Inventory mismatch')
    out = BASE/'integrated_monitoring'; out.mkdir(parents=True,exist_ok=True)
    zones=[]; incidents=[]; total=0; pressure_total=0; flagged=0
    for case in cases:
        d=pd.read_csv(BASE/'training'/f'{case}_predictions.csv.gz',usecols=KEY+['sensor_type','observed_value','predicted_state','is_synthetic'])
        p=pd.read_csv(BASE/'hydraulic_assessment'/f'{case}_pressure_assessment.csv.gz')
        require(len(d)==100800 and len(p)==36000,'Row count mismatch')
        for x in (d,p):
            require(x.scenario_id.eq(case).all() and x.is_synthetic.eq(True).all() and not x.duplicated(KEY).any(),'Invalid keys or provenance')
            x['timestamp_ist']=pd.to_datetime(x.timestamp_ist,utc=True).dt.tz_convert('Asia/Kolkata')
        d=d.merge(inventory,on=['sensor_id','sensor_type'],validate='many_to_one')
        require(len(d)==100800 and d.sensor_id.nunique()==350 and d.predicted_state.isin(ACTIONS).all(),'Invalid inventory or state')
        require(d.observed_value.isna().eq(d.predicted_state.eq('unavailable')).all(),'Availability mismatch')
        d=d.merge(p[KEY+['node_id','zone_id','pressure_state','observed_value','predicted_state']].rename(columns={'observed_value':'pressure_value_check','predicted_state':'pressure_prediction_check'}),on=KEY,how='left',validate='one_to_one')
        pressure=d.sensor_type.eq('pressure')
        require(pressure.sum()==36000 and d.pressure_state.notna().eq(pressure).all(),'Pressure join mismatch')
        require(d.loc[pressure,'predicted_state'].eq(d.loc[pressure,'pressure_prediction_check']).all() and np.allclose(d.loc[pressure,'observed_value'],d.loc[pressure,'pressure_value_check'],equal_nan=True),'Pressure evidence mismatch')
        d=d.drop(columns=['pressure_value_check','pressure_prediction_check'])
        d['sensor_alert']=d.predicted_state.ne('none')
        d['observed_low']=pressure & d.observed_value.lt(25)
        d['screened_low']=d.observed_low & ~d.sensor_alert
        d['uncertain_low']=d.observed_low & d.sensor_alert
        d['human_review_required']=d.sensor_alert | d.observed_low
        d['physical_control_executed']=False
        d['recommended_action']=d.predicted_state.map(ACTIONS)
        d.loc[d.screened_low,'recommended_action']='Investigate supply conditions'
        d.loc[d.uncertain_low,'recommended_action']='Verify sensor and investigate supply conditions'
        q=d.loc[pressure].copy(); q['unavailable']=q.predicted_state.eq('unavailable'); q['available']=~q.unavailable
        z=q.groupby(['scenario_id','zone_id','timestamp_ist'],as_index=False).agg(sensor_count=('sensor_id','size'),available_count=('available','sum'),unavailable_count=('unavailable','sum'),sensor_alert_count=('sensor_alert','sum'),screened_low_count=('screened_low','sum'),uncertain_low_count=('uncertain_low','sum'))
        require(len(z)==1440 and z.sensor_count.eq(25).all() and set(z.zone_id)==set('ABCDE'),'Zone coverage mismatch')
        z['human_review_required']=z.sensor_alert_count.gt(0)|z.screened_low_count.gt(0)|z.uncertain_low_count.gt(0)
        z['is_synthetic']=True; z['physical_control_executed']=False
        zones.append(z)
        a=d.loc[d.sensor_alert].sort_values(['sensor_id','timestamp_ist']).copy()
        start=a.sensor_id.ne(a.sensor_id.shift())|a.predicted_state.ne(a.predicted_state.shift())|a.timestamp_ist.diff().ne(pd.Timedelta(minutes=5))
        a['incident_group']=start.cumsum()
        inc=a.groupby('incident_group',as_index=False).agg(scenario_id=('scenario_id','first'),sensor_id=('sensor_id','first'),asset_id=('asset_id','first'),predicted_state=('predicted_state','first'),start_ist=('timestamp_ist','min'),last_alert_ist=('timestamp_ist','max'),sample_count=('sensor_id','size'),any_observed_low=('observed_low','max'))
        inc['human_review_required']=True; inc['is_synthetic']=True; inc['physical_control_executed']=False
        incidents.append(inc.drop(columns='incident_group'))
        require(inc.sample_count.sum()==len(a),'Incident accounting mismatch')
        d.to_csv(out/f'{case}_monitoring.csv.gz',index=False)
        total+=len(d); pressure_total+=int(pressure.sum()); flagged+=len(a)
        print('Integrated:',case,len(d), 'sensor alert incidents:',len(inc),flush=True)
    z=pd.concat(zones,ignore_index=True); i=pd.concat(incidents,ignore_index=True)
    require(total==1008000 and pressure_total==360000 and len(z)==14400 and i.sample_count.sum()==flagged,'Final coverage mismatch')
    z.to_csv(out/'zone_monitoring_status.csv',index=False); i.to_csv(out/'monitoring_incidents.csv',index=False)
    summary=dict(sensor_rows=total,pressure_rows=pressure_total,zone_rows=len(z),sensor_alert_samples=flagged,sensor_alert_incidents=len(i),screened_low_samples=int(z.screened_low_count.sum()),uncertain_low_samples=int(z.uncertain_low_count.sum()),unavailable_pressure_samples=int(z.unavailable_count.sum()),is_synthetic=True,real_world_validation=False,physical_control_executed=False,notes='Retrospective replay; incidents group consecutive same-state alerts, not confirmed faults or automatic work orders. Zone counts are pressure sensors only. No shortage volume inferred.')
    require(summary['screened_low_samples']==72943 and summary['uncertain_low_samples']==664 and summary['unavailable_pressure_samples']==1889,'Pressure totals differ from frozen assessment')
    (out/'summary.json').write_text(json.dumps(summary,indent=2),encoding='utf-8'); print(json.dumps(summary,indent=2)); print('PASS:',out)
if __name__=='__main__': main()
