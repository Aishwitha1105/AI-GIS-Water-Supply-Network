"""Build causal hydraulic exposure records from accepted consecutive days only."""
import argparse
import json
from pathlib import Path
from datetime import datetime
import numpy as np
import pandas as pd

COLS = ['mean_absolute_flow_lps','peak_absolute_flow_lps','flow_std_lps',
        'mean_velocity_mps','max_velocity_mps','min_endpoint_pressure_m',
        'max_endpoint_pressure_m','max_endpoint_pressure_std_m',
        'mean_absolute_head_difference_m','closed_minutes']

def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('runs', nargs='+', type=Path)
    args = p.parse_args()
    assets = pd.read_csv('data/processed/custom_network/network_pipes.csv')
    expected = set(assets.pipe_id)
    frames = []
    for run in args.runs:
        manifest = json.loads((run/'manifest.json').read_text(encoding='utf-8'))
        for row in manifest:
            if not row['accepted']:
                continue
            sid = row['scenario_id']
            d = pd.read_csv(run/'features'/sid/'pipeline_features.csv')
            if len(d) != len(expected) or set(d.pipe_id) != expected or not d.pipe_id.is_unique:
                raise ValueError(f'Invalid asset coverage: {sid}')
            if not d.scenario_id.eq(sid).all() or not d.date.eq(row['date']).all():
                raise ValueError(f'Invalid provenance: {sid}')
            if not d.is_synthetic.eq(True).all() or not d.real_world_validation.eq(False).all():
                raise ValueError(f'Invalid synthetic flags: {sid}')
            if not np.isfinite(d[COLS].to_numpy(float)).all():
                raise ValueError(f'Nonfinite features: {sid}')
            d['episode_id'] = run.name + ':' + str(row['episode_id'])
            d['split'] = row['split']
            frames.append(d)
    d = pd.concat(frames, ignore_index=True)
    d['date'] = pd.to_datetime(d.date)
    keys = ['episode_id','pipe_id']
    d = d.sort_values(keys+['date']).reset_index(drop=True)
    if d.duplicated(keys+['date']).any():
        raise ValueError('Duplicate episode asset dates')
    g = d.groupby(keys, sort=False)
    consecutive = g.date.diff().eq(pd.Timedelta(days=1))
    out = d[['episode_id','pipe_id','date','split','scenario_id','is_synthetic','real_world_validation']].copy()
    out['exposure_date'] = g.date.shift(1)
    for col in COLS:
        out['prior_day_'+col] = g[col].shift(1)
    out = out.loc[consecutive].copy()
    if not (out.exposure_date < out.date).all():
        raise ValueError('Noncausal exposure')
    if out.isna().any().any():
        raise ValueError('Missing exposure records')
    dest = Path('data/processed/hydraulic_exposure')/datetime.now().strftime('run_%Y%m%d_%H%M%S_%f')
    dest.mkdir(parents=True, exist_ok=False)
    out.to_csv(dest/'causal_exposure.csv.gz', index=False, compression='gzip')
    summary = dict(accepted_days=int(d.scenario_id.nunique()), episodes=int(d.episode_id.nunique()), causal_rows=len(out), causal_days=int(out.scenario_id.nunique()), rows_by_split=out.groupby('split').size().to_dict(), is_synthetic=True, real_world_validation=False, failure_labels_generated=False, unsimulated_days_imputed=False)
    (dest/'summary.json').write_text(json.dumps(summary,indent=2),encoding='utf-8')
    print(json.dumps(summary,indent=2)); print('Output:',dest)

if __name__ == '__main__':
    main()
