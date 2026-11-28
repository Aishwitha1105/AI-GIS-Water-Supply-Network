from pathlib import Path
import json
import numpy as np
import pandas as pd
import joblib
from sklearn.compose import ColumnTransformer
from sklearn.preprocessing import OneHotEncoder, StandardScaler
from sklearn.pipeline import Pipeline
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import (average_precision_score, roc_auc_score, brier_score_loss, precision_recall_curve, precision_score, recall_score, f1_score)
from xgboost import XGBClassifier

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / 'data/simulated'
OUT = ROOT / 'data/processed/pipeline_susceptibility'
MODELS = ROOT / 'models/pipeline_susceptibility'
NUM = ['length_m','diameter_m','age_years','condition_at_start','prior_failure_count','burial_depth_m_assumed','installation_quality_index_assumed','soil_corrosivity_index_assumed','external_load_index_assumed','prior_7d_temperature_c','prior_7d_rainfall_mm']
CAT = ['material_assumed','pipe_class']
FEATURES = NUM + CAT

def main():
    h = pd.read_csv(DATA/'failure_history/pipeline_daily_history.csv.gz')
    a = pd.read_csv(DATA/'asset_attributes/pipeline_attributes.csv')
    assert len(h)==792701 and len(a)==217
    assert not h.duplicated(['pipe_id','date']).any() and a.pipe_id.is_unique
    assert h.pipe_id.isin(a.pipe_id).all()
    assert h.failure_today.isin([0,1]).all()
    h['date'] = pd.to_datetime(h.date)
    expected = np.where(h.date < '2023-01-01','train',np.where(h.date < '2024-01-01','validation','test'))
    assert (h.split==expected).all()
    repair = h.under_repair_at_start.astype(str).str.lower().map({'true':True,'false':False,'1':True,'0':False})
    assert repair.notna().all()
    eligible = ~repair & (h.prior_weather_days>=7)
    assert not (repair & h.failure_today.eq(1)).any()
    d = h.loc[eligible].merge(a[['pipe_id']+[c for c in FEATURES if c not in h.columns]],on='pipe_id',validate='many_to_one')
    assert d[FEATURES].notna().all().all() and np.isfinite(d[NUM]).all().all()
    parts = {s:d[d.split==s].copy() for s in ['train','validation','test']}
    X = {s:p[FEATURES] for s,p in parts.items()}
    y = {s:p.failure_today.to_numpy(dtype=int) for s,p in parts.items()}
    counts = {s:{'rows':len(v),'failures':int(v.sum()),'prevalence':float(v.mean())} for s,v in y.items()}
    print(json.dumps(counts,indent=2),flush=True)
    assert all(0<v.sum()<len(v) for v in y.values())
    def pre():
        return ColumnTransformer([('numeric',StandardScaler(),NUM),('category',OneHotEncoder(handle_unknown='ignore',sparse_output=False),CAT)])
    candidates = {'logistic':LogisticRegression(max_iter=500,C=1.0), 'xgb_depth3':XGBClassifier(n_estimators=200,max_depth=3,learning_rate=.05,n_jobs=2,random_state=42,tree_method='hist',eval_metric='logloss'), 'xgb_depth5':XGBClassifier(n_estimators=300,max_depth=5,learning_rate=.03,n_jobs=2,random_state=42,tree_method='hist',eval_metric='logloss')}
    fitted={}; scores={'prevalence':float(y['validation'].mean())}; valpred={'prevalence':np.full(len(y['validation']),y['train'].mean())}
    for name,est in candidates.items():
        model=Pipeline([('preprocess',pre()),('classifier',est)])
        model.fit(X['train'],y['train']); fitted[name]=model
        p=model.predict_proba(X['validation'])[:,1]; valpred[name]=p
        scores[name]=float(average_precision_score(y['validation'],p)); print(name,scores[name],flush=True)
    winner=max(scores,key=scores.get)
    thresholds={}
    for name,p in valpred.items():
        precision,recall,t=precision_recall_curve(y['validation'],p)
        f=2*precision[:-1]*recall[:-1]/np.maximum(precision[:-1]+recall[:-1],1e-15)
        thresholds[name]=float(t[np.argmax(f)])
    print('Frozen validation winner:',winner,flush=True)
    rows=[]; predictions=[]; calibration=[]
    for split in ['validation','test']:
        for name in scores:
            p=valpred[name] if split=='validation' else (np.full(len(y[split]),y['train'].mean()) if name=='prevalence' else fitted[name].predict_proba(X[split])[:,1])
            z=y[split]; flag=p>=thresholds[name]
            rows.append(dict(split=split,model=name,average_precision=float(average_precision_score(z,p)),roc_auc=float(roc_auc_score(z,p)),brier=float(brier_score_loss(z,p)),threshold=thresholds[name],precision=float(precision_score(z,flag,zero_division=0)),recall=float(recall_score(z,flag,zero_division=0)),f1=float(f1_score(z,flag,zero_division=0)),alerts=int(flag.sum()),mean_probability=float(p.mean())))
            q=parts[split][['pipe_id','date','split','failure_today']].copy(); q['model']=name; q['probability']=p; q['alert']=flag; predictions.append(q)
            bins=pd.DataFrame({'p':p,'y':z}); bins['bin']=pd.cut(p,[-1e-12,.0005,.001,.002,.005,.01,.02,.05,.1,1],include_lowest=True)
            for b,g in bins.groupby('bin',observed=True):
                calibration.append(dict(split=split,model=name,bin=str(b),rows=len(g),mean_probability=g.p.mean(),observed_rate=g.y.mean()))
    OUT.mkdir(parents=True,exist_ok=True); MODELS.mkdir(parents=True,exist_ok=True)
    pd.DataFrame(rows).to_csv(OUT/'model_comparison.csv',index=False)
    pd.concat(predictions,ignore_index=True).to_csv(OUT/'predictions.csv.gz',index=False,compression='gzip')
    pd.DataFrame(calibration).to_csv(OUT/'calibration.csv',index=False)
    for name,model in fitted.items(): joblib.dump(model,MODELS/f'{name}.joblib')
    summary=dict(validation_selected_model=winner,validation_average_precision=scores,thresholds=thresholds,split_counts=counts,excluded_rows=int(len(h)-len(d)),features=FEATURES,baseline_probability=float(y['train'].mean()),is_synthetic=True,real_world_validation=False,forecast_horizon_days=1,notes='Unweighted models; thresholds maximize validation F1; no refit or test tuning. Probabilities not post-hoc calibrated. Same synthetic assets across chronological splits.',metrics=rows)
    (OUT/'summary.json').write_text(json.dumps(summary,indent=2)); print(json.dumps(summary,indent=2))

if __name__=='__main__': main()
