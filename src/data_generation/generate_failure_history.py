"""Synthetic daily asset states and stochastic failures; not field-calibrated."""
import argparse, hashlib, json
import numpy as np
import pandas as pd
from src.data_generation import generation_config as cfg

def digest(p):
    with p.open('rb') as f: return hashlib.file_digest(f,'sha256').hexdigest()

def generate(a,c):
    rng=np.random.default_rng(cfg.seed_for('failure_history_v1'))
    n=len(a); condition=a.initial_condition_index_assumed.to_numpy(float).copy()
    age=a.age_years_at_start.to_numpy(float); soil=a.soil_corrosivity_index_assumed.to_numpy(float)
    load=a.external_load_index_assumed.to_numpy(float); quality=a.installation_quality_index_assumed.to_numpy(float)
    material=a.material_assumed.map({'ductile_iron':1.1,'steel':1.3,'PVC':.8,'HDPE':.65}).to_numpy(float)
    length=a.length_m.to_numpy(float); diameter=a.diameter_m.to_numpy(float)
    remaining=np.zeros(n,int); prior=np.zeros(n,int); rows=[]; events=[]; work=[]
    for t,r in enumerate(c.itertuples(index=False)):
        day=r.date; active=remaining>0; age_now=age+t/365.2425
        heat=max(0,r.prior_temp-30); wet=min(r.prior_rain/100,2)
        hazard=.18*material*(length/200)**.5*(.2/diameter)**.25*np.exp(.025*age_now+1.5*(1-condition)+.5*soil+.4*load+.3*(1-quality)+.04*heat+.1*wet)
        failed=(rng.random(n)<-np.expm1(-hazard/365.2425)) & ~active
        preventive=(rng.random(n)<1/365.2425)&~active&~failed
        rows.append(pd.DataFrame({'network_id':cfg.NETWORK_ID,'pipe_id':a.pipe_id,'date':day,'age_years':age_now,'condition_at_start':condition.copy(),'prior_failure_count':prior.copy(),'under_repair_at_start':active,'prior_7d_temperature_c':r.prior_temp,'prior_7d_rainfall_mm':r.prior_rain,'prior_weather_days':r.prior_days,'failure_today':failed,'split':cfg.split_for(day.date()),'is_synthetic':True}))
        condition=np.clip(condition-(.012+.018*soil+.012*load)*(1+.02*heat)/365.2425,.05,1)
        remaining[active]-=1
        recovered=active&(remaining==0); condition[recovered]=np.minimum(1,condition[recovered]+.12)
        for i in np.flatnonzero(failed):
            kind=rng.choice(['leak','burst','blockage'],p=[.6,.25,.15]); duration=int(rng.integers(1,5 if kind=='burst' else 4)); end=day+pd.Timedelta(days=duration+1)
            eid=f'F{len(events)+1:06d}'; events.append({'event_id':eid,'pipe_id':a.pipe_id.iloc[i],'event_type':kind,'start_date':day,'planned_recovery_date':end,'repair_days_after_onset':duration,'is_synthetic':True})
            work.append({'work_id':f'W{len(work)+1:06d}','pipe_id':a.pipe_id.iloc[i],'event_id':eid,'work_type':'corrective','start_date':day,'planned_completion_date':end,'is_synthetic':True})
            remaining[i]=duration; prior[i]+=1; condition[i]=max(.05,condition[i]-.08)
        for i in np.flatnonzero(preventive):
            work.append({'work_id':f'W{len(work)+1:06d}','pipe_id':a.pipe_id.iloc[i],'event_id':'','work_type':'preventive','start_date':day,'planned_completion_date':day+pd.Timedelta(days=1),'is_synthetic':True}); condition[i]=min(1,condition[i]+.06)
    return pd.concat(rows,ignore_index=True),pd.DataFrame(events),pd.DataFrame(work)

def main():
    p=argparse.ArgumentParser(); p.add_argument('--climate-district',required=True); args=p.parse_args(); cfg.validate_config()
    asset=cfg.OUTPUT_DIRS['asset_attributes']/'pipeline_attributes.csv'; inputs=[asset,cfg.CLIMATE_FILE,cfg.NETWORK_FILE]; hashes={str(p):digest(p) for p in inputs}
    out=cfg.OUTPUT_DIRS['failure_history']; out.mkdir(parents=True,exist_ok=True)
    if any(out.iterdir()): raise FileExistsError('Failure history directory is not empty; preserve existing outputs')
    a=pd.read_csv(asset).sort_values('pipe_id').reset_index(drop=True); assert a.pipe_id.is_unique and a.is_synthetic.eq(True).all() and a.network_id.eq(cfg.NETWORK_ID).all()
    c=pd.read_csv(cfg.CLIMATE_FILE,usecols=['district_name','date','temperature_mean_c','precipitation_mm']); c=c[c.district_name.eq(args.climate_district)].copy(); c.date=pd.to_datetime(c.date); c=c.sort_values('date'); c=c[c.date.between(str(cfg.START_DATE),str(cfg.END_DATE))].copy()
    assert c.date.tolist()==list(pd.date_range(cfg.START_DATE,cfg.END_DATE)) and np.isfinite(c[['temperature_mean_c','precipitation_mm']]).all().all()
    c['prior_temp']=c.temperature_mean_c.shift(1).rolling(7,min_periods=1).mean().fillna(26); c['prior_rain']=c.precipitation_mm.shift(1).rolling(7,min_periods=1).sum().fillna(0); c['prior_days']=np.minimum(np.arange(len(c)),7)
    d,e,w=generate(a,c); d2,e2,w2=generate(a,c)
    checks={'row_count':len(d)==len(a)*len(c),'unique_keys':not d.duplicated(['pipe_id','date']).any(),'no_missing_states':not d.isna().any().any(),'condition_bounds':d.condition_at_start.between(.05,1).all(),'failure_event_accounting':int(d.failure_today.sum())==len(e),'no_failure_during_repair':not (d.failure_today&d.under_repair_at_start).any(),'event_types':set(e.event_type)=={'leak','burst','blockage'},'valid_references':e.pipe_id.isin(a.pipe_id).all() and w.pipe_id.isin(a.pipe_id).all(),'chronology':(e.planned_recovery_date>e.start_date).all(),'reproducible':d.equals(d2) and e.equals(e2) and w.equals(w2),'input_hashes_unchanged':hashes=={str(p):digest(p) for p in inputs}}
    checks={k:bool(v) for k,v in checks.items()}; assert all(checks.values()),checks
    summary={'network_id':cfg.NETWORK_ID,'rows':len(d),'failure_events':len(e),'maintenance_orders':len(w),'failure_types':e.event_type.value_counts().to_dict(),'split_counts':d.split.value_counts().to_dict(),'failure_counts_by_split':d.groupby('split').failure_today.sum().astype(int).to_dict(),'climate_reference_district':args.climate_district,'checks':checks,'input_sha256':hashes,'is_synthetic':True,'real_world_validation':False,'hydraulic_consequences_simulated':False,'notes':'Daily onset labels; use only start-of-day features. First day weather uses assumed defaults; exclude warmup rows for modelling. Repairs may extend beyond observation end. Preventive work is abstract condition recovery, not hydraulic isolation. No measured failure rates.'}
    d.to_csv(out/'pipeline_daily_history.csv.gz',index=False,compression='gzip',float_format='%.8g'); e.to_csv(out/'pipeline_failure_events.csv',index=False); w.to_csv(out/'pipeline_maintenance_orders.csv',index=False); (out/'failure_history_summary.json').write_text(json.dumps(summary,indent=2),encoding='utf-8'); print(json.dumps(summary,indent=2))
if __name__=='__main__': main()
