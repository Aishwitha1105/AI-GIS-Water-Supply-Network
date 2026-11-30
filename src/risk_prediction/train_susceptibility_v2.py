"""Historical development comparison only; independent approval remains pending."""
import os
os.environ['OMP_NUM_THREADS']='2'
os.environ['OPENBLAS_NUM_THREADS']='2'
from pathlib import Path
import json, gc
import numpy as np
import pandas as pd
import joblib
from sklearn.compose import ColumnTransformer
from sklearn.preprocessing import StandardScaler, OneHotEncoder
from sklearn.pipeline import Pipeline
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import average_precision_score, roc_auc_score, brier_score_loss
from xgboost import XGBClassifier
ROOT=Path(__file__).resolve().parents[2]
BASE=ROOT/'data/processed/pipeline_susceptibility_v2'
OUT=BASE/'development'
MODELS=ROOT/'models/pipeline_susceptibility_v2/development'

def logit(p):
    p=np.clip(p,1e-8,1-1e-8)
    return np.log(p/(1-p)).reshape(-1,1)

def main():
    if OUT.exists() or MODELS.exists(): raise FileExistsError('Preserve existing development outputs')
    meta=json.loads((BASE/'features/summary.json').read_text())
    features=meta['features']; cat=['material_assumed','pipe_class']; num=[f for f in features if f not in cat]
    d=pd.read_csv(BASE/'features/features.csv.gz',parse_dates=['date'],dtype={f:'float32' for f in num})
    assert d.is_synthetic.eq(True).all() and not d.duplicated(['pipe_id','date']).any()
    assert np.isfinite(d[num]).all().all() and d[cat].notna().all().all()
    OUT.mkdir(parents=True); MODELS.mkdir(parents=True)
    rows=[]; selected={}
    for h in (1,7,30):
        target=f'target_{h}d'; end=d.date+pd.to_timedelta(h-1,unit='D')
        masks={'train':d.split.eq('train'),'selection':d.split.eq('validation')&(end<'2023-07-01'),'calibration':d.split.eq('validation')&(d.date>='2023-07-01'),'historical_test':d.split.eq('test')}
        parts={k:d.loc[m&d[target].notna(),['pipe_id','date',target]+features].copy() for k,m in masks.items()}
        X={k:v[features] for k,v in parts.items()}; y={k:v[target].to_numpy(int) for k,v in parts.items()}
        assert all(0<z.sum()<len(z) for z in y.values())
        rate=float(y['train'].mean()); train=parts['train']; stats=train.groupby('pipe_id')[target].agg(['sum','count']); rates=(stats['sum']+100*rate)/(stats['count']+100)
        def baseline(k): return parts[k].pipe_id.map(rates).fillna(rate).to_numpy()
        def hazard(k):
            a=X[k]; mat=a.material_assumed.map({'ductile_iron':1.1,'steel':1.3,'PVC':.8,'HDPE':.65}).to_numpy()
            lam=.18*mat*(a.length_m/200)**.5*(.2/a.diameter_m)**.25*np.exp(.025*a.age_years+1.5*(1-a.condition_at_start)+.5*a.soil_corrosivity_index_assumed+.4*a.external_load_index_assumed+.3*(1-a.installation_quality_index_assumed)+.04*np.maximum(0,a.prior_7d_temperature_c-30)+.1*np.minimum(a.prior_7d_rainfall_mm/100,2))
            return -np.expm1(-h*lam/365.2425)
        def record(name,k,p):
            assert np.isfinite(p).all() and ((p>=0)&(p<=1)).all()
            z=y[k]; rows.append(dict(horizon=h,model=name,period=k,rows=len(z),positives=int(z.sum()),average_precision=float(average_precision_score(z,p)),roc_auc=float(roc_auc_score(z,p)),brier=float(brier_score_loss(z,p))))
        for k in ('selection','calibration','historical_test'):
            record('prevalence',k,np.full(len(y[k]),rate)); record('historical_asset_rate',k,baseline(k)); record('generator_hazard_frozen_state_reference',k,hazard(k))
        candidates={'logistic':LogisticRegression(max_iter=500),'weighted_logistic':LogisticRegression(max_iter=500,class_weight='balanced'),'xgb':XGBClassifier(n_estimators=150,max_depth=3,learning_rate=.05,n_jobs=2,random_state=42,tree_method='hist',eval_metric='logloss'),'weighted_xgb':XGBClassifier(n_estimators=150,max_depth=3,learning_rate=.05,n_jobs=2,random_state=42,tree_method='hist',eval_metric='logloss',scale_pos_weight=(1-rate)/rate)}
        best=-1; winner=None
        for name,est in candidates.items():
            pre=ColumnTransformer([('num',StandardScaler(),num),('cat',OneHotEncoder(handle_unknown='ignore'),cat)])
            model=Pipeline([('preprocess',pre),('classifier',est)])
            model.fit(X['train'],y['train']); p=model.predict_proba(X['selection'])[:,1]; record(name,'selection',p)
            score=rows[-1]['average_precision']; print(h,name,'selection AP',score,flush=True)
            if score>best: best=score; winner=name; chosen=model
            del model; gc.collect()
        cal=LogisticRegression(C=1e3,max_iter=500).fit(logit(chosen.predict_proba(X['calibration'])[:,1]),y['calibration'])
        for k in ('calibration','historical_test'):
            p=chosen.predict_proba(X[k])[:,1]; record(winner,k,p); record(winner+'_calibrated',k,cal.predict_proba(logit(p))[:,1])
        joblib.dump({'model':chosen,'calibrator':cal,'features':features,'horizon_days':h,'approved':False},MODELS/f'horizon_{h}d.joblib')
        selected[str(h)]={'candidate':winner,'selection_ap':best,'historical_rate_selection_ap':next(r['average_precision'] for r in rows if r['horizon']==h and r['model']=='historical_asset_rate' and r['period']=='selection')}
        pd.DataFrame(rows).to_csv(OUT/'metrics.csv',index=False)
        del chosen,parts,X,y; gc.collect()
    summary={'selected_ml_candidates':selected,'is_synthetic':True,'approved':False,'historical_test_previously_examined':True,'selection_period':'2023 first half; windows censored at July 1','calibration_period':'2023 second half','hazard_reference':'Generator formula with frozen current state; not exact multi-day probability or deployable model','metrics':rows}
    (OUT/'summary.json').write_text(json.dumps(summary,indent=2),encoding='utf-8')
    print(pd.DataFrame(rows).to_string(index=False)); print('PASS: historical development comparison; independent approval pending')
if __name__=='__main__': main()
