import json, subprocess, sys
from pathlib import Path
import pandas as pd
import geopandas as gpd
ROOT=Path(__file__).resolve().parents[2]
DATA=ROOT/'data/processed'
SPECS=[{'table': 'groundwater_monthly', 'file': 'groundwater_district_monthly.csv', 'columns': ['district_name', 'month', 'mean_groundwater_depth_m', 'median_groundwater_depth_m', 'min_groundwater_depth_m', 'max_groundwater_depth_m', 'std_groundwater_depth_m', 'well_count', 'observation_count', 'source'], 'count': 7543}, {'table': 'groundwater_well_monthly', 'file': 'groundwater_well_monthly.csv', 'columns': ['district_name', 'well_id', 'month', 'groundwater_depth_m', 'observation_count', 'negative_depth_flag', 'exceeds_well_depth_flag'], 'count': 188829}, {'table': 'groundwater_model_monthly', 'file': 'forecasting/groundwater_model_monthly.csv', 'columns': ['district_name', 'month', 'groundwater_depth_m', 'well_count'], 'count': None}, {'table': 'climate_daily', 'file': 'climate/nasa_power_daily.csv', 'columns': ['boundary_id', 'district_name', 'date', 'temperature_mean_c', 'temperature_max_c', 'temperature_min_c', 'relative_humidity_pct', 'precipitation_mm', 'latitude', 'longitude', 'source', 'time_standard', 'climate_grid_latitude', 'climate_grid_longitude', 'spatial_method'], 'count': 116896}, {'table': 'climate_monthly', 'file': 'climate/climate_monthly.csv', 'columns': ['boundary_id', 'district_name', 'month', 'temperature_mean_c', 'temperature_max_c', 'temperature_min_c', 'relative_humidity_pct', 'precipitation_total_mm', 'rainy_days', 'observed_days', 'climate_grid_latitude', 'climate_grid_longitude', 'expected_days', 'coverage_pct', 'source'], 'count': 3840}, {'table': 'surface_water_stations', 'file': 'surface_water/surface_water_stations.csv', 'columns': ['station_code', 'station_name', 'station_type', 'latitude', 'longitude', 'state', 'district', 'reservoir', 'is_synthetic'], 'count': 5}, {'table': 'surface_water_daily', 'file': 'surface_water/surface_water_daily.csv', 'columns': ['station_code', 'data_type', 'description', 'parameter_type', 'unit', 'measurement_kind', 'unit_si', 'date', 'mean_value', 'min_value', 'max_value', 'observed_hours', 'coverage_fraction', 'is_synthetic'], 'count': 4153}, {'table': 'surface_water_hourly', 'file': 'surface_water/surface_water_hourly.csv.gz', 'columns': ['station_code', 'data_type', 'description', 'parameter_type', 'unit', 'timestamp', 'measurement_kind', 'original_value', 'value_si', 'unit_si', 'date', 'is_synthetic', 'year'], 'count': 63292}]
def main():
    g=gpd.read_file(DATA/'geoboundaries/telangana_districts.geojson')
    coords=pd.read_csv(DATA/'geoboundaries/district_coordinates.csv')
    names=sorted(pd.read_csv(DATA/'groundwater_district_monthly.csv').district_name.unique())
    if len(names)!=33 or len(g)!=32 or g.crs.to_epsg()!=4326 or not g.is_valid.all() or g.geometry.is_empty.any(): raise ValueError('District coverage or geometry mismatch')
    if set(g.district_name)-set(names): raise ValueError('Unmatched district')
    c=coords.set_index('boundary_id'); assert len(c)==32 and c.index.is_unique
    rows=[]
    for _,r in g.iterrows():
        q=c.loc[r.boundary_id]
        if q.district_name!=r.district_name or abs(q.latitude-r.latitude)>1e-6 or abs(q.longitude-r.longitude)>1e-6: raise ValueError('Coordinate mismatch')
        rows.append([r.boundary_id,r.district_name,r.geometry.wkt,r.boundary_source,float(r.latitude),float(r.longitude),r.boundary_license,int(r.boundary_reference_year),r.filter_boundary_source,r.filter_boundary_license,float(r.district_area_sq_km),float(r.overlap_pct),r.shapeName])
    proc=subprocess.Popen(['node','src/database/import_regional.js'],cwd=ROOT/'backend',stdin=subprocess.PIPE,text=True,encoding='utf-8')
    def send(obj): proc.stdin.write(json.dumps(obj,ensure_ascii=True,allow_nan=False)+'\n'); proc.stdin.flush()
    try:
        send({'table':'district_catalogue','rows':[[n] for n in names]})
        send({'table':'districts','rows':rows})
        for spec in SPECS:
            total=0
            for df in pd.read_csv(DATA/spec['file'],chunksize=2000):
                df.columns=[x.lower().replace(' ','_') for x in df.columns]
                if set(df.columns)!=set(spec['columns']): raise ValueError('Column mismatch: '+spec['file'])
                if 'month' in df: df['month']=pd.to_datetime(df['month'],errors='raise').dt.strftime('%Y-%m-%d')
                records=json.loads(df[spec['columns']].to_json(orient='values',double_precision=15))
                send({'table':spec['table'],'rows':records}); total+=len(records)
            if not total or (spec['count'] is not None and total!=spec['count']): raise ValueError('Unexpected count: '+spec['file']+' '+str(total))
            print(spec['table'],total,flush=True)
        send({'complete':True})
    finally:
        proc.stdin.close(); code=proc.wait()
    if code: raise SystemExit(code)
if __name__=='__main__': main()
