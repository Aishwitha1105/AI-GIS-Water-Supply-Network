"""Train a causal hybrid sensor fault detector; scenario-held-out evaluation."""
from pathlib import Path
import json
import numpy as np
import pandas as pd
import joblib
from xgboost import XGBClassifier
from sklearn.metrics import confusion_matrix, precision_recall_fscore_support

ROOT=Path(__file__).resolve().parents[2]
BASE=ROOT/'data/processed/sensor_anomaly'
SOURCE=ROOT/'data/simulated/sensor_monitoring/virtual_sensors'
TYPES=['pressure','pipe_flow','pump_flow','tank_level']
CLASSES=['none','spike','drift','stuck','unavailable']
KEYS=['scenario_id','sensor_id','timestamp_ist']
FEATURES=['observed_value','lag_1','change_1','lag_2','change_2','lag_6','change_6','lag_12','change_12','absolute_change_1']+[f'{p}_{w}' for w in (3,6,12,24) for p in ('prior_mean','prior_std','deviation')]+['missing_now','missing_run','repeat_run','history_samples']

def require(ok,msg):
    if not ok: raise ValueError(msg)

def matrix(d):
    require(d.sensor_type.isin(TYPES).all(),'Unknown sensor type')
    x=d[FEATURES].to_numpy(dtype=np.float32)
    return np.column_stack([x]+[d.sensor_type.eq(t).to_numpy(dtype=np.float32) for t in TYPES])

def labels(d):
    y=d.sensor_fault.replace({'missing':'unavailable','communication_outage':'unavailable'})
    require(y.isin(CLASSES).all(),'Unknown label')
    return y.map(dict(zip(CLASSES,range(5)))).to_numpy(dtype=np.int32)

def baseline(d):
    # Deliberately simple engineering heuristic; not a calibrated standard.
    scale=d.sensor_type.map({'pressure':1.,'pipe_flow':1.,'pump_flow':1.,'tank_level':.1}).to_numpy()
    p=np.zeros(len(d),dtype=np.int32)
    p[np.abs(d.deviation_24.to_numpy())>5*scale]=2
    p[d.repeat_run.to_numpy()>=3]=3
    p[d.absolute_change_1.to_numpy()>8*scale]=1
    p[d.missing_now.to_numpy()==1]=4
    return p

def predict(model,d):
    missing=d.missing_now.to_numpy()==1
    p=np.full(len(d),4,dtype=np.int32)
    if (~missing).any(): p[~missing]=model.predict(matrix(d.loc[~missing])).astype(np.int32)
    return p

def read_case(row):
    d=pd.read_csv(
    BASE/'features'/f'{row.scenario_id}.csv.gz',
    dtype={'low_pressure_reference': 'boolean'})
    require(len(d)==100800 and d.scenario_id.eq(row.scenario_id).all() and d.split.eq(row.split).all(),'Case mismatch')
    require(not d.duplicated(KEYS).any() and d.is_synthetic.eq(True).all(),'Invalid keys/provenance')
    require(d.missing_now.eq(d.observed_value.isna().astype(int)).all(),'Missing feature mismatch')
    require(np.array_equal(labels(d)==4,d.missing_now.to_numpy()==1),'Missing label mismatch')
    return d

def metrics(cm):
    tp=np.diag(cm); support=cm.sum(1); predicted=cm.sum(0)
    precision=np.divide(tp,predicted,out=np.zeros(5),where=predicted>0)
    recall=np.divide(tp,support,out=np.zeros(5),where=support>0)
    f1=np.divide(2*precision*recall,precision+recall,out=np.zeros(5),where=precision+recall>0)
    return precision,recall,f1,support

def main():
    man=pd.read_csv(SOURCE/'scenario_manifest.csv')
    require(man.groupby('split').size().to_dict()=={'train':11,'validation':10,'test':10} and man.scenario_id.is_unique,'Manifest mismatch')
    require(man.groupby('date').split.nunique().max()==1,'Date leakage')
    summary=json.loads((BASE/'features/summary.json').read_text())
    require(set(summary['feature_columns'])==set(FEATURES+['sensor_type']),'Feature schema mismatch')
    out=BASE/'training'; out.mkdir(parents=True,exist_ok=True)
    require(not (out/'summary.json').exists(),'Completed run exists')
    rng=np.random.default_rng(42); xs=[]; ys=[]
    for row in man[man.split=='train'].itertuples():
        d=read_case(row); y=labels(d)
        # Keep all observed faults, sample at most 12000 normal readings per case.
        normal=np.flatnonzero(y==0); idx=np.sort(np.r_[rng.choice(normal,min(12000,len(normal)),replace=False),np.flatnonzero((y>0)&(y<4))])
        xs.append(matrix(d.iloc[idx])); ys.append(y[idx]); print('Training sample:',row.scenario_id,len(idx),flush=True)
    X=np.concatenate(xs); y=np.concatenate(ys); del xs,ys,d
    require(set(y)==set(range(4)),'Missing training class')
    model=XGBClassifier(n_estimators=200,max_depth=5,learning_rate=.05,tree_method='hist',n_jobs=2,random_state=42,objective='multi:softprob',eval_metric='mlogloss')
    model.fit(X,y); train_counts=np.bincount(y,minlength=4).tolist(); del X,y
    records=[]; matrices={}; cases=[]; selected=None
    for split in ('validation','test'):
        totals={n:np.zeros((5,5),dtype=np.int64) for n in ('rules','xgboost')}
        for row in man[man.split==split].itertuples():
            d=read_case(row); y=labels(d); preds={'rules':baseline(d),'xgboost':predict(model,d)}
            for name,p in preds.items():
                cm=confusion_matrix(y,p,labels=range(5)); totals[name]+=cm
                cases.append({'split':split,'scenario_id':row.scenario_id,'scenario_family':row.scenario_family,'model':name,'normal_false_alerts':int(cm[0,1:].sum()),'normal_rows':int(cm[0].sum())})
            if split=='test':
                result=d[KEYS+['sensor_type','observed_value','sensor_fault','low_pressure_reference']].copy()
                result['predicted_state']=np.array(CLASSES)[preds[selected]]; result['is_synthetic']=True
                result.to_csv(out/f'{row.scenario_id}_predictions.csv.gz',index=False)
            print('Evaluated:',split,row.scenario_id,flush=True)
        scores={}
        for name,cm in totals.items():
            precision,recall,f1,support=metrics(cm); scores[name]=float(f1[1:4].mean())
            matrices[f'{split}_{name}']=cm.tolist()
            for i,c in enumerate(CLASSES): records.append(dict(split=split,model=name,state=c,precision=precision[i],recall=recall[i],f1=f1[i],support=int(support[i])))
            print(split,name,'observed fault macro F1:',scores[name],'normal false alert rate:',cm[0,1:].sum()/cm[0].sum(),flush=True)
        if split=='validation': selected=max(scores,key=scores.get); print('Frozen selection:',selected,flush=True)
    model_dir=ROOT/'models/sensor_anomaly'; model_dir.mkdir(parents=True,exist_ok=True)
    joblib.dump(model,model_dir/'xgboost.joblib')
    pd.DataFrame(records).to_csv(out/'class_metrics.csv',index=False); pd.DataFrame(cases).to_csv(out/'scenario_metrics.csv',index=False)
    report=dict(selected_model=selected,selection_metric='validation macro F1 of spike, drift, stuck',training_sample_counts=dict(zip(CLASSES[:4],train_counts)),class_order=CLASSES,feature_order=FEATURES+['type_'+t for t in TYPES],confusion_matrices=matrices,is_synthetic=True,real_world_validation=False,notes='Normal training rows subsampled; probabilities not calibrated. Missing causes merged. Test scenarios evaluated without tuning. Event delay evaluation pending.')
    (out/'summary.json').write_text(json.dumps(report,indent=2),encoding='utf-8'); print(pd.DataFrame(records).to_string(index=False)); print('PASS: training and held-out evaluation completed'); print('Output:',out)

if __name__=='__main__': main()
