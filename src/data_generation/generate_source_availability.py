"""Generate synthetic daily source budgets; not measured supply or hydraulic delivery."""
import argparse
import hashlib
import json
import numpy as np
import pandas as pd
from src.data_generation import generation_config as cfg

BASE = {'S1': 4600., 'S2': 3500., 'S3': 4900.}
CAP = 65.
EVENTS = {'normal': (1.,1.), 'seasonal_scarcity': (.75,1.),
          'drought': (.5,1.), 'zero_allocation': (0.,1.),
          'capacity_restriction': (1.,.35), 'pump_outage': (1.,0.),
          'prolonged_scarcity': (.35,.6)}

def digest(p):
    with p.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()

def generate(climate, dates):
    rain = climate['precipitation_mm'].rolling(30, min_periods=1).sum().to_numpy()
    weather = .8 + .2 * np.clip(rain / 100., 0., 1.)
    common = np.random.default_rng(cfg.seed_for('source_common')).uniform(.95,1.05,len(dates))
    frames = []
    for source, base in BASE.items():
        rng = np.random.default_rng(cfg.seed_for('source_'+source))
        labels = np.full(len(dates), 'normal', dtype=object)
        i = 0
        while i < len(dates):
            if rng.random() < .025:
                event = rng.choice(list(EVENTS)[1:])
                duration = int(rng.integers(7,22) if event == 'prolonged_scarcity' else rng.integers(1,5))
                labels[i:i+duration] = event
                i += duration
            else:
                i += 1
        factors = np.array([EVENTS[x] for x in labels])
        budget = base * weather * common * rng.uniform(.95,1.05,len(dates)) * factors[:,0]
        capacity = CAP * factors[:,1]
        frames.append(pd.DataFrame({'network_id':cfg.NETWORK_ID,'source_id':source,
            'date':dates,'reference_allocation_m3':base,'rainfall_30day_mm':rain,
            'source_event':labels,'available_volume_m3':budget,
            'max_withdrawal_lps':capacity,'withdrawal_upper_bound_m3':np.minimum(budget,capacity*86.4),
            'split':[cfg.split_for(d.date()) for d in dates], 'is_synthetic':True}))
    return pd.concat(frames,ignore_index=True)

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--climate-district',required=True)
    args=parser.parse_args()
    cfg.validate_config()
    root=cfg.ROOT_DIR
    source_file=root/'data/processed/custom_network/water_sources.csv'
    demand_file=cfg.OUTPUT_DIRS['water_demand']/'zone_demand_daily.csv'
    inputs=[cfg.CLIMATE_FILE,cfg.NETWORK_FILE,source_file,demand_file]
    hashes={str(p):digest(p) for p in inputs}
    sources=pd.read_csv(source_file)
    if set(sources.source_id)!=set(BASE) or len(sources)!=3 or set(sources.network_id)!={cfg.NETWORK_ID}:
        raise ValueError('Source inventory mismatch')
    for row in sources.itertuples():
        if set(row.assigned_zones.split(','))!=set(cfg.SOURCE_ZONES[row.source_id]):
            raise ValueError('Source zone mismatch')
    dates=pd.date_range(cfg.START_DATE,cfg.END_DATE)
    climate=pd.read_csv(cfg.CLIMATE_FILE,usecols=['district_name','date','precipitation_mm'])
    climate=climate[climate.district_name==args.climate_district].copy()
    climate['date']=pd.to_datetime(climate.date,errors='raise')
    climate=climate.sort_values('date').reset_index(drop=True)
    if not pd.DatetimeIndex(climate.date).equals(dates) or not np.isfinite(climate.precipitation_mm).all() or (climate.precipitation_mm<0).any():
        raise ValueError('Invalid climate coverage or rainfall')
    d=generate(climate,dates)
    demand=pd.read_csv(demand_file,usecols=['network_id','zone_id','date','required_volume_m3'])
    demand['date']=pd.to_datetime(demand.date)
    if set(demand.network_id)!={cfg.NETWORK_ID} or set(demand.zone_id)!=set(cfg.ZONES) or demand.duplicated(['zone_id','date']).any() or len(demand)!=len(dates)*len(cfg.ZONES) or not np.isfinite(demand.required_volume_m3).all() or (demand.required_volume_m3<=0).any():
        raise ValueError('Invalid demand input')
    if not all(pd.DatetimeIndex(g.date.sort_values()).equals(dates) for _,g in demand.groupby('zone_id')):
        raise ValueError('Demand date mismatch')
    system=d.groupby('date',as_index=False)[['available_volume_m3','withdrawal_upper_bound_m3','max_withdrawal_lps']].sum()
    system=system.merge(demand.groupby('date',as_index=False).required_volume_m3.sum(),on='date',validate='one_to_one')
    system['source_only_budget_gap_m3']=np.maximum(0,system.required_volume_m3-system.withdrawal_upper_bound_m3)
    system['is_synthetic']=True
    numeric=d.select_dtypes(include='number')
    checks={'row_count':len(d)==len(dates)*3,'unique_keys':not d.duplicated(['source_id','date']).any(),
            'no_missing':not d.isna().any().any(),'finite_nonnegative':bool(np.isfinite(numeric).all().all() and (numeric>=0).all().all()),
            'capacity_bound':bool((d.withdrawal_upper_bound_m3<=d.available_volume_m3).all() and (d.withdrawal_upper_bound_m3<=d.max_withdrawal_lps*86.4).all()),
            'event_coverage':set(d.source_event)==set(EVENTS),'reproducible':d.equals(generate(climate,dates)),
            'input_hashes_unchanged':hashes=={str(p):digest(p) for p in inputs}}
    if not all(checks.values()): raise ValueError(checks)
    summary={'network_id':cfg.NETWORK_ID,'rows':len(d),'system_days':len(system),
             'climate_reference_district':args.climate_district,'reference_allocations_m3':BASE,
             'reference_capacity_lps':CAP,'event_counts':d.source_event.value_counts().to_dict(),
             'split_counts':d.split.value_counts().to_dict(),
             'mean_available_mld':float(system.available_volume_m3.mean()/1000),
             'days_with_source_only_budget_gap':int((system.source_only_budget_gap_m3>0).sum()),
             'checks':checks,'input_sha256':hashes,'is_synthetic':True,'real_world_validation':False,
             'hydraulic_delivery_simulated':False,'storage_carryover_simulated':False,
             'notes':'Assumed rainfall response, event frequencies and allocations; LST rainfall used as date-labelled proxy. Budget gap ignores storage and hydraulics; not delivered shortage. Zero allocation is not observed reservoir exhaustion. Same-day rainfall and event labels are not advance forecast features.'}
    out=cfg.OUTPUT_DIRS['source_availability']; out.mkdir(parents=True,exist_ok=True)
    paths=[out/'source_availability_daily.csv',out/'system_source_daily.csv',out/'source_availability_summary.json']
    if any(p.exists() for p in paths): raise FileExistsError('Outputs already exist; preserve or move them before rerunning')
    d.to_csv(paths[0],index=False); system.to_csv(paths[1],index=False)
    paths[2].write_text(json.dumps(summary,indent=2,allow_nan=False),encoding='utf-8')
    print(json.dumps(summary,indent=2,allow_nan=False))

if __name__=='__main__': main()
