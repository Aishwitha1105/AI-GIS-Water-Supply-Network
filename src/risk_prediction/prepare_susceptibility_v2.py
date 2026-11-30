"""Prepare causal multi-horizon features; preserve V1 and censor split boundaries."""
from pathlib import Path
import json
import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / 'data/simulated'
OUT = ROOT / 'data/processed/pipeline_susceptibility_v2/features'

def main():
    if OUT.exists():
        raise FileExistsError(f'Preserve existing outputs: {OUT}')
    h = pd.read_csv(DATA/'failure_history/pipeline_daily_history.csv.gz', parse_dates=['date'])
    a = pd.read_csv(DATA/'asset_attributes/pipeline_attributes.csv')
    w = pd.read_csv(DATA/'failure_history/pipeline_maintenance_orders.csv', parse_dates=['start_date','planned_completion_date'])
    assert len(h)==792701 and len(a)==217 and a.pipe_id.is_unique
    assert not h.duplicated(['pipe_id','date']).any()
    assert h.is_synthetic.eq(True).all() and a.is_synthetic.eq(True).all() and w.is_synthetic.eq(True).all()
    assert w.pipe_id.isin(a.pipe_id).all()
    h = h.sort_values(['pipe_id','date']).reset_index(drop=True)
    assert h.groupby('pipe_id').size().eq(3653).all()
    assert h.groupby('pipe_id').date.diff().dropna().eq(pd.Timedelta(days=1)).all()
    assert h.split.eq(np.where(h.date<'2023-01-01','train',np.where(h.date<'2024-01-01','validation','test'))).all()
    assert h.failure_today.isin([True,False]).all() and h.under_repair_at_start.isin([True,False]).all()
    assert not (h.failure_today & h.under_repair_at_start).any()
    h['failure_today']=h.failure_today.astype('int8')
    g=h.groupby('pipe_id',sort=False)
    features=['age_years','condition_at_start','prior_failure_count','prior_7d_temperature_c','prior_7d_rainfall_mm']
    for days in (7,30,90):
        name=f'prior_failures_{days}d'
        h[name]=g.failure_today.transform(lambda s:s.shift(1).rolling(days,min_periods=1).sum()).fillna(0).astype('int16')
        features.append(name)
    for days in (7,30,90):
        name=f'condition_change_{days}d'
        h[name]=h.condition_at_start-g.condition_at_start.shift(days)
        features.append(name)
    last=h.date.where(h.failure_today.eq(1)).groupby(h.pipe_id).ffill().groupby(h.pipe_id).shift(1)
    h['days_since_failure']=(h.date-last).dt.days.fillna(-1).astype('int32')
    features.append('days_since_failure')
    # Use recorded intervention starts strictly before issue day, not planned completion as actual completion.
    for kind in ('preventive','corrective'):
        events=w.loc[w.work_type.eq(kind),['pipe_id','start_date']].drop_duplicates()
        events=events.rename(columns={'start_date':'date'}).assign(marker=True)
        flag=h[['pipe_id','date']].merge(events,on=['pipe_id','date'],how='left',validate='one_to_one').marker.eq(True)
        last=h.date.where(flag).groupby(h.pipe_id).ffill().groupby(h.pipe_id).shift(1)
        name=f'days_since_{kind}_start'
        h[name]=(h.date-last).dt.days.fillna(-1).astype('int32')
        features.append(name)
    static=['length_m','diameter_m','burial_depth_m_assumed','installation_quality_index_assumed','soil_corrosivity_index_assumed','external_load_index_assumed','material_assumed','pipe_class']
    h=h.merge(a[['pipe_id']+static],on='pipe_id',validate='many_to_one',sort=False)
    features+=static
    eligible=(~h.under_repair_at_start)&(h.prior_weather_days>=7)&h[features].notna().all(axis=1)
    ends=h.groupby('split').date.transform('max')
    counts={}
    for horizon in (1,7,30):
        y=h.groupby('pipe_id',sort=False).failure_today.transform(lambda s:s.iloc[::-1].rolling(horizon,min_periods=horizon).max().iloc[::-1])
        valid=eligible & y.notna() & (h.date+pd.to_timedelta(horizon-1,unit='D')<=ends)
        h[f'target_{horizon}d']=y.where(valid).astype('Int8')
        counts[str(horizon)]=h.groupby('split')[f'target_{horizon}d'].agg(['count','sum','mean']).to_dict('index')
    columns=['network_id','pipe_id','date','split','is_synthetic']+features+[f'target_{i}d' for i in (1,7,30)]
    assert not h.loc[eligible,features].isna().any().any()
    assert np.isfinite(h.loc[eligible,[f for f in features if f not in ('material_assumed','pipe_class')]].to_numpy(float)).all()
    OUT.mkdir(parents=True,exist_ok=False)
    h.loc[eligible,columns].to_csv(OUT/'features.csv.gz',index=False,compression='gzip')
    summary={'features':features,'counts':counts,'eligible_rows':int(eligible.sum()),'warmup_days':90,'no_prior_event_sentinel':-1,'is_synthetic':True,'real_world_validation':False,'status':'feature_preparation_only','original_test_already_examined':True}
    (OUT/'summary.json').write_text(json.dumps(summary,indent=2),encoding='utf-8')
    print(json.dumps(summary,indent=2)); print('PASS: feature preparation; no model trained')

if __name__=='__main__': main()
