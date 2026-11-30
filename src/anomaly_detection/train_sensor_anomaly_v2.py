"""Compare causal sensor feature sets using frozen scenario partitions."""
import argparse, json
from pathlib import Path
import numpy as np
import pandas as pd
import joblib
from xgboost import XGBClassifier
from sklearn.metrics import confusion_matrix
from src.anomaly_detection.train_sensor_anomaly import TYPES, CLASSES, FEATURES, labels, metrics

KEYS=['scenario_id','sensor_id','timestamp_ist']

def matrix(d, cols):
    if not d.sensor_type.isin(TYPES).all(): raise ValueError('Unknown sensor type')
    return np.column_stack([d[cols].to_numpy(dtype=np.float32)]+[d.sensor_type.eq(t).to_numpy(dtype=np.float32) for t in TYPES])

def read_case(path, cols):
    d=pd.read_csv(path,usecols=list(dict.fromkeys(KEYS+cols+['sensor_type','split','sensor_fault','low_pressure_reference','is_synthetic'])))
    if len(d)!=100800 or d.duplicated(KEYS).any() or not d.is_synthetic.eq(True).all() or d.scenario_id.nunique()!=1 or d.split.nunique()!=1: raise ValueError(f'Invalid case: {path}')
    if not np.array_equal(labels(d)==4,d.observed_value.isna().to_numpy()): raise ValueError('Missing label mismatch')
    return d

def predict(model,d,cols):
    available=d.observed_value.notna().to_numpy(); p=np.full(len(d),4,dtype=np.int32)
    if available.any(): p[available]=model.predict(matrix(d.loc[available],cols)).astype(np.int32)
    return p

def main():
    ap=argparse.ArgumentParser(); ap.add_argument('--features',type=Path,required=True); args=ap.parse_args()
    source=args.features; summary=json.loads((source/'summary.json').read_text())
    allcols=[c for c in summary['feature_columns'] if c!='sensor_type']; base=[c for c in FEATURES if c!='history_samples']
    sets={'temporal_baseline':base,'enhanced_temporal':[c for c in allcols if not c.startswith('peer_')],'spatial_temporal':allcols}
    if not set(base)<=set(allcols) or 'history_samples' in allcols: raise ValueError('Feature schema mismatch')
    files={s:[] for s in ('train','validation','test')}; dates={}
    for path in sorted(source.glob('*.csv.gz')):
        d=pd.read_csv(path,usecols=['split','timestamp_ist','scenario_id']); s=d.split.iloc[0]
        if d.split.nunique()!=1 or d.scenario_id.nunique()!=1: raise ValueError('Mixed case')
        date=pd.to_datetime(d.timestamp_ist,utc=True).dt.tz_convert('Asia/Kolkata').dt.date
        if date.nunique()!=1: raise ValueError('Mixed date')
        day=date.iloc[0]
        if day in dates and dates[day]!=s: raise ValueError('Date leakage')
        dates[day]=s; files[s].append(path)
    if {s:len(v) for s,v in files.items()}!={'train':11,'validation':10,'test':10}: raise ValueError('Unexpected split counts')
    out=source.parent/'training'; out.mkdir(exist_ok=False)
    rng=np.random.default_rng(4401); xs=[]; ys=[]
    for path in files['train']:
        d=read_case(path,allcols); y=labels(d); normal=np.flatnonzero(y==0)
        idx=np.sort(np.r_[rng.choice(normal,min(12000,len(normal)),replace=False),np.flatnonzero((y>0)&(y<4))]); xs.append(matrix(d.iloc[idx],allcols)); ys.append(y[idx]); print('Sampled',path.name,len(idx),flush=True)
    X=np.concatenate(xs); y=np.concatenate(ys); del xs,ys,d
    if set(y)!=set(range(4)): raise ValueError('Missing class')
    models={}; records=[]; scores={}; matrices={}
    for name,cols in sets.items():
        idx=[allcols.index(c) for c in cols]+list(range(len(allcols),len(allcols)+len(TYPES)))
        model=XGBClassifier(n_estimators=200,max_depth=5,learning_rate=.05,tree_method='hist',n_jobs=2,random_state=42,objective='multi:softprob',eval_metric='mlogloss')
        model.fit(X[:,idx],y); models[name]=model
        joblib.dump({'model':model,'columns':cols,'types':TYPES,'classes':CLASSES},out/f'{name}.joblib')
        print('Trained',name,flush=True)
    del X,y
    for split in ('validation','test'):
        totals={name:np.zeros((5,5),dtype=np.int64) for name in sets}
        for path in files[split]:
            d=read_case(path,allcols); y=labels(d)
            for name,cols in sets.items():
                p=predict(models[name],d,cols); totals[name]+=confusion_matrix(y,p,labels=range(5))
                if split=='test' and name==selected:
                    r=d[KEYS+['sensor_type','observed_value','sensor_fault','low_pressure_reference','is_synthetic']].copy(); r['predicted_state']=np.array(CLASSES)[p]; r.to_csv(out/f'{d.scenario_id.iloc[0]}_predictions.csv.gz',index=False)
            print('Evaluated',split,path.name,flush=True)
        for name,cm in totals.items():
            precision,recall,f1,support=metrics(cm); macro=float(f1[1:4].mean()); false=float(cm[0,1:].sum()/cm[0].sum()); matrices[f'{split}_{name}']=cm.tolist()
            for i,c in enumerate(CLASSES): records.append(dict(split=split,model=name,state=c,precision=precision[i],recall=recall[i],f1=f1[i],support=int(support[i])))
            print(split,name,'macro F1',macro,'drift F1',f1[2],'normal false alert rate',false,flush=True)
            if split=='validation': scores[name]=(macro,-false)
        if split=='validation': selected=max(scores,key=scores.get); print('Frozen selection:',selected,flush=True)
    pd.DataFrame(records).to_csv(out/'class_metrics.csv',index=False)
    report={'selected_model':selected,'selection_metric':'validation observed-fault macro F1; lower normal false alert rate breaks ties','confusion_matrices':matrices,'feature_sets':sets,'is_synthetic':True,'real_world_validation':False,'independent_fault_realization_tested':False,'production_approved':False}
    (out/'summary.json').write_text(json.dumps(report,indent=2)); print(pd.DataFrame(records).to_string(index=False)); print('Output:',out)

if __name__=='__main__': main()
