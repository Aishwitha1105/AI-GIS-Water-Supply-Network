from pathlib import Path
import json
import pandas as pd
import numpy as np

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / 'data'

def require(ok, message):
    if not ok:
        raise ValueError(message)

def main():
    z = pd.read_csv(DATA/'processed/integrated_zone_shortages/zone_shortage_storage.csv')
    ties = pd.read_csv(DATA/'processed/custom_network/interzone_connections.csv')
    require(len(z)==155 and not z.duplicated(['scenario_id','zone_id']).any(), 'Zone coverage')
    require(len(ties)==7 and ties.connection_id.is_unique, 'Tie coverage')
    require(z.is_synthetic.eq(True).all() and z.physical_control_executed.eq(False).all(), 'Provenance')
    pairs=[]; decisions=[]
    for sid,g in z.groupby('scenario_id',sort=False):
        family,case=sid.split('__',1)
        require(family in ('historical','controlled') and set(g.zone_id)==set('ABCDE'), 'Scenario mapping')
        folder={'historical':'hydraulic_full_verified_v3_60s','controlled':'hydraulic_shortage_full_60s'}[family]
        p=pd.read_csv(DATA/'simulated/sensor_monitoring'/folder/case/'pipe_truth.csv.gz',usecols=['elapsed_seconds','pipe_id','status'])
        p=p[p.pipe_id.isin(ties.connection_id)]
        require(len(p)==7*1441 and not p.duplicated(['pipe_id','elapsed_seconds']).any(), 'Pipe coverage '+sid)
        require(p.status.isin([0,1]).all(), 'Unknown status '+sid)
        for _,q in p.groupby('pipe_id'):
            require(np.array_equal(np.sort(q.elapsed_seconds),np.arange(0,86401,60)), 'Time coverage')
        p=p[p.elapsed_seconds<86400]
        counts=p.groupby('pipe_id').status.sum()
        recipients=g[g.unmet_m3>1]
        donors=g[(g.unmet_m3<=1)&(g.shortage_minutes==0)&(g.minimum_pressure_m>=25)&(g.minimum_storage_m3>0)]
        for r in recipients.itertuples():
            n=0
            for d in donors.itertuples():
                for t in ties.itertuples():
                    if {t.zone_a,t.zone_b}!={d.zone_id,r.zone_id}: continue
                    minutes=int(counts[t.connection_id]); n+=1
                    pairs.append(dict(scenario_id=sid,donor=d.zone_id,receiver=r.zone_id,connection_id=t.connection_id,open_minutes=minutes,receiver_unmet_m3=r.unmet_m3,donor_minimum_storage_m3=d.minimum_storage_m3,donor_final_storage_m3=d.final_storage_m3,screening_state='OPEN_TIE_REVIEW' if minutes==1440 else 'CLOSED_TIE_REVIEW' if minutes==0 else 'VARIABLE_TIE_REVIEW',verified_transfer=False,transferable_volume_m3=None,is_synthetic=True,human_approval_required=True,physical_control_executed=False))
            decisions.append(dict(scenario_id=sid,receiver=r.zone_id,unmet_m3=r.unmet_m3,direct_candidate_count=n,decision='ENGINEERING_FEASIBILITY_REVIEW' if n else 'NO_DIRECT_CANDIDATE_IDENTIFIED',verified_transfer=False,is_synthetic=True,human_approval_required=True,physical_control_executed=False))
        print('Screened:',sid,'recipients:',len(recipients),'potential donors:',len(donors))
    require(len(decisions)==63,'Recipient count mismatch')
    source=DATA/'processed/custom_network/protected_transfers/run_20261126_131454/recommendations.json'
    catalogue=json.loads(source.read_text(encoding='utf-8'))
    require(len(catalogue)==5,'Catalogue coverage')
    verified=[r for r in catalogue if r['verified_donor_transfer']]
    require(len(verified)==2,'Verified count')
    for r in catalogue:
        require(r['is_synthetic'] and not r['physical_control_executed'],'Catalogue provenance')
        if r['verified_donor_transfer']:
            require(r['verification_status']=='VERIFIED_AT_ONE_MINUTE' and len(r['selected']['checks'])==20 and all(r['selected']['checks'].values()),'Protection checks')
        r.update(simulation_horizon_hours=168,applicable_to_daily_replay=False,human_approval_required=True)
    out=DATA/'processed/integrated_redistribution'; out.mkdir(parents=True,exist_ok=True)
    pd.DataFrame(pairs).to_csv(out/'candidate_pairs.csv',index=False)
    pd.DataFrame(decisions).to_csv(out/'recipient_recommendations.csv',index=False)
    (out/'verified_strategy_catalogue.json').write_text(json.dumps(catalogue,indent=2),encoding='utf-8')
    summary=dict(scenarios=31,recipient_cases=len(decisions),candidate_pairs=len(pairs),pair_states=pd.Series([p['screening_state'] for p in pairs],dtype='str').value_counts().to_dict(),recipients_without_direct_candidate=sum(d['direct_candidate_count']==0 for d in decisions),verified_catalogue_strategies=len(verified),daily_verified_transfers=0,is_synthetic=True,real_world_validation=False,physical_control_executed=False,notes='Retrospective direct-tie screening only. Donor screen uses whole-day service, pressure and positive minimum storage; not the protected-transfer reserve policy. Closed ties are engineering review only, not permission to reopen. No simultaneous opportunity or transferable volume established. Seven-day catalogue separate from daily replay.')
    (out/'summary.json').write_text(json.dumps(summary,indent=2),encoding='utf-8')
    print(json.dumps(summary,indent=2)); print('PASS:',out)

if __name__=='__main__': main()
