"""Evaluate frozen synthetic test predictions; no training or physical control."""
from pathlib import Path
import json
import pandas as pd

ROOT = Path(__file__).resolve().parents[2]
BASE = ROOT / 'data/processed/sensor_anomaly'
RAW = ROOT / 'data/simulated/sensor_monitoring/virtual_sensors'

def main():
    manifest = pd.read_csv(RAW/'scenario_manifest.csv')
    events = pd.read_csv(RAW/'sensor_fault_events.csv')
    for c in ['start_ist','end_exclusive_ist']:
        events[c] = pd.to_datetime(events[c], utc=True)
    summary = json.loads((BASE/'training/summary.json').read_text())
    assert summary['selected_model']=='xgboost'
    results, incidents, hydraulic = [], [], []
    for sid in manifest.loc[manifest.split.eq('test'),'scenario_id']:
        d = pd.read_csv(BASE/'training'/f'{sid}_predictions.csv.gz', dtype={'low_pressure_reference':'boolean'})
        d['timestamp_ist'] = pd.to_datetime(d.timestamp_ist, utc=True)
        assert len(d)==100800 and d.scenario_id.eq(sid).all()
        assert not d.duplicated(['sensor_id','timestamp_ist']).any()
        assert d.predicted_state.isin(['none','spike','drift','stuck','unavailable']).all()
        d = d.sort_values(['sensor_id','timestamp_ist'])
        groups = dict(tuple(d.groupby('sensor_id')))
        ev = events[events.scenario_id.eq(sid)]
        covered = 0
        for e in ev.itertuples(index=False):
            g = groups[e.sensor_id]
            w = g[g.timestamp_ist.ge(e.start_ist)&g.timestamp_ist.lt(e.end_exclusive_ist)]
            assert len(w)==e.sample_count and w.sensor_fault.eq(e.fault_type).all()
            covered += len(w)
            expected = 'unavailable' if e.fault_type in ('missing','communication_outage') else e.fault_type
            any_alert = w[w.predicted_state.ne('none')]
            correct = w[w.predicted_state.eq(expected)]
            def delay(x):
                return None if x.empty else (x.timestamp_ist.iloc[0]-e.start_ist).total_seconds()/60
            results.append(dict(scenario_id=sid,sensor_id=e.sensor_id,fault_type=e.fault_type,start_ist=e.start_ist,expected_state=expected,detected=not any_alert.empty,correct_state_detected=not correct.empty,first_alert_delay_min=delay(any_alert),correct_state_delay_min=delay(correct),is_synthetic=True))
        assert covered==int(d.sensor_fault.ne('none').sum())
        for sensor,g in groups.items():
            f = g[g.sensor_fault.eq('none') & g.predicted_state.ne('none')].copy()
            if f.empty: continue
            run = f.timestamp_ist.diff().ne(pd.Timedelta(minutes=5)).cumsum()
            for _,r in f.groupby(run):
                incidents.append(dict(scenario_id=sid,sensor_id=sensor,start_ist=r.timestamp_ist.iloc[0],end_exclusive_ist=r.timestamp_ist.iloc[-1]+pd.Timedelta(minutes=5),samples=len(r),is_synthetic=True))
        p = d[d.sensor_type.eq('pressure') & d.sensor_fault.eq('none')]
        assert p.low_pressure_reference.notna().all()
        for low,g in p.groupby('low_pressure_reference'):
            hydraulic.append(dict(scenario_id=sid,reference_low_pressure=bool(low),fault_free_samples=len(g),false_alert_samples=int(g.predicted_state.ne('none').sum()),is_synthetic=True))
        print('Evaluated:',sid, 'events:',len(ev),flush=True)
    r = pd.DataFrame(results); f = pd.DataFrame(incidents); h = pd.DataFrame(hydraulic)
    assert len(r)>0
    metrics = r.groupby('fault_type').agg(events=('detected','size'),detected=('detected','sum'),correct_state_detected=('correct_state_detected','sum'),median_first_alert_delay_min=('first_alert_delay_min','median'),median_correct_state_delay_min=('correct_state_delay_min','median')).reset_index()
    metrics['missed_events']=metrics.events-metrics.detected
    metrics['detection_rate']=metrics.detected/metrics.events
    metrics['correct_state_rate']=metrics.correct_state_detected/metrics.events
    h['false_alert_rate']=h.false_alert_samples/h.fault_free_samples
    out=BASE/'event_evaluation'; out.mkdir(parents=True,exist_ok=True)
    for name,frame in [('event_results',r),('event_metrics',metrics),('false_alert_incidents',f),('hydraulic_false_alerts',h)]:
        frame.to_csv(out/f'{name}.csv',index=False)
    report=dict(events=len(r),detected=int(r.detected.sum()),correct_state_detected=int(r.correct_state_detected.sum()),false_alert_incidents=len(f),false_alert_samples=int(f.samples.sum()) if len(f) else 0,is_synthetic=True,real_world_validation=False,notes='Test only; delays conditional on detection. Unavailable merges missing causes. False incidents group consecutive fault-free flagged samples per sensor and scenario, regardless of predicted category; not deployed alert logic.')
    assert report['false_alert_samples']==14305
    (out/'summary.json').write_text(json.dumps(report,indent=2))
    print(metrics.to_string(index=False)); print(h.groupby('reference_low_pressure')[['fault_free_samples','false_alert_samples']].sum()); print(json.dumps(report,indent=2)); print('PASS:',out)

if __name__=='__main__':
    main()
