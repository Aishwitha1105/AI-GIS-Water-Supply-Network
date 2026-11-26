"""Protected interzone transfer experiments using controlled pipe reopening.
All interventions are simulated; no physical control or new network dataset.
"""
import gc
import hashlib
import time
import traceback
from pathlib import Path

import numpy as np
import pandas as pd
import optimize_water_redistribution as opt
import simulate_finite_sources as finite

OUT = opt.OUTPUT_DIR / 'protected_transfers'
SPEEDS = [0.95] * 3
E_LINKS = ['IZ_B_E', 'IZ_C_E', 'IZ_D_E']
# Closed interzone links are hypothetical normally closed operational ties.
# Failed links are never reopened. These scenarios are not measured events.
SCENARIOS = [
    ('T0_normal', [65]*3, [], [], {}),
    ('T1_local_isolation', [65]*3, ['MAIN_S3_E'], E_LINKS, {}),
    ('T2_local_stress', [65]*3, ['MAIN_S3_E'], E_LINKS, {'E': 1.75}),
    ('T3_capacity_scarcity', [30]*3, ['MAIN_S3_E'], E_LINKS, {'E': 1.75}),
    ('T4_unavailable_paths', [65]*3, ['MAIN_S3_E'] + E_LINKS, [], {}),
]


def simulate(case, label, folder, step):
    previous = finite.TIMESTEP_SECONDS
    try:
        finite.TIMESTEP_SECONDS = step
        return opt.evaluate_strategy(case, label, SPEEDS, folder)
    finally:
        finite.TIMESTEP_SECONDS = previous
        gc.collect()


def eligible_paths(zones, series, receivers, ties, connections):
    paths = []
    for row in connections.itertuples(index=False):
        if row.connection_id not in ties:
            continue
        for donor, receiver, sign in [(row.zone_a, row.zone_b, 1),
                                      (row.zone_b, row.zone_a, -1)]:
            if receiver not in receivers or donor in receivers:
                continue
            d = series[series.zone_id == donor].set_index('time_seconds')
            r = series[series.zone_id == receiver].set_index('time_seconds')
            if not d.index.equals(r.index):
                raise ValueError('Zone timestamps do not match')
            window = ((r.unmet_demand_lps > opt.FLOW_TOLERANCE_LPS)
                      & (r.interval_seconds > 0)
                      & d.resource_screen_passed.astype(bool))
            if window.any():
                paths.append(dict(connection_id=row.connection_id, donor=donor,
                                  receiver=receiver, sign=sign,
                                  opportunity_hours=float(r.loc[window, 'interval_seconds'].sum()/3600)))
    return paths


def assess(base, candidate, path, folder, receivers):
    b, bz, bs = base
    c, cz, cs = candidate
    assessment = opt.assess_strategy(b, bz, bs, c, cz, cs, receivers)
    protected = cs[~cs.zone_id.isin(receivers)]
    # Absolute service thresholds, not just improvement relative to baseline.
    checks = dict(assessment['feasibility_checks'])
    checks['protected_zones_exist'] = bool(len(protected))
    checks['protected_absolute_service'] = bool(len(protected) and
        (protected.unmet_demand_lps <= opt.FLOW_TOLERANCE_LPS).all() and
        (protected.minimum_pressure_m >= opt.REQUIRED_PRESSURE_M).all() and
        (protected.storage_pct >= opt.PROTECTED_STORAGE_PCT - opt.STORAGE_TOLERANCE_PCT).all())
    flows = pd.read_csv(folder / 'interzone_timeseries.csv')
    f = flows[flows.connection_id == path['connection_id']].copy()
    if f.empty or f.time_seconds.duplicated().any():
        raise ValueError('Missing or duplicate transfer samples')
    signed = f.signed_flow_lps * path['sign']
    forward = float((signed.clip(lower=0)*f.interval_seconds/1000).sum())
    reverse = float(((-signed).clip(lower=0)*f.interval_seconds/1000).sum())
    checks['positive_net_transfer'] = forward - reverse > opt.VOLUME_TOLERANCE_M3
    checks['no_reverse_transfer'] = bool((signed >= -opt.FLOW_TOLERANCE_LPS).all())
    checks['transfer_velocity_passed'] = bool(f.velocity_mps.abs().max() <= 2.0)
    checks['receiver_specific_improvement'] = bool(
        bz.set_index('zone_id').loc[path['receiver'], 'unmet_volume_m3'] -
        cz.set_index('zone_id').loc[path['receiver'], 'unmet_volume_m3'] > opt.VOLUME_TOLERANCE_M3)
    return dict(path, strategy_id=c['strategy_id'], feasible=bool(all(checks.values())),
                checks=checks, failed_constraints=[k for k,v in checks.items() if not v],
                forward_volume_m3=forward, reverse_volume_m3=reverse,
                net_transfer_m3=forward-reverse, unmet_volume_m3=c['unmet_volume_m3'],
                shortage_reduction_m3=b['unmet_volume_m3']-c['unmet_volume_m3'],
                energy_kwh=c['energy_kwh'])


def run_case(spec, folder, connections):
    name, caps, failed, ties, demand = spec
    case = dict(case_id=name, capacities_lps=caps, baseline_speeds=SPEEDS,
                closed_pipes=sorted(set(failed+ties)), demand_factors=demand)
    folder.mkdir()
    base = simulate(case, 'baseline', folder/'baseline', 300)
    receivers = opt.identify_receivers(base[1])
    rec = dict(case_id=name, receiver_zones=receivers, baseline_unmet_m3=base[0]['unmet_volume_m3'],
               verified_donor_transfer=False, physical_control_executed=False, is_synthetic=True)
    if not base[0]['validation_passed']:
        return dict(rec, decision='INVALID_BASELINE')
    if not receivers:
        return dict(rec, decision='NO_SHORTAGE_TRANSFER_NOT_REQUIRED')
    paths = eligible_paths(base[1], base[2], receivers, ties, connections)
    rec['eligible_paths'] = paths
    assessments, errors = [], []
    for path in paths:
        label = 'open_' + path['connection_id']
        candidate_case = dict(case, closed_pipes=[p for p in case['closed_pipes'] if p != path['connection_id']])
        try:
            candidate = simulate(candidate_case, label, folder/label, 300)
            a = assess(base, candidate, path, folder/label, receivers)
            assessments.append(a)
            print(label, 'feasible:', a['feasible'], 'failed:', a['failed_constraints'])
            del candidate
        except Exception as exc:
            errors.append(dict(strategy_id=label, error=str(exc), traceback=traceback.format_exc()))
        finally:
            gc.collect()
    finite.write_json(folder/'candidate_assessments.json', assessments)
    finite.write_json(folder/'candidate_errors.json', errors)
    rec['evaluated_candidates'] = len(assessments)
    rec['failed_candidate_executions'] = len(errors)
    feasible = sorted([a for a in assessments if a['feasible']],
                      key=lambda a:(a['unmet_volume_m3'],a['energy_kwh'],a['strategy_id']))
    rec['feasible_candidates'] = len(feasible)
    if not feasible:
        return dict(rec, decision='NO_VERIFIED_TRANSFER', reason='No eligible or feasible single-tie reopening in evaluated set')
    # Verify ranked candidates sequentially; do not silently accept a failed verification.
    fine = folder/'one_minute'
    fine.mkdir()
    fine_base = simulate(case, 'baseline', fine/'baseline', 60)
    fine_receivers = opt.identify_receivers(fine_base[1])
    fine_paths = eligible_paths(fine_base[1], fine_base[2], fine_receivers, ties, connections)
    verified = []
    for a in feasible:
        path = next((p for p in fine_paths if p['connection_id']==a['connection_id'] and p['donor']==a['donor'] and p['receiver']==a['receiver']), None)
        if path is None or not fine_base[0]['validation_passed']:
            continue
        label = a['strategy_id']
        candidate_case = dict(case, closed_pipes=[p for p in case['closed_pipes'] if p != path['connection_id']])
        try:
            candidate = simulate(candidate_case, label, fine/label, 60)
            v = assess(fine_base, candidate, path, fine/label, fine_receivers)
            verified.append(v)
            del candidate
        except Exception as exc:
            errors.append(dict(strategy_id=label, stage='one_minute', error=str(exc), traceback=traceback.format_exc()))
        finally:
            gc.collect()
    finite.write_json(folder/'verification_assessments.json', verified)
    finite.write_json(folder/'candidate_errors.json', errors)
    rec['failed_candidate_executions'] = len(errors)
    accepted = sorted([v for v in verified if v['feasible']], key=lambda v:(v['unmet_volume_m3'],v['energy_kwh'],v['strategy_id']))
    if not accepted:
        return dict(rec, decision='NO_VERIFIED_TRANSFER')
    return dict(rec, decision='PROTECTED_TRANSFER_RECOMMENDED', verified_donor_transfer=True,
                verification_status='VERIFIED_AT_ONE_MINUTE', verification_baseline_unmet_m3=fine_base[0]['unmet_volume_m3'],
                selected=accepted[0], verified_candidates=len(accepted))


def main():
    start = time.perf_counter()
    original_hash = hashlib.sha256(opt.NETWORK_FILE.read_bytes()).hexdigest()
    connections = pd.read_csv(opt.OUTPUT_DIR/'interzone_connections.csv')
    run = OUT/time.strftime('run_%Y%m%d_%H%M%S')
    run.mkdir(parents=True, exist_ok=False)
    recommendations, failures = [], []
    for spec in SCENARIOS:
        print('\nCASE:', spec[0])
        try:
            rec = run_case(spec, run/spec[0], connections)
            finite.write_json(run/spec[0]/'recommendation.json', rec)
            recommendations.append(rec)
            print(rec)
        except Exception as exc:
            failures.append(dict(case_id=spec[0], error=str(exc), traceback=traceback.format_exc()))
            print('FAILED:', spec[0], exc)
        finally:
            gc.collect()
    finite.write_json(run/'failed_cases.json', failures)
    if hashlib.sha256(opt.NETWORK_FILE.read_bytes()).hexdigest()!=original_hash:
        raise RuntimeError('Original network changed')
    finite.write_json(run/'recommendations.json', recommendations)
    metadata = dict(original_network_unchanged=True, original_network_sha256=original_hash,
                    completed_cases=len(recommendations), failed_cases=len(failures),
                    verified_transfers=sum(r['verified_donor_transfer'] for r in recommendations),
                    runtime_seconds=time.perf_counter()-start, memory=finite.get_memory_usage(),
                    limitations=['Synthetic normally closed ties; single full-horizon reopening only.',
                                 'No flow setpoint or real valve control; no multi-tie search.',
                                 'Zone-level sampled protection, not individual consumer no-harm.',
                                 'Transfer flow is not source provenance or delivered receiver volume.',
                                 'No feasible transfer in tested set does not prove global infeasibility.'])
    finite.write_json(run/'experiment_metadata.json', metadata)
    print('\nEXPERIMENT METADATA:', metadata)
    print('Results directory:', run)


if __name__ == '__main__':
    main()
