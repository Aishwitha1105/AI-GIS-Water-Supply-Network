"""Generate independent baseline asset attributes; never modify hydraulic inputs."""
import hashlib
import json
from datetime import date
import numpy as np
import pandas as pd
from src.data_generation import generation_config as cfg
from src.network_generation import network_config as net


def digest(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def generate(pipes):
    required = ['network_id','pipe_id','start_node_id','end_node_id','zone_id',
                'pipe_class','length_m','diameter_m','roughness','initial_status','is_synthetic']
    if not set(required).issubset(pipes.columns):
        raise ValueError('Missing pipe columns: '+str(set(required)-set(pipes.columns)))
    if len(pipes)!=217 or pipes.pipe_id.isna().any() or pipes.pipe_id.duplicated().any():
        raise ValueError('Expected 217 unique pipe IDs')
    if not pipes.network_id.eq(cfg.NETWORK_ID).all() or not pipes.is_synthetic.astype(str).str.lower().eq('true').all():
        raise ValueError('Unexpected network provenance')
    if not pipes.pipe_class.isin(net.PIPE_DIAMETERS_M).all():
        raise ValueError('Unknown pipe class')
    for col in ['length_m','diameter_m','roughness']:
        v=pd.to_numeric(pipes[col],errors='raise')
        if not np.isfinite(v).all() or not (v>0).all():
            raise ValueError('Invalid '+col)
    out=pipes.sort_values('pipe_id').reset_index(drop=True).copy()
    rng=np.random.default_rng(cfg.seed_for('asset_attributes_v1'))
    n=len(out)
    # Illustrative engineering priors, not fitted to observed Telangana assets.
    materials=[]
    for c in out.pipe_class:
        options=['ductile_iron','steel','HDPE'] if c in ['transmission','interzone','tank_connection'] else ['ductile_iron','HDPE','PVC']
        materials.append(rng.choice(options,p=[.4,.25,.35]))
    out['material_assumed']=materials
    ages=rng.integers(1,36,n)
    out['installation_year_assumed']=cfg.START_DATE.year-ages
    out['age_years_at_start']=ages
    out['baseline_date']=cfg.START_DATE.isoformat()
    out['burial_depth_m_assumed']=rng.uniform(.9,1.8,n).round(3)
    out['soil_corrosivity_index_assumed']=rng.beta(2,3,n).round(4)
    out['external_load_index_assumed']=rng.beta(2,2,n).round(4)
    out['installation_quality_index_assumed']=rng.beta(5,2,n).round(4)
    out['initial_condition_index_assumed']=np.clip(1-.012*ages-.18*out.soil_corrosivity_index_assumed-.12*(1-out.installation_quality_index_assumed)+rng.normal(0,.07,n),.15,1).round(4)
    out['attribute_provenance']='independent_synthetic_assumptions_v1'
    out['real_world_validation']=False
    assert out[required].equals(pipes.sort_values('pipe_id').reset_index(drop=True)[required])
    assert out.initial_condition_index_assumed.between(0,1).all()
    assert (out.installation_year_assumed<cfg.START_DATE.year).all()
    assert not out[['material_assumed','initial_condition_index_assumed']].isna().any().any()
    return out


def main():
    cfg.validate_config()
    source=net.OUTPUT_DIR/'network_pipes.csv'
    folder=cfg.OUTPUT_DIRS['asset_attributes']
    target=folder/'pipeline_attributes.csv'
    summary=folder/'asset_attributes_summary.json'
    if target.exists() or summary.exists():
        raise FileExistsError('Existing output; refusing overwrite')
    hashes={str(p):digest(p) for p in [source,cfg.NETWORK_FILE]}
    pipes=pd.read_csv(source)
    out=generate(pipes)
    pd.testing.assert_frame_equal(out,generate(pipes))
    if any(digest(net.ROOT_DIR/p)!=h for p,h in hashes.items()):
        raise RuntimeError('Input changed during generation')
    folder.mkdir(parents=True,exist_ok=True)
    report={'network_id':cfg.NETWORK_ID,'rows':len(out),'seed':cfg.seed_for('asset_attributes_v1'),
            'baseline_date':cfg.START_DATE.isoformat(),'material_counts':out.material_assumed.value_counts().to_dict(),
            'age_range_years':[int(out.age_years_at_start.min()),int(out.age_years_at_start.max())],
            'condition_range':[float(out.initial_condition_index_assumed.min()),float(out.initial_condition_index_assumed.max())],
            'input_sha256':hashes,'input_hashes_unchanged':True,'reproducibility_check':True,
            'is_synthetic':True,'real_world_validation':False,'failure_probability_estimated':False,
            'hydraulic_properties_modified':False}
    with target.open('x',encoding='utf-8',newline='') as f:
        out.to_csv(f,index=False)
    with summary.open('x',encoding='utf-8') as f:
        json.dump(report,f,indent=2,allow_nan=False)
    print(json.dumps(report,indent=2))
    print('Output:',target)

if __name__=='__main__':
    main()
