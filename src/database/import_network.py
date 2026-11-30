"""Import existing synthetic network locally; no simulation or external requests."""
import csv
import json
import math
import subprocess
from pathlib import Path
import wntr

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / 'data/processed/custom_network'
N = 'custom_network_v1'
ZONES = [('A','Residential North','residential',18000),('B','Commercial Central','commercial',12000),('C','Industrial East','industrial',8000),('D','Mixed-use South','mixed',16000),('E','Residential Southeast','residential',20000)]

def read(name, key):
    with (DATA / name).open(newline='', encoding='utf-8-sig') as f:
        rows = list(csv.DictReader(f))
    result = {r[key]: r for r in rows}
    if len(result) != len(rows) or any(r['network_id'] != N for r in rows):
        raise ValueError(f'Invalid identifiers in {name}')
    return result

def require(ok, message):
    if not ok:
        raise ValueError(message)

def main():
    w = wntr.network.WaterNetworkModel(str(ROOT/'data/simulated/custom_network/network.inp'))
    c = read('consumer_junctions.csv','node_id')
    p = read('network_pipes.csv','pipe_id')
    s = read('water_sources.csv','source_id')
    t = read('storage_tanks.csv','tank_id')
    i = read('interzone_connections.csv','connection_id')
    require((len(c),len(p),len(s),len(t),len(i),len(w.node_name_list),len(w.pump_name_list)) == (125,217,3,5,7,136,3),'Unexpected asset counts')
    require(set(p)==set(w.pipe_name_list) and set(t)==set(w.tank_name_list),'INP/CSV asset mismatch')
    require(set(c)|{r['supply_node_id'] for r in s.values()}==set(w.junction_name_list),'Junction mismatch')
    require({r['reservoir_id'] for r in s.values()}==set(w.reservoir_name_list) and {r['pump_id'] for r in s.values()}==set(w.pump_name_list),'Source mismatch')
    out = {'networks': [[N,'Local Cartesian metres',True]], 'zones': [[N,*z] for z in ZONES], 'nodes': [], 'pipes': [], 'pumps': [], 'sources': [], 'tanks': [], 'interzone_connections': []}
    def point(n):
        x,y = map(float,w.get_node(n).coordinates)
        require(math.isfinite(x) and math.isfinite(y),'Invalid coordinates')
        return f'{x} {y}'
    zone = {}
    for n in w.node_name_list:
        a=w.get_node(n); r=c.get(n); tr=t.get(n)
        typ='consumer' if r else 'tank' if tr else 'reservoir' if n in w.reservoir_name_list else 'supply'
        z=r['zone_id'] if r else tr['zone_id'] if tr else None
        zone[n]=z
        demand=float(a.base_demand)*1000 if r else 0
        pop=int(float(r['population'])) if r else 0
        if r:
            require(math.isclose(demand,float(r['base_demand_lps']),abs_tol=0.001),'Demand mismatch '+n)
        out['nodes'].append([N,n,z,typ,'POINT('+point(n)+')',None if typ=='reservoir' else float(a.elevation),pop,demand])
    for z,_,_,pop in ZONES:
        require(sum(r[6] for r in out['nodes'] if r[2]==z)==pop,'Population mismatch '+z)
    for k,r in p.items():
        a=w.get_link(k); start,end=a.start_node_name,a.end_node_name
        require((start,end)==(r['start_node_id'],r['end_node_id']),'Pipe endpoint mismatch '+k)
        z=r['zone_id'] if r['zone_id'] in {x[0] for x in ZONES} else None
        vertices=[f'{float(x)} {float(y)}' for x,y in a.vertices]
        out['pipes'].append([N,k,start,end,z,r['pipe_class'],float(a.length),float(a.diameter),float(a.roughness),a.initial_status.name,'LINESTRING('+','.join([point(start),*vertices,point(end)])+')'])
    for k in w.pump_name_list:
        a=w.get_link(k)
        out['pumps'].append([N,k,a.start_node_name,a.end_node_name,a.initial_status.name,float(a.base_speed)])
    for k,r in s.items():
        a=w.get_link(r['pump_id']); require((a.start_node_name,a.end_node_name)==(r['reservoir_id'],r['supply_node_id']),'Source pump mismatch')
        out['sources'].append([N,k,r['reservoir_id'],r['supply_node_id'],r['pump_id'],float(w.get_node(r['reservoir_id']).base_head)])
    for k,r in t.items():
        a=w.get_node(k); d=float(a.diameter); lo=float(a.min_level); hi=float(a.max_level)
        out['tanks'].append([N,k,r['zone_id'],d,float(a.elevation),lo,hi,float(a.init_level),math.pi*d*d/4*(hi-lo)])
    for k,r in i.items():
        a=w.get_link(k); require({zone[a.start_node_name],zone[a.end_node_name]}=={r['zone_a'],r['zone_b']},'Interzone mismatch '+k)
        out['interzone_connections'].append([N,k,r['zone_a'],r['zone_b']])
    require(math.isclose(sum(r[7] for r in out['nodes']),115.625,abs_tol=.001),'Total demand mismatch')
    print('PASS: local source checks',flush=True)
    subprocess.run(['node','src/database/import_network.js'],cwd=ROOT/'backend',input=json.dumps(out,allow_nan=False),text=True,check=True)

if __name__=='__main__':
    main()
