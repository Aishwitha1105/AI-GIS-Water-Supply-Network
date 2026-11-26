"""Consolidate frozen synthetic-network closure screening results."""
from pathlib import Path
import hashlib
import json
from datetime import datetime, timezone
import pandas as pd

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / 'data/processed/custom_network'
FULL = DATA / 'pipeline_hydraulic_criticality/full/run_20261126_142611_417306/all_closure_results.csv'
FINE = DATA / 'pipeline_hydraulic_criticality/targeted/run_20261126_143706_737252/all_closure_results.csv'
TOPO = DATA / 'pipeline_topology/pipeline_topology_results.csv'
PASS = 'SCREENING_PASSED'
FAIL = 'SCREENING_FAILED'
SHARED = ['pipe_class','is_structural_bridge','total_source_access_paths_lost','total_tank_access_paths_lost','is_synthetic']
DIAGNOSTICS = ['status','screening_passed','timestep_seconds','report_timestamps','failed_checks','maximum_junction_mass_residual_lps','mass_balance_violation_count','worst_residual_junction','worst_residual_time_seconds','storage_derived_balance_residual_m3','sampled_balance_residual_m3','volume_screening_tolerance_m3','runtime_seconds']

def require(condition, message):
    if not condition:
        raise ValueError(message)

def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def load(path, count):
    d = pd.read_csv(path)
    require(len(d)==count, f'Unexpected row count: {path}')
    require(d.pipe_id.notna().all() and d.pipe_id.is_unique, f'Invalid IDs: {path}')
    require(d.is_synthetic.eq(True).all(), f'Non-synthetic records: {path}')
    return d.set_index('pipe_id')

def main():
    paths = [TOPO,FULL,FINE]
    hashes = {str(p.relative_to(ROOT)):digest(p) for p in paths}
    t,a,b = load(TOPO,217),load(FULL,217),load(FINE,31)
    require(a.columns.equals(b.columns),'Hydraulic schema mismatch')
    require(set(t.index)==set(a.index),'Full asset coverage mismatch')
    require(set(b.index)==set(a.index[a.status.eq(FAIL)])|{'MAIN_S2_B'},'Targeted coverage mismatch')
    for d,step,passed in [(a,300,187),(b,60,16)]:
        require(d.status.isin([PASS,FAIL]).all(),'Unexpected screening status')
        require(d.screening_passed.eq(d.status.eq(PASS)).all(),'Screening flag mismatch')
        require(d.status.eq(PASS).sum()==passed,'Unexpected pass count')
        require(d.timestep_seconds.eq(step).all(),'Timestep mismatch')
        require(d.report_timestamps.eq(604800//step+1).all(),'Report count mismatch')
        require(d.case_id.eq(d.index.to_series()).all(),'Case ID mismatch')
        for c in SHARED:
            require(d[c].eq(t.loc[d.index,c]).all(),f'Structural mismatch: {c}')
        ok=d.status.eq(PASS)
        require(d.loc[ok,'failed_checks'].fillna('').str.strip().eq('').all(),'Accepted case has failed checks')
        require(d.loc[ok,'mass_balance_violation_count'].eq(0).all(),'Accepted case has violations')
        require(d.loc[ok,'maximum_junction_mass_residual_lps'].le(.001).all(),'Accepted residual exceeds tolerance')
    require(b.loc['MAIN_S2_B','status']==PASS,'Critical case not accepted')
    selected=a.copy()
    selected.loc[b.index,b.columns]=b
    fine_ids=set(b.index)
    ok=selected.status.eq(PASS)
    out=t.rename(columns={'hydraulic_consequence_verified':'topology_original_hydraulic_consequence_verified'}).copy()
    out['hydraulic_screening_accepted']=ok
    out['hydraulic_validation_status']=selected.apply(lambda r: f'ACCEPTED_{int(r.timestep_seconds)}S' if r.status==PASS else 'NUMERICALLY_UNVERIFIED',axis=1)
    out['hydraulic_consequence_verified']=ok
    out['hydraulic_source_experiment']=[str((FINE if i in fine_ids else FULL).parent.relative_to(ROOT)) for i in out.index]
    out['hydraulic_source_csv_sha256']=[hashes[str((FINE if i in fine_ids else FULL).relative_to(ROOT))] for i in out.index]
    for c in DIAGNOSTICS:
        out['diagnostic_'+c]=selected[c]
    metrics=[c for c in selected.columns if c not in SHARED+DIAGNOSTICS+['case_id']]
    for c in metrics:
        out['hydraulic_'+c]=selected[c].where(ok)
    counts=out.hydraulic_validation_status.value_counts().to_dict()
    require(counts=={'ACCEPTED_300S':186,'ACCEPTED_60S':16,'NUMERICALLY_UNVERIFIED':15},f'Unexpected classification: {counts}')
    require(out.loc[~ok,['hydraulic_'+c for c in metrics]].isna().all().all(),'Unverified consequences leaked')
    rank=out.loc[ok].sort_values(['hydraulic_additional_unmet_volume_m3','hydraulic_affected_population','hydraulic_minimum_consumer_pressure_m'],ascending=[False,False,True],kind='stable')
    require(rank.index[0]=='MAIN_S2_B','Unexpected leading consequence case')
    require(abs(rank.iloc[0].hydraulic_unmet_volume_m3-1918.259822)<.001,'Critical result mismatch')
    rank=rank.assign(consequence_rank=range(1,len(rank)+1))
    unresolved=out.loc[~ok].join(selected.loc[~ok,metrics].add_prefix('unverified_raw_'))
    summary=out.groupby('pipe_class').agg(total_pipelines=('hydraulic_screening_accepted','size'),accepted_pipelines=('hydraulic_screening_accepted','sum'))
    summary['unverified_pipelines']=summary.total_pipelines-summary.accepted_pipelines
    summary['screening_coverage_pct']=100*summary.accepted_pipelines/summary.total_pipelines
    require(all(digest(p)==hashes[str(p.relative_to(ROOT))] for p in paths),'Input changed during consolidation')
    dest=DATA/'pipeline_criticality'/datetime.now(timezone.utc).strftime('run_%Y%m%d_%H%M%S_%f')
    dest.mkdir(parents=True,exist_ok=False)
    out.to_csv(dest/'consolidated_pipeline_criticality.csv')
    rank.to_csv(dest/'validated_consequence_ranking.csv')
    unresolved.to_csv(dest/'unverified_pipeline_cases.csv')
    summary.to_csv(dest/'criticality_class_summary.csv')
    metadata={'total_pipelines':len(out),'classification_counts':{k:int(v) for k,v in counts.items()},'accepted_pipelines':int(ok.sum()),'screening_coverage_pct':float(ok.mean()*100),'input_sha256':hashes,'input_files_unchanged':True,'is_synthetic':True,'real_world_hydraulic_validation':False,'source_storage_accounting_fully_verified':False,'failure_probability_estimated':False,'physical_control_executed':False,'ranking_policy':'Additional unmet volume descending, affected population descending, minimum pressure ascending; descriptive mixed-resolution ranking, not risk probability','verification_meaning':'Accepted under experimental numerical screening only','unverified_raw_outputs':'Diagnostic only; excluded from validated ranking'}
    (dest/'consolidation_summary.json').write_text(json.dumps(metadata,indent=2),encoding='utf-8')
    print('CONSOLIDATION SUMMARY\n'+json.dumps(metadata,indent=2))
    print('\nCLASS SUMMARY\n'+summary.to_string())
    print('\nTOP CONSEQUENCE CASES\n'+rank[['consequence_rank','hydraulic_validation_status','hydraulic_unmet_volume_m3','hydraulic_affected_population','hydraulic_minimum_consumer_pressure_m']].head(10).to_string())
    print('\nUNVERIFIED PIPELINES\n'+unresolved[['hydraulic_validation_status','diagnostic_failed_checks','diagnostic_maximum_junction_mass_residual_lps']].to_string())
    print('\nReports saved:',dest)

if __name__=='__main__':
    main()
