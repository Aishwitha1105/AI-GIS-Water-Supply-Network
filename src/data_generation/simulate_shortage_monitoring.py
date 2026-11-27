"""Controlled synthetic shortage monitoring, adapted from committed V3."""
import argparse, hashlib, json, math, tempfile
from pathlib import Path
import numpy as np
import pandas as pd
import wntr
from src.data_generation import generation_config as cfg
import sys
NETWORK_GENERATION_DIR = Path(__file__).resolve().parents[1] / "network_generation"
if str(NETWORK_GENERATION_DIR) not in sys.path:
    sys.path.insert(0, str(NETWORK_GENERATION_DIR))
from analyze_pipeline_hydraulic_criticality import prepare_network


def main():
    p=argparse.ArgumentParser(); p.add_argument('--mode', choices=['smoke','full'], default='smoke'); p.add_argument('--step',type=int,choices=[60,300],default=60); args=p.parse_args(); step=args.step
    root=cfg.OUTPUT_ROOT
    paths=[root/'water_demand/zone_demand_hourly.csv.gz',root/'source_availability/source_availability_daily.csv',root/'failure_history/pipeline_failure_events.csv',root/'operational_events/hydraulic_scenario_candidates.csv',cfg.NETWORK_FILE,cfg.ROOT_DIR/'data/processed/custom_network/consumer_junctions.csv']
    def hashes(): return {str(x):hashlib.sha256(x.read_bytes()).hexdigest() for x in paths}
    before=hashes()
    demand=pd.read_csv(paths[0],usecols=['zone_id','timestamp_ist','required_demand_lps']); demand.timestamp_ist=pd.to_datetime(demand.timestamp_ist)
    sources=pd.read_csv(paths[1]); failures=pd.read_csv(paths[2]); candidates=pd.read_csv(paths[3]); consumers=pd.read_csv(paths[5])
    dates=['2016-01-01'] if args.mode=='smoke' else ['2016-01-01','2023-01-08','2024-06-03']
    cases=[(d,k) for d in dates for k in ['scarcity','capacity','dual_outage','zone_E_isolation','combined']]
    out=root/'sensor_monitoring'/('hydraulic_shortage_'+args.mode+f'_{step}s'); out.mkdir(parents=True,exist_ok=False)
    summaries=[]
    for day,stress in cases:
        case=day+'_'+stress; folder=out/case; folder.mkdir()
        try:
            net,sc,vc=prepare_network(None,step); net.options.time.duration=86400
            sd=sources[sources.date==day].set_index('source_id'); dd=demand[demand.timestamp_ist.dt.strftime('%Y-%m-%d')==day]
            expected={}; caps={}; budgets={}; areas={}; emitters={}; closed=[]
            for n in net.tank_name_list:
                if n.startswith('FS_'): continue
                tank=net.get_node(n)
                if stress!='zone_E_isolation' or n=='T_E':
                    tank.init_level=tank.min_level+0.1*(tank.max_level-tank.min_level)
            if stress=='zone_E_isolation':
                for name in ['MAIN_S3_E','IZ_B_E','IZ_C_E','IZ_D_E']:
                    net.get_link(name).initial_status=wntr.network.LinkStatus.Closed
                    closed.append(name)
            for c in sc:
                s=c['source_id']; budget=float(sd.loc[s,'available_volume_m3']); cap=float(sd.loc[s,'max_withdrawal_lps']); cap=0 if stress=='dual_outage' and s in ('S1','S2') else cap
                if stress in ('scarcity','combined'): budget*=0.5
                if stress=='capacity': cap=min(cap,20.0)
                tank=net.get_node(c['source_tank_id']); tank.diameter=math.sqrt(4*max(budget,0.001)/(math.pi*(tank.max_level-tank.min_level)))
                areas[s]=math.pi*tank.diameter**2/4; budgets[s]=budget; caps[s]=cap
                valve=net.get_link('FCV_'+s); pump=net.get_link(c['pump_id'])
                if cap<=0 or budget<=0:
                    valve.initial_status=wntr.network.LinkStatus.Closed; pump.initial_status=wntr.network.LinkStatus.Closed
                else: valve.initial_setting=cap/1000
            for z,g in consumers.groupby('zone_id'):
                hourly=dd[dd.zone_id==z].sort_values('timestamp_ist').required_demand_lps.to_numpy()/1000
                if stress=='combined': hourly*=1.5
                if len(hourly)!=24: raise ValueError('Incomplete hourly demand')
                pattern='MON_'+z; net.add_pattern(pattern,hourly.tolist()); weights=g.base_demand_lps/g.base_demand_lps.sum()
                for node,w in zip(g.node_id,weights):
                    j=net.get_node(node); j.demand_timeseries_list.clear(); j.add_demand(float(w),pattern); expected[node]=hourly*float(w)
            active=failures[(failures.start_date<=day)&(failures.planned_recovery_date>day)]
            for e in active.itertuples():
                pipe=net.get_link(e.pipe_id)
                if e.event_type=='burst': pipe.initial_status=wntr.network.LinkStatus.Closed; closed.append(e.pipe_id)
                elif e.event_type=='blockage': pipe.diameter*=0.6
                elif e.event_type=='leak':
                    node=next((n for n in [pipe.start_node_name,pipe.end_node_name] if n in expected),None)
                    if node is None: raise ValueError('No consumer junction for leak')
                    emitters[node]=emitters.get(node,0)+0.0002
                    net.get_node(node).emitter_coefficient=emitters[node]
                else: raise ValueError('Unknown failure type')
            with tempfile.TemporaryDirectory() as tmp:
                r=wntr.sim.EpanetSimulator(net).run_sim(file_prefix=str(Path(tmp)/'sim'),convergence_error=True)
            t=np.arange(0,86401,step); pressure=r.node['pressure']; flow=r.link['flowrate']; dem=r.node['demand']; status=r.link['status']
            for f in [pressure,flow,dem,status,r.node['head'],r.link['velocity']]:
                if not np.array_equal(f.index.to_numpy(),t) or not np.isfinite(f.to_numpy()).all(): raise ValueError('Invalid hydraulic results')
            nodes=list(expected); req=np.column_stack([expected[n][(t//3600)%24] for n in nodes]); pr=pressure[nodes].to_numpy(); actual=dem[nodes].to_numpy()
            leak=np.column_stack([emitters.get(n,0)*np.sqrt(np.maximum(pr[:,i],0)) for i,n in enumerate(nodes)])
            delivered=actual-leak
            residual=-dem[net.junction_name_list].to_numpy(dtype=float); ix={n:i for i,n in enumerate(net.junction_name_list)}
            for name in net.link_name_list:
                link=net.get_link(name); q=flow[name].to_numpy()
                if link.start_node_name in ix: residual[:,ix[link.start_node_name]]-=q
                if link.end_node_name in ix: residual[:,ix[link.end_node_name]]+=q
            checks={'mass_balance':bool(np.max(np.abs(residual))<=1e-6),'consumer_bounds':bool((delivered>=-1e-6).all() and (delivered<=req+1e-6).all()),'closed_pipes':all(np.abs(flow[n]).max()<=1e-6 for n in closed)}
            source_diagnostics = {}
            for c in sc:
                s=c['source_id']; q=flow[c['pump_id']].to_numpy(); level=pressure[c['source_tank_id']].to_numpy(); used=areas[s]*(float(level[0])-float(level[-1])); volume_tol=0.01+areas[s]*2e-6; checks['source_'+s]=bool(q.min()>=-1e-6 and q.max()<=caps[s]/1000+1e-5 and used<=budgets[s]+volume_tol and (budgets[s]>0 or np.abs(q).max()<=1e-6))
                q64=q.astype(float); level64=level.astype(float)
                source_diagnostics[s] = {
                    'budget_tolerance_m3': volume_tol, 'budget_m3': budgets[s], 'capacity_lps': caps[s],
                    'minimum_flow_lps': float(q64.min()*1000),
                    'maximum_flow_lps': float(q64.max()*1000),
                    'peak_excess_lps': float(max(0,q64.max()*1000-caps[s])),
                    'peak_elapsed_seconds': int(t[q64.argmax()]),
                    'initial_level_m': float(level64[0]), 'final_level_m': float(level64[-1]),
                    'minimum_level_m': float(level64.min()),
                    'storage_withdrawal_m3': float(areas[s]*(level64[0]-level64[-1])),
                    'budget_excess_m3': float(areas[s]*(level64[0]-level64[-1])-budgets[s]),
                    'sampled_withdrawal_m3': float(q64[:-1].sum()*step),
                    'sampled_minus_storage_m3': float(q64[:-1].sum()*step-areas[s]*(level64[0]-level64[-1])),
                    'reverse_flow_check': bool(q.min()>=-1e-6),
                    'rate_check': bool(q.max()<=caps[s]/1000+1e-5),
                    'budget_check': bool(used<=budgets[s]+volume_tol),
                    'zero_budget_check': bool(budgets[s]>0 or np.abs(q).max()<=1e-6),
                    'valve_setting_lps': float(net.get_link('FCV_'+s).initial_setting*1000),
                    'valve_status_counts': {str(k):int(v) for k,v in status['FCV_'+s].value_counts().items()}}
                checks['source_integration_'+s]=bool(abs(q64[:-1].sum()*step-used)<=max(0.01,0.001*budgets[s]))
                checks['source_level_precision_'+s]=bool(level64.min()>=-1e-6 and level64.max()<=0.1+1e-6)
            checks['emitter_nonnegative_pressure']=all((pressure[n]>=0).all() for n in emitters)
            source_total=sum(d['storage_withdrawal_m3'] for d in source_diagnostics.values())
            storage_change=sum(math.pi*net.get_node(n).diameter**2/4*(float(pressure[n].iloc[-1])-float(pressure[n].iloc[0])) for n in net.tank_name_list if not n.startswith('FS_'))
            raw_demand=float(actual[:-1].astype(float).sum()*step)
            balance=source_total-storage_change-raw_demand
            checks['system_volume_balance']=bool(abs(balance)<=0.001*float(req[:-1].sum()*step))
            for n in net.tank_name_list:
                tank=net.get_node(n); level=pressure[n].to_numpy(); checks['tank_'+n]=bool(level.min()>=tank.min_level-.001 and level.max()<=tank.max_level+.001)
            summary={'case':case,'date':day,'checks':checks,'accepted':all(checks.values()),'active_failures':len(active),'max_junction_residual_lps':float(np.abs(residual).max()*1000),'is_synthetic':True}
            summary['source_diagnostics'] = source_diagnostics
            summary['controlled_scenario']=stress
            summary['split']=cfg.split_for(pd.Timestamp(day).date())
            summary['initial_storage_fraction_assumed']=0.1
            summary['initial_storage_scope']='E only' if stress=='zone_E_isolation' else 'all zones'
            summary['system_volume_residual_m3']=balance
            summary['timestep_seconds']=step
            summary['estimated_leak_volume_m3']=float(leak[:-1].sum()*step)
            if summary['accepted']:
                delivered=np.clip(delivered,0,req); summary['required_m3']=float(req[:-1].sum()*step); summary['unmet_m3']=float((req-delivered)[:-1].sum()*step)
                pd.DataFrame({'elapsed_seconds':np.repeat(t,len(nodes)),'node_id':np.tile(nodes,len(t)),'pressure_m':pr.ravel(),'required_lps':req.ravel()*1000,'delivered_lps':delivered.ravel()*1000,'estimated_leak_lps':leak.ravel()*1000,'is_synthetic':True}).to_csv(folder/'junction_truth.csv.gz',index=False)
                pipes=net.pipe_name_list; pd.DataFrame({'elapsed_seconds':np.repeat(t,len(pipes)),'pipe_id':np.tile(pipes,len(t)),'flow_lps':flow[pipes].to_numpy().ravel()*1000,'velocity_mps':r.link['velocity'][pipes].to_numpy().ravel(),'status':status[pipes].to_numpy().ravel(),'is_synthetic':True}).to_csv(folder/'pipe_truth.csv.gz',index=False)
                pressure[net.tank_name_list].to_csv(folder/'tank_levels_m.csv'); flow[[c['pump_id'] for c in sc]].to_csv(folder/'pump_flow_m3s.csv')
        except Exception as exc: summary={'case':case,'accepted':False,'error':str(exc),'is_synthetic':True}
        summary['controlled_scenario']=stress
        (folder/'summary.json').write_text(json.dumps(summary,indent=2)); summaries.append(summary); print(json.dumps(summary))
    result={'cases':summaries,'input_hashes_unchanged':before==hashes(),'real_world_validation':False,'notes':'Controlled synthetic stress, not historical shortages. Independent daily initial storage; emitter losses estimated from pressure; terminal sample excluded from volume totals. Source level precision allowance 1 micrometre per endpoint; sampled flow agreement and system volume balance screened at 0.1 percent. Emitter losses remain estimated, not independently verified.'}
    (out/'summary.json').write_text(json.dumps(result,indent=2)); print('Output:',out)

if __name__=='__main__': main()
