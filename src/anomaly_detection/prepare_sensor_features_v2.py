"""Causal temporal and network-neighbour telemetry features, one case at a time."""
import argparse,json
from pathlib import Path
from itertools import zip_longest
import numpy as np
import pandas as pd
from src.anomaly_detection.prepare_sensor_features import features, KEYS
ROOT=Path(__file__).resolve().parents[2]
N=100800

def require(ok,msg):
    if not ok: raise ValueError(msg)

def neighbours(inv,pipes):
    endpoints={r.pipe_id:{r.start_node_id,r.end_node_id} for r in pipes.itertuples()}
    adj={}
    for r in pipes.itertuples():
        adj.setdefault(r.start_node_id,set()).add(r.end_node_id)
        adj.setdefault(r.end_node_id,set()).add(r.start_node_id)
    result={}
    for r in inv.itertuples():
        if r.sensor_type=='pressure':
            ids=adj.get(r.asset_id,set())
        elif r.sensor_type=='pipe_flow':
            ids={p for p,e in endpoints.items() if p!=r.asset_id and e & endpoints[r.asset_id]}
        else: ids=set()
        result[r.sensor_id]=[s.sensor_id for s in inv.itertuples() if s.sensor_type==r.sensor_type and s.asset_id in ids]
    return result

def enhanced(d,peers):
    f=features(d).drop(columns='history_samples')
    x=d.observed_value; g=x.groupby(d.sensor_id,sort=False)
    scale=d.sensor_type.map({'pressure':.15,'pipe_flow':.05,'pump_flow':.1,'tank_level':.015})
    require(scale.notna().all(),'Unknown sensor type')
    for w in (3,6,12,24):
        med=g.transform(lambda s:s.shift().rolling(w,min_periods=2).median())
        q1=g.transform(lambda s:s.shift().rolling(w,min_periods=2).quantile(.25))
        q3=g.transform(lambda s:s.shift().rolling(w,min_periods=2).quantile(.75))
        f[f'robust_residual_{w}']=(x-med)/(scale+(q3-q1)/1.349)
        f[f'trend_{w}']=(x-g.shift(w))/w
        delta=g.diff(); dg=delta.groupby(d.sensor_id,sort=False)
        f[f'direction_{w}']=dg.transform(lambda s:np.sign(s).rolling(w,min_periods=2).mean())
    f['mean_gap_3_24']=(f.prior_mean_3-f.prior_mean_24)/(scale+f.prior_std_24)
    for lag in (1,6,12):
        change=(x-g.shift(lag))/(scale+f.prior_std_24)
        # Compare signed normalized changes for pressure; magnitude for signed pipe flow.
        wide=pd.DataFrame({'sensor_id':d.sensor_id,'timestamp_ist':d.timestamp_ist,'v':change}).pivot(index='timestamp_ist',columns='sensor_id',values='v')
        residual=np.full(len(d),np.nan); count=np.zeros(len(d),dtype=np.int16)
        for sid,idx in d.groupby('sensor_id',sort=False).indices.items():
            ns=peers[sid]
            if not ns: continue
            w=wide.loc[d.timestamp_ist.iloc[idx],ns]
            own=change.iloc[idx].to_numpy()
            if d.sensor_type.iloc[idx[0]]=='pipe_flow': w=w.abs(); own=np.abs(own)
            residual[idx]=own-w.median(axis=1).to_numpy(); count[idx]=w.notna().sum(axis=1)
        f[f'peer_residual_{lag}']=residual; f[f'peer_count_{lag}']=count
    for c in f.select_dtypes(include='float'): f[c]=f[c].astype('float32')
    return f

def main():
    p=argparse.ArgumentParser(); p.add_argument('--source',type=Path,required=True); args=p.parse_args(); source=args.source
    inv=pd.read_csv(source/'sensor_inventory.csv'); man=pd.read_csv(source/'scenario_manifest.csv')
    require(len(inv)==350 and inv.sensor_id.is_unique and inv.is_synthetic.eq(True).all(),'Inventory invalid')
    require(man.scenario_id.is_unique and man.is_synthetic.eq(True).all() and man.groupby('date').split.nunique().max()==1,'Manifest invalid')
    pipes=pd.read_csv(ROOT/'data/processed/custom_network/network_pipes.csv'); peers=neighbours(inv,pipes)
    out=ROOT/'data/processed/sensor_anomaly_v2'/source.name/'features'; out.mkdir(parents=True,exist_ok=False)
    lookup=man.set_index('scenario_id'); seen=set(); counts={}; rows=0
    with pd.read_csv(source/'sensor_observations.csv.gz',chunksize=N) as obs,pd.read_csv(source/'sensor_reference_labels.csv.gz',chunksize=N) as lab:
        for a,b in zip_longest(obs,lab):
            require(a is not None and b is not None and len(a)==len(b)==N and a[KEYS].equals(b[KEYS]),'Chunk mismatch')
            require(a.is_synthetic.eq(True).all() and b.is_synthetic.eq(True).all() and not a.duplicated(KEYS).any(),'Invalid provenance or keys')
            sid=a.scenario_id.iloc[0]; require(a.scenario_id.nunique()==1 and sid in lookup.index and sid not in seen,'Invalid scenario')
            require(set(a.sensor_id)==set(inv.sensor_id) and a.groupby('sensor_id').size().eq(288).all(),'Sensor coverage')
            require(b.sensor_fault.isin(['none','spike','drift','stuck','missing','communication_outage']).all(),'Invalid label')
            require(a.observed_value.isna().equals(b.sensor_fault.isin(['missing','communication_outage'])) and np.isfinite(a.observed_value.dropna()).all(),'Invalid observations')
            d=a.merge(inv[['sensor_id','sensor_type']],on='sensor_id',validate='many_to_one'); d['sensor_fault']=b.sensor_fault.to_numpy(); d['low_pressure_reference']=b.low_pressure_reference.to_numpy()
            d=d.sort_values(['sensor_id','timestamp_ist']).reset_index(drop=True)
            ts=pd.to_datetime(d.timestamp_ist,utc=True); expected=pd.date_range(lookup.loc[sid,'date'],periods=288,freq='5min',tz='Asia/Kolkata').tz_convert('UTC')
            require(np.array_equal(ts.to_numpy().reshape(350,288),np.tile(expected.to_numpy(),(350,1))),'Timestamp mismatch')
            f=enhanced(d,peers); cols=[c for c in f if c not in KEYS]; require(not np.isinf(f.select_dtypes(include='number').to_numpy()).any(),'Infinite feature')
            split=lookup.loc[sid,'split']; f['split']=split; f['sensor_fault']=d.sensor_fault; f['low_pressure_reference']=d.low_pressure_reference; f['is_synthetic']=True
            f.to_csv(out/f'{sid}.csv.gz',index=False,float_format='%.8g'); seen.add(sid); rows+=len(f); counts[split]=counts.get(split,0)+len(f); print(sid,len(f),flush=True)
    require(seen==set(man.scenario_id),'Incomplete scenarios')
    summary={'rows':rows,'scenarios':len(seen),'split_counts':counts,'feature_columns':cols,'sensors_with_peers':sum(bool(v) for v in peers.values()),'is_synthetic':True,'real_world_validation':False,'reference_values_used_as_features':False,'history_samples_used':False}
    (out/'summary.json').write_text(json.dumps(summary,indent=2)); print(json.dumps(summary,indent=2)); print('Output:',out)
if __name__=='__main__': main()
