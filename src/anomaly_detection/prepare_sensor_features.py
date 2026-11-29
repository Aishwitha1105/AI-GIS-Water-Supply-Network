"""Causal, scenario-wise features for synthetic sensor monitoring."""
from pathlib import Path
import json
import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / 'data/simulated/sensor_monitoring/virtual_sensors'
OUT = ROOT / 'data/processed/sensor_anomaly/features'
KEYS = ['scenario_id', 'sensor_id', 'timestamp_ist']
N = 350 * 288
FAULTS = {'none', 'spike', 'drift', 'stuck', 'missing', 'communication_outage'}

def require(condition, message):
    if not condition:
        raise ValueError(message)

def features(d):
    x = d.observed_value
    g = x.groupby(d.sensor_id, sort=False)
    f = d[KEYS + ['sensor_type', 'observed_value']].copy()
    for lag in (1, 2, 6, 12):
        f[f'lag_{lag}'] = g.shift(lag)
        f[f'change_{lag}'] = x - f[f'lag_{lag}']
    f['absolute_change_1'] = f.change_1.abs()
    for w in (3, 6, 12, 24):
        prior = g.transform(lambda s: s.shift(1).rolling(w, min_periods=2).mean())
        f[f'prior_mean_{w}'] = prior
        f[f'prior_std_{w}'] = g.transform(lambda s: s.shift(1).rolling(w, min_periods=2).std())
        f[f'deviation_{w}'] = x - prior
    missing = x.isna()
    equal = x.notna() & x.eq(g.shift(1))
    def run_length(mask):
        return mask.groupby([d.sensor_id, (~mask).groupby(d.sensor_id).cumsum()]).cumsum().astype('int16')
    f['missing_now'] = missing.astype('int8')
    f['missing_run'] = run_length(missing)
    f['repeat_run'] = run_length(equal)
    f['history_samples'] = d.groupby('sensor_id').cumcount().astype('int16')
    for c in f.select_dtypes(include='float').columns:
        f[c] = f[c].astype('float32')
    return f

def main():
    inv = pd.read_csv(SOURCE/'sensor_inventory.csv')
    man = pd.read_csv(SOURCE/'scenario_manifest.csv', dtype={'date':str})
    require(len(inv)==350 and inv.sensor_id.is_unique and inv.is_synthetic.eq(True).all(), 'Inventory invalid')
    require(len(man)==31 and man.scenario_id.is_unique and man.is_synthetic.eq(True).all(), 'Manifest invalid')
    require(man.groupby('split').size().to_dict()=={'train':11,'validation':10,'test':10}, 'Split mismatch')
    require(man.groupby('date').split.nunique().max()==1, 'Date crosses splits')
    lookup = man.set_index('scenario_id')
    OUT.mkdir(parents=True, exist_ok=True)
    require(not (OUT/'summary.json').exists(), 'Completed output exists; preserve it before rerunning')
    counts = {}; seen=set(); faults={}; rows=0
    with pd.read_csv(SOURCE/'sensor_observations.csv.gz', chunksize=N) as obs, pd.read_csv(SOURCE/'sensor_reference_labels.csv.gz', chunksize=N) as lab:
        from itertools import zip_longest
        for a,b in zip_longest(obs,lab):
            require(a is not None and b is not None and len(a)==len(b)==N, 'Chunk length mismatch')
            require(a[KEYS].equals(b[KEYS]), 'Observation/label key mismatch')
            require(a.is_synthetic.eq(True).all() and b.is_synthetic.eq(True).all(), 'Non-synthetic row')
            require(a.scenario_id.nunique()==1 and not a.duplicated(KEYS).any(), 'Scenario or key mismatch')
            sid=a.scenario_id.iloc[0]
            require(sid in lookup.index and sid not in seen, 'Unknown or repeated scenario')
            require(set(a.sensor_id)==set(inv.sensor_id), 'Sensor set mismatch')
            require(a.groupby('sensor_id').size().eq(288).all(), 'Sensor sample count mismatch')
            require(b.sensor_fault.isin(FAULTS).all(), 'Invalid sensor fault labels')
            pressure = b.sensor_id.map(inv.set_index('sensor_id').sensor_type).eq('pressure')
            low = b.low_pressure_reference
            normalized = low.astype('string').str.strip().str.lower()
            require(normalized[pressure].isin(['true', 'false']).all(), 'Invalid pressure reference labels')
            require(low[~pressure].isna().all(), 'Non-pressure reference labels must be missing')
            b['low_pressure_reference'] = normalized.map({'true': True, 'false': False}).astype('boolean')
            require(np.isfinite(a.observed_value.dropna()).all(), 'Infinite observation')
            require(a.observed_value.isna().equals(b.sensor_fault.isin(['missing','communication_outage'])), 'Missing label mismatch')
            d=a.merge(inv[['sensor_id','sensor_type']],on='sensor_id',validate='many_to_one')
            d['sensor_fault']=b.sensor_fault.to_numpy(); d['low_pressure_reference']=b.low_pressure_reference.array
            d=d.sort_values(['sensor_id','timestamp_ist']).reset_index(drop=True)
            ts=pd.to_datetime(d.timestamp_ist,utc=True).dt.tz_convert('Asia/Kolkata')
            expected=pd.date_range(lookup.loc[sid,'date'],periods=288,freq='5min',tz='Asia/Kolkata')
            require(np.array_equal(ts.to_numpy().reshape(350,288),np.tile(expected.to_numpy(),(350,1))), 'Timestamp grid mismatch')
            f=features(d)
            split=lookup.loc[sid,'split']; f['split']=split
            f['sensor_fault']=d.sensor_fault; f['low_pressure_reference']=d.low_pressure_reference; f['is_synthetic']=True
            path=OUT/f'{sid}.csv.gz'; temp=OUT/f'{sid}.tmp.gz'
            f.to_csv(temp,index=False,compression='gzip',float_format='%.8g'); temp.replace(path)
            seen.add(sid); rows+=len(f); counts[split]=counts.get(split,0)+len(f)
            for k,v in d.sensor_fault.value_counts().items(): faults[k]=faults.get(k,0)+int(v)
            print(f'{len(seen):02d}/31 {sid}: {len(f):,} rows',flush=True)
    require(seen==set(man.scenario_id) and rows==3124800, 'Incomplete dataset')
    require(faults=={'none':3060033,'spike':1346,'drift':31320,'stuck':15204,'missing':1357,'communication_outage':15540}, 'Fault counts mismatch')
    summary={'rows':rows,'scenarios':len(seen),'split_counts':counts,'fault_counts':faults,'feature_columns':[c for c in f if c not in KEYS+['split','sensor_fault','low_pressure_reference','is_synthetic']], 'is_synthetic':True,'real_world_validation':False,'notes':'Labels retained for evaluation only. History resets per scenario. NaN history is intentional.'}
    (OUT/'summary.json').write_text(json.dumps(summary,indent=2),encoding='utf-8')
    print(json.dumps(summary,indent=2)); print('PASS: scenario, sensor, timestamp, label and split checks'); print('Output:',OUT)

if __name__=='__main__':
    main()
