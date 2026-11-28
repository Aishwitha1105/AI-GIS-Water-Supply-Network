from pathlib import Path
import json
import pandas as pd
import numpy as np

ROOT = Path(__file__).resolve().parents[2]
BASE = ROOT / 'data/processed/pipeline_susceptibility'

def main():
    summary = json.loads((BASE / 'summary.json').read_text())
    assert summary['validation_selected_model'] == 'logistic'
    parts = []
    for chunk in pd.read_csv(BASE / 'predictions.csv.gz', chunksize=100000):
        parts.append(chunk.loc[chunk.model.eq('logistic'), ['pipe_id','date','split','failure_today','probability']].copy())
    d = pd.concat(parts, ignore_index=True)
    assert not d.isna().any().any()
    assert not d.duplicated(['pipe_id','date']).any()
    assert d.probability.between(0,1).all()
    assert d.failure_today.isin([True,False,0,1]).all()
    assert set(d.split) == {'validation','test'}
    d['date'] = pd.to_datetime(d.date)
    d['failure_today'] = d.failure_today.astype(int)
    rows = []
    for split, g in d.groupby('split'):
        expected = summary['split_counts'][split]
        assert len(g) == expected['rows'] and g.failure_today.sum() == expected['failures']
        assert g.date.dt.year.between(*( (2023,2023) if split=='validation' else (2024,2025))).all()
        assert g.date.nunique() == (365 if split=='validation' else 731)
        g = g.sort_values(['date','probability','pipe_id'], ascending=[True,False,True]).copy()
        g['rank'] = g.groupby('date').cumcount()+1
        daily = g.groupby('date').failure_today.agg(['size','sum'])
        total = int(g.failure_today.sum())
        for k in (5,10,20):
            selected = g[g['rank']<=k]
            captured = int(selected.failure_today.sum())
            random_expected = float((daily['sum'] * daily['size'].clip(upper=k) / daily['size']).sum())
            rows.append(dict(split=split,top_k=k,days=len(daily),eligible_rows=len(g),failures=total,shortlist_entries=len(selected),captured_failures=captured,missed_failures=total-captured,capture_pct=100*captured/total,precision_pct=100*captured/len(selected),random_expected_captures=random_expected,lift_vs_random=captured/random_expected,is_synthetic=True))
    out = BASE / 'ranking_evaluation'
    out.mkdir(exist_ok=True)
    pd.DataFrame(rows).to_csv(out/'daily_shortlist_metrics.csv',index=False)
    report = dict(model='logistic',model_refit=False,threshold_changed=False,is_synthetic=True,real_world_validation=False,policy='Daily descending probability, pipe_id tie break; all three budgets descriptive, not selected using test results.',random_baseline='Exact expected captures under uniform daily selection without replacement.',metrics=rows)
    (out/'summary.json').write_text(json.dumps(report,indent=2))
    print(pd.DataFrame(rows).to_string(index=False))
    print('PASS: counts, unique keys, probabilities, dates and frozen model verified')
    print('Output:',out)

if __name__ == '__main__':
    main()
