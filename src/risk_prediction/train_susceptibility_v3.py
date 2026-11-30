"""Temporal synthetic susceptibility comparison; no production approval."""
import argparse,json
from pathlib import Path
import numpy as np
import pandas as pd
import joblib
from sklearn.metrics import average_precision_score,roc_auc_score,brier_score_loss
from sklearn.linear_model import LogisticRegression
from xgboost import XGBClassifier

def metrics(y,p):
    return dict(rows=len(y),positives=int(y.sum()),ap=float(average_precision_score(y,p)),roc_auc=float(roc_auc_score(y,p)) if len(np.unique(y))==2 else None,brier=float(brier_score_loss(y,p)))

def main():
    parser=argparse.ArgumentParser(); parser.add_argument('--features',type=Path,required=True); a=parser.parse_args()
    s=json.loads((a.features/'summary.json').read_text()); base=s['baseline_features']; hyd=s['hydraulic_features']
    d=pd.read_csv(a.features/'features.csv.gz',parse_dates=['date']); assert d.is_synthetic.eq(True).all()
    x=pd.get_dummies(d[base+hyd],columns=['material_assumed','pipe_class'],dtype=np.float32).astype(np.float32)
    baseline=[c for c in x if c not in hyd]; out=a.features.parent/'development'; out.mkdir(exist_ok=False)
    records=[]; winners={}
    for h in (1,7,30):
        k=f'failure_within_{h}d'; valid=d[k].notna(); end=d.date+pd.to_timedelta(h-1,unit='D')
        masks={'train':valid & d.split.eq('train'),'selection':valid & d.split.eq('validation') & (end<pd.Timestamp('2023-07-01')),'calibration':valid & d.split.eq('validation') & (d.date>=pd.Timestamp('2023-07-01')),'test':valid & d.split.eq('test')}
        ys={n:d.loc[m,k].to_numpy(dtype=int) for n,m in masks.items()}; assert all(len(np.unique(y))==2 for y in ys.values())
        rates=d.loc[masks['train']].groupby('pipe_id')[k].agg(['sum','count']); prior=ys['train'].mean(); rates=(rates['sum']+100*prior)/(rates['count']+100)
        candidates={}; scores={}
        for name in ('prevalence','asset_rate','baseline_xgb','hydraulic_xgb'):
            cols=baseline if name=='baseline_xgb' else list(x.columns)
            model=None
            if name.endswith('xgb'):
                model=XGBClassifier(n_estimators=200,max_depth=3,learning_rate=.05,subsample=.85,colsample_bytree=.85,n_jobs=2,random_state=42,tree_method='hist',eval_metric='logloss')
                model.fit(x.loc[masks['train'],cols],ys['train'])
            def predict(m):
                if name=='prevalence': return np.full(int(m.sum()),prior)
                if name=='asset_rate': return d.loc[m,'pipe_id'].map(rates).fillna(prior).to_numpy()
                return model.predict_proba(x.loc[m,cols])[:,1]
            p=predict(masks['selection']); scores[name]=average_precision_score(ys['selection'],p)
            candidates[name]=(model,cols)
            records.append(dict(horizon=h,model=name,partition='selection',**metrics(ys['selection'],p)))
        winner=max(scores,key=scores.get); winners[str(h)]=winner
        for name,(model,cols) in candidates.items():
            def predict(m):
                if name=='prevalence': return np.full(int(m.sum()),prior)
                if name=='asset_rate': return d.loc[m,'pipe_id'].map(rates).fillna(prior).to_numpy()
                return model.predict_proba(x.loc[m,cols])[:,1]
            cal=None
            if model is not None:
                def logit(p):
                    p=np.clip(p,1e-7,1-1e-7); return np.log(p/(1-p)).reshape(-1,1)
                cal=LogisticRegression().fit(logit(predict(masks['calibration'])),ys['calibration'])
            for part,m in [('test',masks['test']),('test_hydraulic',masks['test'] & d.hydraulic_exposure_available),('test_no_hydraulic',masks['test'] & ~d.hydraulic_exposure_available)]:
                y=d.loc[m,k].to_numpy(dtype=int)
                if not len(y) or not y.sum(): continue
                p=predict(m); records.append(dict(horizon=h,model=name,partition=part,**metrics(y,p)))
                if cal is not None: records.append(dict(horizon=h,model=name,partition=part+'_calibrated',**metrics(y,cal.predict_proba(logit(p))[:,1])))
            if name==winner: joblib.dump(dict(model=model,columns=cols,calibrator=cal,asset_rates=rates,prior=prior,model_name=name,baseline_features=base,hydraulic_features=hyd),out/f'horizon_{h}d.joblib')
        print('Horizon',h,'selection winner:',winner,flush=True)
        pd.DataFrame(records).to_csv(out/'metrics.csv',index=False)
    summary=dict(selection_winners=winners,is_synthetic=True,real_world_validation=False,production_approved=False,independent_realization_tested=False)
    (out/'summary.json').write_text(json.dumps(summary,indent=2)); print(pd.DataFrame(records).query("partition == 'test'").to_string(index=False)); print(json.dumps(summary,indent=2)); print('Output:',out)
if __name__=='__main__': main()
