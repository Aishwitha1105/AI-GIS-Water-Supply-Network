"""Generate synthetic required demand, not measured consumption or delivery."""
import argparse
import hashlib
import json
import numpy as np
import pandas as pd
import wntr
from src.data_generation import generation_config as cfg

PARAMETERS = {
    'residential': (0.018, 1.08, 0.018),
    'commercial': (0.025, 0.72, 0.012),
    'industrial': (0.022, 0.88, 0.007),
    'mixed': (0.020, 0.94, 0.014),
}  # annual growth, weekend factor, temperature response per degree

def digest(p):
    with p.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()

def ar_noise(rng, n, rho, sigma):
    x = rng.normal(0, sigma, n)
    for i in range(1, n):
        x[i] = rho*x[i-1] + np.sqrt(1-rho*rho)*x[i]
    return np.exp(x - sigma*sigma/2)

def generate(climate, consumers, patterns):
    days = pd.date_range(cfg.START_DATE, cfg.END_DATE, freq='D')
    hours = pd.date_range(days[0], days[-1]+pd.Timedelta(hours=23), freq='h')
    n = len(days)
    temp = climate.temperature_mean_c.to_numpy()
    hot = climate.temperature_max_c.to_numpy() >= 40
    heat = pd.Series(hot).rolling(3, min_periods=3).sum().eq(3).to_numpy()
    common = ar_noise(np.random.default_rng(cfg.seed_for('demand_common')), n, .75, .035)
    frames = []
    for z, spec in sorted(cfg.ZONES.items()):
        rng = np.random.default_rng(cfg.seed_for('demand_'+z))
        c = consumers[consumers.zone_id == z]
        base = float(c.base_demand_lps.sum())
        if len(c)!=25 or c.population.sum()!=spec['population'] or c.demand_pattern.nunique()!=1:
            raise ValueError(f'Invalid consumer inventory: {z}')
        pattern = np.asarray(patterns[c.demand_pattern.iloc[0]], dtype=float)
        if len(pattern)!=24 or not np.isfinite(pattern).all() or (pattern<=0).any() or abs(pattern.mean()-1)>1e-5:
            raise ValueError(f'Invalid pattern: {z}')
        growth, weekend, beta = PARAMETERS[spec['land_use']]
        g = (1+growth)**(np.arange(n)/365.2425)
        w = np.where(days.day_of_week >= 5, weekend, 1.)
        weather = np.clip(1+beta*(temp-26), .80, 1.30)
        season = 1+.04*np.cos(2*np.pi*(days.day_of_year.to_numpy()-135)/365.2425)
        # Independent random events; explicit labels are diagnostic, not forecast inputs.
        event = np.ones(n)
        label = np.full(n,'normal',dtype=object)
        for i in range(n):
            if label[i]!='normal': continue
            u=rng.random()
            if u<.008:
                end=min(n,i+int(rng.integers(1,4))); event[i:end]=rng.uniform(1.2,1.5); label[i:end]='demand_surge'
            elif u<.016:
                end=min(n,i+int(rng.integers(1,4))); event[i:end]=rng.uniform(.65,.85); label[i:end]='low_demand'
        heat_factor=np.where(heat,1.08,1.)
        noise=common*ar_noise(rng,n,.65,.045)
        hourly_noise=ar_noise(rng,len(hours),.55,.035)
        rep=lambda x: np.repeat(x,24)
        demand=base*np.tile(pattern,n)*rep(g*w*weather*season*event*heat_factor*noise)*hourly_noise
        frames.append(pd.DataFrame({'network_id':cfg.NETWORK_ID,'zone_id':z,'timestamp_ist':hours,
            'land_use':spec['land_use'],'base_demand_lps':base,'hourly_pattern':np.tile(pattern,n),
            'growth_factor':rep(g),'weekend_factor':rep(w),'weather_factor':rep(weather),
            'season_factor':rep(season),'event_factor':rep(event),'heat_factor':rep(heat_factor),
            'daily_noise_factor':rep(noise),'hourly_noise_factor':hourly_noise,
            'demand_event':rep(label),'heat_stress_proxy':rep(heat),'required_demand_lps':demand,
            'required_volume_m3':demand*3.6,'climate_reference_district':'Hyderabad',
            'split':rep([cfg.split_for(d.date()) for d in days]),'is_synthetic':True}))
    return pd.concat(frames,ignore_index=True).sort_values(['timestamp_ist','zone_id']).reset_index(drop=True)

def main():
    p=argparse.ArgumentParser(); p.add_argument('--climate-district',required=True,choices=['Hyderabad']); args=p.parse_args()
    cfg.validate_config()
    inventory=cfg.ROOT_DIR/'data/processed/custom_network/consumer_junctions.csv'
    inputs=[cfg.CLIMATE_FILE,cfg.NETWORK_FILE,inventory]; hashes={str(p):digest(p) for p in inputs}
    out=cfg.OUTPUT_DIRS['water_demand']; out.mkdir(parents=True,exist_ok=True)
    paths=[out/'zone_demand_hourly.csv.gz',out/'zone_demand_daily.csv',out/'demand_history_summary.json']
    if any(p.exists() for p in paths): raise FileExistsError('Output exists; preserve previous run before rerunning')
    climate=pd.read_csv(cfg.CLIMATE_FILE); climate=climate[climate.district_name.str.casefold()==args.climate_district.casefold()].copy()
    climate['date']=pd.to_datetime(climate.date); climate=climate.sort_values('date').reset_index(drop=True)
    days=pd.date_range(cfg.START_DATE,cfg.END_DATE,freq='D')
    if not np.array_equal(climate.date.to_numpy(),days.to_numpy()): raise ValueError('Climate dates incomplete or duplicated')
    cols=['temperature_mean_c','temperature_max_c','temperature_min_c','relative_humidity_pct','precipitation_mm']
    if not np.isfinite(climate[cols].to_numpy()).all(): raise ValueError('Invalid climate values')
    if not climate.time_standard.eq('LST').all(): raise ValueError('Unexpected climate time standard')
    c=pd.read_csv(inventory)
    if c.node_id.duplicated().any() or set(c.zone_id)!=set(cfg.ZONES) or not c.network_id.eq(cfg.NETWORK_ID).all() or not c.is_synthetic.astype(str).str.lower().eq('true').all() or not np.isfinite(c.base_demand_lps).all() or (c.base_demand_lps<=0).any(): raise ValueError('Invalid consumers')
    w=wntr.network.WaterNetworkModel(str(cfg.NETWORK_FILE))
    if w.options.time.pattern_timestep!=3600: raise ValueError('Expected hourly patterns')
    patterns={n:list(p.multipliers) for n,p in w.patterns()}
    d=generate(climate,c,patterns)
    checks={'row_count':len(d)==len(days)*24*len(cfg.ZONES),'unique_keys':not d.duplicated(['zone_id','timestamp_ist']).any(),'no_missing':not d.isna().any().any(),'positive_finite':bool(np.isfinite(d.required_demand_lps).all() and (d.required_demand_lps>0).all()),'volume_conversion':bool(np.allclose(d.required_volume_m3,d.required_demand_lps*3.6)), 'reproducible':d.equals(generate(climate,c,patterns)), 'input_hashes_unchanged':hashes=={str(p):digest(p) for p in inputs}}
    if not all(checks.values()): raise ValueError(checks)
    daily=d.assign(date=d.timestamp_ist.dt.date).groupby(['network_id','zone_id','date','split','is_synthetic'],as_index=False).agg(required_volume_m3=('required_volume_m3','sum'),peak_required_lps=('required_demand_lps','max'))
    summary={'network_id':cfg.NETWORK_ID,'rows':len(d),'daily_rows':len(daily),'split_counts':d.split.value_counts().to_dict(),'event_hour_counts':d.demand_event.value_counts().to_dict(),'heat_stress_zone_hours':int(d.heat_stress_proxy.sum()),'mean_system_daily_mld':float(daily.required_volume_m3.sum()/len(days)/1000),'peak_system_required_lps':float(d.groupby('timestamp_ist').required_demand_lps.sum().max()),'climate_reference_district':args.climate_district,'climate_time_standard':'LST daily values used as date-labelled proxies for IST demand; no hourly weather alignment','parameters':PARAMETERS,'input_sha256':hashes,'checks':checks,'is_synthetic':True,'real_world_validation':False,'hydraulic_delivery_simulated':False,'forecast_feature_warning':'Same-day realized climate, event labels, and latent generator factors are not available in advance; exclude or use properly lagged inputs.'}
    d.to_csv(paths[0],index=False,compression='gzip',float_format='%.9g'); daily.to_csv(paths[1],index=False); paths[2].write_text(json.dumps(summary,indent=2),encoding='utf-8'); print(json.dumps(summary,indent=2))

if __name__=='__main__': main()
