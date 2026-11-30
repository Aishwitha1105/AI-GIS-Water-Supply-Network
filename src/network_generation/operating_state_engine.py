"""Daily synthetic hydraulic engine. No physical control or real-world validation."""
import argparse
import json
import math
import sys
import tempfile
from pathlib import Path
from dataclasses import asdict
from datetime import datetime

import numpy as np
import pandas as pd
import wntr
from src.data_generation import generation_config as cfg
from src.network_generation.operating_state_config import OperatingState

sys.path.insert(0, str(Path(__file__).resolve().parent))
from analyze_pipeline_hydraulic_criticality import prepare_network


def simulate(state, feature_dir=None):
    state.validate()
    step = state.timestep_seconds
    root = cfg.OUTPUT_ROOT
    net, sources, valves = prepare_network(None, step)
    net.options.time.duration = 86400
    consumers = pd.read_csv(cfg.ROOT_DIR / 'data/processed/custom_network/consumer_junctions.csv')
    demand = pd.read_csv(root / 'water_demand/zone_demand_hourly.csv.gz', usecols=['zone_id','timestamp_ist','required_demand_lps'])
    demand['timestamp_ist'] = pd.to_datetime(demand.timestamp_ist)
    demand = demand[demand.timestamp_ist.dt.strftime('%Y-%m-%d') == state.date]
    sd = pd.read_csv(root / 'source_availability/source_availability_daily.csv')
    sd = sd[sd.date == state.date].set_index('source_id')
    if not sd.index.is_unique:
        raise ValueError("Duplicate source records")
    expected, emitters, closed, budgets, caps, areas = {}, {}, set(), {}, {}, {}
    for c in sources:
        s = c['source_id']
        budget = float(sd.loc[s,'available_volume_m3']) * state.source_budget_multipliers.get(s,1)
        cap = min(float(sd.loc[s,'max_withdrawal_lps']), state.source_capacity_limits_lps.get(s, math.inf))
        speed = state.pump_speeds.get(s, float(net.get_link(c['pump_id']).base_speed))
        if not all(math.isfinite(v) and v >= 0 for v in (budget,cap,speed)):
            raise ValueError('Invalid source parameters')
        if s in state.unavailable_sources or speed == 0 or budget == 0:
            cap = 0
        tank = net.get_node(c['source_tank_id'])
        tank.diameter = math.sqrt(4*max(budget,0.001)/(math.pi*(tank.max_level-tank.min_level)))
        areas[s] = math.pi*tank.diameter**2/4
        budgets[s], caps[s] = budget, cap
        pump, valve = net.get_link(c['pump_id']), net.get_link('FCV_'+s)
        if cap == 0:
            pump.initial_status = valve.initial_status = wntr.network.LinkStatus.Closed
        else:
            pump.base_speed = speed
            valve.initial_setting = cap/1000
    for n,f in state.initial_storage_fractions.items():
        tank = net.get_node(n)
        tank.init_level = tank.min_level + f*(tank.max_level-tank.min_level)
    for z,g in consumers.groupby('zone_id'):
        dd = demand[demand.zone_id == z].sort_values('timestamp_ist')
        if len(dd)!=24 or dd.timestamp_ist.dt.hour.tolist()!=list(range(24)) or not (dd.timestamp_ist.dt.minute==0).all():
            raise ValueError(f'Incomplete hourly demand: {z}')
        hourly = dd.required_demand_lps.to_numpy(dtype=float)/1000*state.demand_multipliers.get(z,1)
        if not np.isfinite(hourly).all() or (hourly<0).any():
            raise ValueError('Invalid demand')
        pattern = 'OS_'+z
        net.add_pattern(pattern,hourly.tolist())
        for n,w in zip(g.node_id,g.base_demand_lps/g.base_demand_lps.sum()):
            j = net.get_node(n)
            j.demand_timeseries_list.clear()
            j.add_demand(float(w),pattern)
            expected[n] = hourly*float(w)
    def close(p):
        if p not in net.pipe_name_list: raise ValueError(f'Unknown pipe: {p}')
        net.get_link(p).initial_status = wntr.network.LinkStatus.Closed
        closed.add(p)
    def block(p,f):
        if p not in net.pipe_name_list: raise ValueError(f'Unknown pipe: {p}')
        net.get_link(p).diameter *= 1-f
    def leak(n,k):
        if n not in expected: raise ValueError(f'Leak must reference consumer junction: {n}')
        emitters[n] = emitters.get(n,0)+k
        net.get_node(n).emitter_coefficient = emitters[n]
    if state.include_historical_failures:
        events = pd.read_csv(root/'failure_history/pipeline_failure_events.csv')
        for e in events[(events.start_date<=state.date)&(events.planned_recovery_date>state.date)].itertuples():
            p = net.get_link(e.pipe_id)
            if e.event_type=='burst': close(e.pipe_id)
            elif e.event_type=='blockage': block(e.pipe_id,0.4)
            elif e.event_type=='leak':
                n = next((n for n in (p.start_node_name,p.end_node_name) if n in expected),None)
                leak(n,0.0002)
            else: raise ValueError('Unknown failure type')
    for p in state.closed_pipes: close(p)
    for p,f in state.blockage_fractions.items(): block(p,f)
    for n,k in state.leakage_coefficients.items(): leak(n,k)
    with tempfile.TemporaryDirectory() as tmp:
        r = wntr.sim.EpanetSimulator(net).run_sim(file_prefix=str(Path(tmp)/'sim'),version=2.2,convergence_error=True)
    t = np.arange(0,86401,step)
    pressure,flow,dem,status = r.node['pressure'],r.link['flowrate'],r.node['demand'],r.link['status']
    for frame in (pressure,flow,dem,status,r.node['head'],r.link['velocity']):
        if not np.array_equal(frame.index.to_numpy(),t) or not np.isfinite(frame.to_numpy()).all():
            raise RuntimeError('Invalid hydraulic output')
    nodes = list(expected)
    req = np.column_stack([expected[n][(t//3600)%24] for n in nodes])
    pr = pressure[nodes].to_numpy(dtype=float)
    actual = dem[nodes].to_numpy(dtype=float)
    loss = np.column_stack([emitters.get(n,0)*np.sqrt(np.maximum(pr[:,i],0)) for i,n in enumerate(nodes)])
    delivered = actual-loss
    residual = -dem[net.junction_name_list].to_numpy(dtype=float)
    ix = {n:i for i,n in enumerate(net.junction_name_list)}
    for p in net.link_name_list:
        link = net.get_link(p); q = flow[p].to_numpy(dtype=float)
        if link.start_node_name in ix: residual[:,ix[link.start_node_name]] -= q
        if link.end_node_name in ix: residual[:,ix[link.end_node_name]] += q
    checks = {'junction_balance':bool(np.abs(residual).max()<=1e-6), 'consumer_bounds':bool(((delivered>=-1e-6)&(delivered<=req+1e-6)).all()), 'closed_pipes':all(np.abs(flow[p]).max()<=1e-6 for p in closed), 'emitter_pressure':all((pressure[n]>=0).all() for n in emitters)}
    source_total = 0.; diagnostics = {}
    for c in sources:
        s=c['source_id']; q=flow[c['pump_id']].to_numpy(dtype=float); v=flow['FCV_'+s].to_numpy(dtype=float)
        level=pressure[c['source_tank_id']].to_numpy(dtype=float)
        used=areas[s]*(level[0]-level[-1]); source_total+=used
        sampled=q[:-1].sum()*step
        checks['source_'+s]=bool(q.min()>=-1e-6 and v.min()>=-1e-6 and max(q.max(),v.max())<=caps[s]/1000+1e-5 and np.abs(q-v).max()<=1e-6 and -0.01<=used<=budgets[s]+0.01+areas[s]*2e-6 and (caps[s]>0 or np.abs(q).max()<=1e-6))
        checks['source_integration_'+s]=bool(abs(sampled-used)<=max(0.01,0.001*budgets[s]))
        checks['source_level_'+s]=bool(level.min()>=-1e-6 and level.max()<=0.1+1e-6)
        diagnostics[s]={'budget_m3':budgets[s],'capacity_lps':caps[s],'withdrawal_m3':float(used),'sampled_withdrawal_m3':float(sampled)}
    storage_change=0.; final_storage={}
    for n in net.tank_name_list:
        tank=net.get_node(n); level=pressure[n].to_numpy(dtype=float)
        checks['tank_'+n]=bool(level.min()>=tank.min_level-.001 and level.max()<=tank.max_level+.001)
        if not n.startswith('FS_'):
            storage_change+=math.pi*tank.diameter**2/4*(level[-1]-level[0])
            final_storage[n]=float(np.clip((level[-1]-tank.min_level)/(tank.max_level-tank.min_level),0,1))
    required=float(req[:-1].sum()*step)

    actual_outflow_m3 = float(
        actual[:-1].sum() * step
    )

    balance = float(
        source_total
        - storage_change
        - actual_outflow_m3
    )

    # Scale conservation tolerance using actual
    # water movement, including storage changes.
    balance_reference_m3 = max(
        abs(float(source_total)),
        abs(float(storage_change)),
        abs(actual_outflow_m3)
    )

    balance_tolerance_m3 = max(
        0.01,
        0.001 * balance_reference_m3
    )

    checks['system_volume_balance'] = bool(
        math.isfinite(balance)
        and math.isfinite(balance_reference_m3)
        and abs(balance) <= balance_tolerance_m3
    )

    accepted=all(checks.values())
    unmet=float((req-np.clip(delivered,0,req))[:-1].sum()*step) if accepted else None
    summary={'configuration':asdict(state),'accepted':accepted,'status':('VALID_SHORTAGE' if unmet>1 else 'VALID_NO_MEANINGFUL_SHORTAGE') if accepted else 'UNVERIFIED_SIMULATION','checks':checks,'required_m3':required,'unmet_m3':unmet,'system_volume_residual_m3':balance,'source_diagnostics':diagnostics,'final_storage_fractions':final_storage if accepted else None,'minimum_consumer_pressure_m':float(pr.min()) if accepted else None,'is_synthetic':True,'real_world_validation':False,'physical_control_executed':False,'leak_accounting_independently_verified':False}
    summary['system_volume_reference_m3'] = (
        balance_reference_m3
    )

    summary['system_volume_tolerance_m3'] = (
        balance_tolerance_m3
    )

    summary['distribution_storage_change_m3'] = (
        float(storage_change)
    )

    summary['actual_outflow_m3'] = actual_outflow_m3

    summary['balance_validation_version'] = (
        'throughput_v2'
    )
    if accepted and feature_dir is not None:
        from src.network_generation.hydraulic_features import extract
        frames = extract(state, net, consumers, r, nodes, req, delivered, loss, summary)
        destination = Path(feature_dir)
        destination.mkdir(parents=True, exist_ok=False)
        for name, frame in frames.items():
            frame.to_csv(destination / (name + '.csv'), index=False)
        summary['feature_rows'] = {name: len(frame) for name, frame in frames.items()}
    return summary


def main():
    p=argparse.ArgumentParser(); p.add_argument('--date',default='2024-06-03'); args=p.parse_args()
    cases=[OperatingState('baseline',args.date),OperatingState('combined',args.date,demand_multipliers={'E':1.5},source_budget_multipliers={'S1':0.5},unavailable_sources=('S2',),initial_storage_fractions={'T_E':0.1})]
    out=cfg.OUTPUT_ROOT/'operating_states'/datetime.now().strftime('run_%Y%m%d_%H%M%S_%f'); out.mkdir(parents=True,exist_ok=False)
    results=[]
    for state in cases:
        try: result=simulate(state)
        except Exception as exc: result={'configuration':asdict(state),'accepted':False,'status':'EXECUTION_ERROR','error':str(exc)}
        results.append(result); print(json.dumps(result,indent=2,allow_nan=False))
    (out/'summary.json').write_text(json.dumps(results,indent=2,allow_nan=False),encoding='utf-8')
    print('Output:',out)
    if not all(r['accepted'] for r in results): sys.exit(1)

if __name__=='__main__': main()
