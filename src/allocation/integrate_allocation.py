"""Build application-ready retrospective allocation views; no control actions."""
from pathlib import Path
import json
import pandas as pd
import numpy as np
ROOT=Path(__file__).resolve().parents[2]

def require(ok,msg):
    if not ok: raise ValueError(msg)

def main():
    p=ROOT/'data/processed'
    z=pd.read_csv(p/'integrated_zone_shortages/zone_shortage_storage.csv')
    r=pd.read_csv(p/'integrated_redistribution/recipient_recommendations.csv').rename(columns={'receiver':'zone_id'})
    c=pd.read_csv(p/'integrated_redistribution/candidate_pairs.csv').rename(columns={'receiver':'zone_id'})
    m=pd.read_csv(p/'sensor_anomaly/integrated_monitoring/zone_monitoring_status.csv')
    b=pd.read_csv(p/'integrated_water_balance/daily_system_balance.csv')
    f=pd.read_csv(p/'integrated_water_balance/zone_forecast_demand.csv')
    catalogue=json.loads((p/'integrated_redistribution/verified_strategy_catalogue.json').read_text(encoding='utf-8'))
    keys=['scenario_id','zone_id']
    for d,n in [(z,155),(r,63),(c,9),(m,14400),(b,1096),(f,5480)]:
        require(len(d)==n and d.is_synthetic.eq(True).all(),'Coverage/provenance')
        if 'physical_control_executed' in d: require(d.physical_control_executed.eq(False).all(),'Control flag')
    require(not z.duplicated(keys).any() and not r.duplicated(keys).any(),'Duplicate zone keys')
    require(not c.duplicated(keys+['donor','connection_id']).any(),'Duplicate candidate')
    require(r.verified_transfer.eq(False).all() and c.verified_transfer.eq(False).all() and c.transferable_volume_m3.isna().all(),'Unverified transfer invariant')
    a=z.merge(r[keys+['unmet_m3','direct_candidate_count','decision']],on=keys,how='left',validate='one_to_one',suffixes=('','_recipient'))
    hit=a.unmet_m3.gt(1)
    require(hit.equals(a.decision.notna()) and hit.sum()==63,'Recipient mismatch')
    require(np.allclose(a.loc[hit,'unmet_m3'],a.loc[hit,'unmet_m3_recipient']),'Unmet mismatch')
    a=a.drop(columns='unmet_m3_recipient')
    a['direct_candidate_count']=a.direct_candidate_count.fillna(0).astype(int)
    counts=c.groupby(keys).size().rename('actual_count').reset_index()
    a=a.merge(counts,on=keys,how='left',validate='one_to_one')
    require(a.direct_candidate_count.eq(a.actual_count.fillna(0)).all() and a.direct_candidate_count.sum()==9,'Candidate reconciliation')
    a=a.drop(columns='actual_count')
    a['decision']=a.decision.fillna('NO_MEANINGFUL_SHORTAGE')
    require(not m.duplicated(keys+['timestamp_ist']).any(),'Duplicate monitoring samples')
    g=m.groupby(keys,as_index=False).agg(monitoring_intervals=('timestamp_ist','size'),screened_low_samples=('screened_low_count','sum'),uncertain_low_samples=('uncertain_low_count','sum'),unavailable_pressure_samples=('unavailable_count','sum'),pressure_sensor_alert_samples=('sensor_alert_count','sum'))
    require(len(g)==50 and g.monitoring_intervals.eq(288).all(),'Monitoring coverage')
    require(len(g.merge(z[keys],on=keys))==50,'Monitoring scenario mismatch')
    a=a.merge(g,on=keys,how='left',validate='one_to_one')
    a['monitoring_available']=a.monitoring_intervals.notna()
    a['human_approval_required']=True
    a['daily_transfer_verified']=False
    a['assessment_mode']='RETROSPECTIVE_SIMULATION_REPLAY'
    a['recommended_action']=a.decision.map({'NO_MEANINGFUL_SHORTAGE':'Continue monitoring; review any sensor alerts separately','ENGINEERING_FEASIBILITY_REVIEW':'Assess candidate tie integrity and hydraulic feasibility; do not reopen automatically','NO_DIRECT_CANDIDATE_IDENTIFIED':'Review source and pump recovery or alternative supply options'})
    require(a.recommended_action.notna().all(),'Unknown decision')
    require(b.date.is_unique and not f.duplicated(['date','zone_id']).any(),'Forecast keys')
    require(f.groupby('date').zone_id.nunique().eq(5).all(),'Forecast zone coverage')
    require(len(catalogue)==5 and sum(x['verified_donor_transfer'] for x in catalogue)==2 and all(not x['applicable_to_daily_replay'] for x in catalogue),'Catalogue scope')
    out=p/'allocation_application'; out.mkdir(parents=True,exist_ok=True)
    a.to_csv(out/'zone_decision_support.csv',index=False)
    c.rename(columns={'zone_id':'receiver'}).to_csv(out/'transfer_candidates.csv',index=False)
    b.assign(assessment_mode='CONDITIONAL_SOURCE_BUDGET_SCREENING').to_csv(out/'daily_resource_assessment.csv',index=False)
    f.to_csv(out/'zone_demand_forecasts.csv',index=False)
    (out/'strategy_catalogue.json').write_text(json.dumps(catalogue,indent=2),encoding='utf-8')
    summary=dict(zone_assessments=len(a),monitoring_joined=int(a.monitoring_available.sum()),monitoring_not_available=int((~a.monitoring_available).sum()),decisions=a.decision.value_counts().to_dict(),candidate_pairs=len(c),daily_resource_days=len(b),zone_forecasts=len(f),verified_catalogue_strategies=2,daily_verified_transfers=0,is_synthetic=True,real_world_validation=False,physical_control_executed=False,notes='Daily replay and conditional forecast views remain separate. Missing monitoring is null, not zero. No live alerts or verified daily transfer quantities. Catalogue is scenario-specific.')
    (out/'summary.json').write_text(json.dumps(summary,indent=2),encoding='utf-8')
    print(json.dumps(summary,indent=2)); print('PASS:',out)
if __name__=='__main__': main()
