"""Evidence-aware maintenance recommendations for the synthetic network."""
import argparse
import hashlib
import json
from datetime import datetime
from pathlib import Path
import pandas as pd
import numpy as np

ROOT = Path(__file__).resolve().parents[2]
DEFAULT = ROOT / 'data/processed/custom_network/pipeline_criticality/run_20261126_092426_025941'
OUTPUT = ROOT / 'data/processed/maintenance'
EXPECTED = {'SERVICE_CRITICAL': 1, 'STRUCTURAL_DEPENDENCY': 5,
            'ENGINEERING_REVIEW_REQUIRED': 15, 'ROUTINE_MONITORING': 196}
METRICS = ['hydraulic_unmet_volume_m3', 'hydraulic_affected_population',
           'hydraulic_minimum_consumer_pressure_m']
DEPENDENCIES = ['total_source_access_paths_lost', 'total_tank_access_paths_lost']


def require(condition, message):
    if not condition:
        raise ValueError(message)


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def boolean(series):
    values = series.astype(str).str.lower().map({'true': True, 'false': False})
    require(values.notna().all(), f'Invalid boolean: {series.name}')
    return values.astype(bool)


def classify(data):
    d = data.copy()
    require(d.pipe_id.notna().all() and d.pipe_id.is_unique, 'Invalid pipe IDs')
    require(d.network_id.eq('custom_network_v1').all(), 'Unexpected network')
    require(boolean(d.is_synthetic).all(), 'Only synthetic network supported')
    accepted = boolean(d.hydraulic_screening_accepted)
    status = d.hydraulic_validation_status
    require(status.isin(['ACCEPTED_300S','ACCEPTED_60S','NUMERICALLY_UNVERIFIED']).all(), 'Unknown status')
    require(accepted.eq(status.ne('NUMERICALLY_UNVERIFIED')).all(), 'Inconsistent acceptance')
    require(boolean(d.hydraulic_consequence_verified).eq(accepted).all(), 'Inconsistent verification flag')
    require(d.loc[~accepted, METRICS].isna().all().all(), 'Unverified consequences must be missing')
    for c in METRICS + DEPENDENCIES:
        d[c] = pd.to_numeric(d[c], errors='raise')
    require(np.isfinite(d.loc[accepted, METRICS]).all().all(), 'Invalid accepted metrics')
    require(d.loc[accepted, METRICS[:2]].ge(0).all().all(), 'Negative demand or population')
    require(np.isfinite(d[DEPENDENCIES]).all().all() and d[DEPENDENCIES].ge(0).all().all(), 'Invalid dependency counts')
    bridge = boolean(d.is_structural_bridge)
    dependency = bridge | d[DEPENDENCIES].gt(0).any(axis=1)
    shortage = accepted & d[METRICS[0]].gt(0)
    d['structural_dependency_flag'] = dependency
    d['observed_shortage_flag'] = shortage.astype('boolean').mask(~accepted)
    d['maintenance_category'] = np.select([~accepted, shortage, dependency],
        ['ENGINEERING_REVIEW_REQUIRED','SERVICE_CRITICAL','STRUCTURAL_DEPENDENCY'], default='ROUTINE_MONITORING')
    actions = {
        'SERVICE_CRITICAL': 'Prioritize inspection and develop alternative supply contingency plan.',
        'STRUCTURAL_DEPENDENCY': 'Inspect asset and assess redundancy of source or storage access.',
        'ENGINEERING_REVIEW_REQUIRED': 'Review numerical diagnostics before relying on hydraulic consequences.',
        'ROUTINE_MONITORING': 'Continue scheduled monitoring; reassess under other operating scenarios.'}
    d['recommended_action'] = d.maintenance_category.map(actions)
    reasons = []
    for i, r in d.iterrows():
        parts = []
        if not accepted.loc[i]:
            parts.append('Hydraulic consequence unverified: ' + str(r.diagnostic_failed_checks))
        elif shortage.loc[i]:
            parts.append(f'Accepted closure simulation: {r[METRICS[0]]:.3f} m3 unmet demand; {r[METRICS[1]]:.0f} affected population')
        else:
            parts.append('No unmet demand in accepted closure simulation')
        if dependency.loc[i]:
            parts.append(f'Structural bridge={bool(bridge.loc[i])}; source access relationships lost={r[DEPENDENCIES[0]]:.0f}; tank access relationships lost={r[DEPENDENCIES[1]]:.0f}')
        reasons.append('; '.join(parts))
    d['recommendation_reason'] = reasons
    d['susceptibility_model_applicability'] = 'NOT_VALIDATED_FOR_THIS_NETWORK'
    d['ai_susceptibility_score'] = np.nan
    d['failure_probability'] = np.nan
    d['human_approval_required'] = True
    d['physical_control_executed'] = False
    return d.sort_values('pipe_id').reset_index(drop=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--criticality-run', type=Path, default=DEFAULT)
    args = parser.parse_args()
    source = args.criticality_run / 'consolidated_pipeline_criticality.csv'
    meta = args.criticality_run / 'consolidation_summary.json'
    hashes = {str(p): digest(p) for p in (source, meta)}
    info = json.loads(meta.read_text(encoding='utf-8'))
    require(info['is_synthetic'] is True and info['input_files_unchanged'] is True, 'Unexpected provenance')
    d = classify(pd.read_csv(source))
    counts = d.maintenance_category.value_counts().to_dict()
    require(len(d) == info['total_pipelines'] == 217, 'Unexpected asset count')
    require(counts == EXPECTED, f'Unexpected milestone counts: {counts}')
    require(d.loc[d.maintenance_category.eq('SERVICE_CRITICAL'), 'pipe_id'].tolist() == ['MAIN_S2_B'], 'Unexpected critical asset')
    require(d.structural_dependency_flag.sum() == 6, 'Unexpected dependency count')
    review = d[d.maintenance_category.eq('ENGINEERING_REVIEW_REQUIRED')]
    inspections = d[d.maintenance_category.isin(['SERVICE_CRITICAL','STRUCTURAL_DEPENDENCY'])]
    summary = {'total_pipelines': len(d), 'category_counts': counts,
               'structural_dependency_count': int(d.structural_dependency_flag.sum()),
               'inspection_recommendations': len(inspections), 'engineering_review_count': len(review),
               'input_sha256': hashes, 'input_files_unchanged': all(digest(Path(p)) == h for p,h in hashes.items()),
               'is_synthetic': True, 'real_world_hydraulic_validation': False,
               'source_storage_accounting_fully_verified': False,
               'ai_susceptibility_applied': False, 'failure_probability_estimated': False,
               'physical_control_executed': False, 'human_approval_required': True,
               'policy': 'Unverified first, then positive accepted unmet demand, then structural dependency, otherwise routine monitoring. No cross-category risk ranking.',
               'limitation': 'Scenario-specific recommendations, not engineering safety certification or calibrated risk.'}
    require(summary['input_files_unchanged'], 'Input changed during processing')
    out = OUTPUT / datetime.now().strftime('run_%Y%m%d_%H%M%S_%f')
    out.mkdir(parents=True, exist_ok=False)
    d.to_csv(out/'pipeline_maintenance_priorities.csv', index=False)
    inspections.to_csv(out/'recommended_inspections.csv', index=False)
    review.to_csv(out/'engineering_review_queue.csv', index=False)
    table = d.groupby('maintenance_category').size().rename('pipeline_count').reset_index()
    table['percentage'] = 100 * table.pipeline_count / len(d)
    table.to_csv(out/'maintenance_category_summary.csv', index=False)
    (out/'prioritization_summary.json').write_text(json.dumps(summary, indent=2, allow_nan=False), encoding='utf-8')
    print('PRIORITIZATION SUMMARY\n' + json.dumps(summary, indent=2))
    print('\nCATEGORY SUMMARY\n' + table.to_string(index=False))
    print('\nINSPECTION RECOMMENDATIONS\n' + inspections[['pipe_id','maintenance_category','recommendation_reason']].to_string(index=False))
    print('\nReports saved:', out)


if __name__ == '__main__':
    main()
