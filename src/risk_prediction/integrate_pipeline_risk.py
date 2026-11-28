"""Integrate historical synthetic susceptibility with frozen engineering evidence."""
from pathlib import Path
import argparse
import hashlib
import json
import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[2]

def require(ok, message):
    if not ok:
        raise ValueError(message)

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--date', default='2025-12-31')
    args = parser.parse_args()
    date = pd.Timestamp(args.date).strftime('%Y-%m-%d')
    require('2024-01-01' <= date <= '2025-12-31', 'Choose a test-period date')
    paths = {
        'hydraulic': ROOT/'data/processed/custom_network/pipeline_criticality/run_20261126_092426_025941/consolidated_pipeline_criticality.csv',
        'maintenance': ROOT/'data/processed/maintenance/run_20261126_145950_122922/pipeline_maintenance_priorities.csv',
        'assets': ROOT/'data/simulated/asset_attributes/pipeline_attributes.csv',
        'predictions': ROOT/'data/processed/pipeline_susceptibility/predictions.csv.gz',
        'model_summary': ROOT/'data/processed/pipeline_susceptibility/summary.json',
    }
    def hashes():
        return {k: hashlib.sha256(p.read_bytes()).hexdigest() for k,p in paths.items()}
    before = hashes()
    h,m,a = [pd.read_csv(paths[k]) for k in ('hydraulic','maintenance','assets')]
    checks = {}
    def check(name, ok):
        checks[name] = bool(ok)
        require(ok, name)
    for name,d in [('hydraulic',h),('maintenance',m),('assets',a)]:
        check(name+'_unique_assets',len(d)==217 and d.pipe_id.notna().all() and d.pipe_id.is_unique)
        check(name+'_synthetic',d.is_synthetic.eq(True).all() and d.network_id.eq('custom_network_v1').all())
        check(name+'_asset_set',set(d.pipe_id)==set(h.pipe_id))
    h=h.set_index('pipe_id').sort_index(); m=m.set_index('pipe_id').sort_index(); a=a.set_index('pipe_id').sort_index()
    for col in h.columns:
        check('maintenance_matches_'+col,h[col].equals(m[col]))
    for col in ['network_id','zone_id','pipe_class','start_node_id','end_node_id','length_m','diameter_m']:
        check('asset_matches_'+col,h[col].equals(a[col]))
    expected={'ENGINEERING_REVIEW_REQUIRED':15,'SERVICE_CRITICAL':1,'STRUCTURAL_DEPENDENCY':5,'ROUTINE_MONITORING':196}
    check('engineering_categories',m.maintenance_category.value_counts().to_dict()==expected)
    verified=h.hydraulic_consequence_verified.eq(True)
    check('verified_count',verified.sum()==202)
    check('unverified_review',m.maintenance_category.eq('ENGINEERING_REVIEW_REQUIRED').equals(~verified))
    check('unverified_consequence_missing',h.loc[~verified,['hydraulic_unmet_volume_m3','hydraulic_additional_unmet_volume_m3','hydraulic_affected_population']].isna().all().all())
    check('human_review',m.human_approval_required.eq(True).all() and m.physical_control_executed.eq(False).all())
    meta=json.loads(paths['model_summary'].read_text())
    check('frozen_model',meta['validation_selected_model']=='logistic' and meta['is_synthetic'] is True)
    # Never load outcome labels or experimental binary alerts into the assessment.
    chunks=[]
    for c in pd.read_csv(paths['predictions'],usecols=['pipe_id','date','split','model','probability'],chunksize=100000):
        chunks.append(c.loc[c.model.eq('logistic') & c.split.eq('test') & c.date.eq(date),['pipe_id','probability']])
    p=pd.concat(chunks,ignore_index=True)
    check('snapshot_valid',0<len(p)<=217 and p.pipe_id.is_unique and set(p.pipe_id)<=set(h.index) and np.isfinite(p.probability).all() and p.probability.between(0,1).all())
    p=p.sort_values(['probability','pipe_id'],ascending=[False,True]); p['susceptibility_rank']=range(1,len(p)+1)
    p=p.rename(columns={'probability':'synthetic_daily_probability'}).set_index('pipe_id')
    d=m.join(a[[c for c in a.columns if c not in m.columns]],validate='one_to_one').join(p,validate='one_to_one')
    d['susceptibility_rank']=d.susceptibility_rank.astype('Int64')
    d['assessment_date']=date
    d['susceptibility_model_applicability']=np.where(d.synthetic_daily_probability.notna(),'SYNTHETIC_RANKING_ONLY','PREDICTION_UNAVAILABLE')
    d['susceptibility_model']='logistic'
    for k in (5,10,20):
        d[f'ai_top_{k}']=d.susceptibility_rank.le(k).fillna(False)
    d['supplementary_action']=np.where(d.synthetic_daily_probability.isna(),'SUSCEPTIBILITY_UNAVAILABLE',np.where(d.ai_top_20,'CONSIDER_INSPECTION_IF_CAPACITY_PERMITS','NO_ADDITIONAL_AI_SHORTLIST_FLAG'))
    d['real_world_validation']=False
    d['live_monitoring']=False
    d['hydraulic_closure_horizon_hours']=168
    d['susceptibility_horizon_days']=1
    check('all_assets_retained',len(d)==217)
    check('categories_preserved',d.maintenance_category.equals(m.maintenance_category))
    check('missing_prediction_rank',d.loc[d.synthetic_daily_probability.isna(),'susceptibility_rank'].isna().all())
    check('no_outcome_labels',not {'failure_today','alert'}.intersection(d.columns))
    check('inputs_unchanged',before==hashes())
    out=ROOT/'data/processed/integrated_pipeline_risk'/date
    out.mkdir(parents=True,exist_ok=True)
    d.reset_index().to_csv(out/'integrated_pipeline_risk.csv',index=False)
    d.loc[d.ai_top_20].sort_values('susceptibility_rank').reset_index().to_csv(out/'inspection_shortlist.csv',index=False)
    d.groupby('maintenance_category').agg(pipeline_count=('network_id','size'),available_predictions=('synthetic_daily_probability','count'),top_5=('ai_top_5','sum'),top_10=('ai_top_10','sum'),top_20=('ai_top_20','sum')).reset_index().to_csv(out/'risk_category_summary.csv',index=False)
    summary={'assessment_date':date,'pipelines':len(d),'available_predictions':len(p),'missing_prediction_pipes':d.index[d.synthetic_daily_probability.isna()].tolist(),'maintenance_categories':expected,'hydraulic_accepted':int(verified.sum()),'hydraulic_unverified':int((~verified).sum()),'shortlist_counts':{str(k):int(d[f'ai_top_{k}'].sum()) for k in (5,10,20)},'checks_passed':sum(checks.values()),'checks':checks,'input_sha256':before,'is_synthetic':True,'real_world_validation':False,'live_monitoring':False,'human_approval_required':True,'physical_control_executed':False,'notes':'Historical synthetic ranking only; engineering categories unchanged. Top-20 is an illustrative supplementary list, not a validated inspection budget. Missing predictions are not zero risk. No probability-consequence multiplication.'}
    (out/'summary.json').write_text(json.dumps(summary,indent=2))
    print(json.dumps({k:v for k,v in summary.items() if k not in ('checks','input_sha256')},indent=2))
    print(d.loc[d.ai_top_5,['susceptibility_rank','synthetic_daily_probability','maintenance_category']].sort_values('susceptibility_rank').to_string())
    print('Output:',out)

if __name__=='__main__':
    main()
