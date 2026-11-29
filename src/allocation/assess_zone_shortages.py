"""Descriptive shortage and storage assessment of existing synthetic simulations."""
from pathlib import Path
import json
import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[2]
STEP = 60
TIMES = np.arange(0, 86401, STEP)
TOL_LPS = 0.001


def require(ok, message):
    if not ok:
        raise ValueError(message)


def main():
    base = ROOT / 'data/processed/custom_network'
    nodes = pd.read_csv(base / 'consumer_junctions.csv')
    tanks = pd.read_csv(base / 'storage_tanks.csv')
    require(len(nodes)==125 and nodes.node_id.is_unique and nodes.groupby('zone_id').size().to_dict()==dict.fromkeys('ABCDE',25), 'Invalid consumer mapping')
    require(len(tanks)==5 and tanks.zone_id.is_unique and set(tanks.zone_id)==set('ABCDE'), 'Invalid tank mapping')
    require(nodes.is_synthetic.eq(True).all() and tanks.is_synthetic.eq(True).all(), 'Non-synthetic asset')
    source = ROOT / 'data/simulated/sensor_monitoring'
    rows, systems, series = [], [], []
    for family, folder, expected in [('historical','hydraulic_full_verified_v3_60s',16),('controlled','hydraulic_shortage_full_60s',15)]:
        cases = sorted(p for p in (source/folder).iterdir() if p.is_dir())
        require(len(cases)==expected, f'Unexpected case count: {folder}')
        for case in cases:
            sid = family+'__'+case.name
            d = pd.read_csv(case/'junction_truth.csv.gz')
            require(len(d)==len(TIMES)*125 and not d.duplicated(['elapsed_seconds','node_id']).any(), sid+' invalid keys')
            require(np.array_equal(np.sort(d.elapsed_seconds.unique()), TIMES) and set(d.node_id)==set(nodes.node_id), sid+' invalid coverage')
            require(d.is_synthetic.eq(True).all(), sid+' provenance')
            require(np.isfinite(d[['required_lps','delivered_lps','pressure_m']]).all().all(), sid+' nonfinite values')
            require((d.required_lps>=0).all() and (d.delivered_lps>=-TOL_LPS).all() and (d.delivered_lps<=d.required_lps+TOL_LPS).all(), sid+' demand bounds')
            d=d.merge(nodes[['node_id','zone_id','population']],on='node_id',validate='many_to_one')
            d['delivered_lps']=d.delivered_lps.clip(lower=0).clip(upper=d.required_lps)
            d['unmet_lps']=d.required_lps-d.delivered_lps
            t=pd.read_csv(case/'tank_levels_m.csv')
            require(np.array_equal(t.iloc[:,0].to_numpy(),TIMES), sid+' tank timestamps')
            case_rows=[]
            for z in 'ABCDE':
                a=d[d.zone_id==z]; b=a[a.elapsed_seconds<86400].copy()
                spec=tanks.loc[tanks.zone_id==z].iloc[0]
                level=t[spec.tank_id].to_numpy()
                require(np.isfinite(level).all() and (level>=spec.minimum_level_m-0.001).all() and (level<=spec.maximum_level_m+0.001).all(), sid+' tank bounds')
                area=np.pi*spec.diameter_m**2/4
                capacity=area*(spec.maximum_level_m-spec.minimum_level_m)
                require(abs(capacity-spec.usable_capacity_m3)<0.001, sid+' capacity mismatch')
                storage=area*np.clip(level-spec.minimum_level_m,0,spec.maximum_level_m-spec.minimum_level_m)
                req=b.required_lps.sum()*STEP/1000; delivered=b.delivered_lps.sum()*STEP/1000
                unmet=b.unmet_lps.sum()*STEP/1000
                affected=b[b.unmet_lps>TOL_LPS].drop_duplicates('node_id')
                g=b.groupby('elapsed_seconds').agg(required_lps=('required_lps','sum'),delivered_lps=('delivered_lps','sum'),unmet_lps=('unmet_lps','sum'),minimum_pressure_m=('pressure_m','min')).reset_index()
                g['scenario_id']=sid; g['zone_id']=z; g['storage_m3']=storage[:-1]; g['is_synthetic']=True
                series.append(g)
                row=dict(scenario_id=sid,scenario_family=family,date=case.name[:10],zone_id=z,required_m3=req,delivered_m3=delivered,unmet_m3=unmet,service_satisfaction_pct=100*delivered/req if req else None,minimum_pressure_m=float(a.pressure_m.min()),shortage_minutes=int(b.loc[b.unmet_lps>TOL_LPS,'elapsed_seconds'].nunique()),affected_population=int(affected.population.sum()),initial_storage_m3=float(storage[0]),final_storage_m3=float(storage[-1]),minimum_storage_m3=float(storage.min()),usable_capacity_m3=float(capacity),final_storage_pct=float(100*storage[-1]/capacity),is_synthetic=True,real_world_validation=False,transferable_surplus_verified=False,physical_control_executed=False)
                require(abs(req-delivered-unmet)<1e-6,sid+' balance mismatch')
                case_rows.append(row)
            rows.extend(case_rows)
            s=pd.DataFrame(case_rows)
            systems.append(dict(scenario_id=sid,required_m3=s.required_m3.sum(),delivered_m3=s.delivered_m3.sum(),unmet_m3=s.unmet_m3.sum(),initial_storage_m3=s.initial_storage_m3.sum(),final_storage_m3=s.final_storage_m3.sum(),is_synthetic=True))
            print(f'Assessed: {sid} unmet={s.unmet_m3.sum():.6f} m3')
    result=pd.DataFrame(rows); system=pd.DataFrame(systems); timeline=pd.concat(series,ignore_index=True)
    require(len(result)==155 and len(system)==31 and len(timeline)==223200,'Output coverage mismatch')
    out=ROOT/'data/processed/integrated_zone_shortages'; out.mkdir(parents=True,exist_ok=True)
    result.to_csv(out/'zone_shortage_storage.csv',index=False)
    system.to_csv(out/'scenario_water_balance.csv',index=False)
    timeline.to_csv(out/'zone_hydraulic_timeline.csv.gz',index=False)
    summary=dict(scenarios=len(system),zone_assessments=len(result),timeline_rows=len(timeline),zones_with_unmet_above_1m3=int((result.unmet_m3>1).sum()),scenarios_with_unmet_above_1m3=int((system.unmet_m3>1).sum()),is_synthetic=True,real_world_validation=False,physical_control_executed=False,notes='Existing simulation replay; no independent solver revalidation. Left endpoint integration excludes terminal sample. Shortage minutes and affected population use per-node 0.001 L/s threshold; 1 m3 descriptive reporting threshold only. Population is modelled exposure, not observed people. Storage is not transferable surplus. No cross-scenario continuity.')
    (out/'summary.json').write_text(json.dumps(summary,indent=2),encoding='utf-8')
    print(json.dumps(summary,indent=2)); print('PASS:',out)

if __name__=='__main__':
    main()
