"""Verify selected recovery alternatives from an explicit optimization run."""
import argparse
import gc
import hashlib
import json
import time
from pathlib import Path

import numpy as np
import pandas as pd
import simulate_finite_sources as finite
import optimize_water_redistribution as opt


def read_json(path):
    return json.loads(path.read_text(encoding='utf-8'))


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def network_hash():
    return hashlib.sha256(opt.NETWORK_FILE.read_bytes()).hexdigest()


def verify_case(rec, reference, destination):
    case_id = rec['case_id']
    case = next(c for c in opt.CASES if c['case_id'] == case_id)
    source = reference / case_id
    destination.mkdir(parents=True, exist_ok=False)
    alternatives = rec['alternatives']
    require(set(alternatives) == {'routine', 'high_storage'}, 'Unexpected objectives')
    strategies = {'P00_baseline': case['baseline_speeds']}
    for alt in alternatives.values():
        sid = alt['strategy_id']
        speeds = [alt[f'S{i}_speed'] for i in (1, 2, 3)]
        require(sid not in strategies or strategies[sid] == speeds, 'Conflicting speeds')
        strategies[sid] = speeds
    require(strategies[rec['selected_strategy_id']] == rec['selected_pump_speeds'], 'Selected speeds mismatch')
    old = pd.read_csv(source / 'strategy_comparison.csv').set_index('strategy_id')
    if not old.index.is_unique:
        raise ValueError("Duplicate strategy IDs in reference comparison.")
    for sid, speeds in strategies.items():
        require(sid == Path(sid).name and sid not in ('.', '..'), 'Invalid strategy ID')
        cfg = read_json(source / sid / 'strategy_configuration.json')
        require(cfg == {'case': case, 'strategy_id': sid, 'pump_speeds': speeds}, f'Configuration mismatch: {sid}')
        require(np.allclose(old.loc[sid, ['S1_speed','S2_speed','S3_speed']].astype(float), speeds, rtol=0, atol=1e-12), 'Reference speed mismatch')
    summaries, assessments = {}, {}
    baseline = None
    expected = np.arange(0, finite.DURATION_HOURS * 3600 + 1, 60)
    for sid, speeds in strategies.items():
        summary, zones, series = opt.evaluate_strategy(case, sid, speeds, destination / sid)
        require(set(series['zone_id']) == set(opt.ZONE_IDS), 'Zone coverage mismatch')
        for _, group in series.groupby('zone_id'):
            require(np.array_equal(np.sort(group['time_seconds'].to_numpy()), expected), 'Incorrect reporting resolution')
        summaries[sid] = summary
        if baseline is None:
            require(summary['validation_passed'], 'Fine-resolution baseline failed validation')
            baseline = (summary, zones, series)
            receivers = opt.identify_receivers(zones)
            require(set(receivers) == set(rec['receiver_zones']), 'Receiver classification changed')
        else:
            assessment = opt.assess_strategy(*baseline, summary, zones, series, receivers)
            assessment['strict_recovery_feasible'] = bool(assessment['feasible'] and summary['validation_passed'] and summary['full_service_passed'] and summary['all_zone_reserves_passed'])
            assessments[sid] = assessment
            finite.write_json(destination / sid / 'verification_assessment.json', assessment)
        gc.collect()
    verified = pd.DataFrame(summaries.values())
    verified.to_csv(destination / 'verified_strategies.csv', index=False)
    metrics = ['demand_satisfaction_pct','unmet_volume_m3','minimum_consumer_pressure_m','minimum_zone_storage_pct','final_distribution_storage_m3','final_source_storage_m3','energy_kwh','validation_passed','full_service_passed','all_zone_reserves_passed']
    comparison = old.reset_index()[['strategy_id'] + metrics].merge(verified[['strategy_id'] + metrics], on='strategy_id', suffixes=('_5min','_1min'), validate='one_to_one')
    require(len(comparison) == len(strategies), 'Incomplete comparison')
    comparison.to_csv(destination / 'temporal_comparison.csv', index=False)
    print(comparison.to_string(index=False))
    result = dict(rec)
    result['reference_recommendation'] = rec
    result['verification_timestep_seconds'] = 60
    result['verified_alternatives'] = {}
    for mode, alt in alternatives.items():
        sid = alt['strategy_id']
        s = summaries[sid]
        result['verified_alternatives'][mode] = {**{k: s[k] for k in ['strategy_id','S1_speed','S2_speed','S3_speed'] + metrics}, 'verification_passed': assessments[sid]['strict_recovery_feasible']}
    sid = rec['selected_strategy_id']
    s = summaries[sid]
    b = baseline[0]
    passed = assessments[sid]['strict_recovery_feasible']
    result.update(decision='PUMP_RECOVERY_RECOMMENDED' if passed else 'VERIFICATION_FAILED', verification_status='VERIFIED_AT_ONE_MINUTE' if passed else 'WITHHELD', physical_control_executed=False, verified_donor_transfer=False, baseline_unmet_m3=b['unmet_volume_m3'], baseline_satisfaction_pct=b['demand_satisfaction_pct'], baseline_energy_kwh=b['energy_kwh'], selected_unmet_m3=s['unmet_volume_m3'] if passed else None, selected_satisfaction_pct=s['demand_satisfaction_pct'] if passed else None, selected_energy_kwh=s['energy_kwh'] if passed else None, shortage_reduction_m3=assessments[sid]['system_improvement_m3'] if passed else 0.0, receiver_shortage_reduction_m3=assessments[sid]['receiver_improvement_m3'] if passed else 0.0, energy_difference_kwh=s['energy_kwh']-b['energy_kwh'] if passed else None, selected_full_service=bool(passed), all_zone_reserves_passed=bool(passed), feasibility_checks=assessments[sid]['feasibility_checks'], reason='Selected strategy passed one-minute simulated recovery constraints.' if passed else 'Selected strategy failed fine-resolution recovery constraints.')
    if not passed:
        result.update(selected_strategy_id=None, selected_pump_speeds=None)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--reference-run', required=True, type=Path)
    args = parser.parse_args()
    reference = args.reference_run.resolve(strict=True)
    metadata = read_json(reference / 'experiment_metadata.json')
    original = network_hash()
    require(metadata['original_network_unchanged'] and metadata['original_network_sha256'] == original, 'Network hash mismatch')
    require(metadata['failed_cases'] == 0 and metadata['timestep_seconds'] == 300, 'Incomplete or incompatible reference run')
    for key, value in [('duration_hours',finite.DURATION_HOURS),('protected_storage_pct',opt.PROTECTED_STORAGE_PCT),('required_pressure_m',opt.REQUIRED_PRESSURE_M),('maximum_pump_speed',opt.MAXIMUM_PUMP_SPEED)]:
        require(metadata[key] == value, f'Reference policy mismatch: {key}')
    recommendations = read_json(reference / 'recommendations.json')
    require(len(recommendations) == metadata['completed_cases'], 'Incomplete recommendations')
    require(len({r['case_id'] for r in recommendations}) == len(recommendations), 'Duplicate cases')
    output = opt.OUTPUT_DIR / 'redistribution_verification_v2' / time.strftime('run_%Y%m%d_%H%M%S')
    output.mkdir(parents=True, exist_ok=False)
    start = time.perf_counter()
    results = []
    previous = finite.TIMESTEP_SECONDS
    try:
        finite.TIMESTEP_SECONDS = 60
        for rec in recommendations:
            if rec['decision'] == 'PUMP_RECOVERY_CANDIDATE':
                print('\nVERIFYING:', rec['case_id'])
                result = verify_case(rec, reference, output / rec['case_id'])
            else:
                result = dict(rec)
                result['verification_status'] = 'NOT_APPLICABLE'
            results.append(result)
    finally:
        finite.TIMESTEP_SECONDS = previous
    require(network_hash() == original, 'Original network changed')
    finite.write_json(output / 'verified_recommendations.json', results)
    finite.write_json(output / 'experiment_metadata.json', {'reference_run':str(reference),'original_network_unchanged':True,'original_network_sha256':original,'verification_timestep_seconds':60,'runtime_seconds':time.perf_counter()-start,'memory':finite.get_memory_usage(),'limitations':['Only selected alternatives re-simulated.','Historical code and auxiliary dataset hashes were not recorded by reference optimizer.','Sampled synthetic feasibility only; no physical control or verified donor transfer.']})
    print(json.dumps(results, indent=2))
    print('\nResults directory:', output)


if __name__ == '__main__':
    main()
