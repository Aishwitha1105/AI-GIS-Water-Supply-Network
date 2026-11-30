"""Synthetic competing failure hazards; sparse hydraulic exposure, not field calibration."""
import argparse, json
from datetime import datetime
from pathlib import Path
import numpy as np
import pandas as pd
from src.data_generation import generation_config as cfg


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--exposure',required=True,type=Path)
    p.add_argument('--climate-district',default='Hyderabad')
    p.add_argument('--seed',type=int,default=4301)
    p.add_argument('--hazard-scale',type=float,default=1.)
    p.add_argument('--hydraulic-scale',type=float,default=1.)
    args=p.parse_args()
    if not (0<args.hazard_scale<=3 and 0<=args.hydraulic_scale<=3): raise ValueError('Invalid scales')
    rng=np.random.default_rng(args.seed)
    a=pd.read_csv(cfg.OUTPUT_DIRS['asset_attributes']/'pipeline_attributes.csv').sort_values('pipe_id').reset_index(drop=True)
    assert a.pipe_id.is_unique and a.is_synthetic.eq(True).all()
    c=pd.read_csv(cfg.CLIMATE_FILE,usecols=['district_name','date','temperature_mean_c','precipitation_mm'])
    c=c[c.district_name.eq(args.climate_district)].copy(); c.date=pd.to_datetime(c.date)
    c=c[c.date.between(str(cfg.START_DATE),str(cfg.END_DATE))].sort_values('date')
    assert c.date.tolist()==list(pd.date_range(cfg.START_DATE,cfg.END_DATE))
    assert np.isfinite(c[['temperature_mean_c','precipitation_mm']]).all().all()
    c['temp']=c.temperature_mean_c.shift().rolling(7,min_periods=1).mean().fillna(26)
    c['rain']=c.precipitation_mm.shift().rolling(7,min_periods=1).sum().fillna(0)
    h=pd.read_csv(args.exposure); h.date=pd.to_datetime(h.date); h.exposure_date=pd.to_datetime(h.exposure_date)
    assert h.is_synthetic.eq(True).all() and h.real_world_validation.eq(False).all()
    assert (h.date-h.exposure_date).eq(pd.Timedelta(days=1)).all()
    assert not h.duplicated(['episode_id','date','pipe_id']).any()
    cols=['prior_day_max_endpoint_pressure_m','prior_day_max_endpoint_pressure_std_m','prior_day_mean_velocity_mps']
    assert np.isfinite(h[cols]).all().all()
    # Reject overlapping episode dates rather than silently combine incompatible states.
    assert not h.duplicated(['date','pipe_id']).any(), 'Overlapping episodes require explicit selection'
    lookup={d:g.set_index('pipe_id').reindex(a.pipe_id)[cols].to_numpy(float) for d,g in h.groupby('date')}
    assert all(np.isfinite(v).all() for v in lookup.values())
    n=len(a); cond=a.initial_condition_index_assumed.to_numpy(float).copy()
    age=a.age_years_at_start.to_numpy(float); soil=a.soil_corrosivity_index_assumed.to_numpy(float)
    load=a.external_load_index_assumed.to_numpy(float); quality=a.installation_quality_index_assumed.to_numpy(float)
    diameter=a.diameter_m.to_numpy(float); length=a.length_m.to_numpy(float)
    mat=a.material_assumed.map({'ductile_iron':1.1,'steel':1.3,'PVC':.8,'HDPE':.65}).to_numpy(float)
    assert np.isfinite(mat).all() and (diameter>0).all()
    remaining=np.zeros(n,int); prior=np.zeros(n,int); rows=[]; events=[]; work=[]
    for t,r in enumerate(c.itertuples(index=False)):
        day=r.date; active=remaining>0; age_now=age+t/365.2425
        observed=day in lookup; x=lookup.get(day,np.full((n,3),np.nan))
        pressure=np.clip((x[:,0]-40)/40,0,2) if observed else np.zeros(n)
        variability=np.clip(x[:,1]/10,0,2) if observed else np.zeros(n)
        lowflow=np.clip(1-x[:,2]/.2,0,1) if observed else np.zeros(n)
        heat=max(0,r.temp-30); wet=min(r.rain/100,2)
        base=.18*mat*(length/200)**.5*(.2/diameter)**.25*np.exp(.025*age_now+1.5*(1-cond)+.5*soil+.4*load+.3*(1-quality)+.04*heat+.1*wet)
        hs=args.hydraulic_scale
        hazards=base[:,None]*np.column_stack([.6*np.exp(hs*.35*pressure),.25*np.exp(hs*(.4*pressure+.3*variability)),.15*np.exp(hs*.3*lowflow)])*args.hazard_scale
        total=hazards.sum(axis=1); failed=(rng.random(n)<-np.expm1(-total/365.2425))&~active
        preventive=(rng.random(n)<1/365.2425)&~active&~failed
        rows.append(pd.DataFrame(dict(network_id=cfg.NETWORK_ID,pipe_id=a.pipe_id,date=day,age_years=age_now,condition_at_start=cond.copy(),prior_failure_count=prior.copy(),under_repair_at_start=active,prior_7d_temperature_c=r.temp,prior_7d_rainfall_mm=r.rain,hydraulic_exposure_available=observed,prior_day_max_endpoint_pressure_m=x[:,0],prior_day_max_endpoint_pressure_std_m=x[:,1],prior_day_mean_velocity_mps=x[:,2],failure_today=failed,split=cfg.split_for(day.date()),is_synthetic=True)))
        cond=np.clip(cond-(.012+.018*soil+.012*load)*(1+.02*heat)*(1+hs*.2*(pressure+variability+lowflow))/365.2425,.05,1)
        remaining[active]-=1; recovered=active&(remaining==0)
        cond[recovered]=np.minimum(1,cond[recovered]+rng.uniform(.06,.18,recovered.sum()))
        for i in np.flatnonzero(failed):
            kind=rng.choice(['leak','burst','blockage'],p=hazards[i]/total[i]); duration=int(rng.integers(1,5 if kind=='burst' else 4)); end=day+pd.Timedelta(days=duration+1)
            eid=f'F{len(events)+1:06d}'; events.append(dict(event_id=eid,pipe_id=a.pipe_id.iloc[i],event_type=kind,start_date=day,planned_recovery_date=end,repair_days_after_onset=duration,is_synthetic=True))
            work.append(dict(work_id=f'W{len(work)+1:06d}',pipe_id=a.pipe_id.iloc[i],event_id=eid,work_type='corrective',start_date=day,planned_completion_date=end,is_synthetic=True))
            remaining[i]=duration; prior[i]+=1; cond[i]=max(.05,cond[i]-.08)
        for i in np.flatnonzero(preventive):
            work.append(dict(work_id=f'W{len(work)+1:06d}',pipe_id=a.pipe_id.iloc[i],event_id='',work_type='preventive',start_date=day,planned_completion_date=day+pd.Timedelta(days=1),is_synthetic=True)); cond[i]=min(1,cond[i]+rng.uniform(.03,.09))
    d=pd.concat(rows,ignore_index=True); e=pd.DataFrame(events); w=pd.DataFrame(work)
    assert len(d)==n*len(c) and not d.duplicated(['pipe_id','date']).any()
    assert int(d.failure_today.sum())==len(e) and not (d.failure_today&d.under_repair_at_start).any()
    assert d.condition_at_start.between(.05,1).all()
    assert d[cols].notna().all(axis=1).eq(d.hydraulic_exposure_available).all()
    out=cfg.OUTPUT_ROOT/'failure_history_v3'/datetime.now().strftime('run_%Y%m%d_%H%M%S_%f'); out.mkdir(parents=True,exist_ok=False)
    d.to_csv(out/'pipeline_daily_history.csv.gz',index=False,compression='gzip'); e.to_csv(out/'pipeline_failure_events.csv',index=False); w.to_csv(out/'pipeline_maintenance_orders.csv',index=False)
    summary=dict(rows=len(d),failure_events=len(e),maintenance_orders=len(w),hydraulic_rows=int(d.hydraulic_exposure_available.sum()),failures_with_exposure=int((d.failure_today&d.hydraulic_exposure_available).sum()),failure_counts_by_split=d.groupby('split').failure_today.sum().astype(int).to_dict(),seed=args.seed,hazard_scale=args.hazard_scale,hydraulic_scale=args.hydraulic_scale,is_synthetic=True,real_world_validation=False,hydraulic_failure_feedback_simulated=False,exposure_file=str(args.exposure),climate_reference_district=args.climate_district)
    (out/'summary.json').write_text(json.dumps(summary,indent=2)); print(json.dumps(summary,indent=2)); print('Output:',out)

if __name__=='__main__': main()
