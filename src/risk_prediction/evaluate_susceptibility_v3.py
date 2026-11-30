"""Evaluate frozen V3 winners and frozen asset-rate benchmarks, without fitting."""
import argparse,json,hashlib
from pathlib import Path
from datetime import datetime
import joblib
import numpy as np
import pandas as pd
from sklearn.metrics import average_precision_score,roc_auc_score,brier_score_loss

def main():
    p=argparse.ArgumentParser(); p.add_argument('--development',type=Path,required=True); p.add_argument('--features',type=Path,nargs='+',required=True); a=p.parse_args()
    records=[]; ranking=[]; hashes={}
    for folder in a.features:
        if folder.resolve()==(a.development.parent/'features').resolve(): raise ValueError('Use independent features only')
        s=json.loads((folder/'summary.json').read_text())
        d=pd.read_csv(folder/'features.csv.gz',parse_dates=['date']); d=d.loc[d.split.eq('test')].copy()
        if not d.is_synthetic.eq(True).all() or d.duplicated(['pipe_id','date']).any(): raise ValueError('Invalid test records')
        x=pd.get_dummies(d[s['baseline_features']+s['hydraulic_features']],columns=['material_assumed','pipe_class'],dtype=np.float32).astype(np.float32)
        for h in (1,7,30):
            path=a.development/f'horizon_{h}d.joblib'; hashes[path.name]=hashlib.sha256(path.read_bytes()).hexdigest(); b=joblib.load(path)
            if b['baseline_features']!=s['baseline_features'] or b['hydraulic_features']!=s['hydraulic_features']: raise ValueError('Feature mismatch')
            k=f'failure_within_{h}d'; m=d[k].notna(); y=d.loc[m,k].to_numpy(dtype=int)
            rate=d.loc[m,'pipe_id'].map(b['asset_rates']).fillna(b['prior']).to_numpy(); model=b['model']; name=b['model_name']
            pred=rate if name=='asset_rate' else np.full(len(y),b['prior']) if name=='prevalence' else model.predict_proba(x.loc[m].reindex(columns=b['columns'],fill_value=0))[:,1]
            candidates={'prevalence':np.full(len(y),b['prior']),'asset_rate':rate,'frozen_winner':pred}
            if b['calibrator'] is not None:
                q=np.clip(pred,1e-7,1-1e-7); candidates['frozen_winner_calibrated']=b['calibrator'].predict_proba(np.log(q/(1-q)).reshape(-1,1))[:,1]
            t=d.loc[m,['date','pipe_id','hydraulic_exposure_available']].copy(); t['y']=y
            for n,v in candidates.items():
                for subset,mask in [('all',np.ones(len(y),dtype=bool)),('hydraulic',t.hydraulic_exposure_available.to_numpy(dtype=bool)),('no_hydraulic',~t.hydraulic_exposure_available.to_numpy(dtype=bool))]:
                    z=y[mask]; q=v[mask]; both=len(np.unique(z))==2
                    records.append(dict(realization=folder.parent.name,horizon=h,model=n,winner=name,subset=subset,rows=len(z),positives=int(z.sum()),ap=float(average_precision_score(z,q)) if both else None,roc_auc=float(roc_auc_score(z,q)) if both else None,brier=float(brier_score_loss(z,q)) if len(z) else None))
                if n not in ('asset_rate','frozen_winner'): continue
                t['score']=v
                for top in (5,10,20):
                    ranked=t.sort_values(['date','score','pipe_id'],ascending=[True,False,True]); chosen=ranked.groupby('date').head(top)
                    counts=t.groupby('date').y.agg(['sum','count']); expected=(counts['sum']*np.minimum(top,counts['count'])/counts['count']).sum(); captured=int(chosen.y.sum())
                    ranking.append(dict(realization=folder.parent.name,horizon=h,model=n,top_k=top,positive_windows=int(y.sum()),captured_windows=captured,random_expected=float(expected),lift=float(captured/expected) if expected else None))
    out=a.development.parent/('robustness_'+datetime.now().strftime('%Y%m%d_%H%M%S_%f')); out.mkdir(exist_ok=False)
    df=pd.DataFrame(records); df.to_csv(out/'metrics.csv',index=False); r=pd.DataFrame(ranking); r.to_csv(out/'ranking.csv',index=False)
    (out/'summary.json').write_text(json.dumps(dict(model_sha256=hashes,realizations=[str(f) for f in a.features],retrained=False,is_synthetic=True,real_world_validation=False,production_approved=False),indent=2))
    print(df[df.subset.eq('all')].to_string(index=False)); print(r.to_string(index=False)); print('Output:',out)
if __name__=='__main__': main()
