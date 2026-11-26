"""Planned scenario coverage; catalogue entries are not executed experiments."""
import json
from src.data_generation.generation_config import OUTPUT_DIRS, NETWORK_ID, validate_config

GROUPS = {
'normal': [('daily_cycle','Daily demand peaks'),('weekend','Weekend land-use changes'),('seasonal','Seasonal demand variation'),('growth','Long-term demand growth'),('low_demand','Low demand and potential surplus')],
'demand': [('heatwave','Extreme heat demand'),('surge','Sudden local demand increase'),('combined_peak','Simultaneous zone peaks')],
'supply': [('drought','Reduced source volume'),('exhaustion','Finite source depletion'),('capacity','Withdrawal rate limitation'),('prolonged','Prolonged scarcity')],
'assets': [('leak','Pipeline leakage'),('burst','Pipeline burst'),('blockage','Reduced pipe capacity'),('deterioration','Progressive asset deterioration'),('pump_failure','Pump outage'),('power_outage','Multiple pump outage'),('pump_derating','Reduced pump capacity')],
'storage': [('depletion','Tank depletion'),('reserve','Low storage reserve'),('overflow_risk','High storage and overflow risk')],
'redistribution': [('donor_available','Connected donor with available resources'),('alternate_path','Alternative transfer route'),('donor_protection','Insufficient donor reserves'),('disconnected','No available transfer path'),('transfer_capacity','Transfer rate restriction'),('successful_transfer','Hydraulically verified protected transfer'),('no_feasible_candidate','No feasible tested transfer candidate')],
'sensors': [('noise','Measurement noise'),('missing','Missing observations'),('stuck','Stuck sensor'),('communication','Communication outage'),('pressure_anomaly','Abnormal pressure'),('flow_anomaly','Abnormal flow')],
'maintenance': [('preventive','Preventive inspection'),('scheduled','Scheduled isolation and repair'),('emergency','Emergency repair'),('recovery','Post-repair recovery')],
'complaints': [('no_water','No water report'),('low_pressure','Low pressure report'),('visible_leak','Visible leak report'),('quality_report','Suspected contamination report only')],
'combined': [('scarcity_heat','Scarcity and extreme demand'),('multiple_failures','Simultaneous infrastructure failures'),('failure_sensor','Hydraulic failure and sensor outage'),('transfer_disruption','Transfer path failure during scarcity')]
}
CHECKS = {
'normal': ['nonnegative demand','preserve reference assumptions'],
'demand': ['required demand distinct from delivered demand'],
'supply': ['respect source volume and rate limits'],
'assets': ['valid asset IDs','chronological event intervals'],
'storage': ['check tank limits and reserve thresholds'],
'redistribution': ['check hydraulic feasibility','protect donor service and reserves','no physical control'],
'sensors': ['separate hydraulic truth from observed readings','retain missingness flags'],
'maintenance': ['valid asset and event references','chronological work orders'],
'complaints': ['valid zone and report timestamps','reports are not confirmed diagnoses'],
'combined': ['preserve overlapping event identities','validate joint hydraulic consequences']}

def build_catalog():
    entries = [{'scenario_id': f'{group.upper()}_{i:02d}', 'category': group,
                'name': name, 'description': description,
                'required_checks': CHECKS[group], 'status': 'PLANNED',
                'is_synthetic': True}
               for group, items in GROUPS.items() for i,(name,description) in enumerate(items,1)]
    assert len({e['scenario_id'] for e in entries}) == len(entries)
    return {'network_id': NETWORK_ID, 'schema_version': 1, 'scenario_count': len(entries),
            'scenarios': entries, 'coverage_verified': False}

def main():
    validate_config()
    catalog = build_catalog()
    path = OUTPUT_DIRS['operational_events'] / 'scenario_catalog.json'
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open('x', encoding='utf-8') as f:
        json.dump(catalog, f, indent=2)
    print('Planned scenarios:', catalog['scenario_count'])
    print('Categories:', len(GROUPS))
    print('Output:', path)
    print('Catalogue created; scenario execution and validation pending.')

if __name__ == '__main__':
    main()
