"""Local sequential hydraulic episodes; retrospective synthetic features only."""
import argparse
from datetime import date, timedelta, datetime
from pathlib import Path
import json
import random
from dataclasses import replace
from collections import Counter
import pandas as pd
from src.data_generation import generation_config as cfg
from src.data_generation.generate_operating_scenarios import run_adaptive
from src.network_generation.operating_state_config import OperatingState

# Disjoint calendar blocks; these are development episodes, not a new blind test.
BLOCKS = [('2019-05-01', 101), ('2021-08-01', 102), ('2023-02-01', 201), ('2024-06-01', 301)]

def write(path, obj):
    path.write_text(json.dumps(obj, indent=2, allow_nan=False), encoding='utf-8')

def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--days', type=int, default=7, choices=range(1, 15))
    p.add_argument('--episodes', type=int, default=4, choices=range(1, 5))
    args = p.parse_args()
    assets = pd.read_csv(cfg.ROOT_DIR/'data/processed/custom_network/network_pipes.csv')
    nodes = pd.read_csv(cfg.ROOT_DIR/'data/processed/custom_network/consumer_junctions.csv')
    pipes = sorted(assets.loc[assets.pipe_class=='local','pipe_id'])
    junctions = sorted(nodes.node_id)
    out = cfg.OUTPUT_ROOT/'hydraulic_histories'/datetime.now().strftime('run_%Y%m%d_%H%M%S_%f')
    out.mkdir(parents=True, exist_ok=False)
    rows = []
    for start, seed in BLOCKS[:args.episodes]:
        rng = random.Random(seed)
        storage = {f'T_{z}':0.5 for z in 'ABCDE'}
        pipe, node, source = rng.choice(pipes), rng.choice(junctions), rng.choice(['S1','S2','S3'])
        for i in range(args.days):
            day = date.fromisoformat(start)+timedelta(days=i)
            sid = f'episode_{seed}_{day.isoformat()}'
            phase = i % 7
            # Persistent two-day leak; one-day blockage and supply disruption.
            state = OperatingState(sid, day.isoformat(),
                demand_multipliers={z:rng.uniform(.85,1.2) for z in 'ABCDE'},
                source_budget_multipliers={s:(.65 if phase in (4,5) else 1.) for s in ('S1','S2','S3')},
                initial_storage_fractions=storage.copy(),
                leakage_coefficients={node:.0004} if phase in (2,3) else {},
                blockage_fractions={pipe:.4} if phase==4 else {},
                unavailable_sources=(source,) if phase==5 else (),
                include_historical_failures=False)
            record = run_adaptive(state, feature_dir=out/'features'/sid)
            r = record['result']
            write(out/(sid+'.json'), record)
            row = dict(scenario_id=sid, episode_id=str(seed), date=day.isoformat(), split=cfg.split_for(day), seed=seed, accepted=r['accepted'], status=r['status'], timestep_seconds=r['configuration']['timestep_seconds'], unmet_m3=r.get('unmet_m3'), feature_rows=r.get('feature_rows'), is_synthetic=True)
            rows.append(row)
            write(out/'manifest.json', rows)
            print(json.dumps(row, allow_nan=False), flush=True)
            if not r['accepted']:
                print('Episode stopped: cannot propagate unverified storage.', flush=True)
                break
            storage = r['final_storage_fractions']
    summary = dict(planned=args.days*args.episodes, attempted=len(rows), accepted=sum(r['accepted'] for r in rows), statuses=dict(Counter(r['status'] for r in rows)), purpose='retrospective development episodes; not independent failure labels or blind ML test', is_synthetic=True, real_world_validation=False)
    write(out/'summary.json',summary)
    print(json.dumps(summary,indent=2)); print('Output:',out)

if __name__=='__main__':
    main()
