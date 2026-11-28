"""Generate synthetic five-minute telemetry from accepted hydraulic cases."""
import argparse, hashlib, json, gzip
from pathlib import Path
from datetime import date
from collections import Counter
import numpy as np
import pandas as pd
from src.data_generation import generation_config as cfg


def digest(p):
    with p.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def load_case(folder):
    frames=[]
    for filename, asset, col, kind, unit, count in [
        ('junction_truth.csv.gz','node_id','pressure_m','pressure','m',125),
        ('pipe_truth.csv.gz','pipe_id','flow_lps','pipe_flow','L/s',217)]:
        d=pd.read_csv(folder/filename,usecols=['elapsed_seconds',asset,col])
        w=d.pivot(index='elapsed_seconds',columns=asset,values=col)
        if w.shape!=(1441,count) or not np.array_equal(w.index,np.arange(0,86401,60)) or not np.isfinite(w.to_numpy()).all():
            raise ValueError(f'Invalid reference grid: {folder}/{filename}')
        frames.append((kind,unit,w.iloc[:-1:5]))
    for filename,kind,unit,cols,scale in [
        ('tank_levels_m.csv','tank_level','m',[f'T_{z}' for z in 'ABCDE'],1),
        ('pump_flow_m3s.csv','pump_flow','L/s',[f'PU_S{i}' for i in range(1,4)],1000)]:
        w=pd.read_csv(folder/filename,index_col=0)[cols]*scale
        if w.shape!=(1441,len(cols)) or not np.array_equal(w.index,np.arange(0,86401,60)) or not np.isfinite(w.to_numpy()).all():
            raise ValueError(f'Invalid reference grid: {folder}/{filename}')
        frames.append((kind,unit,w.iloc[:-1:5]))
    return frames


def measure(truth,kind,rng):
    sigma={'pressure':.15,'pipe_flow':.05,'tank_level':.015,'pump_flow':.1}[kind]
    noise=rng.normal(0,sigma,len(truth))
    if kind.endswith('flow'): noise+=rng.normal(0,.01,len(truth))*np.abs(truth)
    obs=truth+noise
    labels=np.full(len(truth),'none',dtype=object)
    events=[]
    # Separate non-overlapping windows; randomized assignment per sensor/case.
    for fault,start,length in [('missing',int(rng.integers(12,48)),1),('stuck',int(rng.integers(60,90)),12),('drift',int(rng.integers(100,130)),24),('spike',int(rng.integers(160,190)),1),('communication_outage',int(rng.integers(210,250)),12)]:
        if rng.random()>=.12: continue
        end=start+length
        labels[start:end]=fault
        amplitude=max(8*sigma,.15*float(np.max(np.abs(truth))))
        if fault in ('missing','communication_outage'): obs[start:end]=np.nan
        elif fault=='stuck': obs[start:end]=obs[start-1]
        elif fault=='drift': obs[start:end]+=rng.choice([-1,1])*np.linspace(amplitude/length,amplitude,length)
        else: obs[start]+=rng.choice([-1,1])*amplitude
        events.append((fault,start,end))
    return obs,labels,events


def main():
    p=argparse.ArgumentParser(); p.add_argument('--mode',choices=['smoke','full'],default='smoke'); args=p.parse_args()
    root=cfg.OUTPUT_ROOT/'sensor_monitoring'
    runs=[('historical',root/'hydraulic_full_verified_v3_60s',16),('controlled',root/'hydraulic_shortage_full_60s',15)]
    cases=[]; inputs=[]
    for family,run,count in runs:
        summary=run/'summary.json'; inputs.append(summary)
        s=json.loads(summary.read_text())
        if len(s['cases'])!=count or not s['input_hashes_unchanged']: raise ValueError('Unexpected run summary')
        for c in s['cases']:
            if not c['accepted'] or not all(c['checks'].values()) or c['timestep_seconds']!=60: raise ValueError('Unaccepted case')
            cases.append((family,run/c['case'],c))
    if args.mode=='smoke': cases=[cases[0],cases[16]]
    for _,folder,_ in cases:
        inputs.extend(folder/n for n in ['junction_truth.csv.gz','pipe_truth.csv.gz','tank_levels_m.csv','pump_flow_m3s.csv','summary.json'])
    before={str(p):digest(p) for p in inputs}
    out=root/('virtual_sensors' if args.mode=='full' else 'virtual_sensors_smoke'); out.mkdir(exist_ok=False)
    inventory=None; manifest=[]; events=[]; counts=Counter(); splits=Counter(); rows=0
    with gzip.open(out/'sensor_observations.csv.gz','wt',newline='',encoding='utf-8') as fo, gzip.open(out/'sensor_reference_labels.csv.gz','wt',newline='',encoding='utf-8') as fl:
        for family,folder,c in cases:
            sid=family+'__'+c['case']; split=cfg.split_for(date.fromisoformat(c['date']))
            if c.get('split',split)!=split: raise ValueError('Split mismatch')
            timestamps=pd.date_range(c['date'],periods=288,freq='5min',tz='Asia/Kolkata')
            inv=[]; observations=[]; references=[]
            for kind,unit,w in load_case(folder):
                for asset in w.columns:
                    sensor=kind+'__'+asset; inv.append((sensor,asset,kind,unit))
                    truth=w[asset].to_numpy(dtype=float)
                    rng=np.random.default_rng(cfg.seed_for('sensor:'+sid+':'+sensor))
                    obs,labels,ev=measure(truth,kind,rng)
                    if not np.array_equal(np.isnan(obs),np.isin(labels,['missing','communication_outage'])) or np.isinf(obs).any(): raise ValueError('Fault consistency error')
                    key={'scenario_id':sid,'sensor_id':sensor,'timestamp_ist':timestamps}
                    observations.append(pd.DataFrame({**key,'observed_value':obs,'is_synthetic':True}))
                    references.append(pd.DataFrame({**key,'reference_value':truth,'sensor_fault':labels,'low_pressure_reference':truth<25 if kind=='pressure' else pd.NA,'is_synthetic':True}))
                    counts.update(labels)
                    for fault,start,end in ev:
                        events.append((sid,sensor,fault,timestamps[start],timestamps[start]+pd.Timedelta(minutes=5*(end-start)),end-start))
            if len(inv)!=350 or len(set(inv))!=350: raise ValueError('Inventory mismatch')
            if inventory is None: inventory=inv
            if inv!=inventory: raise ValueError('Inconsistent sensor inventory')
            a=pd.concat(observations,ignore_index=True); b=pd.concat(references,ignore_index=True)
            keys=['scenario_id','sensor_id','timestamp_ist']
            if len(a)!=100800 or a.duplicated(keys).any() or not a[keys].equals(b[keys]): raise ValueError('Observation key mismatch')
            a.to_csv(fo,index=False,header=rows==0,float_format='%.8g'); b.to_csv(fl,index=False,header=rows==0,float_format='%.8g')
            rows+=len(a); splits[split]+=len(a)
            manifest.append((sid,family,c['case'],c['date'],split,c['required_m3'],c['unmet_m3'],True))
            print(sid,split,len(a),'rows')
    pd.DataFrame(inventory,columns=['sensor_id','asset_id','sensor_type','unit']).assign(is_synthetic=True).to_csv(out/'sensor_inventory.csv',index=False)
    pd.DataFrame(manifest,columns=['scenario_id','scenario_family','original_case','date','split','required_m3','unmet_m3','is_synthetic']).to_csv(out/'scenario_manifest.csv',index=False)
    pd.DataFrame(events,columns=['scenario_id','sensor_id','fault_type','start_ist','end_exclusive_ist','sample_count']).assign(is_synthetic=True).to_csv(out/'sensor_fault_events.csv',index=False)
    checks={'row_count':rows==len(cases)*350*288,'unique_scenarios':len({m[0] for m in manifest})==len(cases),'input_hashes_unchanged':all(digest(Path(k))==v for k,v in before.items()),'fault_accounting':sum(counts.values())==rows and sum(e[-1] for e in events)==rows-counts['none'],'fault_coverage':all(counts[k]>0 for k in ['missing','stuck','drift','spike','communication_outage'])}
    result={'cases':len(cases),'sensors':350,'observations':rows,'split_rows':dict(splits),'fault_counts':dict(counts),'fault_events':len(events),'checks':checks,'is_synthetic':True,'real_world_validation':False,'notes':'Five-minute instantaneous samples, not interval averages. Fault rates, fixed time windows and noise are assumed. Signed flow preserved. Low pressure reference uses 25 m design threshold; no universal flow anomaly label. Scenario IDs and reference labels are not model features. Independent daily cases.'}
    (out/'sensor_generation_summary.json').write_text(json.dumps(result,indent=2)); print(json.dumps(result,indent=2))
    if not all(checks.values()): raise RuntimeError('Validation failed')

if __name__=='__main__': main()
