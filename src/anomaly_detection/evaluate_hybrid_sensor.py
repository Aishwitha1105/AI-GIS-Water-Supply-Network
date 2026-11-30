"""Validation-selected causal statistical additions to frozen V2 classifier."""
import argparse,json,itertools
from pathlib import Path
import numpy as np
import pandas as pd
import joblib
from sklearn.metrics import confusion_matrix
from src.anomaly_detection.train_sensor_anomaly_v2 import matrix, labels, metrics, CLASSES

def evidence(d):
    r=d.robust_residual_24.clip(-10,10).to_numpy().reshape(-1,288)
    pos=np.zeros_like(r); neg=np.zeros_like(r); ew=np.zeros_like(r)
    for t in range(288):
        v=r[:,t]; valid=np.isfinite(v)
        p=pos[:,t-1] if t else 0; n=neg[:,t-1] if t else 0; e=ew[:,t-1] if t else 0
        pos[:,t]=np.where(valid,np.maximum(0,p+v-.75),0)
        neg[:,t]=np.where(valid,np.maximum(0,n-v-.75),0)
        ew[:,t]=np.where(valid,.25*v+.75*e,0)
    drift=np.maximum(pos,neg).ravel(); ew=np.abs(ew.ravel())
    spike=d.robust_residual_3.abs().to_numpy()
    peer=d.peer_residual_1.abs().to_numpy()
    spike=np.where(d.peer_count_1.to_numpy()>0,np.minimum(spike,2*peer),spike)
    return spike,drift,ew

def apply(base,ev,config):
    s,c,e=ev; a,b,h=config; p=base.copy()
    p[(base==0)&(c>b)&(e>h)]=2
    p[(base==0)&(s>a)]=1
    return p

def main():
    ap=argparse.ArgumentParser(); ap.add_argument('--features',type=Path,required=True); args=ap.parse_args(); src=args.features
    bundle=joblib.load(src.parent/'training/spatial_temporal.joblib'); cols=bundle['columns']; model=bundle['model']
    configs=list(itertools.product([6.,10.,float('inf')],[12.,24.,48.,float('inf')],[2.,4.]))
    baseline=(float('inf'),float('inf'),4.); totals={c:np.zeros((5,5),dtype=np.int64) for c in configs}
    files={s:[] for s in ('validation','test')}
    for path in sorted(src.glob('*.csv.gz')):
        split=pd.read_csv(path,usecols=['split'],nrows=1).split.iloc[0]
        if split in files: files[split].append(path)
    if any(len(v)!=10 for v in files.values()): raise ValueError('Unexpected partitions')
    def load(path):
        d=pd.read_csv(path,dtype={'low_pressure_reference':'boolean'}).sort_values(['sensor_id','timestamp_ist']).reset_index(drop=True)
        if len(d)!=100800 or d.duplicated(['sensor_id','timestamp_ist']).any() or not d.groupby('sensor_id').size().eq(288).all(): raise ValueError('Invalid case')
        y=labels(d); available=d.observed_value.notna().to_numpy(); p=np.full(len(d),4,dtype=int); p[available]=model.predict(matrix(d.loc[available],cols)); return d,y,p,evidence(d)
    def score(cm):
        _,_,f,_=metrics(cm); return dict(macro_f1=float(f[1:4].mean()),drift_f1=float(f[2]),false_rate=float(cm[0,1:].sum()/cm[0].sum()))
    for path in files['validation']:
        d,y,p,ev=load(path)
        for c in configs: totals[c]+=confusion_matrix(y,apply(p,ev,c),labels=range(5))
        print('Validation',path.name,flush=True)
    scores={c:score(cm) for c,cm in totals.items()}; eligible=[c for c in configs if scores[c]['false_rate']<=.01]
    if not eligible: raise ValueError('No eligible configuration')
    selected=max(eligible,key=lambda c:(scores[c]['macro_f1'],-scores[c]['false_rate'],c==baseline))
    encode=lambda c:[None if np.isinf(x) else x for x in c]
    out=src.parent/'hybrid_evaluation'; out.mkdir(exist_ok=False)
    pd.DataFrame([dict(config=str(encode(c)),**s) for c,s in scores.items()]).to_csv(out/'validation_grid.csv',index=False)
    print('Frozen selection',encode(selected),scores[selected],flush=True)
    cm=np.zeros((5,5),dtype=np.int64)
    for path in files['test']:
        d,y,p,ev=load(path); pred=apply(p,ev,selected); cm+=confusion_matrix(y,pred,labels=range(5))
        r=d[['scenario_id','sensor_id','timestamp_ist','sensor_type','observed_value','sensor_fault','low_pressure_reference','is_synthetic']].copy(); r['predicted_state']=np.array(CLASSES)[pred]; r.to_csv(out/f'{d.scenario_id.iloc[0]}_predictions.csv.gz',index=False)
        print('Test',path.name,flush=True)
    report=dict(selection={'thresholds':encode(selected),**scores[selected]},validation_candidates=len(configs),test=score(cm),test_confusion_matrices={'selected':cm.tolist()},is_synthetic=True,real_world_validation=False,production_approved=False,independent_fault_realization_tested=False)
    (out/'summary.json').write_text(json.dumps(report,indent=2)); print(json.dumps(report,indent=2)); print('Output:',out)
if __name__=='__main__': main()
