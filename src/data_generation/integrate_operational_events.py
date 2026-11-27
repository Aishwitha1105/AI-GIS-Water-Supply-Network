"""Integrate synthetic operational histories; intervals are [start, end)."""
import hashlib
import json
import pandas as pd
from src.data_generation import generation_config as cfg


def main():
    cfg.validate_config()
    root = cfg.OUTPUT_ROOT
    names = ['water_demand/zone_demand_hourly.csv.gz','water_demand/zone_demand_daily.csv','source_availability/source_availability_daily.csv','source_availability/system_source_daily.csv','failure_history/pipeline_daily_history.csv.gz','failure_history/pipeline_failure_events.csv','failure_history/pipeline_maintenance_orders.csv']
    paths = [root/n for n in names]
    def hashes():
        return {n: hashlib.sha256(p.read_bytes()).hexdigest() for n,p in zip(names,paths)}
    before = hashes()
    h,d,s,system,p,f,w = [pd.read_csv(path) for path in paths]
    assert all(x.is_synthetic.eq(True).all() for x in (h,d,s,system,p,f,w))
    dates = pd.date_range(cfg.START_DATE,cfg.END_DATE)
    assert len(h)==len(dates)*24*len(cfg.ZONES) and len(p)==len(dates)*217
    assert not h.duplicated(['zone_id','timestamp_ist']).any()
    assert not p.duplicated(['pipe_id','date']).any()
    assert not s.duplicated(['source_id','date']).any()
    assert set(h.zone_id)==set(cfg.ZONES) and set(s.source_id)==set(cfg.SOURCE_ZONES)
    assert set(f.pipe_id)|set(w.pipe_id) <= set(p.pipe_id)
    assert f.event_id.is_unique and w.work_id.is_unique
    assert set(w.event_id.dropna()) <= set(f.event_id)
    events=[]
    def add(category,kind,asset,start,end,original='',related=''):
        events.append(dict(category=category,event_type=kind,asset_id=asset,start_ist=pd.Timestamp(start),end_exclusive_ist=pd.Timestamp(end),original_id=original,related_failure_id=related))
    def runs(frame,asset,time,label,category,step):
        x=frame[[asset,time,label]].copy(); x[time]=pd.to_datetime(x[time]); x=x.sort_values([asset,time])
        boundary=x[asset].ne(x[asset].shift())|x[label].ne(x[label].shift())|x[time].diff().ne(step)
        for _,g in x.groupby(boundary.cumsum(),sort=False):
            kind=g[label].iloc[0]
            if kind!='normal': add(category,kind,g[asset].iloc[0],g[time].iloc[0],g[time].iloc[-1]+step)
    runs(h,'zone_id','timestamp_ist','demand_event','demand',pd.Timedelta(hours=1))
    h['heat_event']=h.heat_stress_proxy.map({True:'heat_stress_proxy',False:'normal'})
    runs(h,'zone_id','timestamp_ist','heat_event','heat',pd.Timedelta(hours=1))
    runs(s,'source_id','date','source_event','source',pd.Timedelta(days=1))
    for r in f.itertuples(): add('failure',r.event_type,r.pipe_id,r.start_date,r.planned_recovery_date,r.event_id)
    for r in w.itertuples(): add('maintenance',r.work_type,r.pipe_id,r.start_date,r.planned_completion_date,r.work_id,'' if pd.isna(r.event_id) else r.event_id)
    e=pd.DataFrame(events).sort_values(['start_ist','category','asset_id','event_type']).reset_index(drop=True)
    e.insert(0,'operational_event_id',[f'OP{i:06d}' for i in range(1,len(e)+1)])
    e['network_id']=cfg.NETWORK_ID; e['is_synthetic']=True
    assert (e.end_exclusive_ist>e.start_ist).all()
    c=system.copy(); c['date']=pd.to_datetime(c.date); c=c.set_index('date').reindex(dates); c.index.name='date'
    assert not c.isna().any().any()
    h['date']=pd.to_datetime(h.timestamp_ist).dt.normalize()
    s['date']=pd.to_datetime(s.date); p['date']=pd.to_datetime(p.date)
    def daily_count(frame,mask): return frame.loc[mask].groupby('date').size().reindex(dates,fill_value=0)
    c['heat_zone_hours']=daily_count(h,h.heat_stress_proxy)
    c['surge_zone_hours']=daily_count(h,h.demand_event.eq('demand_surge'))
    c['abnormal_sources']=daily_count(s,s.source_event.ne('normal'))
    c['scarcity_sources']=daily_count(s,s.source_event.isin(['seasonal_scarcity','drought','prolonged_scarcity','zero_allocation']))
    c['pump_outages']=daily_count(s,s.source_event.eq('pump_outage'))
    c['new_failures']=daily_count(p,p.failure_today)
    c['active_failed_pipes']=0
    for r in f.itertuples():
        mask=(c.index>=pd.Timestamp(r.start_date))&(c.index<pd.Timestamp(r.planned_recovery_date)); c.loc[mask,'active_failed_pipes']+=1
    c['split']=[cfg.split_for(x.date()) for x in dates]; c['network_id']=cfg.NETWORK_ID
    conditions={'scarcity_heat':(c.scarcity_sources>0)&(c.heat_zone_hours>0),'multiple_failures':c.active_failed_pipes>=2,'surge_source_disruption':(c.surge_zone_hours>0)&(c.abnormal_sources>0),'multiple_pump_outages':c.pump_outages>=2,'failure_budget_gap':(c.active_failed_pipes>0)&(c.source_only_budget_gap_m3>0)}
    combined=pd.concat([pd.DataFrame({'date':c.index[mask],'scenario':kind}) for kind,mask in conditions.items()],ignore_index=True)
    combined['is_synthetic']=True; combined['hydraulically_verified']=False
    # Select one earliest representative day per condition and split, not a random test sample.
    candidates=[]
    masks={'normal':(c.abnormal_sources==0)&(c.active_failed_pipes==0)&(c.surge_zone_hours==0)&(c.heat_zone_hours==0)&(c.source_only_budget_gap_m3==0),'budget_gap':c.source_only_budget_gap_m3>0,**conditions}
    for kind,mask in masks.items():
        for split in ['train','validation','test']:
            eligible=c.loc[mask & c.split.eq(split)]
            if len(eligible): candidates.append({'scenario':kind,'split':split,'date':eligible.index[0],'eligible_days':len(eligible),'hydraulically_verified':False,'is_synthetic':True})
    checks={'daily_coverage':len(c)==len(dates),'failure_accounting':int(c.new_failures.sum())==len(f),'failure_events_preserved':int(e.category.eq('failure').sum())==len(f),'maintenance_preserved':int(e.category.eq('maintenance').sum())==len(w),'unique_event_ids':e.operational_event_id.is_unique,'valid_intervals':bool((e.end_exclusive_ist>e.start_ist).all()),'input_hashes_unchanged':before==hashes()}
    if not all(checks.values()): raise ValueError(checks)
    out=cfg.OUTPUT_DIRS['operational_events']; out.mkdir(parents=True,exist_ok=True)
    outputs=['operational_events.csv','daily_operational_context.csv','combined_scenarios.csv','hydraulic_scenario_candidates.csv','operational_events_summary.json']
    if any((out/n).exists() for n in outputs): raise FileExistsError('Integration outputs already exist; preserve or move them before rerunning')
    e.to_csv(out/outputs[0],index=False); c.to_csv(out/outputs[1]); combined.to_csv(out/outputs[2],index=False); pd.DataFrame(candidates).to_csv(out/outputs[3],index=False)
    summary=dict(network_id=cfg.NETWORK_ID,events=len(e),daily_records=len(c),event_counts=e.category.value_counts().to_dict(),combined_scenario_days={k:int(v.sum()) for k,v in conditions.items()},candidate_rows=len(candidates),checks=checks,input_sha256=before,is_synthetic=True,hydraulic_consequences_simulated=False,notes='Daily co-occurrence is not proof of hourly overlap. Failure and maintenance dates interpreted as midnight IST boundaries; recovery is planned, not observed. Candidate days are earliest eligible per split; catalogue unchanged.')
    (out/outputs[4]).write_text(json.dumps(summary,indent=2),encoding='utf-8'); print(json.dumps(summary,indent=2))

if __name__=='__main__': main()
