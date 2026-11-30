"""Independent synthetic sensor fault realizations using existing hydraulic truth."""
import argparse, json, gzip
from pathlib import Path
from collections import Counter
from datetime import datetime, date
import numpy as np
import pandas as pd
from src.data_generation import generation_config as cfg
from src.data_generation.generate_sensor_observations import load_case, digest


def measure(truth, kind, rng, stress):
    sigma={'pressure':.15,'pipe_flow':.05,'tank_level':.015,'pump_flow':.1}[kind]
    sigma *= rng.uniform(.7,1.8 if stress else 1.3)
    n=len(truth)
    obs=truth+rng.normal(0,sigma,n)
    if kind.endswith('flow'):
        obs+=rng.normal(0,.015 if stress else .01,n)*np.abs(truth)
    labels=np.full(n,'none',dtype=object); events=[]
    specs=[('missing',1,3),('stuck',4,30),('drift',8,48),('spike',1,3),('communication_outage',4,36)]
    for i in rng.permutation(len(specs)):
        fault,lo,hi=specs[i]
        if rng.random() >= (.16 if stress else .12): continue
        length=int(rng.integers(lo,hi+1))
        starts=[s for s in range(1,n-length+1) if np.all(labels[s:s+length]=='none')]
        if not starts: continue
        s=int(rng.choice(starts)); e=s+length
        amp=max(sigma*rng.uniform(3,12),abs(truth[s])*rng.uniform(.03,.20))
        sign=rng.choice([-1,1]); labels[s:e]=fault
        if fault in ('missing','communication_outage'): obs[s:e]=np.nan
        elif fault=='stuck':
            anchor=obs[s-1] if np.isfinite(obs[s-1]) else truth[s-1]+rng.normal(0,sigma)
            obs[s:e]=anchor+(rng.normal(0,.3*sigma,length) if rng.random()<.5 else 0)
        elif fault=='drift':
            t=np.arange(1,length+1)/length
            shape=int(rng.integers(3)); ramp=t if shape==0 else t**2 if shape==1 else t*(.55+.45*np.cos(4*np.pi*t))
            obs[s:e]+=sign*amp*ramp
        else: obs[s:e]+=sign*amp
        events.append((fault,s,e))
    assert np.array_equal(np.isnan(obs),np.isin(labels,['missing','communication_outage'])) and not np.isinf(obs).any()
    return obs,labels,events


def main():
    p=argparse.ArgumentParser(); p.add_argument('--seed',type=int,required=True); p.add_argument('--profile',choices=['reference','stress'],default='reference'); p.add_argument('--split',choices=['all','test'],default='all'); a=p.parse_args()
    root=cfg.OUTPUT_ROOT/'sensor_monitoring'; cases=[]
    for family,name,count in [('historical','hydraulic_full_verified_v3_60s',16),('controlled','hydraulic_shortage_full_60s',15)]:
        run=root/name; summary=json.loads((run/'summary.json').read_text())
        if len(summary['cases'])!=count or not summary['input_hashes_unchanged']: raise ValueError('Invalid hydraulic summary')
        for c in summary['cases']:
            if not c['accepted'] or not all(c['checks'].values()) or c['timestep_seconds']!=60: raise ValueError('Unverified case')
            split=cfg.split_for(date.fromisoformat(c['date']))
            if c.get('split',split)!=split: raise ValueError('Split mismatch')
            if a.split=='all' or split=='test': cases.append((family,run/c['case'],c,split))
    inputs=[folder/n for _,folder,_,_ in cases for n in ['junction_truth.csv.gz','pipe_truth.csv.gz','tank_levels_m.csv','pump_flow_m3s.csv']]
    hashes={p:digest(p) for p in inputs}
    out=root/'virtual_sensors_v2'/f'{a.profile}_{a.seed}_{datetime.now():%Y%m%d_%H%M%S_%f}'; out.mkdir(parents=True,exist_ok=False)
    rng=np.random.default_rng(a.seed); counts=Counter(); splits=Counter(); inventory=None; manifest=[]; events=[]; rows=0
    with gzip.open(out/'sensor_observations.csv.gz','wt',encoding='utf-8',newline='') as fo,gzip.open(out/'sensor_reference_labels.csv.gz','wt',encoding='utf-8',newline='') as fl:
        for family,folder,c,split in cases:
            sid=family+'__'+c['case']; ts=pd.date_range(c['date'],periods=288,freq='5min',tz='Asia/Kolkata'); inv=[]; aa=[]; bb=[]
            for kind,unit,w in load_case(folder):
                for asset in w.columns:
                    sensor=kind+'__'+asset; inv.append((sensor,asset,kind,unit)); truth=w[asset].to_numpy(float)
                    obs,labels,ev=measure(truth,kind,rng,a.profile=='stress'); counts.update(labels)
                    key=dict(scenario_id=sid,sensor_id=sensor,timestamp_ist=ts)
                    aa.append(pd.DataFrame(dict(**key,observed_value=obs,is_synthetic=True)))
                    bb.append(pd.DataFrame(dict(**key,reference_value=truth,sensor_fault=labels,low_pressure_reference=truth<25 if kind=='pressure' else pd.NA,is_synthetic=True)))
                    events.extend((sid,sensor,f,ts[s],ts[s]+pd.Timedelta(minutes=5*(e-s)),e-s) for f,s,e in ev)
            if inventory is None: inventory=inv
            if inv!=inventory or len(set(inv))!=350: raise ValueError('Inventory mismatch')
            x=pd.concat(aa,ignore_index=True); y=pd.concat(bb,ignore_index=True); keys=['scenario_id','sensor_id','timestamp_ist']
            if len(x)!=100800 or x.duplicated(keys).any() or not x[keys].equals(y[keys]): raise ValueError('Key mismatch')
            x.to_csv(fo,index=False,header=rows==0,float_format='%.8g'); y.to_csv(fl,index=False,header=rows==0,float_format='%.8g'); rows+=len(x); splits[split]+=len(x)
            manifest.append((sid,family,c['case'],c['date'],split,c['required_m3'],c['unmet_m3'],True)); print(sid,split,len(x),flush=True)
    pd.DataFrame(inventory,columns=['sensor_id','asset_id','sensor_type','unit']).assign(is_synthetic=True).to_csv(out/'sensor_inventory.csv',index=False)
    pd.DataFrame(manifest,columns=['scenario_id','scenario_family','original_case','date','split','required_m3','unmet_m3','is_synthetic']).to_csv(out/'scenario_manifest.csv',index=False)
    pd.DataFrame(events,columns=['scenario_id','sensor_id','fault_type','start_ist','end_exclusive_ist','sample_count']).assign(is_synthetic=True).to_csv(out/'sensor_fault_events.csv',index=False)
    checks=dict(row_count=rows==len(cases)*100800,unique_scenarios=len({m[0] for m in manifest})==len(cases),input_hashes_unchanged=all(digest(p)==h for p,h in hashes.items()),fault_accounting=sum(counts.values())==rows and sum(e[-1] for e in events)==rows-counts['none'],fault_coverage=all(counts[k]>0 for k in ['missing','stuck','drift','spike','communication_outage']))
    result=dict(seed=a.seed,profile=a.profile,cases=len(cases),observations=rows,split_rows=dict(splits),fault_counts=dict(counts),fault_events=len(events),checks=checks,is_synthetic=True,real_world_validation=False)
    (out/'sensor_generation_summary.json').write_text(json.dumps(result,indent=2)); print(json.dumps(result,indent=2)); print('Output:',out)
    if not all(checks.values()): raise RuntimeError('Validation failed')

if __name__=='__main__': main()
