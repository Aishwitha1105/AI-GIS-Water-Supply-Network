"""Evaluate frozen V2 sensor predictions, without training or control."""
import argparse
import json
from pathlib import Path
import pandas as pd
import numpy as np


def require(ok, message):
    if not ok:
        raise ValueError(message)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--source', type=Path, required=True)
    parser.add_argument('--predictions', type=Path, required=True)
    args = parser.parse_args()
    manifest = pd.read_csv(args.source / 'scenario_manifest.csv')
    events = pd.read_csv(args.source / 'sensor_fault_events.csv')
    summary = json.loads((args.predictions / 'summary.json').read_text())
    require('selection' in summary, 'Missing frozen selection')
    cm = np.asarray(summary['test_confusion_matrices']['selected'])
    require(cm.shape == (5, 5), 'Invalid confusion matrix')
    states = ['none', 'spike', 'drift', 'stuck', 'unavailable']
    for c in ['start_ist', 'end_exclusive_ist']:
        events[c] = pd.to_datetime(events[c], utc=True)
    results, incidents, hydraulic = [], [], []
    actual_cm = np.zeros((5, 5), dtype=np.int64)
    for sid in manifest.loc[manifest.split.eq('test'), 'scenario_id']:
        d = pd.read_csv(args.predictions / f'{sid}_predictions.csv.gz', dtype={'low_pressure_reference':'boolean'})
        d.timestamp_ist = pd.to_datetime(d.timestamp_ist, utc=True)
        require(len(d)==100800 and d.scenario_id.eq(sid).all() and d.is_synthetic.eq(True).all(), 'Invalid case')
        require(not d.duplicated(['sensor_id','timestamp_ist']).any(), 'Duplicate keys')
        y = d.sensor_fault.replace({'missing':'unavailable','communication_outage':'unavailable'})
        require(y.isin(states).all() and d.predicted_state.isin(states).all(), 'Invalid states')
        actual_cm += pd.crosstab(y,d.predicted_state).reindex(index=states,columns=states,fill_value=0).to_numpy()
        d = d.sort_values(['sensor_id','timestamp_ist'])
        groups = dict(tuple(d.groupby('sensor_id')))
        ev = events[events.scenario_id.eq(sid)]
        covered = set()
        for e in ev.itertuples(index=False):
            g = groups[e.sensor_id]
            w = g[g.timestamp_ist.ge(e.start_ist)&g.timestamp_ist.lt(e.end_exclusive_ist)]
            require(len(w)==e.sample_count and w.sensor_fault.eq(e.fault_type).all(), 'Event label mismatch')
            require(not covered.intersection(w.index), 'Overlapping events')
            covered.update(w.index)
            expected = 'unavailable' if e.fault_type in ('missing','communication_outage') else e.fault_type
            a = w[w.predicted_state.ne('none')]; b = w[w.predicted_state.eq(expected)]
            def delay(x):
                return np.nan if x.empty else (x.timestamp_ist.iloc[0]-e.start_ist).total_seconds()/60
            results.append(dict(scenario_id=sid,sensor_id=e.sensor_id,fault_type=e.fault_type,start_ist=e.start_ist,expected_state=expected,detected=not a.empty,correct_state_detected=not b.empty,first_alert_delay_min=delay(a),correct_state_delay_min=delay(b),is_synthetic=True))
        require(len(covered)==int(d.sensor_fault.ne('none').sum()), 'Event coverage mismatch')
        for sensor,g in groups.items():
            f = g[g.sensor_fault.eq('none') & g.predicted_state.ne('none')]
            for _,r in f.groupby(f.timestamp_ist.diff().ne(pd.Timedelta(minutes=5)).cumsum()):
                incidents.append(dict(scenario_id=sid,sensor_id=sensor,start_ist=r.timestamp_ist.iloc[0],end_exclusive_ist=r.timestamp_ist.iloc[-1]+pd.Timedelta(minutes=5),samples=len(r),is_synthetic=True))
        p = d[d.sensor_type.eq('pressure') & d.sensor_fault.eq('none')]
        require(p.low_pressure_reference.notna().all(), 'Missing pressure reference')
        for low,g in p.groupby('low_pressure_reference'):
            hydraulic.append(dict(scenario_id=sid,reference_low_pressure=bool(low),fault_free_samples=len(g),false_alert_samples=int(g.predicted_state.ne('none').sum()),is_synthetic=True))
        print('Evaluated:',sid,'events:',len(ev),flush=True)
    require(np.array_equal(cm,actual_cm), 'Prediction confusion matrix mismatch')
    r=pd.DataFrame(results); f=pd.DataFrame(incidents,columns=['scenario_id','sensor_id','start_ist','end_exclusive_ist','samples','is_synthetic']); h=pd.DataFrame(hydraulic)
    m=r.groupby('fault_type').agg(events=('detected','size'),detected=('detected','sum'),correct_state_detected=('correct_state_detected','sum'),median_first_alert_delay_min=('first_alert_delay_min','median'),p90_first_alert_delay_min=('first_alert_delay_min',lambda x:x.quantile(.9)),median_correct_state_delay_min=('correct_state_delay_min','median'),p90_correct_state_delay_min=('correct_state_delay_min',lambda x:x.quantile(.9))).reset_index()
    m['missed_events']=m.events-m.detected; m['detection_rate']=m.detected/m.events; m['correct_state_rate']=m.correct_state_detected/m.events
    h['false_alert_rate']=h.false_alert_samples/h.fault_free_samples
    require(int(f.samples.sum())==int(cm[0,1:].sum()), 'False alert accounting mismatch')
    report=dict(events=len(r),detected=int(r.detected.sum()),correct_state_detected=int(r.correct_state_detected.sum()),event_recall=float(r.detected.mean()),correct_state_rate=float(r.correct_state_detected.mean()),false_alert_incidents=len(f),false_alert_samples=int(f.samples.sum()),normal_false_alert_rate=float(cm[0,1:].sum()/cm[0].sum()),is_synthetic=True,real_world_validation=False,production_approved=False,independent_fault_realization_tested=False,notes='Retrospective test; delays conditional on detection within event. False incidents are consecutive flagged normal samples, not deployed notifications.')
    out=args.predictions/'event_evaluation'; out.mkdir(exist_ok=False)
    for name,frame in [('event_results',r),('event_metrics',m),('false_alert_incidents',f),('hydraulic_false_alerts',h)]:
        frame.to_csv(out/f'{name}.csv',index=False)
    (out/'summary.json').write_text(json.dumps(report,indent=2),encoding='utf-8')
    print(m.to_string(index=False)); print(h.groupby('reference_low_pressure')[['fault_free_samples','false_alert_samples']].sum()); print(json.dumps(report,indent=2)); print('PASS:',out)

if __name__=='__main__':
    main()
