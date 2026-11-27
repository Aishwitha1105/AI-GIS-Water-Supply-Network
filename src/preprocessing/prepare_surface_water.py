"""Prepare local historical Telangana surface-water observations."""
from pathlib import Path
import hashlib
import json
import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[2]
RAW = ROOT / 'data/raw/surface_water'
OUT = ROOT / 'data/processed/surface_water'
META = ['Station Code','Station Name','Station Type','Latitude','Longitude','State','District','Reservoir']
CHANNEL = ['Station Code','Data Type','Description','Parameter Type','Unit']
COLS = META + ['Data Acquisition Time','Data Type','Description','Parameter Type','Data Value','Unit']
LEVEL = {'pond level','inflow level','ramnagar inflow level','downstream level dam/barrage','downstream level canal'}
FLOW = {'inflow discharge','downstream discharge dam/barrage','downstream discharge canal'}
FACTORS = {'ft':0.3048,'m':1.,'cusec':0.028316846592,'m3/sec':1.}

def digest(p):
    with p.open('rb') as f:
        return hashlib.file_digest(f,'sha256').hexdigest()

def main():
    files = [RAW / f'water_level_and_dicharge_scada_hourly_telangana_{y}.csv' for y in (2024,2025)]
    hashes = {p.name:digest(p) for p in files}
    if OUT.exists() and any(OUT.iterdir()):
        raise FileExistsError(f'Output directory is not empty: {OUT}')
    parts, stations = [], []
    counts = {'raw_rows':0,'selected_rows':0,'invalid_rows':0,'off_hour_rows':0,'negative_flow_rows':0}
    for year,p in zip((2024,2025),files):
        for c in pd.read_csv(p,usecols=COLS,encoding='cp1252',chunksize=100000):
            counts['raw_rows'] += len(c)
            for col in c.select_dtypes(include=['object','string','str']).columns:
                c[col] = c[col].str.strip()
            c = c[c['State'].str.casefold().eq('telangana')].copy()
            stations.append(c[META].drop_duplicates())
            desc = c['Description'].str.casefold()
            c = c[desc.isin(LEVEL | FLOW)].copy()
            counts['selected_rows'] += len(c)
            c['measurement_kind'] = np.where(c['Description'].str.casefold().isin(LEVEL),'water_level','discharge')
            c['timestamp'] = pd.to_datetime(c['Data Acquisition Time'],format='%Y-%m-%d %H:%M:%S',errors='coerce')
            c['original_value'] = pd.to_numeric(c['Data Value'],errors='coerce')
            u = c['Unit'].str.casefold()
            unit_ok = (c.measurement_kind.eq('water_level') & u.isin(['ft','m'])) | (c.measurement_kind.eq('discharge') & u.isin(['cusec','m3/sec']))
            valid = c[CHANNEL].notna().all(axis=1) & c['timestamp'].dt.year.eq(year) & np.isfinite(c.original_value) & unit_ok
            counts['invalid_rows'] += int((~valid).sum())
            c = c[valid].copy()
            off = c.timestamp.ne(c.timestamp.dt.floor('h'))
            counts['off_hour_rows'] += int(off.sum())
            c = c[~off].copy()
            neg = c.measurement_kind.eq('discharge') & c.original_value.lt(0)
            counts['negative_flow_rows'] += int(neg.sum())
            c = c[~neg].copy()
            c['value_si'] = c.original_value * c['Unit'].str.casefold().map(FACTORS)
            c['unit_si'] = np.where(c.measurement_kind.eq('water_level'),'m','m3/s')
            parts.append(c[CHANNEL+['timestamp','measurement_kind','original_value','value_si','unit_si']])
    d = pd.concat(parts,ignore_index=True)
    s = pd.concat(stations,ignore_index=True).drop_duplicates()
    if s['Station Code'].duplicated().any() or s[META].isna().any().any():
        raise ValueError('Station metadata inconsistent or missing; review locally.')
    if not (s.Latitude.between(-90,90).all() and s.Longitude.between(-180,180).all()):
        raise ValueError('Invalid station coordinates')
    key = CHANNEL+['timestamp']
    before = len(d)
    d = d.drop_duplicates(subset=key+['original_value'])
    counts['identical_duplicates_removed'] = before-len(d)
    conflict = d.duplicated(key,keep=False)
    counts['conflicting_rows_excluded'] = int(conflict.sum())
    d = d[~conflict].copy().sort_values(key)
    if d.empty or d.duplicated(key).any():
        raise ValueError('No valid unique observations')
    d['date'] = d.timestamp.dt.date
    d['is_synthetic'] = False
    daily = d.groupby(CHANNEL+['measurement_kind','unit_si','date'],dropna=False).agg(mean_value=('value_si','mean'),min_value=('value_si','min'),max_value=('value_si','max'),observed_hours=('timestamp','nunique')).reset_index()
    daily['coverage_fraction'] = daily.observed_hours/24
    daily['is_synthetic'] = False
    d['year'] = d.timestamp.dt.year
    coverage = d.groupby(CHANNEL+['year']).agg(first_timestamp=('timestamp','min'),last_timestamp=('timestamp','max'),observed_hours=('timestamp','nunique')).reset_index()
    coverage['expected_year_hours'] = coverage.year.map({2024:8784,2025:8760})
    coverage['annual_coverage_fraction'] = coverage.observed_hours/coverage.expected_year_hours
    checks = {'unique_measurement_keys':not d.duplicated(key).any(),'daily_hours_valid':bool(daily.observed_hours.between(1,24).all()),'station_references_valid':bool(d['Station Code'].isin(s['Station Code']).all()),'finite_values':bool(np.isfinite(d.value_si).all()),'input_hashes_unchanged':hashes=={p.name:digest(p) for p in files},'row_accounting':counts['selected_rows']==len(d)+sum(counts[k] for k in ['invalid_rows','off_hour_rows','negative_flow_rows','identical_duplicates_removed','conflicting_rows_excluded'])}
    if not all(checks.values()):
        raise ValueError(checks)
    summary = {**counts,'cleaned_rows':len(d),'daily_rows':len(daily),'stations':len(s),'districts':sorted(s.District.unique().tolist()),'first_timestamp':str(d.timestamp.min()),'last_timestamp':str(d.timestamp.max()),'input_sha256':hashes,'checks':checks,'source':'Telangana SW / National Water Data Portal (NWIC)','is_synthetic':False,'timestamp_timezone':'Not established; original clock retained','measurement_datum':'Not established','municipal_supply_inferred':False,'notes':'Zero values retained; missing hours not filled. Negative discharge excluded for review. Daily means describe observed hours only. Channel identities retained; no summing of channels.'}
    OUT.mkdir(parents=True,exist_ok=True)
    s.assign(is_synthetic=False).to_csv(OUT/'surface_water_stations.csv',index=False)
    d.to_csv(OUT/'surface_water_hourly.csv.gz',index=False,compression='gzip')
    daily.to_csv(OUT/'surface_water_daily.csv',index=False)
    coverage.to_csv(OUT/'surface_water_coverage.csv',index=False)
    (OUT/'surface_water_summary.json').write_text(json.dumps(summary,indent=2),encoding='utf-8')
    print(json.dumps(summary,indent=2))

if __name__ == '__main__':
    main()
