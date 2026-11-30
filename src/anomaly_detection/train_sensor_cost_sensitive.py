"""Validation-only cost-sensitive selection for V2 synthetic telemetry."""
import argparse,json
from pathlib import Path
from datetime import datetime
import numpy as np
import pandas as pd
import joblib
from xgboost import XGBClassifier
from src.anomaly_detection.train_sensor_anomaly_v2 import matrix
from src.anomaly_detection.train_sensor_anomaly import TYPES,CLASSES,labels,metrics

KEYS=['scenario_id','sensor_id','timestamp_ist']
def read(path,cols):
    d=pd.read_csv(path,usecols=list(dict.fromkeys(KEYS+cols+['sensor_type','split','sensor_fault','low_pressure_reference','is_synthetic'])),dtype={'low_pressure_reference':'boolean'})
    if len(d)!=100800 or d.duplicated(KEYS).any() or not d.is_synthetic.eq(True).all() or d.split.nunique()!=1 or d.scenario_id.nunique()!=1: raise ValueError(path)
    if not np.array_equal(labels(d)==4,d.observed_value.isna().to_numpy()): raise ValueError('Missing mismatch')
    return d

def probabilities(model,d,cols):
    ok=d.observed_value.notna().to_numpy(); p=np.zeros((len(d),4),np.float32)
    p[ok]=model.predict_proba(matrix(d.loc[ok],cols)); return p,ok

def decide(p,ok,weights):
    pred=np.full(len(p),4,np.int32); pred[ok]=np.argmax(p[ok]*np.asarray(weights,dtype=np.float32),axis=1); return pred

def cmatrix(y,p): return np.bincount(5*y+p,minlength=25).reshape(5,5)
def score(cm):
    pr,re,f,s=metrics(cm); return dict(macro_f1=float(f[1:4].mean()),drift_f1=float(f[2]),drift_recall=float(re[2]),false_rate=float(cm[0,1:].sum()/cm[0].sum()))

def main():
    ap=argparse.ArgumentParser(); ap.add_argument('--features',type=Path,required=True); a=ap.parse_args(); source=a.features
    bundle=joblib.load(source.parent/'training/spatial_temporal.joblib'); cols=bundle['columns']; original=bundle['model']
    if bundle['types']!=TYPES or bundle['classes']!=CLASSES: raise ValueError('Model schema mismatch')
    files={s:[] for s in ('train','validation','test')}; dates={}
    for path in sorted(source.glob('*.csv.gz')):
        d=pd.read_csv(path,usecols=['split','timestamp_ist']); s=d.split.iloc[0]; day=pd.to_datetime(d.timestamp_ist,utc=True).dt.tz_convert('Asia/Kolkata').dt.date
        if d.split.nunique()!=1 or day.nunique()!=1 or dates.get(day.iloc[0],s)!=s: raise ValueError('Split leakage')
        dates[day.iloc[0]]=s; files[s].append(path)
    if list(map(len,files.values()))!=[11,10,10]: raise ValueError('Unexpected partitions')
    out=source.parent/('cost_sensitive_'+datetime.now().strftime('%Y%m%d_%H%M%S_%f')); out.mkdir()
    rng=np.random.default_rng(4401); xs=[]; ys=[]
    for path in files['train']:
        d=read(path,cols); y=labels(d); n=np.flatnonzero(y==0); idx=np.sort(np.r_[rng.choice(n,min(12000,len(n)),replace=False),np.flatnonzero((y>0)&(y<4))]); xs.append(matrix(d.iloc[idx],cols)); ys.append(y[idx])
    X=np.concatenate(xs); y=np.concatenate(ys); del xs,ys,d
    weighted=XGBClassifier(n_estimators=200,max_depth=5,learning_rate=.05,tree_method='hist',n_jobs=2,random_state=42,objective='multi:softprob',eval_metric='mlogloss')
    weighted.fit(X,y,sample_weight=np.array([1.,3.,2.,1.5])[y]); del X,y
    models={'original':original,'weighted':weighted}; grid=[(1.,s,d,t) for s in (1.,1.5,2.,3.) for d in (1.,1.5,2.,3.) for t in (1.,1.5)]
    totals={(n,w):np.zeros((5,5),np.int64) for n in models for w in grid}
    for path in files['validation']:
        d=read(path,cols); y=labels(d)
        for n,m in models.items():
            p,ok=probabilities(m,d,cols)
            for w in grid: totals[n,w]+=cmatrix(y,decide(p,ok,w))
        print('Validation:',path.name,flush=True)
    rows=[dict(model=n,weights=list(w),**score(cm)) for (n,w),cm in totals.items()]; feasible=[r for r in rows if r['false_rate']<=.01]
    if not feasible: raise RuntimeError('No feasible validation candidate')
    winner=max(feasible,key=lambda r:(r['macro_f1'],-r['false_rate'])); print('Frozen selection:',winner,flush=True)
    pd.DataFrame(rows).to_csv(out/'validation_grid.csv',index=False)
    joblib.dump(dict(model=models[winner['model']],columns=cols,types=TYPES,classes=CLASSES,decision_weights=winner['weights']),out/'selected.joblib')
    totals_test={n:np.zeros((5,5),np.int64) for n in ('baseline','selected')}
    for path in files['test']:
        d=read(path,cols); y=labels(d)
        for n,m,w in [('baseline',original,[1]*4),('selected',models[winner['model']],winner['weights'])]:
            p,ok=probabilities(m,d,cols); pred=decide(p,ok,w); totals_test[n]+=cmatrix(y,pred)
            if n=='selected':
                r=d[KEYS+['sensor_type','observed_value','sensor_fault','low_pressure_reference','is_synthetic']].copy(); r['predicted_state']=np.array(CLASSES)[pred]; r.to_csv(out/f'{d.scenario_id.iloc[0]}_predictions.csv.gz',index=False)
        print('Retrospective test:',path.name,flush=True)
    report=dict(selection=winner,validation_candidates=len(rows),test={n:score(cm) for n,cm in totals_test.items()},test_confusion_matrices={n:cm.tolist() for n,cm in totals_test.items()},is_synthetic=True,real_world_validation=False,production_approved=False,independent_fault_realization_tested=False,probabilities_calibrated=False)
    (out/'summary.json').write_text(json.dumps(report,indent=2)); print(json.dumps(report,indent=2)); print('Output:',out)
if __name__=='__main__': main()
