"""Sequential synthetic operating-state coverage suite; no physical control."""
import argparse
from dataclasses import asdict, replace
from datetime import datetime
import json
import random
from collections import Counter
import pandas as pd
from src.data_generation import generation_config as cfg
from src.network_generation.operating_state_config import OperatingState
from src.network_generation.operating_state_engine import simulate


def run_adaptive(state, feature_dir=None):
    attempts = []
    state.validate()
    for step in (60, 30, 15):
        current = replace(state, timestep_seconds=step)
        try:
            result = simulate(current, feature_dir=feature_dir)
        except ValueError as exc:
            result = dict(configuration=asdict(current), accepted=False,
                          status='INPUT_OR_DATA_ERROR', error=str(exc))
            attempts.append(result)
            break
        except Exception as exc:
            result = dict(configuration=asdict(current), accepted=False,
                          status='EXECUTION_ERROR', error=str(exc))
        attempts.append(result)
        if result['accepted'] or result['status']=='EXECUTION_ERROR':
            break
    return {'scenario_id':state.scenario_id, 'attempts':attempts,
            'result':attempts[-1]}


def cases(day, seed):
    rng = random.Random(seed)
    pipes = pd.read_csv(cfg.ROOT_DIR/'data/processed/custom_network/network_pipes.csv')
    consumers = pd.read_csv(cfg.ROOT_DIR/'data/processed/custom_network/consumer_junctions.csv')
    pipe = rng.choice(sorted(pipes.loc[pipes.pipe_class=='local','pipe_id']))
    nodes = rng.sample(sorted(consumers.node_id), 3)
    zone = rng.choice(list('ABCDE'))
    sources = ('S1','S2','S3')
    low = {f'T_{z}':0.1 for z in 'ABCDE'}
    empty = {f'T_{z}':0.0 for z in 'ABCDE'}
    def make(name, **kw):
        return OperatingState(name, day, include_historical_failures=False, **kw)
    return [make('normal'),
        make('low_demand',demand_multipliers={z:0.5 for z in 'ABCDE'}),
        make('high_demand',demand_multipliers={z:1.5 for z in 'ABCDE'}),
        make('local_surge',demand_multipliers={zone:2.0}),
        make('source_surplus',source_budget_multipliers={s:1.5 for s in sources}),
        make('severe_scarcity',source_budget_multipliers={s:0.3 for s in sources},initial_storage_fractions=low),
        make('zero_source_budget',source_budget_multipliers={s:0 for s in sources},initial_storage_fractions=low),
        make('capacity_restriction',source_capacity_limits_lps={s:20 for s in sources},initial_storage_fractions=low),
        make('single_outage',unavailable_sources=('S1',)),
        make('dual_outage',unavailable_sources=('S1','S2'),initial_storage_fractions=low),
        make('complete_outage',unavailable_sources=sources,initial_storage_fractions=low),
        make('reduced_speed',pump_speeds={s:0.8 for s in sources}),
        make('full_storage',initial_storage_fractions={f'T_{z}':1 for z in 'ABCDE'}),
        make('empty_storage',initial_storage_fractions=empty),
        make('minor_leak',leakage_coefficients={nodes[0]:0.0001}),
        make('severe_leak',leakage_coefficients={nodes[0]:0.001}),
        make('multiple_leaks',leakage_coefficients={n:0.0005 for n in nodes}),
        make('partial_blockage',blockage_fractions={pipe:0.6}),
        make('complete_blockage',closed_pipes=(pipe,)),
        make('zone_isolation',closed_pipes=('MAIN_S3_E','IZ_B_E','IZ_C_E','IZ_D_E'),initial_storage_fractions=low),
        make('zero_demand',demand_multipliers={z:0 for z in 'ABCDE'}),
        make('zero_resources',unavailable_sources=sources,initial_storage_fractions=empty),
        make('combined_extreme',demand_multipliers={z:1.5 for z in 'ABCDE'},source_budget_multipliers={s:0.4 for s in sources},unavailable_sources=('S1',),initial_storage_fractions=low),
        make('leak_outage',leakage_coefficients={nodes[0]:0.0005},unavailable_sources=('S2',))]


def main():
    p=argparse.ArgumentParser(); p.add_argument('--date',default='2024-06-03'); p.add_argument('--seed',type=int,default=42); p.add_argument('--only', nargs='+'); args=p.parse_args()
    suite=cases(args.date,args.seed)
    if args.only:
        unknown=set(args.only)-{s.scenario_id for s in suite}
        if unknown: p.error(f"Unknown scenarios: {unknown}")
        suite=[s for s in suite if s.scenario_id in args.only]
    out=cfg.OUTPUT_ROOT/'operating_states'/('coverage_'+datetime.now().strftime('%Y%m%d_%H%M%S_%f')); out.mkdir(parents=True,exist_ok=False)
    rows=[]
    for state in suite:
        record=run_adaptive(state, out / "features" / state.scenario_id); r=record['result']
        (out/(state.scenario_id+'.json')).write_text(json.dumps(record,indent=2,allow_nan=False),encoding='utf-8')
        row=dict(scenario_id=state.scenario_id,accepted=r['accepted'],status=r['status'],step=r['configuration']['timestep_seconds'],unmet_m3=r.get('unmet_m3'),failed_checks=[k for k,v in r.get('checks',{}).items() if not v],error=r.get('error'))
        rows.append(row); print(json.dumps(row),flush=True)
    summary=dict(date=args.date,seed=args.seed,purpose='engineering coverage only; not independent ML test',attempted=len(rows),accepted=sum(r['accepted'] for r in rows),statuses=dict(Counter(r['status'] for r in rows)),cases=rows,is_synthetic=True,real_world_validation=False)
    (out/'summary.json').write_text(json.dumps(summary,indent=2),encoding='utf-8'); print(json.dumps({k:v for k,v in summary.items() if k!='cases'},indent=2)); print('Output:',out)

if __name__=='__main__': main()
