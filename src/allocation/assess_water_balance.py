"""Daily synthetic source-budget screening; not hydraulic delivery forecasting."""
from pathlib import Path
import json
import numpy as np
import pandas as pd
ROOT = Path(__file__).resolve().parents[2]

def require(ok, message):
    if not ok: raise ValueError(message)

def main():
    p = ROOT/'data/processed'
    s = ROOT/'data/simulated/source_availability'
    f = pd.read_csv(p/'forecasting/water_demand/predictions.csv')
    a = pd.read_csv(s/'source_availability_daily.csv')
    b = pd.read_csv(s/'system_source_daily.csv')
    require('climate_xgb' in set(f.model), f'Expected climate_xgb; found {f.model.unique()}')
    f = f.loc[f.model.eq('climate_xgb')].copy()
    require(not f.duplicated(['date','zone_id']).any(), 'Duplicate forecast keys')
    require(set(f.zone_id)==set('ABCDE'), 'Unexpected zones')
    require(f.groupby('date').zone_id.nunique().eq(5).all(), 'Incomplete zones')
    require(f.groupby('date').split.nunique().eq(1).all(), 'Mixed splits')
    require(f.groupby('split').size().to_dict()=={'validation':1825,'test':3655}, 'Unexpected forecast coverage')
    dates=pd.to_datetime(f.date)
    require(((f.split.eq('validation') & dates.dt.year.eq(2023)) | (f.split.eq('test') & dates.dt.year.isin([2024,2025]))).all(), 'Invalid split dates')
    require(np.isfinite(f[['prediction_m3','required_volume_m3']]).all().all() and f[['prediction_m3','required_volume_m3']].ge(0).all().all(), 'Invalid demand')
    require(not a.duplicated(['date','source_id']).any() and not b.date.duplicated().any(), 'Duplicate source keys')
    require(set(a.source_id)=={'S1','S2','S3'} and a.groupby('date').source_id.nunique().eq(3).all(), 'Incomplete sources')
    require(a.is_synthetic.eq(True).all() and b.is_synthetic.eq(True).all(), 'Expected synthetic sources')
    cols=['available_volume_m3','max_withdrawal_lps','withdrawal_upper_bound_m3']
    require(np.isfinite(a[cols]).all().all() and a[cols].ge(0).all().all(), 'Invalid source values')
    require(np.allclose(a.withdrawal_upper_bound_m3,np.minimum(a.available_volume_m3,86.4*a.max_withdrawal_lps),rtol=1e-8,atol=1e-5), 'Source bound mismatch')
    g=a.groupby('date',as_index=False)[cols].sum()
    c=g.merge(b,on='date',validate='one_to_one',suffixes=('_calc','_stored'))
    require(len(c)==len(g)==len(b)==3653,'Source dates mismatch')
    for col in cols:
        require(np.allclose(c[col+'_calc'],c[col+'_stored'],rtol=1e-8,atol=1e-5),f'System {col} mismatch')
    d=f.groupby(['date','split'],as_index=False).agg(forecast_demand_m3=('prediction_m3','sum'),actual_synthetic_demand_m3=('required_volume_m3','sum'))
    d=d.merge(g,on='date',how='left',validate='one_to_one')
    require(d[cols].notna().all().all(),'Missing source date')
    e=d.merge(b[['date','required_volume_m3']],on='date',validate='one_to_one')
    require(len(e)==len(d) and np.allclose(e.actual_synthetic_demand_m3,e.required_volume_m3,rtol=1e-8,atol=1e-5),'Demand accounting mismatch')
    d['forecast_source_balance_m3']=d.withdrawal_upper_bound_m3-d.forecast_demand_m3
    d['potential_source_deficit_m3']=(-d.forecast_source_balance_m3).clip(lower=0)
    d['potential_source_surplus_m3']=d.forecast_source_balance_m3.clip(lower=0)
    d['resource_state']=np.select([d.forecast_source_balance_m3 < -0.001,d.forecast_source_balance_m3 > 0.001],['POTENTIAL_DEFICIT','POTENTIAL_SURPLUS'],default='BALANCED_WITHIN_TOLERANCE')
    d['is_synthetic']=True
    d['hydraulic_delivery_verified']=False
    d['source_availability_assumed_known']=True
    d['human_review_required']=True
    d['physical_control_executed']=False
    ev=d[['date','split','actual_synthetic_demand_m3','forecast_source_balance_m3']].copy()
    ev['reference_source_balance_m3']=d.withdrawal_upper_bound_m3-d.actual_synthetic_demand_m3
    ev['forecast_deficit']=ev.forecast_source_balance_m3 < -0.001
    ev['reference_deficit']=ev.reference_source_balance_m3 < -0.001
    ev['is_synthetic']=True
    metrics={}
    for split,t in ev.groupby('split'):
        x,y=t.forecast_deficit,t.reference_deficit
        tp=int((x&y).sum()); fp=int((x&~y).sum()); fn=int((~x&y).sum()); tn=int((~x&~y).sum())
        metrics[split]={'days':len(t),'tp':tp,'fp':fp,'fn':fn,'tn':tn,'precision':tp/(tp+fp) if tp+fp else None,'recall':tp/(tp+fn) if tp+fn else None,'balance_mae_m3':float((t.forecast_source_balance_m3-t.reference_source_balance_m3).abs().mean())}
    out=p/'integrated_water_balance'; out.mkdir(parents=True,exist_ok=True)
    d.drop(columns='actual_synthetic_demand_m3').to_csv(out/'daily_system_balance.csv',index=False)
    f[['date','zone_id','split','prediction_m3']].assign(is_synthetic=True).to_csv(out/'zone_forecast_demand.csv',index=False)
    ev.to_csv(out/'retrospective_evaluation.csv',index=False)
    summary={'model':'climate_xgb','days':len(d),'zone_forecasts':len(f),'resource_states':d.groupby(['split','resource_state']).size().unstack(fill_value=0).to_dict(orient='index'),'evaluation':metrics,'is_synthetic':True,'real_world_validation':False,'notes':'Conditional screening using same-day synthetic source availability assumed known, not an independently forecast supply. No storage, losses, hydraulic delivery or transferable surplus inferred. Reference demand used only for retrospective evaluation. No model tuning.'}
    (out/'summary.json').write_text(json.dumps(summary,indent=2),encoding='utf-8')
    print(json.dumps(summary,indent=2)); print('PASS:',out)
if __name__=='__main__': main()
