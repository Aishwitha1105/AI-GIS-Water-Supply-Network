"""Generate scenario-scoped synthetic complaints and illustrative workflow histories."""
import argparse
import hashlib
import json
from pathlib import Path
import numpy as np
import pandas as pd
from src.data_generation import generation_config as cfg


def digest(p):
    with p.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--mode', choices=['smoke', 'full'], required=True)
    args = parser.parse_args()
    root = cfg.OUTPUT_ROOT
    monitor = root / 'sensor_monitoring'
    paths = [monitor/'virtual_sensors/scenario_manifest.csv',
             cfg.ROOT_DIR/'data/processed/custom_network/consumer_junctions.csv',
             cfg.ROOT_DIR/'data/processed/custom_network/network_pipes.csv',
             root/'failure_history/pipeline_failure_events.csv',
             root/'failure_history/pipeline_maintenance_orders.csv']
    manifest, nodes, pipes, failures, work = [pd.read_csv(p) for p in paths]
    for frame in (manifest, nodes, pipes, failures, work):
        assert frame.is_synthetic.eq(True).all()
    assert manifest.scenario_id.is_unique and len(manifest)==31
    assert nodes.node_id.is_unique and pipes.pipe_id.is_unique and work.work_id.is_unique
    if args.mode=='smoke':
        manifest=manifest[manifest.scenario_id.isin(['historical__2016-01-05','controlled__2016-01-01_combined'])]
        assert len(manifest)==2
    folders={'historical':'hydraulic_full_verified_v3_60s','controlled':'hydraulic_shortage_full_60s'}
    truth_paths=[monitor/folders[r.scenario_family]/r.original_case/'junction_truth.csv.gz' for r in manifest.itertuples()]
    paths+=truth_paths
    hashes={str(p):digest(p) for p in paths}
    out=cfg.OUTPUT_DIRS['citizen_complaints']/args.mode
    if out.exists(): raise FileExistsError(out)
    citizens=nodes[['node_id','zone_id','x_coordinate_m','y_coordinate_m']].copy()
    citizens.insert(0,'citizen_id',['C%04d'%i for i in range(1,len(citizens)+1)])
    citizens['is_synthetic']=True
    lookup=citizens.set_index('node_id')
    complaints=[]; history=[]; links=[]
    for r,path in zip(manifest.itertuples(),truth_paths):
        rng=np.random.default_rng(cfg.seed_for('complaints:'+r.scenario_id))
        day=pd.Timestamp(r.date,tz=cfg.TIME_ZONE)
        assert r.split==cfg.split_for(day.date())
        def add(node,kind,minute,evidence,pipe='',event=''):
            c=lookup.loc[node]; cid=f'CMP{len(complaints)+1:06d}'
            ts=day+pd.Timedelta(minutes=int(minute))
            priority={'no_water':'high','visible_leakage':'high','low_pressure':'medium','irregular_supply':'medium','water_quality':'medium'}[kind]
            states=['submitted']; times=[ts]
            # Illustrative workflow, not evidence of actual repair or restored supply.
            if rng.random()<.85:
                states+=['under_review']; times+=[times[-1]+pd.Timedelta(minutes=int(rng.integers(15,121)))]
                if rng.random()<.8:
                    states+=['assigned','in_progress']; times+=[times[-1]+pd.Timedelta(hours=1)]; times+=[times[-1]+pd.Timedelta(hours=2)]
                    if rng.random()<.6:
                        states+=['closed']; times+=[times[-1]+pd.Timedelta(hours=int(rng.integers(4,49)))]
            complaints.append(dict(complaint_id=cid,scenario_id=r.scenario_id,split=r.split,citizen_id=c.citizen_id,node_id=node,zone_id=c.zone_id,x_coordinate_m=c.x_coordinate_m,y_coordinate_m=c.y_coordinate_m,category=kind,reported_at_ist=ts,priority_assumed=priority,status=states[-1],evidence_basis=evidence,pipe_id=pipe,event_id=event,is_synthetic=True))
            for i,(state,t) in enumerate(zip(states,times)):
                history.append(dict(complaint_id=cid,sequence=i+1,status=state,timestamp_ist=t,is_synthetic=True))
            if event:
                for w in work[(work.event_id==event)&(work.pipe_id==pipe)].itertuples():
                    links.append(dict(complaint_id=cid,work_id=w.work_id,event_id=event,link_type='synthetic_event_association',is_synthetic=True))
        d=pd.read_csv(path)
        assert d.is_synthetic.eq(True).all() and not d.duplicated(['node_id','elapsed_seconds']).any()
        d=d[d.elapsed_seconds<86400].sort_values(['node_id','elapsed_seconds'])
        for node,g in d.groupby('node_id'):
            assert node in lookup.index and np.array_equal(g.elapsed_seconds.to_numpy(),np.arange(0,86400,60))
            assert np.isfinite(g[['required_lps','delivered_lps','pressure_m']]).all().all()
            ratio=np.divide(g.delivered_lps.to_numpy(),g.required_lps.to_numpy(),out=np.ones(len(g)),where=g.required_lps.to_numpy()>1e-6)
            severe=ratio<.1; low=g.pressure_m.to_numpy()<cfg.REQUIRED_PRESSURE_M
            def sustained(mask):
                return np.flatnonzero(np.convolve(mask.astype(int),np.ones(30,dtype=int),'valid')==30)+29
            a,b=sustained(severe),sustained(low)
            if len(a) and rng.random()<.35: add(node,'no_water',a[0],'30_minutes_delivery_below_10_percent')
            elif len(b) and rng.random()<.20: add(node,'low_pressure',b[0],'30_minutes_pressure_below_design_threshold')
            transitions=np.flatnonzero((ratio[1:]<.9)!=(ratio[:-1]<.9))+1
            if len(transitions)>=2 and rng.random()<.10: add(node,'irregular_supply',transitions[1],'two_delivery_threshold_crossings')
        # Failure history is scenario context; a report is not proof of visible leakage.
        active=failures[(failures.start_date<=r.date)&(failures.planned_recovery_date>r.date)&failures.event_type.isin(['leak','burst'])]
        for f in active.itertuples():
            p=pipes.loc[pipes.pipe_id==f.pipe_id].iloc[0]
            adjacent=[n for n in [p.start_node_id,p.end_node_id] if n in lookup.index]
            if adjacent and rng.random()<.8: add(adjacent[0],'visible_leakage',rng.integers(60,1380),'active_synthetic_failure_report',f.pipe_id,f.event_id)
        # Independent unverified report; no water quality measurements exist.
        add(rng.choice(citizens.node_id.to_numpy()),'water_quality',rng.integers(60,1380),'unverified_report_no_quality_measurement')
        print(r.scenario_id, 'cumulative complaints:',len(complaints))
    c=pd.DataFrame(complaints); h=pd.DataFrame(history)
    l=pd.DataFrame(links,columns=['complaint_id','work_id','event_id','link_type','is_synthetic'])
    checks={'unique_complaints':c.complaint_id.is_unique,'valid_citizens':c.citizen_id.isin(citizens.citizen_id).all(),'valid_scenarios':c.scenario_id.isin(manifest.scenario_id).all(),'valid_status_references':h.complaint_id.isin(c.complaint_id).all(),'valid_maintenance_links':l.work_id.isin(work.work_id).all() and l.complaint_id.isin(c.complaint_id).all(),'chronological_status':h.groupby('complaint_id').timestamp_ist.apply(lambda s:s.is_monotonic_increasing).all(),'final_status_matches':h.groupby('complaint_id').status.last().equals(c.set_index('complaint_id').status),'input_hashes_unchanged':hashes=={str(p):digest(p) for p in paths}}
    checks={k:bool(v) for k,v in checks.items()}; assert all(checks.values()),checks
    summary=dict(cases=len(manifest),citizens=len(citizens),complaints=len(c),status_records=len(h),maintenance_links=len(l),category_counts=c.category.value_counts().to_dict(),split_counts=c.split.value_counts().to_dict(),checks=checks,is_synthetic=True,real_world_validation=False,notes='Assumed reporting probabilities and workflow times. One fictional citizen per consumer junction. Local Cartesian coordinates, not household addresses. Independent scenarios; closure does not prove repair or restored service. Status histories may extend beyond scenario day. No verified water quality measurements. No actual citizen data.')
    out.mkdir(parents=True)
    for name,frame in [('synthetic_citizens',citizens),('citizen_complaints',c),('complaint_status_history',h),('complaint_maintenance_links',l)]: frame.to_csv(out/(name+'.csv'),index=False)
    (out/'complaint_generation_summary.json').write_text(json.dumps(summary,indent=2),encoding='utf-8')
    print(json.dumps(summary,indent=2))

if __name__=='__main__': main()
