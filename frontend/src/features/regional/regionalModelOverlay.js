// A display-only transformation. Never use projected display coordinates
// for infrastructure distances, water balances, or district transfer feasibility.
export const MODEL_NETWORK_ID = 'custom_network_v1'
export const MODEL_SOURCE = 'ag-illustrative-network'
export const MODEL_LAYERS = Object.freeze([
  { id: 'pipes', key: 'pipe_id', label: 'Pipelines', color: '#147d85', type: 'line' },
  { id: 'interzone_connections', key: 'connection_id', label: 'Inter-area links', color: '#246fbe', type: 'line' },
  { id: 'nodes', key: 'node_id', label: 'Junctions / nodes', color: '#53647a', type: 'circle' },
  { id: 'pumps', key: 'pump_id', label: 'Pumps', color: '#bc791f', type: 'line' },
  { id: 'tanks', key: 'tank_id', label: 'Storage tanks', color: '#8265b5', type: 'circle' },
  { id: 'sources', key: 'source_id', label: 'Water sources', color: '#14324d', type: 'circle' },
])
export const modelLayerId = id => MODEL_SOURCE + '-' + id
export const modelLayerIds = MODEL_LAYERS.map(layer => modelLayerId(layer.id))
const finitePoint = p => Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1])
const fail = () => { throw new Error('Model geometry or district boundary unavailable.') }

function boundsOf(points) {
  if (!points.length) fail()
  return points.reduce((b, p) => {
    if (!finitePoint(p)) fail()
    return [Math.min(b[0],p[0]),Math.min(b[1],p[1]),Math.max(b[2],p[0]),Math.max(b[3],p[1])]
  }, [Infinity,Infinity,-Infinity,-Infinity])
}
function ringContains(ring, p) {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j]
    if ((a[1] > p[1]) !== (b[1] > p[1]) &&
      p[0] < (b[0]-a[0])*(p[1]-a[1])/(b[1]-a[1])+a[0]) inside = !inside
  }
  return inside
}
function edgeDistance(p, a, b) {
  const dx=b[0]-a[0], dy=b[1]-a[1]
  const den=dx*dx+dy*dy
  const t=den ? Math.max(0,Math.min(1,((p[0]-a[0])*dx+(p[1]-a[1])*dy)/den)) : 0
  return Math.hypot(p[0]-a[0]-t*dx,p[1]-a[1]-t*dy)
}
// Find a point inside a district including holes and disconnected polygons.
// Maximize clearance over a bounded grid, so the entire illustrative layout
// fits inside the chosen polygon rather than crossing a district boundary.
export function displayAnchor(geometry) {
  const polygons=geometry?.type==='Polygon' ? [geometry.coordinates] :
    geometry?.type==='MultiPolygon' ? geometry.coordinates : []
  if (!polygons.length) fail()
  let best=null
  for (const rings of polygons) {
    if (!Array.isArray(rings)||!rings.length||rings.some(r=>!Array.isArray(r)||r.length<4)) fail()
    const [west,south,east,north]=boundsOf(rings.flat())
    if (west < -180 || east > 180 || south < -85 || north > 85 || west>=east || south>=north) fail()
    const cos=Math.cos((south+north)/2*Math.PI/180)
    const scaled=rings.map(r=>r.map(p=>[p[0]*cos,p[1]]))
    for(let ix=1;ix<12;ix++) for(let iy=1;iy<12;iy++) {
      const p=[(west+(east-west)*ix/12)*cos,south+(north-south)*iy/12]
      if(!ringContains(scaled[0],p)||scaled.slice(1).some(r=>ringContains(r,p))) continue
      let radius=Infinity
      for(const ring of scaled) for(let i=0;i<ring.length;i++)
        radius=Math.min(radius,edgeDistance(p,ring[i],ring[(i+1)%ring.length]))
      if(radius>0&&(!best||radius>best.radius)) best={center:[p[0]/cos,p[1]],cos,radius}
    }
  }
  if(!best) fail()
  return best
}

export function projectRegionalModel(layers,geometry,styleByPipe=null) {
  const anchor=displayAnchor(geometry)
  const entries=[], allPoints=[]
  for(const layer of MODEL_LAYERS) {
    const records=layers?.[layer.id]?.records
    if(!Array.isArray(records)) fail()
    const seen=new Set()
    for(const record of records) {
      const id=record[layer.key], g=record.geometry
      if(typeof id!=='string'||!id||seen.has(id)) fail()
      seen.add(id)
      const points=g?.type==='Point'&&layer.type==='circle' ? [g.coordinates] :
        g?.type==='LineString'&&layer.type==='line' ? g.coordinates : null
      if(!points||points.length<(layer.type==='line'?2:1)||!points.every(finitePoint)) fail()
      for(const p of points) allPoints.push(p)
      entries.push({layer,record,id,g})
    }
  }
  const [x0,y0,x1,y1]=boundsOf(allPoints), cx=(x0+x1)/2,cy=(y0+y1)/2
  const radius=allPoints.reduce((max,p)=>Math.max(max,Math.hypot(p[0]-cx,p[1]-cy)),0)
  if(!Number.isFinite(radius)||radius<=0) fail()
  const scale=anchor.radius*0.65/radius
  const project=p=>[anchor.center[0]+(p[0]-cx)*scale/anchor.cos,anchor.center[1]+(p[1]-cy)*scale]
  const features=entries.map(({layer,record,id,g})=>{
    const style=layer.id==='pipes'?styleByPipe?.get(id):null
    return {type:'Feature',properties:{
      layer:layer.id,assetId:id,assetKey:layer.id+':'+id,
      color:style?.color??layer.color,width:style?.width??2.5,order:style?.order??0,
      priority:style?.label??'',area:record.zone_id??'',
    },geometry:{type:g.type,coordinates:g.type==='Point'?project(g.coordinates):g.coordinates.map(project)}}
  })
  const b=boundsOf(features.flatMap(f=>f.geometry.type==='Point'?[f.geometry.coordinates]:f.geometry.coordinates))
  return {collection:{type:'FeatureCollection',features},bounds:[[b[0],b[1]],[b[2],b[3]]]}
}

export function addModelLayers(map, collection, visibility) {
  map.addSource(MODEL_SOURCE,{type:'geojson',data:collection})
  for(const layer of MODEL_LAYERS) {
    const paint=layer.type==='line'
      ? {'line-color':['get','color'],'line-width':['get','width'],'line-opacity':0.96}
      : {'circle-color':['get','color'],'circle-radius':layer.id==='nodes'?3.4:7,
        'circle-stroke-width':1.5,'circle-stroke-color':'#ffffff'}
    const layout={visibility:visibility[layer.id]?'visible':'none'}
    if(layer.type==='line') { layout['line-cap']='round';layout['line-join']='round';layout['line-sort-key']=['get','order'] }
    if(layer.id==='pumps') paint['line-dasharray']=[2,1]
    map.addLayer({id:modelLayerId(layer.id),source:MODEL_SOURCE,type:layer.type,
      filter:['==',['get','layer'],layer.id],paint,layout})
  }
}
export function removeModelLayers(map) {
  for(const id of [...modelLayerIds].reverse()) if(map.getLayer(id)) map.removeLayer(id)
  if(map.getSource(MODEL_SOURCE)) map.removeSource(MODEL_SOURCE)
}
export function pickModelAsset(map,point) {
  const layers=modelLayerIds.filter(id=>map.getLayer(id)&&map.getLayoutProperty(id,'visibility')!=='none')
  if(!layers.length) return null
  // Small tolerance makes thin lines easier to select.
  const features=map.queryRenderedFeatures([[point.x-4,point.y-4],[point.x+4,point.y+4]],{layers})
  return features.find(f=>typeof f.properties?.assetKey==='string')?.properties.assetKey??null
}
