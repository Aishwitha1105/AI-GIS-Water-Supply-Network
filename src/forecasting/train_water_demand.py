"""Rolling one-day-ahead synthetic zone demand forecasting."""
from pathlib import Path
import json
import numpy as np
import pandas as pd
import joblib
from sklearn.metrics import mean_absolute_error, mean_squared_error, r2_score
from xgboost import XGBRegressor

ROOT = Path(__file__).resolve().parents[2]
DEMAND = ROOT / 'data/simulated/water_demand/zone_demand_daily.csv'
CLIMATE = ROOT / 'data/processed/climate/nasa_power_daily.csv'
OUT = ROOT / 'data/processed/forecasting/water_demand'
MODELS = ROOT / 'models/water_demand'
TARGET = 'required_volume_m3'

def metrics(y, p):
    return dict(mae_m3=float(mean_absolute_error(y,p)), rmse_m3=float(np.sqrt(mean_squared_error(y,p))), r2=float(r2_score(y,p)), wape_pct=float(100*np.abs(y-p).sum()/y.sum()))

def main():
    d = pd.read_csv(DEMAND, usecols=['zone_id','date','split',TARGET])
    d['date'] = pd.to_datetime(d.date)
    d = d.sort_values(['zone_id','date']).reset_index(drop=True)
    dates = pd.date_range('2016-01-01','2025-12-31')
    assert len(d)==18265 and not d.duplicated(['zone_id','date']).any()
    assert set(d.zone_id)==set('ABCDE')
    assert all(pd.DatetimeIndex(g.date).equals(dates) for _,g in d.groupby('zone_id'))
    assert np.isfinite(d[TARGET]).all() and (d[TARGET]>0).all()
    expected = np.where(d.date<'2023-01-01','train',np.where(d.date<'2024-01-01','validation','test'))
    assert (d.split==expected).all()
    g=d.groupby('zone_id')[TARGET]
    hist=[]
    for lag in [1,2,3,7,14,28]:
        name=f'demand_lag_{lag}'; d[name]=g.shift(lag); hist.append(name)
    for w in [7,28]:
        name=f'demand_mean_{w}'; d[name]=g.transform(lambda s:s.shift(1).rolling(w).mean()); hist.append(name)
    for name,values in [('weekday',d.date.dt.day_of_week),('month',d.date.dt.month),('day_index',(d.date-dates[0]).dt.days)]:
        d[name]=values; hist.append(name)
    for z in 'ABCDE':
        name=f'zone_{z}'; d[name]=(d.zone_id==z).astype(int); hist.append(name)
    c=pd.read_csv(CLIMATE,usecols=['district_name','date','temperature_mean_c','temperature_max_c','relative_humidity_pct','precipitation_mm'])
    c=c[c.district_name=='Hyderabad'].drop(columns='district_name'); c['date']=pd.to_datetime(c.date); c=c.sort_values('date')
    assert pd.DatetimeIndex(c.date).equals(dates)
    weather=[]
    for col in list(c.columns.drop('date')):
        assert np.isfinite(c[col]).all()
        for lag in [1,7]:
            name=f'{col}_lag_{lag}'; c[name]=c[col].shift(lag); weather.append(name)
    d=d.merge(c[['date']+weather],on='date',validate='many_to_one').dropna(subset=hist+weather).reset_index(drop=True)
    train=d[d.split=='train']; val=d[d.split=='validation']; test=d[d.split=='test']
    assert len(val)==1825 and len(test)==3655
    configs=[(200,3,.05),(300,4,.05),(300,5,.03)]
    fitted={}; tuning=[]; valpred={'persistence':val.demand_lag_1.to_numpy(),'seasonal_naive':val.demand_lag_7.to_numpy()}
    for name,features in [('historical_xgb',hist),('climate_xgb',hist+weather)]:
        best=None
        for n,depth,lr in configs:
            model=XGBRegressor(n_estimators=n,max_depth=depth,learning_rate=lr,random_state=42,n_jobs=2,tree_method='hist',subsample=.8,colsample_bytree=.8)
            model.fit(train[features],train[TARGET]); p=np.maximum(0,model.predict(val[features])); score=mean_absolute_error(val[TARGET],p)
            tuning.append(dict(model=name,n_estimators=n,max_depth=depth,learning_rate=lr,validation_mae_m3=float(score)))
            print(tuning[-1],flush=True)
            if best is None or score<best[0]: best=(score,model,p)
        fitted[name]=(best[1],features); valpred[name]=best[2]
    winner=min(valpred,key=lambda n:mean_absolute_error(val[TARGET],valpred[n]))
    print('Frozen validation winner:',winner,flush=True)
    testpred={'persistence':test.demand_lag_1.to_numpy(),'seasonal_naive':test.demand_lag_7.to_numpy()}
    for name,(model,features) in fitted.items(): testpred[name]=np.maximum(0,model.predict(test[features]))
    scores=[]; zones=[]; systems=[]; predictions=[]
    for split,frame,ps in [('validation',val,valpred),('test',test,testpred)]:
        for name,p in ps.items():
            q=frame[['date','zone_id',TARGET]].copy(); q['prediction_m3']=p; q['model']=name; q['split']=split; predictions.append(q)
            scores.append(dict(split=split,model=name,**metrics(q[TARGET],q.prediction_m3)))
            for z,b in q.groupby('zone_id'): zones.append(dict(split=split,model=name,zone_id=z,**metrics(b[TARGET],b.prediction_m3)))
            b=q.groupby('date')[[TARGET,'prediction_m3']].sum(); systems.append(dict(split=split,model=name,**metrics(b[TARGET],b.prediction_m3)))
    OUT.mkdir(parents=True,exist_ok=True); MODELS.mkdir(parents=True,exist_ok=True)
    for filename,rows in [('model_comparison',scores),('zone_metrics',zones),('system_metrics',systems),('tuning_results',tuning)]: pd.DataFrame(rows).to_csv(OUT/f'{filename}.csv',index=False)
    pd.concat(predictions,ignore_index=True).to_csv(OUT/'predictions.csv',index=False)
    for name,(model,features) in fitted.items(): joblib.dump(dict(model=model,features=features,target=TARGET),MODELS/f'{name}.joblib')
    summary=dict(validation_selected_model=winner,split_rows=d.split.value_counts().to_dict(),is_synthetic=True,real_world_validation=False,forecast_horizon_days=1,evaluation='Rolling one-day-ahead with observed prior synthetic demand and prior-day climate; no refit after validation. Assumes prior-day data available at forecast issue time.',metrics=scores)
    (OUT/'summary.json').write_text(json.dumps(summary,indent=2),encoding='utf-8'); print(json.dumps(summary,indent=2))

if __name__=='__main__': main()
