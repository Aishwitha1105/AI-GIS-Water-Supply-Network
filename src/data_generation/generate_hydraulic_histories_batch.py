"""Generate independent synthetic hydraulic development episodes locally."""
import argparse
import json
import random
from datetime import date, timedelta, datetime
from collections import Counter
import pandas as pd
from src.data_generation import generation_config as cfg
from src.data_generation.generate_operating_scenarios import run_adaptive
from src.network_generation.operating_state_config import OperatingState


def write(path, obj):
    path.write_text(json.dumps(obj, indent=2, allow_nan=False), encoding='utf-8')


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--episodes', type=int, default=12)
    p.add_argument('--days', type=int, default=7, choices=range(2, 15))
    p.add_argument('--seed', type=int, default=4203)
    args = p.parse_args()
    if not 3 <= args.episodes <= 48:
        p.error('episodes must be between 3 and 48')
    rng = random.Random(args.seed)
    assets = pd.read_csv(cfg.ROOT_DIR/'data/processed/custom_network/network_pipes.csv')
    nodes = pd.read_csv(cfg.ROOT_DIR/'data/processed/custom_network/consumer_junctions.csv')
    pipes = sorted(assets.loc[assets.pipe_class == 'local', 'pipe_id'])
    junctions = sorted(nodes.node_id)
    sources = ('S1', 'S2', 'S3')
    # Calendar partitions and nonoverlapping episode dates.
    pools = [[date(y,m,15) for y in years for m in range(1,13)] for years in (range(2016,2023),range(2023,2024),range(2024,2026))]
    for pool in pools: rng.shuffle(pool)
    out = cfg.OUTPUT_ROOT/'hydraulic_histories'/datetime.now().strftime('batch_%Y%m%d_%H%M%S_%f')
    out.mkdir(parents=True, exist_ok=False)
    rows = []
    for i in range(args.episodes):
        partition = (0,0,1,2)[i%4] if args.episodes != 3 else i
        start = pools[partition].pop()
        er = random.Random(rng.randrange(2**32))
        storage = {f'T_{z}':er.uniform(.25,.85) for z in 'ABCDE'}
        pipe, node, source = er.choice(pipes), er.choice(junctions), er.choice(sources)
        leak_start = er.randrange(1,args.days)
        leak_duration = er.randint(1,3)
        disruption = er.randrange(args.days)
        severity = er.uniform(.0001,.0008)
        for j in range(args.days):
            day = start+timedelta(days=j)
            sid = f'batch_{args.seed}_{i:03d}_{day.isoformat()}'
            state = OperatingState(sid,day.isoformat(),
                demand_multipliers={z:er.uniform(.8,1.35) for z in 'ABCDE'},
                source_budget_multipliers={s:er.uniform(.45,.85) if j==disruption else er.uniform(.85,1.15) for s in sources},
                initial_storage_fractions=storage.copy(),
                leakage_coefficients={node:severity} if leak_start<=j<leak_start+leak_duration else {},
                blockage_fractions={pipe:er.uniform(.15,.55)} if j==disruption else {},
                unavailable_sources=(source,) if j==disruption and i%2==0 else (),
                include_historical_failures=False)
            record = run_adaptive(state, feature_dir=out/'features'/sid)
            r = record['result']
            write(out/(sid+'.json'),record)
            row = dict(scenario_id=sid,episode_id=f'{args.seed}_{i:03d}',date=day.isoformat(),split=cfg.split_for(day),accepted=r['accepted'],status=r['status'],timestep_seconds=r['configuration']['timestep_seconds'],unmet_m3=r.get('unmet_m3'),feature_rows=r.get('feature_rows'),is_synthetic=True)
            rows.append(row)
            write(out/'manifest.json',rows)
            print(json.dumps(row,allow_nan=False),flush=True)
            if not r['accepted']: break
            storage = r['final_storage_fractions']
    summary = dict(planned=args.episodes*args.days,attempted=len(rows),accepted=sum(r['accepted'] for r in rows),statuses=dict(Counter(r['status'] for r in rows)),accepted_by_split=dict(Counter(r['split'] for r in rows if r['accepted'])),seed=args.seed,purpose='synthetic hydraulic development episodes; not failure labels or blind test',is_synthetic=True,real_world_validation=False)
    write(out/'summary.json',summary)
    print(json.dumps(summary,indent=2)); print('Output:',out)

if __name__=='__main__': main()
