import argparse,json
from pathlib import Path
import numpy as np
import pandas as pd

def main():
    p=argparse.ArgumentParser(); p.add_argument('--history',required=True,type=Path); a=p.parse_args()
    d=pd.read_csv(a.history/'pipeline_daily_history.csv.gz',parse_dates=['date']).sort_values(['pipe_id','date']).reset_index(drop=True)
    assets=pd.read_csv('data/simulated/asset_attributes/pipeline_attributes.csv')
    cols=['pipe_id','length_m','diameter_m','material_assumed','pipe_class','burial_depth_m_assumed','soil_corrosivity_index_assumed','external_load_index_assumed','installation_quality_index_assumed']
    assert not d.duplicated(['pipe_id','date']).any()
    assert len(d)==792701 and d.pipe_id.nunique()==217
    assert d.groupby('pipe_id').date.diff().dropna().eq(pd.Timedelta(days=1)).all()
    assert d.is_synthetic.eq(True).all()
    assert not (d.failure_today & d.under_repair_at_start).any()
    hyd=['prior_day_max_endpoint_pressure_m','prior_day_max_endpoint_pressure_std_m','prior_day_mean_velocity_mps']
    assert d[hyd].notna().all(axis=1).eq(d.hydraulic_exposure_available).all()
    assert d[hyd].isna().all(axis=1).eq(~d.hydraulic_exposure_available).all()
    assert np.isfinite(d[hyd].dropna().to_numpy()).all()
    d=d.merge(assets[cols],on='pipe_id',how='left',validate='many_to_one',sort=False)
    assert d[cols].notna().all().all()
    g=d.groupby('pipe_id',sort=False)
    for h in (7,30,90):
        d[f'prior_failures_{h}d']=g.failure_today.transform(lambda s:s.shift(1).rolling(h,min_periods=h).sum())
        d[f'condition_change_{h}d']=d.condition_at_start-g.condition_at_start.shift(h)
    d['days_since_failure']=g.failure_today.transform(lambda s: (lambda x: x-pd.Series(np.where(s.to_numpy(),x,np.nan),index=s.index).shift(1).ffill())(np.arange(len(s)))).fillna(-1)
    # Labels include the prediction day. Purge windows crossing temporal partitions.
    for h in (1,7,30):
        y=g.failure_today.transform(lambda s:s.iloc[::-1].rolling(h,min_periods=h).max().iloc[::-1])
        valid=g.split.shift(-(h-1)).eq(d.split)
        d[f'failure_within_{h}d']=y.where(valid).astype('Int8')
    d=d.loc[(g.cumcount()>=90)&~d.under_repair_at_start].copy()
    features=cols[1:]+['age_years','condition_at_start','prior_failure_count','prior_7d_temperature_c','prior_7d_rainfall_mm','days_since_failure']+[f'{prefix}_{h}d' for h in (7,30,90) for prefix in ('prior_failures','condition_change')]
    assert d[features].notna().all().all()
    out=Path('data/processed/pipeline_susceptibility_v3')/a.history.name/'features'; out.mkdir(parents=True,exist_ok=False)
    keep=['network_id','pipe_id','date','split','is_synthetic']+features+['hydraulic_exposure_available']+hyd+[f'failure_within_{h}d' for h in (1,7,30)]
    d[keep].to_csv(out/'features.csv.gz',index=False)
    summary={'rows':len(d),'hydraulic_rows':int(d.hydraulic_exposure_available.sum()),'baseline_features':features,'hydraulic_features':['hydraulic_exposure_available']+hyd,'horizons':{},'is_synthetic':True,'real_world_validation':False}
    for h in (1,7,30):
        k=f'failure_within_{h}d'; summary['horizons'][str(h)]={str(s):{'rows':int(x[k].count()),'positives':int(x[k].sum())} for s,x in d.groupby('split')}
    (out/'summary.json').write_text(json.dumps(summary,indent=2)); print(json.dumps(summary,indent=2)); print('Output:',out)
if __name__=='__main__': main()
