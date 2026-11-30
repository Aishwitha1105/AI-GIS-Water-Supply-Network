"""Local evidence-aware monitoring replay; no training or physical control."""
import argparse, json
from pathlib import Path
import numpy as np
import pandas as pd
ROOT=Path(__file__).resolve().parents[2]
KEY=['scenario_id','sensor_id','timestamp_ist']
ACTIONS={'none':'Continue monitoring; reliability not established','spike':'Verify abrupt measurement change','drift':'Inspect calibration','stuck':'Inspect sensor functionality','unavailable':'Check equipment and connectivity'}
def require(ok,msg):
    if not ok: raise ValueError(msg)
def assess(d):
    d=d.copy(); pressure=d.sensor_type.eq('pressure'); available=d.observed_value.notna(); alert=d.predicted_state.ne('none'); low=pressure & available & d.observed_value.lt(25)
    require(available.eq(d.predicted_state.ne('unavailable')).all(),'Availability mismatch')
    d['sensor_alert']=alert; d['observed_low']=low; d['screened_low']=low & ~alert; d['uncertain_low']=low & alert
    d['pressure_state']=np.select([pressure & ~available,low & alert,low,pressure & alert,pressure],['UNAVAILABLE','LOW_PRESSURE_SENSOR_UNCERTAIN','LOW_PRESSURE_SUSPECTED','SENSOR_UNCERTAIN','NO_LOW_PRESSURE_INDICATION'],default='NOT_APPLICABLE')
    d['human_review_required']=alert|low; d['recommended_action']=d.predicted_state.map(ACTIONS)
    d.loc[d.screened_low,'recommended_action']='Investigate supply conditions; verify measurement'
    d.loc[d.uncertain_low,'recommended_action']='Verify sensor and investigate supply conditions'
    d['physical_control_executed']=False; d['production_approved']=False; d['real_world_validation']=False
    return d

def main():
    ap=argparse.ArgumentParser(); ap.add_argument('--source',type=Path,required=True); ap.add_argument('--predictions',type=Path,required=True); a=ap.parse_args()
    man=pd.read_csv(a.source/'scenario_manifest.csv'); inv=pd.read_csv(a.source/'sensor_inventory.csv'); nodes=pd.read_csv(ROOT/'data/processed/custom_network/consumer_junctions.csv')
    cases=man.loc[man.split.eq('test'),'scenario_id'].tolist(); require(len(cases)==len(set(cases))==10,'Case coverage'); require(len(inv)==350 and inv.sensor_id.is_unique,'Inventory')
    mapping=inv[['sensor_id','asset_id','sensor_type']].merge(nodes[['node_id','zone_id']],left_on='asset_id',right_on='node_id',how='left',validate='many_to_one'); mapping.loc[~mapping.sensor_type.eq('pressure'),['node_id','zone_id']]=None
    require(mapping.zone_id.notna().sum()==125,'Pressure mapping')
    pred_summary=json.loads((a.predictions/'summary.json').read_text()); event=json.loads((a.predictions/'event_evaluation/summary.json').read_text()); independent=bool(pred_summary.get('independent_fault_realization_tested',False))
    out=a.predictions/'integrated_monitoring_v2'; out.mkdir(exist_ok=False)
    event['independent_fault_realization_tested']=independent; event['notes']='Synthetic fault realization evaluation; same hydraulic scenarios. Delays conditional on detection.'
    (out/'event_summary_provenance_corrected.json').write_text(json.dumps(event,indent=2))
    zones=[]; incidents=[]; evaluations=[]; total=0; flagged=0
    for case in cases:
        d=pd.read_csv(a.predictions/f'{case}_predictions.csv.gz',dtype={'low_pressure_reference':'boolean'}); require(len(d)==100800 and d.scenario_id.eq(case).all() and d.is_synthetic.eq(True).all(),'Case invalid')
        d['timestamp_ist']=pd.to_datetime(d.timestamp_ist,utc=True).dt.tz_convert('Asia/Kolkata'); require(not d.duplicated(KEY).any() and d.predicted_state.isin(ACTIONS).all(),'Keys or states invalid')
        d=d.merge(mapping,on=['sensor_id','sensor_type'],validate='many_to_one'); require(len(d)==100800 and d.groupby('sensor_id').size().eq(288).all() and d.sensor_id.nunique()==350,'Sensor coverage')
        d=assess(d); q=d[d.sensor_type.eq('pressure')].copy(); require(len(q)==36000 and q.low_pressure_reference.notna().all(),'Pressure coverage'); q['unavailable']=q.observed_value.isna(); q['available']=~q.unavailable
        t=q.low_pressure_reference.astype(bool); evaluations.append(dict(scenario_id=case,true_low=int(t.sum()),observed_low_tp=int((t&q.observed_low).sum()),observed_low_fp=int((~t&q.observed_low).sum()),true_low_without_indication=int((t&~q.observed_low&~q.unavailable).sum()),true_low_unavailable=int((t&q.unavailable).sum()),true_low_sensor_uncertain=int((t&q.uncertain_low).sum())))
        z=q.groupby(['scenario_id','zone_id','timestamp_ist'],as_index=False).agg(sensor_count=('sensor_id','size'),available_count=('available','sum'),unavailable_count=('unavailable','sum'),sensor_alert_count=('sensor_alert','sum'),observed_low_count=('observed_low','sum'),screened_low_count=('screened_low','sum'),uncertain_low_count=('uncertain_low','sum'),human_review_required=('human_review_required','max'))
        require(len(z)==1440 and z.sensor_count.eq(25).all(),'Zone coverage'); z['is_synthetic']=True; z['physical_control_executed']=False; z['production_approved']=False; zones.append(z)
        f=d[d.sensor_alert].sort_values(['sensor_id','timestamp_ist']).copy(); f['run']=(f.sensor_id.ne(f.sensor_id.shift())|f.predicted_state.ne(f.predicted_state.shift())|f.timestamp_ist.diff().ne(pd.Timedelta(minutes=5))).cumsum()
        i=f.groupby('run',as_index=False).agg(scenario_id=('scenario_id','first'),sensor_id=('sensor_id','first'),asset_id=('asset_id','first'),predicted_state=('predicted_state','first'),start_ist=('timestamp_ist','min'),last_alert_ist=('timestamp_ist','max'),sample_count=('sensor_id','size'),any_observed_low=('observed_low','max')); i['human_review_required']=True; i['is_synthetic']=True; i['physical_control_executed']=False; incidents.append(i); require(i.sample_count.sum()==len(f),'Incident accounting')
        d=d.drop(columns=['sensor_fault','low_pressure_reference']); d.to_csv(out/f'{case}_monitoring.csv.gz',index=False); total+=len(d); flagged+=len(f); print('Integrated',case,flush=True)
    z=pd.concat(zones); i=pd.concat(incidents); e=pd.DataFrame(evaluations); require(total==1008000 and len(z)==14400 and i.sample_count.sum()==flagged,'Final coverage'); require(z.observed_low_count.sum()==z.screened_low_count.sum()+z.uncertain_low_count.sum(),'Low pressure accounting')
    z.to_csv(out/'zone_monitoring_status.csv',index=False); i.to_csv(out/'monitoring_incidents.csv',index=False); e.to_csv(out/'hydraulic_evaluation.csv',index=False)
    s=dict(sensor_rows=total,pressure_rows=int(z.sensor_count.sum()),zone_rows=len(z),sensor_alert_samples=flagged,sensor_alert_incidents=len(i),observed_low_samples=int(z.observed_low_count.sum()),screened_low_samples=int(z.screened_low_count.sum()),uncertain_low_samples=int(z.uncertain_low_count.sum()),unavailable_pressure_samples=int(z.unavailable_count.sum()),hydraulic_evaluation_totals={k:int(v) for k,v in e.select_dtypes('number').sum().items()},threshold_m=25,independent_fault_realization_tested=independent,is_synthetic=True,real_world_validation=False,production_approved=False,physical_control_executed=False,notes='Pressure indications only; screened does not mean trusted. Zone counts pressure sensors only. No shortage volume inferred.')
    (out/'summary.json').write_text(json.dumps(s,indent=2)); print(json.dumps(s,indent=2)); print('PASS:',out)
if __name__=='__main__': main()
