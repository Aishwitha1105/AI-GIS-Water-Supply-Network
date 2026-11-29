"""Evaluate pressure monitoring using frozen sensor predictions, one case at a time."""
from pathlib import Path
import json
import pandas as pd
import numpy as np

ROOT = Path(__file__).resolve().parents[2]
BASE = ROOT / 'data/processed/sensor_anomaly'

def main():
    manifest = pd.read_csv(ROOT / 'data/simulated/sensor_monitoring/virtual_sensors/scenario_manifest.csv')
    inventory = pd.read_csv(ROOT / 'data/simulated/sensor_monitoring/virtual_sensors/sensor_inventory.csv')
    nodes = pd.read_csv(ROOT / 'data/processed/custom_network/consumer_junctions.csv')
    mapping = inventory.loc[inventory.sensor_type.eq('pressure'), ['sensor_id','asset_id']].merge(nodes[['node_id','zone_id']], left_on='asset_id', right_on='node_id', validate='one_to_one')
    assert len(mapping)==125
    out = BASE / 'hydraulic_assessment'
    out.mkdir(parents=True, exist_ok=True)
    results=[]
    for case in manifest.loc[manifest.split.eq('test'),'scenario_id']:
        d=pd.read_csv(BASE/'training'/f'{case}_predictions.csv.gz',dtype={'low_pressure_reference':'boolean'})
        assert len(d)==100800 and d.scenario_id.eq(case).all()
        d=d.loc[d.sensor_type.eq('pressure')].merge(mapping,on='sensor_id',validate='many_to_one')
        assert len(d)==36000 and not d.duplicated(['sensor_id','timestamp_ist']).any()
        assert d.low_pressure_reference.notna().all()
        assert d.predicted_state.isin(['none','spike','drift','stuck','unavailable']).all()
        available=d.observed_value.notna()
        assert available.eq(d.predicted_state.ne('unavailable')).all()
        low=d.observed_value.lt(25)&available
        suspect=d.predicted_state.ne('none')&available
        # No reference labels or scenario outcomes used in operational decisions.
        d['pressure_state']=np.select([~available,low&suspect,low, suspect],['UNAVAILABLE','LOW_PRESSURE_SENSOR_UNCERTAIN','LOW_PRESSURE_SUSPECTED','SENSOR_UNCERTAIN'],default='NO_LOW_PRESSURE_INDICATION')
        d['human_review_required']=d.pressure_state.ne('NO_LOW_PRESSURE_INDICATION')
        d['physical_control_executed']=False
        operational=['scenario_id','sensor_id','node_id','zone_id','timestamp_ist','observed_value','predicted_state','pressure_state','human_review_required','physical_control_executed','is_synthetic']
        d[operational].to_csv(out/f'{case}_pressure_assessment.csv.gz',index=False)
        truth=d.low_pressure_reference.astype(bool)
        trusted=d.pressure_state.eq('LOW_PRESSURE_SUSPECTED')
        for zone,g in d.groupby('zone_id'):
            t=truth.loc[g.index]; a=low.loc[g.index]; b=trusted.loc[g.index]
            results.append(dict(scenario_id=case,zone_id=zone,samples=len(g),true_low=int(t.sum()),observed_low_tp=int((a&t).sum()),observed_low_fp=int((a&~t).sum()),trusted_low_tp=int((b&t).sum()),trusted_low_fp=int((b&~t).sum()),true_low_uncertain=int((t&g.pressure_state.eq('LOW_PRESSURE_SENSOR_UNCERTAIN')).sum()),true_low_unavailable=int((t&g.pressure_state.eq('UNAVAILABLE')).sum()),unavailable=int(g.pressure_state.eq('UNAVAILABLE').sum())))
        print('Assessed:',case, len(d),flush=True)
    r=pd.DataFrame(results); assert len(r)==50 and r.samples.sum()==360000
    r.to_csv(out/'zone_metrics.csv',index=False)
    totals={k:int(v) for k,v in r.select_dtypes('number').sum().items()}
    for prefix in ['observed_low','trusted_low']:
        tp=totals[prefix+'_tp']; fp=totals[prefix+'_fp']
        totals[prefix+'_recall']=tp/totals['true_low'] if totals['true_low'] else None
        totals[prefix+'_precision']=tp/(tp+fp) if tp+fp else None
    summary=dict(totals=totals,threshold_m=25,is_synthetic=True,real_world_validation=False,physical_control_executed=False,notes='Instantaneous pressure indications, not confirmed shortages. Sensor-uncertain low readings retained. Reference labels used only for evaluation. Test-only descriptive assessment; no model tuning.')
    (out/'summary.json').write_text(json.dumps(summary,indent=2),encoding='utf-8')
    print(json.dumps(summary,indent=2)); print('PASS:',out)

if __name__=='__main__':
    main()
