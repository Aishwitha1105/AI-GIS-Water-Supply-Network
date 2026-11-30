"""Evaluate frozen V2 classifier on fresh synthetic fault realizations."""
import argparse, json, hashlib
from pathlib import Path
import joblib
import numpy as np
import pandas as pd
from sklearn.metrics import confusion_matrix
from src.anomaly_detection.train_sensor_anomaly_v2 import matrix, KEYS
from src.anomaly_detection.train_sensor_anomaly import TYPES, CLASSES, labels, metrics

def main():
    p=argparse.ArgumentParser(); p.add_argument('--features',type=Path,required=True); p.add_argument('--model',type=Path,required=True); a=p.parse_args()
    info=json.loads((a.features/'summary.json').read_text())
    if info['split_counts'] != {'test':1008000}: raise ValueError('Expected test-only robustness features')
    bundle=joblib.load(a.model); cols=bundle['columns']; model=bundle['model']
    if list(bundle['types'])!=list(TYPES) or list(bundle['classes'])!=list(CLASSES): raise ValueError('Model schema mismatch')
    if cols != [c for c in info['feature_columns'] if c!='sensor_type']: raise ValueError('Feature schema mismatch')
    paths=sorted(a.features.glob('*.csv.gz'))
    if len(paths)!=10: raise ValueError('Expected ten scenarios')
    out=a.features.parent/'frozen_evaluation'; out.mkdir(exist_ok=False)
    cm=np.zeros((5,5),dtype=np.int64); seen=set()
    fields=KEYS+['sensor_type','observed_value','sensor_fault','low_pressure_reference','is_synthetic']
    for path in paths:
        d=pd.read_csv(path,dtype={'low_pressure_reference':'boolean'},low_memory=False)
        if len(d)!=100800 or d.duplicated(KEYS).any() or not d.split.eq('test').all() or not d.is_synthetic.eq(True).all() or d.scenario_id.nunique()!=1: raise ValueError(f'Invalid case {path}')
        sid=d.scenario_id.iloc[0]
        if sid in seen or path.name!=f'{sid}.csv.gz': raise ValueError('Scenario mismatch')
        seen.add(sid); y=labels(d); available=d.observed_value.notna().to_numpy()
        if not np.array_equal(y==4,~available): raise ValueError('Availability mismatch')
        pred=np.full(len(d),4,dtype=np.int32); pred[available]=model.predict(matrix(d.loc[available],cols)).astype(np.int32)
        cm+=confusion_matrix(y,pred,labels=range(5)); r=d[fields].copy(); r['predicted_state']=np.asarray(CLASSES)[pred]; r.to_csv(out/f'{sid}_predictions.csv.gz',index=False)
        print('Evaluated',sid,flush=True)
    precision,recall,f1,support=metrics(cm)
    table=pd.DataFrame(dict(state=CLASSES,precision=precision,recall=recall,f1=f1,support=support)); table.to_csv(out/'class_metrics.csv',index=False)
    report={'selection':{'model':'frozen_spatial_temporal'},'test':{'macro_f1':float(f1[1:4].mean()),'drift_f1':float(f1[2]),'false_rate':float(cm[0,1:].sum()/cm[0].sum())},'test_confusion_matrices':{'selected':cm.tolist()},'model_sha256':hashlib.sha256(a.model.read_bytes()).hexdigest(),'is_synthetic':True,'real_world_validation':False,'production_approved':False,'independent_fault_realization_tested':True,'unseen_hydraulic_network_tested':False}
    (out/'summary.json').write_text(json.dumps(report,indent=2)); print(table.to_string(index=False)); print(json.dumps(report,indent=2)); print('Output:',out)
if __name__=='__main__': main()
