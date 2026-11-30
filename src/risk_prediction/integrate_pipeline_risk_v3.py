"""Historical synthetic decision support; never a live failure warning."""
import argparse,json,hashlib
from pathlib import Path
from datetime import datetime
import joblib
import numpy as np
import pandas as pd

def require(ok,msg):
    if not ok: raise ValueError(msg)

def main():
    p=argparse.ArgumentParser(); p.add_argument('--date',default='2025-12-31'); p.add_argument('--run',type=Path,required=True); a=p.parse_args()
    date=pd.Timestamp(a.date).strftime('%Y-%m-%d'); require('2024-01-01'<=date<='2025-12-31','Use historical test date')
    old=Path('data/processed/maintenance/run_20261126_145950_122922/pipeline_maintenance_priorities.csv')
    assets=Path('data/simulated/asset_attributes/pipeline_attributes.csv')
    features=a.run/'features/features.csv.gz'; meta=a.run/'features/summary.json'
    paths=[old,assets,features,meta]+[a.run/'development'/f'horizon_{h}d.joblib' for h in (1,7,30)]
    def digest(p):
        h=hashlib.sha256()
        with p.open('rb') as f:
            for b in iter(lambda:f.read(1048576),b''): h.update(b)
        return h.hexdigest()
    hashes={str(p):digest(p) for p in paths}
    d=pd.read_csv(old).set_index('pipe_id'); at=pd.read_csv(assets).set_index('pipe_id')
    require(len(d)==217 and d.index.is_unique and at.index.is_unique and set(d.index)==set(at.index),'Asset coverage')
    require(d.is_synthetic.eq(True).all() and at.is_synthetic.eq(True).all(),'Synthetic provenance')
    require(d.network_id.eq('custom_network_v1').all() and at.network_id.eq('custom_network_v1').all(),'Network mismatch')
    for c in ['length_m','diameter_m','start_node_id','end_node_id','pipe_class']:
        require(d[c].equals(at.loc[d.index,c]),'Asset mismatch: '+c)
    categories=d.maintenance_category.copy(); verified=d.hydraulic_consequence_verified.eq(True)
    require(verified.sum()==202 and categories.eq('ENGINEERING_REVIEW_REQUIRED').equals(~verified),'Engineering gate')
    require(d.human_approval_required.eq(True).all() and d.physical_control_executed.eq(False).all(),'Safety flags')
    s=json.loads(meta.read_text()); cols=['pipe_id','date','split','network_id','is_synthetic']+s['baseline_features']+s['hydraulic_features']
    f=pd.concat([c.loc[c.date.eq(date)] for c in pd.read_csv(features,usecols=cols,chunksize=50000)],ignore_index=True).set_index('pipe_id')
    require(len(f)>0 and f.index.is_unique and set(f.index)<=set(d.index),'Snapshot coverage')
    require(f.split.eq('test').all() and f.is_synthetic.eq(True).all() and f.network_id.eq('custom_network_v1').all(),'Snapshot provenance')
    d=d.join(at[[c for c in at if c not in d]],validate='one_to_one')
    d['assessment_date']=date; d['snapshot_eligible']=d.index.isin(f.index)
    d['hydraulic_exposure_available']=f.hydraulic_exposure_available.reindex(d.index).astype('boolean')
    x=pd.get_dummies(f[s['baseline_features']+s['hydraulic_features']],columns=['material_assumed','pipe_class'],dtype=np.float32).astype(np.float32)
    for h in (1,7,30):
        b=joblib.load(a.run/'development'/f'horizon_{h}d.joblib')
        require(b['model_name']==('asset_rate' if h==30 else 'hydraulic_xgb'),'Unexpected frozen model')
        rates=b['asset_rates']; require(rates.index.is_unique and set(d.index)<=set(rates.index),'Missing frozen asset rate')
        r=f.index.to_series().map(rates); require(np.isfinite(r).all() and r.between(0,1).all(),'Invalid rates')
        d[f'asset_rate_{h}d']=r
        rank=r.rename('score').reset_index().sort_values(['score','pipe_id'],ascending=[False,True]); rank['rank']=np.arange(1,len(rank)+1)
        d[f'asset_rank_{h}d']=rank.set_index('pipe_id')['rank'].reindex(d.index).astype('Int64')
        if h!=30:
            require(set(x.columns)<=set(b['columns']),'Unexpected encoded feature')
            xx=x.reindex(columns=b['columns'],fill_value=0)
            pred=b['model'].predict_proba(xx)[:,1]; require(np.isfinite(pred).all() and ((pred>=0)&(pred<=1)).all(),'Invalid AI score')
            d[f'experimental_ai_score_{h}d']=pd.Series(pred,index=f.index)
    d['supplementary_inspection_flag']=d.asset_rank_30d.le(20).fillna(False)
    d['susceptibility_status']=np.where(d.snapshot_eligible,'SYNTHETIC_RANKING_ONLY','SNAPSHOT_UNAVAILABLE')
    d['real_world_validation']=False; d['production_approved']=False; d['live_monitoring']=False
    require(d.maintenance_category.equals(categories),'Categories changed')
    require(not {'failure_today','failure_within_1d','failure_within_7d','failure_within_30d'}.intersection(d.columns),'Outcome leakage')
    require(hashes=={str(p):digest(p) for p in paths},'Input changed')
    out=Path('data/processed/integrated_pipeline_risk_v3')/f'{date}_{datetime.now():%Y%m%d_%H%M%S_%f}'; out.mkdir(parents=True,exist_ok=False)
    d.reset_index().to_csv(out/'integrated_pipeline_risk.csv',index=False)
    d.loc[d.supplementary_inspection_flag].sort_values('asset_rank_30d').reset_index().to_csv(out/'inspection_shortlist.csv',index=False)
    summary=dict(assessment_date=date,pipelines=len(d),eligible_snapshots=len(f),missing_snapshots=d.index[~d.snapshot_eligible].tolist(),maintenance_categories=categories.value_counts().to_dict(),hydraulic_accepted=int(verified.sum()),hydraulic_unverified=int((~verified).sum()),shortlist_count=int(d.supplementary_inspection_flag.sum()),primary_ranking='frozen_30d_asset_rate',ai_usage='experimental_uncalibrated_scores_only',is_synthetic=True,real_world_validation=False,production_approved=False,human_approval_required=True,physical_control_executed=False,input_sha256=hashes)
    (out/'summary.json').write_text(json.dumps(summary,indent=2)); print(json.dumps({k:v for k,v in summary.items() if k!='input_sha256'},indent=2)); print('Output:',out)
if __name__=='__main__': main()
