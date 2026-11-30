"""Daily retrospective hydraulic summaries; not prospective failure predictors."""
import numpy as np
import pandas as pd


def extract(state, net, consumers, results, nodes, req, delivered, loss, summary):
    if not summary['accepted']:
        raise ValueError('Unverified simulation')
    step = state.timestep_seconds
    pr = results.node['pressure']
    head = results.node['head']
    flow = results.link['flowrate']
    vel = results.link['velocity']
    meta = dict(scenario_id=state.scenario_id, date=state.date,
                timestep_seconds=step, is_synthetic=True,
                real_world_validation=False)
    pipes = []
    for p in net.pipe_name_list:
        link = net.get_link(p)
        q = flow[p].to_numpy()[:-1].astype(float)*1000
        v = np.abs(vel[p].to_numpy()[:-1].astype(float))
        a,b = link.start_node_name,link.end_node_name
        pa,pb = pr[a].to_numpy()[:-1],pr[b].to_numpy()[:-1]
        dh = np.abs(head[a].to_numpy()[:-1]-head[b].to_numpy()[:-1])
        pipes.append(dict(**meta,pipe_id=p,mean_signed_flow_lps=q.mean(),
            mean_absolute_flow_lps=np.abs(q).mean(),peak_absolute_flow_lps=np.abs(q).max(),
            flow_std_lps=q.std(),reverse_flow_minutes=(q < -0.001).sum()*step/60,
            mean_velocity_mps=v.mean(),max_velocity_mps=v.max(),
            min_endpoint_pressure_m=min(pa.min(),pb.min()),
            max_endpoint_pressure_m=max(pa.max(),pb.max()),
            max_endpoint_pressure_std_m=max(pa.std(),pb.std()),
            mean_absolute_head_difference_m=dh.mean(),
            max_absolute_head_difference_m=dh.max(),
            closed_minutes=(results.link['status'][p].to_numpy()[:-1]==0).sum()*step/60))
    d = np.clip(delivered,0,req)
    junctions=[]
    zones_by_node=consumers.set_index('node_id')['zone_id'].to_dict()
    for i,n in enumerate(nodes):
        p=pr[n].to_numpy()[:-1].astype(float)
        junctions.append(dict(**meta,node_id=n,zone_id=zones_by_node[n],
            min_pressure_m=p.min(),max_pressure_m=p.max(),mean_pressure_m=p.mean(),
            pressure_std_m=p.std(),low_pressure_minutes=(p<25).sum()*step/60,
            required_m3=req[:-1,i].sum()*step,delivered_m3=d[:-1,i].sum()*step,
            unmet_m3=(req[:-1,i]-d[:-1,i]).sum()*step,
            estimated_leak_m3=loss[:-1,i].sum()*step,
            shortage_minutes=((req[:-1,i]-d[:-1,i])>1e-6).sum()*step/60))
    j=pd.DataFrame(junctions)
    zones=[]
    for z,g in j.groupby('zone_id'):
        tank=net.get_node('T_'+z)
        level=pr['T_'+z].to_numpy().astype(float)
        frac=(level-tank.min_level)/(tank.max_level-tank.min_level)
        required=float(g.required_m3.sum()); delivered_m3=float(g.delivered_m3.sum())
        zones.append(dict(**meta,zone_id=z,required_m3=required,delivered_m3=delivered_m3,
            unmet_m3=float(g.unmet_m3.sum()),satisfaction_pct=100*delivered_m3/required if required>0 else None,
            min_pressure_m=g.min_pressure_m.min(),initial_storage_fraction=frac[0],
            final_storage_fraction=frac[-1],minimum_storage_fraction=frac.min(),
            net_storage_depletion_m3=(level[0]-level[-1])*np.pi*tank.diameter**2/4,
            estimated_leak_m3=g.estimated_leak_m3.sum()))
    sources=[dict(**meta,source_id=s,**v) for s,v in summary['source_diagnostics'].items()]
    frames={'pipeline_features':pd.DataFrame(pipes),'junction_features':j,
            'zone_features':pd.DataFrame(zones),'source_features':pd.DataFrame(sources)}
    if not np.isclose(j.unmet_m3.sum(),summary['unmet_m3'],atol=1e-6,rtol=1e-9):
        raise ValueError('Feature shortage total mismatch')
    for name,frame in frames.items():
        if frame.empty or not np.isfinite(frame.select_dtypes(include='number').drop(columns=['satisfaction_pct'],errors='ignore').to_numpy()).all():
            raise ValueError('Invalid feature table: '+name)
    return frames
